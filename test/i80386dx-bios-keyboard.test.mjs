import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, source, {com1 = true, pit = false} = {}) {
    const media = createI80386DXFloppyBootImage();
    media.floppyImage.set(assembleRaw(source, 0x7c00));
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, floppy: true, floppyBIOS: true, com1,
        atDMA: true, interrupts: true, pic: true, pit, ...media
    });
    board.stepPhase({reset: true});
    return board;
}

function runToPost(board, marker) {
    let received = 0;
    for (let phase = 0; phase < 12000; phase++) {
        const cycle = board.stepPhase();
        if (cycle?.kind === 'io-read' && cycle.address === 0x3f8) received++;
        if (cycle?.kind === 'io-write' && cycle.address === 0x80) {
            assert.equal(board.snapshot().postByte, marker);
            return received;
        }
    }
    assert.fail(`POST marker ${marker.toString(16)} did not appear`);
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: BIOS initializes COM1, then polls, peeks and consumes a key on a relocated stack`, () => {
        const board = boot(backend, `
            mov ax,0200h
            mov ss,ax
            mov ds,ax
            mov sp,0605h
            mov bp,0160h
            mov al,0a5h
            mov [0400h],al
            xor dx,dx
            mov ax,00a3h
            int 14h
            test ax,8000h
            jne failed
            mov dx,4567h
            mov ax,0100h
            stc
            int 16h
            jnz failed
            jnc failed
            mov al,1
            out 80h,al
            mov ax,1100h
            int 16h
            jz failed
            cmp ax,41h
            jne failed
            mov ax,0100h
            int 16h
            jz failed
            cmp ax,41h
            jne failed
            mov ax,1000h
            stc
            int 16h
            jnc failed
            cmp ax,41h
            jne failed
            mov ax,0100h
            int 16h
            jnz failed
            mov al,[0400h]
            cmp al,0a5h
            jne failed
            mov ax,dx
            cmp ax,4567h
            jne failed
            mov al,0d6h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        assert.equal(runToPost(board, 1), 0);
        assert.equal(board.serialIn(0x41), true);
        assert.equal(runToPost(board, 0xd6), 1);
        const {cpu} = board.runPhases(120);
        assert.equal(cpu.status, 'halted');
        assert.equal(cpu.sp, 0x0605);
        assert.equal(cpu.softwareInterruptCount, 6);
        assert.deepEqual(board.drainSerial(), []);
    });
}

test('compiled: a blocking read waits for a new byte and accepts NUL', () => {
    const board = boot('compiled', `
        mov al,1
        out 80h,al
        mov ax,0
        int 16h
        cmp ax,0
        jne failed
        mov al,0d6h
        out 80h,al
        hlt
    failed:
        mov al,0ffh
        out 80h,al
        hlt
    `);
    runToPost(board, 1);
    const waiting = board.runPhases(400);
    assert.equal(waiting.postByte, 1);
    assert.equal(waiting.cpu.softwareInterruptCount, 1);
    assert.equal(waiting.cpu.cs, 0xf000);
    assert.equal(board.serialIn(0), true);
    assert.equal(board.runPhases(800).postByte, 0xd6);
});

