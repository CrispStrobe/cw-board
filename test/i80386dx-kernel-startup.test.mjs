import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

function readRAM(board, start, length) {
    const chips = new Map();
    return Uint8Array.from({length}, (_, index) => {
        const address = start + index;
        const chip = (address >>> 17) * 4 + (address & 3);
        if (!chips.has(chip)) chips.set(chip, board.inspectMemory(`ram${chip}`).bytes);
        return chips.get(chip)[(address & 0x1ffff) >>> 2];
    });
}

function bootFloppy(netBackend, program, {ramKiB = 256, payload, com1 = false, pit = false} = {}) {
    const floppyImage = new Uint8Array(512);
    floppyImage.set(assembleRaw(program, 0x7c00));
    if (payload) floppyImage.set(payload, 0x100);
    floppyImage.set([0x55, 0xaa], 0x1fe);
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, sramBytes: ramKiB * 1024,
        floppy: true, floppyBIOS: true, atDMA: true, pic: true, interrupts: true, floppyImage, com1, pit,
        floppyGeometry: {cylinders: 1, heads: 1, sectors: 1, bytesPerSector: 512}
    });
    board.stepPhase({reset: true});
    return board;
}

for (const netBackend of ['reference', 'compiled']) {
    for (const ramKiB of [256, 640]) {
        test(`${netBackend}: a floppy guest relocates and runs code near the top of ${ramKiB} KiB`, () => {
            const payload = new Uint8Array(0x32);
            payload.set(assembleRaw(`
                db 2eh,8eh,1eh       ; MOV DS, CS:[002Fh]
                dw 002fh
                mov ax,[0013h]
                cmp ax,${ramKiB}
                jne failed
                mov ax,ss
                cmp ax,${ramKiB * 64 - 0x238}
                jne failed
                mov al,0d8h
                out 80h,al
                hlt
            failed:
                mov al,0ffh
                out 80h,al
                hlt
            `, 0));
            payload.set([0x40, 0x00], 0x2f); // Deliberately split the selector across bus words.
            const board = bootFloppy(netBackend, `
                int 12h
                mov cl,6
                shl ax,cl
                mov dx,61b9h
                mov cl,4
                shr dx,cl
                sub ax,dx
                mov es,ax
                mov dx,3e30h
                shr dx,cl
                add ax,dx
                mov ss,ax
                mov sp,236ah

                mov ax,07d0h
                mov ds,ax
                mov si,${payload.length - 2}
                lea cx,[si+2]
                mov di,si
                shr cx,1
                std
                rep movsw
                cld
                push es
                xor ax,ax
                push ax
                retf
            `, {ramKiB, payload});
            const result = board.runPhases(24000);
            const relocatedSegment = ramKiB * 64 - 0x61b;
            const stackTop = ramKiB * 1024 - 22;
            assert.equal(result.cpu.status, 'halted');
            assert.equal(result.postByte, 0xd8);
            assert.equal(result.cpu.cs, relocatedSegment);
            assert.equal(result.cpu.sp, 0x236a);
            assert.equal(result.cpu.softwareInterruptCount, 1);
            assert.deepEqual(readRAM(board, relocatedSegment * 16, payload.length), payload);
            assert.deepEqual([...readRAM(board, stackTop - 4, 4)], [0, 0, relocatedSegment & 255, relocatedSegment >>> 8]);
        });
    }
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: startup flags probe detects a 386 and restores its caller's count`, () => {
        const board = bootFloppy(netBackend, `
            mov ax,0140h
            mov ss,ax
            mov sp,0705h
            mov ds,ax
            mov cx,5
            call detect
            cmp ax,3
            jne failed
            mov ax,ss
            cmp ax,0140h
            jne failed
            mov ax,cx
            cmp ax,5
            jne failed
            mov al,[006ah]
            cmp al,3
            jne failed
            mov al,0d9h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        detect:
            push bx
            push cx
            pushf
            xor bx,bx
            push bx
            popf
            pushf
            pop ax
            and ax,0f000h
            cmp ax,0
            jne wrong
            mov bx,2
            mov ax,0f000h
            push ax
            popf
            pushf
            pop ax
            test ax,0f000h
            jz wrong
            mov bx,3
            db 88h,1eh,6ah,0       ; MOV [006Ah], BL
            mov ax,bx
            popf
            pop cx
            pop bx
            ret
        wrong:
            jmp failed
        `);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.sp, 0x0705);
        assert.equal(result.postByte, 0xd9);
        assert.equal(readRAM(board, 0x146a, 1)[0], 3);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: startup loads split far pointers and uses the selected segments`, () => {
        const board = bootFloppy(netBackend, `
            mov ax,0200h
            mov ss,ax
            mov sp,0705h
            mov bp,0100h
            mov ax,003eh
            mov [bp+3],ax
            mov ax,0300h
            mov [bp+5],ax

            mov ds,ax
            mov ax,053ah
            mov [003eh],ax
            mov ax,0040h
            mov [0083h],ax
            mov ax,0400h
            mov [0085h],ax
            mov ds,ax
            mov al,79h
            mov [003eh],al

            db 0c5h,7eh,3          ; LDS DI, [BP+3], through nonzero SS
            db 8bh,45h,0           ; MOV AX, [DI+0]
            cmp ax,053ah
            jne failed
            mov ax,0400h
            mov ds,ax
            db 0c5h,76h,3          ; LDS SI, [BP+3]
            lodsb
            cmp al,3ah
            jne failed
            db 0c4h,1eh,83h,0      ; LES BX, [0083h], through the newly loaded DS
            db 26h,8ah,57h,0feh    ; MOV DL, ES:[BX-2]
            db 0feh,0c2h           ; INC DL
            mov ax,dx
            cmp al,7ah
            jne failed
            db 26h,88h,57h,4       ; MOV ES:[BX+4], DL
            db 26h,8ch,47h,2       ; MOV ES:[BX+2], ES
            mov dl,55h
            db 88h,0d0h            ; MOV AL, DL
            db 26h,88h,07h         ; MOV ES:[BX], AL
            db 26h,8ah,17h         ; MOV DL, ES:[BX]
            cmp dl,55h
            jne failed
            push es
            pop ds
            mov ax,[0042h]
            test ax,ax
            jz failed
            cmp ax,0400h
            jne failed
            mov al,0dah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0xda);
        assert.deepEqual([...readRAM(board, 0x4040, 5)], [0x55, 0, 0, 4, 0x7a]);
        assert.equal(result.cpu.sp, 0x0705);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: video BIOS emits COM1 cursor positioning and rectangular erase`, () => {
        const board = bootFloppy(netBackend, `
            mov ax,0140h
            mov ss,ax
            mov sp,0705h
            mov bx,1700h
            xor cx,cx
            mov dx,18ffh
            mov ax,0600h
            stc
            int 10h
            jnc failed
            cmp ax,0600h
            jne failed

            xor bx,bx
            mov dx,0e03h
            mov ax,0259h
            int 10h
            cmp ax,0259h
            jne failed
            db 81h,0fah,3,0eh
            jne failed

            mov cx,0401h
            mov dx,050bh
            mov ax,0600h
            int 10h
            mov cx,1701h
            mov dx,0ffffh
            mov ax,0600h
            int 10h
            cmp dx,0ffffh
            jne failed

            mov ax,0e58h
            int 10h
            mov al,0e3h
            out 80h,al
            cli
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            cli
            hlt
        `, {ramKiB: 64, com1: true});
        // The full-screen erase now writes the 2,000 backing cells over the wired bus.
        const result = board.runPhases(64000);
        assert.equal(result.postByte, 0xe3, JSON.stringify(result.cpu));
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.sp, 0x0705);
        assert.equal(result.cpu.softwareInterruptCount, 5);
        assert.deepEqual([...readRAM(board, 0x44a, 2)], [80, 0]);
        assert.deepEqual([...readRAM(board, 0x484, 1)], [24]);
        assert.equal(Buffer.from(board.drainSerial()).toString(),
            '\x1b7\x1b[0;37;44m\x1b[2J\x1b8\x1b[15;04H' +
            '\x1b7\x1b[0;30;40m\x1b[05;02H\x1b[11X\x1b[06;02H\x1b[11X\x1b8' +
            '\x1b7\x1b[0;30;40m\x1b[24;02H\x1b[79X\x1b[25;02H\x1b[79X\x1b8X');
        assert.equal(board.inspectMemory('text1').bytes[0x8000 >>> 2], 0x17);
    });

    test(`${netBackend}: guest INT 29h nests BIOS teletype and guest INT 21h reaches its installed handler`, () => {
        const board = bootFloppy(netBackend, `
            mov ax,0140h
            mov ss,ax
            mov sp,0705h
            mov ds,ax
            xor ax,ax
            mov es,ax
            mov bx,00a4h
            db 26h,0c7h,07h        ; MOV word ES:[BX], handler
            dw handler
            db 26h,0c7h,47h,02h   ; MOV word ES:[BX+2], 0
            dw 0
            db 26h,0c6h,06h,03h,06h,41h   ; MOV byte ES:[0603h], 41h
            db 26h,80h,3eh,03h,06h,41h   ; CMP byte ES:[0603h], 41h
            jne failed
            mov bx,0900h
            db 26h,8bh,9fh,03h,0fdh   ; MOV BX, ES:[BX-02FDh]
            cmp bx,41h
            jne failed
            mov al,41h
            stc
            int 29h
            jnc failed
            cmp al,41h
            jne failed
            mov bx,0084h
            db 26h,0c7h,07h        ; MOV word ES:[BX], dosHandler
            dw dosHandler
            db 26h,0c7h,47h,02h   ; MOV word ES:[BX+2], 0
            dw 0
            mov ax,5000h
            mov bx,1234h
            int 21h
            mov ax,[0500h]
            cmp ax,1234h
            jne failed
            mov al,0dbh
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        handler:
            push ax
            mov ah,0eh
            int 10h
            pop ax
            iret
        dosHandler:
            db 89h,1eh,00h,05h    ; MOV [0500h], BX
            iret
        `, {com1: true});
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.sp, 0x0705);
        assert.equal(result.cpu.softwareInterruptCount, 3);
        assert.equal(result.postByte, 0xdb);
        assert.deepEqual(board.drainSerial(), [0x41]);
        assert.equal(readRAM(board, 0x603, 1)[0], 0x41);
    });

    test(`${netBackend}: the startup thunk calls wired INT 12h and saves its register results`, () => {
        const board = bootFloppy(netBackend, `
            mov ax,0140h
            mov ss,ax
            mov sp,0705h
            mov ds,ax
            mov bx,0601h
            mov word ptr [bx+2],0203h
            mov word ptr [bx+6],0140h
            mov word ptr [bx+8],1234h
            mov word ptr [bx+0ah],5678h
            mov word ptr [bx+0ch],4321h
            push bx
            push bx
            call memorySize
            hlt

        memorySize:
            db 8bh,77h,8,8bh,7fh,0ah,8bh,6fh,0ch
            db 0ffh,77h,2
            popf
            int 12h
            db 36h,8eh,5fh,6
            db 89h,07h
            pushf
            db 8fh,47h,2
            db 89h,77h,8,89h,7fh,0ah,89h,6fh,0ch
            db 0c2h,4,0
        `, {ramKiB: 640});
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.sp, 0x0705);
        assert.equal(result.cpu.softwareInterruptCount, 1);
        assert.deepEqual([...readRAM(board, 0x1a01, 14)],
            [0x80, 2, 3, 2, 0, 0, 0x40, 1, 0x34, 0x12, 0x78, 0x56, 0x21, 0x43]);
    });

    test(`${netBackend}: an uninitialized INT 29h faults before writing its stack frame`, () => {
        const board = bootFloppy(netBackend, `
            mov ax,0140h
            mov ss,ax
            mov sp,0705h
            int 29h
            hlt
        `);
        assert.throws(() => board.runPhases(24000), {code: 'UNINITIALIZED_BOOT_VECTOR'});
        assert.equal(board.snapshot().cpu.sp, 0x0705);
        assert.equal(board.snapshot().cpu.softwareInterruptCount, undefined);
        assert.deepEqual([...readRAM(board, 0x1aff, 6)], [0, 0, 0, 0, 0, 0]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    for (const com1 of [false, true]) {
        test(`${netBackend}: INT 11h reports the wired floppy and UART equipment, COM1=${com1}`, () => {
            const board = bootFloppy(netBackend, `
                mov ax,0140h
                mov ss,ax
                mov sp,0705h
                mov ds,ax
                mov al,5ah
                mov [0410h],al
                stc
                int 11h
                jnc failed
                cmp ax,${com1 ? 0x201 : 1}
                jne failed
                mov al,[0410h]
                cmp al,5ah
                jne failed

                xor ax,ax
                mov ds,ax
                mov ax,0a501h
                mov [0410h],ax
                int 11h
                cmp ax,0a501h
                jne failed
                mov ax,[0400h]
                cmp ax,${com1 ? 0x3f8 : 0}
                jne failed
                mov al,0dch
                out 80h,al
                hlt
            failed:
                mov al,0ffh
                out 80h,al
                hlt
            `, {com1});
            const result = board.runPhases(24000);
            assert.equal(result.cpu.status, 'halted');
            assert.equal(result.cpu.sp, 0x0705);
            assert.equal(result.cpu.softwareInterruptCount, 2);
            assert.equal(result.postByte, 0xdc);
        });
    }

    test(`${netBackend}: BIOS wrapper can move split memory operands through the stack and retire RET imm16`, () => {
        const rom = createI80386DXBootROM();
        rom.set(assembleRaw(`
            mov ax,0140h
            mov ss,ax
            mov sp,0705h
            mov ax,0200h
            mov ds,ax
            mov bx,0001h
            mov ax,0a55ah
            push ax
            db 8fh,47h,02h        ; POP word [BX+2] from SS into DS
            mov ax,[0003h]
            cmp ax,0a55ah
            jne failed
            db 0ffh,77h,02h       ; PUSH word [BX+2] from DS to SS
            xor ax,ax
            pop ax
            cmp ax,0a55ah
            jne failed
            mov ax,1234h
            push ax
            push ax
            call clean
            mov al,0ddh
            out 80h,al
            hlt
        clean:
            db 0c2h,04h,00h       ; RET 4
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100), 0x100);
        const board = createI80386DXMemoryBoard({
            enabled: true, cpuPackage: 'pga132', netBackend, rom, pic: true, interrupts: true
        });
        board.stepPhase({reset: true});
        const result = board.runPhases(1600);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.sp, 0x0705);
        assert.equal(result.postByte, 0xdd);
        assert.deepEqual([...readRAM(board, 0x2003, 2)], [0x5a, 0xa5]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: BIOS tick get and set transfer both words and clear the rollover flag`, () => {
        const board = bootFloppy(netBackend, `
            mov al,2
            mov [0470h],al
            mov cx,12h
            mov dx,3456h
            mov ax,0100h
            int 1ah
            xor ax,ax
            int 1ah
            cmp al,0
            jne failed
            mov al,3
            mov [0470h],al
            xor ax,ax
            int 1ah
            cmp al,3
            jne failed
            db 81h,0f9h,12h,0
            jne failed
            db 81h,0fah,56h,34h
            jne failed
            xor ax,ax
            int 1ah
            cmp al,0
            jne failed
            mov al,0e7h
            out 80h,al
            cli
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            cli
            hlt
        `, {ramKiB: 64});
        const result = board.runPhases(24000);
        assert.equal(result.postByte, 0xe7);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.softwareInterruptCount, 4);
        assert.deepEqual([...readRAM(board, 0x46c, 5)], [0x56, 0x34, 0x12, 0, 0]);
    });

    test(`${netBackend}: wired PIT IRQ0 carries into the high word and reports midnight once`, () => {
        const board = bootFloppy(netBackend, `
            mov cx,17h
            mov dx,0ffffh
            mov ax,0100h
            int 1ah
            call wait_tick
            xor ax,ax
            int 1ah
            db 81h,0f9h,18h,0
            jne failed
            db 81h,0fah,0,0
            jne failed
            cmp al,0
            jne failed

            mov cx,18h
            mov dx,0afh
            mov ax,0100h
            int 1ah
            call wait_tick
            xor ax,ax
            int 1ah
            db 81h,0f9h,0,0
            jne failed
            db 81h,0fah,0,0
            jne failed
            cmp al,1
            jne failed
            xor ax,ax
            int 1ah
            cmp al,0
            jne failed
            mov al,0e8h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        wait_tick:
            mov al,10h
            out 43h,al
            mov al,16
            out 40h,al
            sti
            hlt
            cli
            ret
        `, {ramKiB: 64, pit: true});
        const result = board.runPhases(24000);
        assert.equal(result.postByte, 0xe8);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.lastVector, 8);
        assert.equal(result.cpu.interruptCount, 3); // Floppy completion and two PIT ticks.
        assert.equal(result.pic.isr, 0);
        assert.deepEqual([...readRAM(board, 0x46c, 5)], [0, 0, 0, 0, 0]);
    });

    test(`${netBackend}: BIOS RTC reads and writes return carry when the board has no clock`, () => {
        const board = bootFloppy(netBackend, `
            mov ax,0140h
            mov ss,ax
            mov ds,ax
            mov sp,0705h
            mov bp,0102h
            mov cx,1234h
            mov dx,5678h
            mov ax,0200h
            test ax,8000h
            int 1ah
            jnc failed
            cmp ax,0200h
            jne failed
            db 81h,0f9h,0,0
            jne failed
            db 81h,0fah,0,0
            jne failed
            mov ax,0400h
            test ax,8000h
            int 1ah
            jnc failed
            db 89h,46h,0
            mov ax,[0102h]
            cmp ax,0400h
            jne failed
            mov cx,1234h
            mov dx,5678h
            mov ax,0300h
            test ax,8000h
            int 1ah
            jnc failed
            mov ax,0500h
            test ax,8000h
            int 1ah
            jnc failed
            db 81h,0f9h,34h,12h
            jne failed
            db 81h,0fah,78h,56h
            jne failed
            mov al,0e1h
            out 80h,al
            cli
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            cli
            hlt
        `, {ramKiB: 64});
        const result = board.runPhases(24000);
        assert.equal(result.postByte, 0xe1);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.sp, 0x0705);
        assert.equal(result.cpu.softwareInterruptCount, 4);
    });

    test(`${netBackend}: INT 14h programs the wired UART and refuses an absent port`, () => {
        const board = bootFloppy(netBackend, `
            xor dx,dx
            mov ax,00a3h
            int 14h
            test ax,8000h
            jne failed
            mov dx,03fbh
            in al,dx
            cmp al,03h
            jne failed
            mov al,83h
            out dx,al
            mov dx,03f8h
            in al,dx
            cmp al,48
            jne failed
            inc dx
            in al,dx
            cmp al,0
            jne failed

            xor dx,dx
            mov ax,001ah
            int 14h
            test ax,8000h
            jne failed
            mov dx,1
            mov ax,00e3h
            int 14h
            cmp ax,8000h
            jne failed
            mov dx,03fbh
            in al,dx
            cmp al,1ah
            jne failed
            mov al,9ah
            out dx,al
            mov dx,03f8h
            in al,dx
            cmp al,17h
            jne failed
            inc dx
            in al,dx
            cmp al,04h
            jne failed
            mov dx,03fbh
            mov al,1ah
            out dx,al
            mov al,0deh
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, {com1: true});
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.softwareInterruptCount, 3);
        assert.equal(result.postByte, 0xde);
    });
}
