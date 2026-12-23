import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {runToException} from './i80386dx-fault-entry.mjs';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, source) {
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(source, 0x100), 0x100);
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, interrupts: true, pic: true, rom
    });
    board.stepPhase({reset: true});
    return board;
}

function read(board, start, size) {
    const banks = Array.from({length: 4}, (_, lane) => board.inspectMemory(`ram${lane}`).bytes);
    return Array.from({length: size}, (_, index) => {
        const address = start + index;
        return banks[address & 3][address >>> 2];
    });
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: immediate stores and far pointers use SS for BP with either displacement size`, () => {
        const board = boot(backend, `
            mov ax,0100h
            mov ss,ax
            mov ax,0200h
            mov ds,ax
            mov bp,0607h
            mov word ptr [bp-4],0b17eh
            mov [bp-2],ds
            les bx,[bp-4]
            mov [bp-104h],bx
            mov [bp-102h],es
            mov ax,bx
            out 80h,al
            hlt
        `);
        const result = board.runPhases(2400);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x7e);
        assert.deepEqual(read(board, 0x1603, 4), [0x7e, 0xb1, 0, 2]);
        assert.deepEqual(read(board, 0x1503, 4), [0x7e, 0xb1, 0, 2]);
        assert.deepEqual(read(board, 0x2603, 4), [0, 0, 0, 0]);
    });

    test(`${backend}: guest BP-relative loads and arithmetic calculate and store a sector number`, () => {
        const board = boot(backend, `
            mov ax,0100h
            mov ss,ax
            mov bp,0600h
            mov word ptr [bp-2],3
            mov word ptr [bp+1],2
            mov word ptr [bp+3],6
            mov word ptr [bp+5],512
            mov word ptr [bp+7],0e0h
            mov si,[bp-2]
            mov di,[bp+3]
            add si,[bp+1]
            adc di,0
            mov al,[bp+1]
            cbw
            mul word ptr [bp+3]
            add si,ax
            adc di,dx
            mov bx,[bp+5]
            mov cl,5
            shr bx,cl
            mov ax,[bp+7]
            xor dx,dx
            div bx
            add si,ax
            mov [bp+9],si
            mov [bp+11],di
            mov ax,[bp+9]
            out 80h,al
            hlt
        `);
        const result = board.runPhases(2400);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 31);
        assert.deepEqual(read(board, 0x1609, 4), [31, 0, 6, 0]);
    });

    test(`${backend}: nested calls and stack operations round trip a return address across bus lanes`, () => {
        const board = boot(backend, `
            mov ax,0100h
            mov ss,ax
            mov sp,0701h
            mov ax,0123h
            push ax
            pop di
            call outer
            mov ax,di
            out 80h,al
            hlt
        outer:
            mov si,0b17eh
            push si
            call leaf
            pop di
            ret
        leaf:
            mov si,0
            ret
        `);
        const result = board.runPhases(2400);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.sp, 0x701);
        assert.equal(result.postByte, 0x7e);
        assert.deepEqual(read(board, 0x16fd, 2), [0x7e, 0xb1]);
    });

    test(`${backend}: LODSB reads guest data and follows the direction flag`, () => {
        const board = boot(backend, `
            mov ax,0100h
            mov ds,ax
            mov ax,5ab6h
            mov [0600h],ax
            mov si,0600h
            cld
            lodsb
            cmp al,0b6h
            jne failed
            std
            lodsb
            cmp al,5ah
            jne failed
            lodsb
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const result = board.runPhases(2400);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0xb6);
    });
}

for (const [name, source] of [
    ['word store', 'mov bp,0ffffh\nmov word ptr [bp+0],1234h'],
    ['far pointer read', 'mov bp,0fffdh\nles bx,[bp+0]'],
    ['stack pop', 'mov sp,0ffffh\npop si']
]) {
    test(`compiled: an out-of-limit ${name} raises exception 12 before touching SRAM`, () => {
        const board = boot('compiled', source);
        assert.deepEqual(runToException(() => board.stepPhase()), {vector: 12, before: []});
        assert.deepEqual(read(board, 0xfffc, 4), [0, 0, 0, 0]);
    });
}

test('compiled: an out-of-limit stack push leaves no room for its exception and shuts down', () => {
    const board = boot('compiled', 'mov sp,1\npush ax');
    assert.equal(board.runPhases(2400).cpu.status, 'shutdown');
    assert.deepEqual(read(board, 0xfffc, 4), [0, 0, 0, 0]);
    assert.deepEqual(read(board, 0, 4), [0, 0, 0, 0]);
});

test('compiled: the reserved C7 extension raises exception 6 before writing memory', () => {
    const board = boot('compiled', 'mov bp,0600h\ndb 0c7h,4eh,0ffh,34h,12h');
    assert.deepEqual(runToException(() => board.stepPhase()), {vector: 6, before: []});
    assert.deepEqual(read(board, 0x5ff, 2), [0, 0]);
});

test('compiled: opcode 00 consumes ModR/M and stays distinct from ENTER', () => {
    const board = boot('compiled', 'mov al,1\nmov cl,2\ndb 0,0c8h\nout 80h,al\nhlt');
    assert.equal(board.runPhases(2400).postByte, 3);

    const enter = boot('compiled', 'mov sp,0701h\nmov bp,1234h\ndb 0c8h,4,0,0\nhlt').runPhases(2400);
    assert.equal(enter.cpu.status, 'halted');
    assert.equal(enter.cpu.sp, 0x6fb);
});

test('compiled: without the project BIOS every software interrupt uses the guest vector', () => {
    const board = boot('compiled', `
        mov sp,0701h
        mov ax,offset handler
        mov [0040h],ax
        mov ax,0f000h
        mov [0042h],ax
        mov ah,0eh
        int 10h
        hlt
    handler:
        mov al,6eh
        out 80h,al
        iret
    `);
    const result = board.runPhases(4000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.postByte, 0x6e);
    assert.equal(result.cpu.sp, 0x701);
    assert.equal(result.cpu.softwareInterruptCount, 1);
});