test('compiled: without COM1 the machine refuses the serial keyboard interrupt', () => {
    const board = boot('compiled', 'mov ax,0\nint 16h', {com1: false});
    assert.throws(() => board.runPhases(12000), /UNSUPPORTED_BOOT_OPCODE: INT 16h/);
    assert.equal(board.serialIn(0x41), false);
});

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: keyboard shift queries return without reading or consuming a serial key`, () => {
        const board = boot(backend, `
            mov ax,02ffh
            xor bx,bx
            stc
            int 16h
            jnc failed
            jnz failed
            cmp ax,0
            jne failed
            mov al,1
            out 80h,al
            mov ax,0100h
            int 16h
            jz failed
            mov ax,12ffh
            int 16h
            cmp ax,0
            jne failed
            mov ax,0
            int 16h
            cmp ax,41h
            jne failed
            mov al,0d6h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        assert.equal(runToPost(board, 1), 0);
        assert.equal(board.serialIn(0x41), true);
        assert.equal(runToPost(board, 0xd6), 1);
    });

    test(`${backend}: BIOS serial status leaves the queued byte for receive and transmit sends AL`, () => {
        const board = boot(backend, `
            xor dx,dx
            mov ax,0300h
            int 14h
            test ax,0100h
            jne failed
            mov al,1
            out 80h,al
            mov ax,0300h
            int 14h
            test ax,0100h
            jz failed
            mov ax,0200h
            int 14h
            test ax,8000h
            jne failed
            cmp al,0
            jne failed
            mov ax,0158h
            int 14h
            test ax,8000h
            jne failed
            mov ax,0300h
            int 14h
            test ax,0100h
            jne failed
            mov al,0d6h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        assert.equal(runToPost(board, 1), 0);
        assert.equal(board.serialIn(0), true);
        assert.equal(runToPost(board, 0xd6), 1);
        assert.deepEqual(board.drainSerial(), [0x58]);
    });
}

test('compiled: BIOS serial receive times out and absent ports leave COM1 alone', () => {
    const board = boot('compiled', `
        xor dx,dx
        mov ax,0200h
        int 14h
        test ax,8000h
        jz failed
        mov dx,1
        mov ax,0158h
        int 14h
        cmp ax,8000h
        jne failed
        mov dx,03fbh
        in al,dx
        cmp al,3
        jne failed
        mov al,0d6h
        out 80h,al
        hlt
    failed:
        mov al,0ffh
        out 80h,al
        hlt
    `);
    assert.equal(runToPost(board, 0xd6), 0);
    assert.deepEqual(board.drainSerial(), []);
});

test('compiled: a polled BIOS serial read accepts a byte after it starts waiting', () => {
    const board = boot('compiled', `
        mov al,1
        out 80h,al
        xor dx,dx
        mov ax,0200h
        int 14h
        test ax,8000h
        jne failed
        cmp al,0a5h
        jne failed
        mov al,0d6h
        out 80h,al
        hlt
    failed:
        mov al,0ffh
        out 80h,al
        hlt
    `);
    runToPost(board, 1);
    const waiting = board.runPhases(400);
    assert.equal(waiting.postByte, 1);
    assert.equal(waiting.cpu.cs, 0xf000);
    assert.equal(board.serialIn(0xa5), true);
    assert.equal(runToPost(board, 0xd6), 1);
});

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: a guest timer hook runs after the BIOS tick during a blocking keyboard read`, () => {
        const board = boot(backend, `
            cli
            xor ax,ax
            mov ds,ax
            int 1ch
            mov ax,offset tick_hook
            mov [0070h],ax
            xor ax,ax
            mov [0072h],ax
            mov cx,0
            mov dx,0
            mov ax,0100h
            int 1ah
            call arm_timer
            sti
            mov al,1
            out 80h,al
            mov ax,0
            stc
            int 16h
            jnc failed
            cmp ax,41h
            jne failed
            cli
            call arm_timer
            mov al,2
            out 80h,al
            mov ax,0
            int 16h
            cmp ax,42h
            jne failed
            pushf
            pop ax
            test ax,0200h
            jne failed
            mov al,0d6h
            out 80h,al
            cli
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            cli
            hlt
        arm_timer:
            mov al,30h
            out 43h,al
            mov al,0
            out 40h,al
            mov al,1
            out 40h,al
            ret
        tick_hook:
            push ax
            mov ax,[046ch]
            mov [0600h],al
            pop ax
            iret
        `, {pit: true});
        assert.equal(runToPost(board, 1), 0);
        const waiting = board.runPhases(3200);
        assert.equal(waiting.postByte, 1);
        assert.equal(waiting.cpu.cs, 0xf000);
        assert.equal(waiting.cpu.lastVector, 8);
        assert.equal(waiting.cpu.interruptCount, 2);
        assert.equal(waiting.pic.isr, 0);
        const ram = board.inspectMemory('ram0').bytes;
        assert.equal(ram[0x46c >>> 2], 1);
        assert.equal(ram[0x600 >>> 2], 1);
        assert.equal(board.serialIn(0x41), true);
        assert.equal(runToPost(board, 2), 1);
        const masked = board.runPhases(3200);
        assert.equal(masked.postByte, 2);
        assert.equal(masked.cpu.interruptCount, waiting.cpu.interruptCount);
        assert.equal(masked.pic.irr & 1, 1);
        assert.equal(board.serialIn(0x42), true);
        assert.equal(runToPost(board, 0xd6), 1);
    });
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: BIOS typeahead follows the guest-visible keyboard ring and keeps scan codes`, () => {
        const board = boot(backend, `
            xor ax,ax
            mov ds,ax
            mov ax,[041ah]
            cmp ax,001eh
            jne setup_failed
            mov ax,[041ch]
            cmp ax,001eh
            jne setup_failed
            mov ax,[0480h]
            cmp ax,001eh
            jne setup_failed
            mov ax,[0482h]
            cmp ax,003eh
            jne setup_failed

            ; A three-slot ring makes the full and wrap cases quick to reach.
            mov ax,0036h
            mov [0480h],ax
            mov [041ah],ax
            mov [041ch],ax
            mov ax,003ch
            mov [0482h],ax

            mov cx,1e61h
            mov ax,0500h
            int 16h
            cmp al,0
            jne setup_failed
            mov cx,4800h
            mov ax,0500h
            int 16h
            cmp al,0
            jne setup_failed
            mov cx,3062h
            mov ax,0500h
            int 16h
            cmp al,1
            jne setup_failed
            mov ax,[041ch]
            cmp ax,003ah
            jne setup_failed

            jmp verify_keys
        setup_failed:
            jmp failed
        verify_keys:
            mov ax,1100h
            int 16h
            jz failed
            cmp ax,1e61h
            jne failed
            xor ax,ax
            int 16h
            cmp ax,1e61h
            jne failed
            mov ax,0500h
            int 16h
            cmp al,0
            jne failed
            mov ax,[041ch]
            cmp ax,0036h
            jne failed

            mov ax,1000h
            int 16h
            cmp ax,4800h
            jne failed
            xor ax,ax
            int 16h
            cmp ax,3062h
            jne failed
            mov al,1
            out 80h,al

            mov ax,0100h
            int 16h
            jz failed
            cmp ax,0041h
            jne failed
            mov ax,[0436h]
            cmp ax,0041h
            jne failed
            mov ax,[041ch]
            cmp ax,0038h
            jne failed
            mov [041ah],ax
            mov ax,1100h
            int 16h
            jnz failed
            mov al,0d6h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        assert.equal(runToPost(board, 1), 0);
        assert.equal(board.serialIn(0x41), true);
        assert.equal(runToPost(board, 0xd6), 1);
    });
}

test('compiled: a timer callback can satisfy a blocking read with a queued BIOS key', () => {
    const board = boot('compiled', `
        cli
        xor ax,ax
        mov ds,ax
        mov ax,offset queue_key
        mov [0070h],ax
        xor ax,ax
        mov [0072h],ax
        mov al,30h
        out 43h,al
        mov al,0
        out 40h,al
        mov al,1
        out 40h,al
        sti
        xor ax,ax
        int 16h
        cmp ax,4800h
        jne failed
        mov al,0d6h
        out 80h,al
        cli
        hlt
    failed:
        mov al,0ffh
        out 80h,al
        cli
        hlt
    queue_key:
        push ax
        push cx
        mov cx,4800h
        mov ax,0500h
        int 16h
        pop cx
        pop ax
        iret
    `, {pit: true});
    assert.equal(runToPost(board, 0xd6), 0);
    assert.equal(board.snapshot().cpu.lastVector, 8);
});
