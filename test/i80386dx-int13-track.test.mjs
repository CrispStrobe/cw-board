import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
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

function trackRequest({count, head, sector, destination}) {
    const media = createI80386DXFloppyStage2Image({trackRead: true});
    const floppyImage = new Uint8Array(3072);
    floppyImage.set(media.floppyImage);
    floppyImage.set(assembleRaw(`
        mov ax,${0x200 | count}
        mov bx,${destination}
        mov cx,${sector}
        mov dx,${head << 8}
        stc
        int 13h
        jnc report
        mov al,ah
    report:
        out 80h,al
        hlt
    `, 0x7c00));
    for (let lba = 3; lba < 6; lba++) {
        floppyImage.set(Uint8Array.from({length: 512}, (_, index) => (lba * 37 + index * 11) & 255), lba * 512);
    }
    return {floppyImage, floppyGeometry: {cylinders: 1, heads: 2, sectors: 3, bytesPerSector: 512}};
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: the boot sector loads two sectors in one BIOS read and executes the loader`, () => {
        const media = createI80386DXFloppyStage2Image({trackRead: true});
        media.floppyImage[0x500] = 0xa9; // Marker belongs to the third disk sector.
        const board = boot(backend, media);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.softwareInterruptCount, 1);
        assert.equal(result.cpu.interruptCount, 3);
        assert.equal(result.cpu.sp, 0x8000);
        assert.equal(result.isa8237.transferred, 1536);
        assert.equal(result.isa8237.terminalCounts, 2);
        assert.equal(result.postByte, 0xa9);
        assert.deepEqual(read(board, 0x8000, 1024), media.floppyImage.subarray(512));
        assert.deepEqual([...read(board, 0x500, 4)], [0xa9, 0x42, 0x57, 0x33]);
        assert.equal(Buffer.from(board.drainSerial()).toString('ascii'), 'Stage 2\r\n');
    });
}

test('compiled: a read from head 1 may end exactly at FFFFh', () => {
    const media = trackRequest({count: 2, head: 1, sector: 2, destination: 0xfc00});
    const board = boot('compiled', media);
    const result = board.runPhases(24000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eflags & 1, 0);
    assert.equal(result.postByte, 2);
    assert.equal(result.isa8237.transferred, 1536);
    assert.equal(result.isa8237.channel2.curAddr, 0);
    assert.equal(result.isa8237.terminalCounts, 2);
    assert.deepEqual(read(board, 0xfc00, 1024), media.floppyImage.subarray(2048));
    assert.deepEqual(read(board, 0, 8), new Uint8Array(8));
});

test('compiled: a two-sector buffer touching the next DMA page is refused before transfer', () => {
    const board = boot('compiled', trackRequest({count: 2, head: 1, sector: 2, destination: 0xfc01}));
    const result = board.runPhases(16000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eflags & 1, 1);
    assert.equal(result.postByte, 9);
    assert.equal(result.cpu.interruptCount, 1);
    assert.equal(result.isa8237.transferred, 512);
    assert.deepEqual(read(board, 0xfc00, 1024), new Uint8Array(1024));
});

test('compiled: reaching the end of the actual track never reads the next head', () => {
    const media = trackRequest({count: 2, head: 0, sector: 3, destination: 0x8000});
    const board = boot('compiled', media);
    const result = board.runPhases(24000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eflags & 1, 1);
    assert.equal(result.postByte, 4);
    assert.equal(result.cpu.interruptCount, 3);
    assert.equal(result.isa8237.transferred, 1024);
    assert.equal(result.isa8237.terminalCounts, 1);
    assert.deepEqual(read(board, 0x8000, 512), media.floppyImage.subarray(1024, 1536));
    assert.deepEqual(read(board, 0x8200, 512), new Uint8Array(512));
});
