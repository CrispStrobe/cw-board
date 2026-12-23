import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {runToException} from './i80386dx-fault-entry.mjs';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, program, payload) {
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(program, 0x100), 0x100);
    if (payload) rom.set(payload, 0x200);
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, rom, pic: true, interrupts: true, sramBytes: 0x40000
    });
    board.stepPhase({reset: true});
    return board;
}

function read(board, start, length) {
    const chips = new Map();
    return Uint8Array.from({length}, (_, index) => {
        const address = start + index;
        const id = (address >>> 17) * 4 + (address & 3);
        if (!chips.has(id)) chips.set(id, board.inspectMemory(`ram${id}`).bytes);
        return chips.get(id)[(address & 0x1ffff) >>> 2];
    });
}

const kernel = new Uint8Array(0xa6).fill(0xcc);
kernel.set([0xeb, 0x7e], 0);
kernel.set(assembleRaw('mov al,5ah\nout 80h,al\nhlt', 0x20), 0x20);
kernel.set(assembleRaw(`
    mov cx,4fh
    push cs
    pop ds
    mov ax,cs
    dec ax
    dec ax
    mov es,ax
    db 93h                       ; XCHG AX, BX
    xor di,di
    cld
    stosb
    db 8bh,0f7h                  ; MOV SI, DI
    rep movsb
    push ds
    pop ax
    db 05h,6eh,12h               ; ADD AX,126Eh
    mov ss,ax
    mov sp,0200h
    xor ax,ax
    db 0ffh,0e0h                 ; JMP AX
`, 0x80), 0x80);

for (const backend of ['reference', 'compiled']) {
    for (const drive of [0, 0x80]) {
        test(`${backend}: kernel entry preserves drive ${drive} and copies its overlapping image down by 32 bytes`, () => {
            const board = boot(backend, `
                mov sp,8000h
                push cs
                pop ds
                mov ax,0060h
                mov es,ax
                mov si,0200h
                mov di,0
                mov cx,${kernel.length}
                cld
                rep movsb
                mov bx,${drive}
                db 0eah
                dw 0,0060h
            `, kernel);
            const result = board.runPhases(24000);
            const expected = kernel.slice(0, 0x50);
            expected[0] = drive;
            assert.equal(result.cpu.status, 'halted');
            assert.equal(result.cpu.cs, 0x60);
            assert.equal(result.cpu.eip, 5);
            assert.equal(result.cpu.sp, 0x200);
            assert.equal(result.postByte, 0x5a);
            assert.deepEqual(read(board, 0x5e0, expected.length), expected);
        });
    }

    test(`${backend}: a near register jump publishes the new IP in the existing code segment`, () => {
        const board = boot(backend, `
            mov ax,0200h
            db 0ffh,0e0h
            db 0ffh
        `, assembleRaw('mov al,3ch\nout 80h,al\nhlt', 0x200));
        const result = board.runPhases(2400);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.cs, 0xf000);
        assert.equal(result.cpu.eip, 0x205);
        assert.equal(result.postByte, 0x3c);
    });
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: kernel setup copies backward and subtracts from CS rather than DS`, () => {
        const payload = assembleRaw(`
            mov ax,0120h
            mov ds,ax
            mov ax,0140h
            mov es,ax
            mov si,0020h
            mov di,0040h
            mov ax,1122h
            mov [001eh],ax
            mov ax,3344h
            mov [0020h],ax
            mov al,20h
            mov [0030h],al
            mov cx,2
            std
            rep movsw
            cld
            mov si,001eh
            db 2eh,80h,6ch,12h,10h    ; SUB byte CS:[SI+12h],10h
            jnc failed
            mov al,34h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x80);
        const board = boot(backend, `
            push cs
            pop ds
            mov ax,0060h
            mov es,ax
            mov si,0200h
            mov di,0080h
            mov cx,${payload.length}
            cld
            rep movsb
            db 0eah
            dw 0080h,0060h
        `, payload);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x34);
        assert.deepEqual([...read(board, 0x143e, 4)], [0x22, 0x11, 0x44, 0x33]);
        assert.equal(read(board, 0x630, 1)[0], 0xf0);
        assert.equal(read(board, 0x1230, 1)[0], 0x20);
    });

    for (const [description, sp] of [['split', 7], ['wrapped', 2]]) {
        test(`${backend}: far return consumes a ${description} stack frame through wired SRAM`, () => {
            const payload = assembleRaw(`
                jnc failed
                mov al,63h
                out 80h,al
                hlt
            failed:
                mov al,0ffh
                out 80h,al
                hlt
            `, 0x10);
            const board = boot(backend, `
                push cs
                pop ds
                mov ax,1300h
                mov es,ax
                mov si,0200h
                mov di,0010h
                mov cx,${payload.length}
                cld
                rep movsb
                mov ss,ax
                mov sp,${sp}
                db 16h                    ; PUSH SS
                mov bp,0010h
                push bp
                stc
                db 0cbh                   ; RETF
            `, payload);
            const result = board.runPhases(24000);
            assert.equal(result.cpu.status, 'halted');
            assert.equal(result.cpu.cs, 0x1300);
            assert.equal(result.cpu.sp, sp);
            assert.equal(result.cpu.eflags & 1, 1);
            assert.equal(result.postByte, 0x63);
            assert.deepEqual([...read(board, 0x13000 + ((sp - 4) & 0xffff), 2)], [0x10, 0]);
            assert.deepEqual([...read(board, 0x13000 + ((sp - 2) & 0xffff), 2)], [0, 0x13]);
        });
    }
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: far return raises exception 12 for a saved word that straddles the segment limit`, () => {
        const board = boot(backend, 'mov ax,0100h\nmov ss,ax\nmov sp,0ffffh\ndb 0cbh');
        assert.deepEqual(runToException(() => board.stepPhase()), {vector: 12, before: []});
        assert.equal(board.snapshot().cpu.sp, 0xffff);
        assert.equal(board.snapshot().cpu.cs, 0xf000);
    });

    test(`${backend}: decompressor reads bit and distance bytes from DS and copies through ES`, () => {
        const board = boot(backend, `
            mov sp,8000h
            mov ax,0120h
            mov ds,ax
            mov ax,0140h
            mov es,ax
            mov ax,0fd80h
            mov [0040h],ax
            mov al,7bh
            mov [0042h],al
            mov si,0040h
            mov bx,0
            mov cx,1
            db 8ah,3ch               ; MOV BH,[SI]
            db 46h                   ; INC SI
            db 00h,0ffh              ; ADD BH,BH
            jnc failed
            db 11h,0c9h              ; ADC CX,CX
            db 8ah,1ch               ; MOV BL,[SI]
            db 0f6h,0d3h             ; NOT BL
            mov di,0040h
            db 8dh,01h               ; LEA AX,[BX+DI]
            db 96h                   ; XCHG AX,SI
            cld
            rep movsb
            jcxz completed
            jmp failed
        completed:
            mov al,65h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x65);
        assert.deepEqual([...read(board, 0x1440, 3)], [0x7b, 0, 0]);
    });
}
