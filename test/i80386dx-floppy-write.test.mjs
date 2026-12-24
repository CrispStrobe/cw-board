import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    createI80386DXFloppyWriteImage, createI80386DXFloppyWriteROM, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, media, {count, writable = true, ...options} = {}) {
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage: 'pga132', floppy: true, floppyWritable: writable,
        atDMA: true, pic: true, interrupts: true, rom: createI80386DXFloppyWriteROM({count}), ...media, ...options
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

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: ROM writes a floppy sector via DMA and reads it back via a third IRQ6`, () => {
        const media = createI80386DXFloppyWriteImage();
        const board = boot(backend, media);
        const result = board.runPhases(24000);
        const expected = media.floppyImage.slice(0, 512);
        expected.set([0xd6, 0x6b, 0x34, 0x21]);
        expected.set([0xfe, 0xdc, 0xba, 0x98], 508);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.interruptCount, 3);
        assert.equal(result.cpu.sp, 0x8000);
        assert.equal(result.postByte, 0xd6);
        assert.equal(result.isa8237.transferred, 1536);
        assert.equal(result.isa8237.terminalCounts, 3);
        assert.deepEqual(read(board, 0x800, 512), expected);
        const exported = board.exportFloppyImage();
        assert.deepEqual(exported.subarray(0, 512), media.floppyImage.subarray(0, 512));
        assert.deepEqual(exported.subarray(512), expected);
        assert.ok(media.floppyImage.subarray(512).every(byte => byte === 0xe5));
        exported[512] = 0;
        assert.equal(board.exportFloppyImage()[512], 0xd6);
    });
}

test('compiled: a write-protected diskette reports ST1.NW and leaves the image untouched', () => {
    const media = createI80386DXFloppyWriteImage();
    const board = boot('compiled', media, {writable: false});
    const result = board.runPhases(16000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.interruptCount, 2);
    assert.equal(result.postByte & 0xc0, 0x40);
    assert.equal(result.floppy.writeProtected, true);
    assert.equal(read(board, 0x521, 1)[0], 2);
    assert.equal(result.isa8237.transferred, 512);
    assert.equal(result.isa8237.terminalCounts, 1);
    assert.deepEqual(board.exportFloppyImage(), media.floppyImage);
});

test('compiled: TC after four bytes follows the floppy core short-write behavior', () => {
    const media = createI80386DXFloppyWriteImage();
    const board = boot('compiled', media, {count: 4});
    const result = board.runPhases(20000);
    const expected = new Uint8Array(512);
    expected.set([0xd6, 0x6b, 0x34, 0x21]);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.isa8237.transferred, 1028);
    assert.deepEqual(read(board, 0x800, 512), expected);
    assert.deepEqual(board.exportFloppyImage().subarray(512), expected);
});

test('compiled: reset drops an unfinished sector write without committing it to media', () => {
    const media = createI80386DXFloppyWriteImage();
    const board = boot('compiled', media);
    let beganWrite = false;
    for (let phase = 0; phase < 12000; phase++) {
        const receipt = board.stepPhase();
        if (receipt?.channel === 2 && receipt.kind === 'memory-read') {
            beganWrite = true;
            break;
        }
    }
    assert.ok(beganWrite);
    assert.equal(board.snapshot().isa8237.transferred, 513);
    assert.equal(board.snapshot().floppy.phase, 'exec');
    board.stepPhase({reset: true});
    assert.equal(board.snapshot().floppy.phase, 'command');
    assert.equal(board.snapshot().hlda, 0);
    assert.deepEqual(board.exportFloppyImage(), media.floppyImage);
});

test('compiled: swapping two floppy data wires changes what is written to the disk image', () => {
    const media = createI80386DXFloppyWriteImage();
    const board = boot('compiled', media, {count: 4, editWires: wires => wires.map(link =>
        link.from === 'fdc_dma' && (link.fromTerminal === 'd0' || link.fromTerminal === 'd1') ?
            {...link, fromTerminal: link.fromTerminal === 'd0' ? 'd1' : 'd0'} : link)});
    const result = board.runPhases(20000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(board.exportFloppyImage()[512], 0xd5);
    assert.equal(read(board, 0x800, 1)[0], 0xd6);
});
