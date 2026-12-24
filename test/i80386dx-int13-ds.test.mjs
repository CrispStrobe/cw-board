import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {chsToLba} from '../src/upd765.js';
import {
    createI80386DXFloppyBootROM, createI80386DXFloppyStage2Image, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, source, seekRead = false) {
    const media = createI80386DXFloppyStage2Image({trackRead: !seekRead, seekRead});
    media.floppyImage.set(assembleRaw(source, 0x7c00));
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage: 'pga132', floppy: true, atDMA: true, pic: true, interrupts: true,
        rom: createI80386DXFloppyBootROM({int13: true}), ...media
    });
    board.stepPhase({reset: true});
    return {board, media};
}

function read(board, address, length = 1) {
    const banks = [0, 1, 2, 3].map(lane => board.inspectMemory(`ram${lane}`).bytes);
    return Uint8Array.from({length}, (_, index) => {
        const offset = address + index;
        return banks[offset & 3][offset >>> 2];
    });
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: INT 13h reads two sectors without overwriting caller data addressed by DS`, () => {
        const {board, media} = boot(backend, `
            mov ax,0100h
            mov ds,ax
            mov al,0a5h
            mov [0530h],al
            mov ax,0202h
            mov bx,8000h
            mov cx,2
            mov dx,0
            stc
            int 13h
            mov al,[0530h]
            out 80h,al
            cli
            hlt
        `);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.eflags & 1, 0);
        assert.equal(result.cpu.eax & 0xffff, 0xa5);
        assert.equal(result.cpu.sp, 0x8000);
        assert.equal(result.postByte, 0xa5);
        assert.deepEqual(read(board, 0x1530), Uint8Array.of(0xa5));
        assert.deepEqual(read(board, 0x8000, 1024), media.floppyImage.subarray(512));
        assert.equal(result.isa8237.transferred, 1536);
    });

    test(`${backend}: INT 13h does not access an unmapped caller data segment`, () => {
        const {board, media} = boot(backend, `
            mov ax,1000h
            mov ds,ax
            mov ax,0201h
            mov bx,8000h
            mov cx,2
            mov dx,0
            stc
            int 13h
            cli
            hlt
        `);
        const result = board.runPhases(18000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.eflags & 1, 0);
        assert.equal(result.cpu.eax & 0xffff, 1);
        assert.equal(result.cpu.sp, 0x8000);
        assert.deepEqual(read(board, 0x8000, 512), media.floppyImage.subarray(512, 1024));
    });

    test(`${backend}: an invalid request with nonzero DS reports carry without touching caller scratch`, () => {
        const {board} = boot(backend, `
            mov ax,0100h
            mov ds,ax
            mov al,05ah
            mov [0534h],al
            mov ax,0201h
            mov bx,0fffeh
            mov cx,2
            mov dx,0
            int 13h
            cli
            hlt
        `);
        const result = board.runPhases(16000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.eflags & 1, 1);
        assert.equal(result.cpu.eax & 0xffff, 0x0900);
        assert.equal(result.cpu.sp, 0x8000);
        assert.deepEqual(read(board, 0x1534), Uint8Array.of(0x5a));
        assert.equal(result.isa8237.transferred, 512);
    });
}

test('compiled: a cylinder seek preserves DS data and reads into a separate ES:BX buffer', () => {
    const {board, media} = boot('compiled', `
        mov ax,0100h
        mov ds,ax
        mov al,0a5h
        mov [0544h],al
        mov ax,0800h
        mov es,ax
        mov ax,0202h
        mov bx,0
        mov cx,0102h
        mov dx,0100h
        stc
        int 13h
        mov al,[0544h]
        out 80h,al
        cli
        hlt
    `, true);
    const result = board.runPhases(24000);
    const start = chsToLba(media.floppyGeometry, 1, 1, 2) * 512;
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eflags & 1, 0);
    assert.equal(result.cpu.eax & 0xffff, 0xa5);
    assert.equal(result.cpu.sp, 0x8000);
    assert.equal(result.cpu.interruptCount, 3);
    assert.equal(result.postByte, 0xa5);
    assert.deepEqual(read(board, 0x1544), Uint8Array.of(0xa5));
    assert.deepEqual(read(board, 0x8000, 1024), media.floppyImage.subarray(start, start + 1024));
});
