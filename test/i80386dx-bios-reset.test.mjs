import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXFloppyBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, source, {cylinders = 1, floppyWritable = false} = {}) {
    const floppyGeometry = {cylinders, heads: 1, sectors: 2, bytesPerSector: 512};
    const floppyImage = new Uint8Array(cylinders * 1024);
    floppyImage.set(assembleRaw(source, 0x7c00));
    floppyImage.set([0x55, 0xaa], 510);
    floppyImage[512] = 0x5a;
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, atDMA: true,
        pic: true, interrupts: true, floppy: true, floppyImage, floppyGeometry, floppyWritable,
        rom: createI80386DXFloppyBootROM({int13: true})
    });
    board.stepPhase({reset: true});
    return {board, floppyImage, result: board.runPhases(24000)};
}

function checkResetController(board, result, floppyImage, writeProtected = true) {
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.sp, 0x8000);
    assert.deepEqual(result.floppy, {
        dor: 0x1c, irq6: 0, phase: 'command', requesting: false,
        diskInserted: true, writeProtected, resultRemaining: 0
    });
    assert.deepEqual(board.exportFloppyImage(), floppyImage);
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: disk reset clears saved status and a subsequent read uses DMA`, () => {
        const {board, result, floppyImage} = boot(backend, `
            mov ax,0100h
            mov ds,ax
            mov ax,1234h
            mov [0441h],ax
            mov ax,0201h
            mov bx,7fffh
            mov cx,2
            mov dx,0
            int 13h
            jnc failed
            mov ax,0100h
            int 13h
            jnc failed
            cmp ax,0900h
            jne failed

            stc
            mov ax,00ffh
            mov dx,0100h
            int 13h
            jc failed
            cmp ax,0
            jne failed
            mov ax,dx
            cmp ax,0100h
            jne failed
            mov ax,[0441h]
            cmp ax,1234h
            jne failed
            mov dx,0
            mov ax,0100h
            int 13h
            jc failed
            cmp ax,0
            jne failed

            mov ax,0
            mov ds,ax
            mov ax,0201h
            mov bx,8000h
            int 13h
            jc failed
            mov al,[8000h]
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        checkResetController(board, result, floppyImage);
        assert.equal(result.postByte, 0x5a);
        assert.equal(result.cpu.softwareInterruptCount, 5);
        assert.equal(result.cpu.interruptCount, 5);
        assert.equal(result.isa8237.transferred, 1024);
    });

    test(`${backend}: reset cancels an unread raw controller result`, () => {
        const {board, result, floppyImage} = boot(backend, `
            mov dx,03f5h
            mov al,4
            out dx,al
            mov al,0
            out dx,al

            mov ax,0
            mov dx,0
            int 13h
            jc failed
            int 13h
            jc failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        checkResetController(board, result, floppyImage);
        assert.equal(result.postByte, 0x5a);
        assert.equal(result.cpu.interruptCount, 5);
        assert.equal(result.isa8237.transferred, 512);
    });

    test(`${backend}: reset recalibrates from cylinder 255 all the way to track zero`, () => {
        const {board, result, floppyImage} = boot(backend, `
            mov ax,0201h
            mov bx,8000h
            mov cx,0ff01h
            mov dx,0
            int 13h
            jc failed

            mov ax,0
            int 13h
            jc failed
            mov ax,[0542h]
            cmp ax,0020h
            jne failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, {cylinders: 256});
        checkResetController(board, result, floppyImage);
        assert.equal(result.postByte, 0x5a);
        assert.equal(result.cpu.interruptCount, 8);
        assert.equal(result.isa8237.transferred, 1024);
    });

    test(`${backend}: reset rejects an unsupported drive before touching the controller`, () => {
        const {board, result, floppyImage} = boot(backend, `
            mov dx,1
            mov ax,0
            int 13h
            jnc failed
            cmp ax,0100h
            jne failed
            mov dx,0
            mov ax,0100h
            int 13h
            jnc failed
            cmp ax,0100h
            jne failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        checkResetController(board, result, floppyImage);
        assert.equal(result.postByte, 0x5a);
        assert.equal(result.cpu.interruptCount, 1);
        assert.equal(result.isa8237.transferred, 512);
    });

    test(`${backend}: reset leaves writable media available to a subsequent disk write`, () => {
        const {board, result, floppyImage} = boot(backend, `
            mov ax,0
            mov dx,0
            int 13h
            jc failed

            mov ax,0b17eh
            mov [8000h],ax
            mov ax,0301h
            mov bx,8000h
            mov cx,2
            int 13h
            jc failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, {floppyWritable: true});
        const expected = floppyImage.slice();
        expected.set([0x7e, 0xb1], 512);
        checkResetController(board, result, expected, false);
        assert.equal(result.postByte, 0x5a);
        assert.equal(result.cpu.interruptCount, 5);
        assert.equal(result.isa8237.transferred, 1024);
    });
}
