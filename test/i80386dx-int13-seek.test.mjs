import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {chsToLba} from '../src/upd765.js';
import {
    createI80386DXFloppyBootROM, createI80386DXFloppyStage2Image, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, media) {
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage: 'pga132', floppy: true, atDMA: true, pic: true, interrupts: true, com1: true,
        rom: createI80386DXFloppyBootROM({int13: true}), ...media
    });
    board.stepPhase({reset: true});
    return board;
}

function read(board, address, length) {
    const banks = [0, 1, 2, 3].map(lane => board.inspectMemory(`ram${lane}`).bytes);
    return Uint8Array.from({length}, (_, index) => {
        const offset = address + index;
        return banks[offset & 3][offset >>> 2];
    });
}

function installBootProgram(media, program) {
    media.floppyImage.set(assembleRaw(program, 0x7c00));
    return media;
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: the boot sector seeks cylinder 1 and reads head 1 through ES:BX`, () => {
        const media = createI80386DXFloppyStage2Image({seekRead: true});
        const start = chsToLba(media.floppyGeometry, 1, 1, 2) * 512;
        const board = boot(backend, media);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.sp, 0x8000);
        assert.equal(result.cpu.softwareInterruptCount, 1);
        assert.equal(result.cpu.interruptCount, 3);
        assert.equal(result.isa8237.transferred, 1536);
        assert.equal(result.isa8237.terminalCounts, 2);
        assert.equal(result.postByte, 0xd2);
        assert.deepEqual([...read(board, 0x542, 2)], [0x24, 0x01]);
        assert.deepEqual(read(board, 0x8000, 1024), media.floppyImage.subarray(start, start + 1024));
        assert.equal(Buffer.from(board.drainSerial()).toString('ascii'), 'Stage 2\r\n');
    });
}

test('compiled: a failed SEEK returns AH=40h before DMA even if PCN echoes the target', () => {
    const media = installBootProgram(createI80386DXFloppyStage2Image({seekRead: true}), `
        mov ax,0201h
        mov bx,8000h
        mov cx,0201h
        mov dx,0100h
        int 13h
        mov al,ah
        out 80h,al
        hlt
    `);
    const board = boot('compiled', media);
    const result = board.runPhases(16000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eflags & 1, 1);
    assert.equal(result.cpu.interruptCount, 2);
    assert.equal(result.isa8237.transferred, 512);
    assert.equal(result.postByte, 0x40);
    assert.deepEqual([...read(board, 0x542, 2)], [0x64, 0x02]);
    assert.deepEqual(read(board, 0x8000, 512), new Uint8Array(512));
});

test('compiled: a segment alias cannot bypass the physical DMA page limit', () => {
    const media = installBootProgram(createI80386DXFloppyStage2Image({seekRead: true}), `
        mov ax,0800h
        mov es,ax
        mov ax,0202h
        mov bx,7c01h
        mov cx,0102h
        mov dx,0100h
        int 13h
        mov al,ah
        out 80h,al
        hlt
    `);
    const board = boot('compiled', media);
    const result = board.runPhases(18000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eflags & 1, 1);
    assert.equal(result.cpu.interruptCount, 1);
    assert.equal(result.isa8237.transferred, 512);
    assert.equal(result.postByte, 9);
    assert.deepEqual(read(board, 0xfc00, 1024), new Uint8Array(1024));
    assert.deepEqual(read(board, 0x542, 2), new Uint8Array(2));
});

test('compiled: consecutive BIOS calls seek back to cylinder 0 and keep both buffers', () => {
    const media = installBootProgram(createI80386DXFloppyStage2Image({seekRead: true}), `
        mov ax,0201h
        mov bx,8000h
        mov cx,0102h
        mov dx,0100h
        int 13h
        jc report
        mov ax,0201h
        mov bx,8400h
        mov cx,0001h
        mov dx,0000h
        int 13h
    report:
        mov al,ah
        out 80h,al
        hlt
    `);
    const board = boot('compiled', media);
    const result = board.runPhases(24000);
    const start = chsToLba(media.floppyGeometry, 1, 1, 2) * 512;
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.softwareInterruptCount, 2);
    assert.equal(result.cpu.interruptCount, 5);
    assert.equal(result.cpu.sp, 0x8000);
    assert.equal(result.isa8237.transferred, 1536);
    assert.equal(result.isa8237.terminalCounts, 3);
    assert.equal(result.postByte, 0);
    assert.deepEqual([...read(board, 0x542, 2)], [0x20, 0x00]);
    assert.deepEqual(read(board, 0x8000, 512), media.floppyImage.subarray(start, start + 512));
    assert.deepEqual(read(board, 0x8400, 512), media.floppyImage.subarray(0, 512));
});
