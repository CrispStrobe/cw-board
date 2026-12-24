import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    createI80386DXFloppyBootROM, createI80386DXFloppyStage2Image, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, options) {
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage: 'pga132', floppy: true, atDMA: true, pic: true, interrupts: true, com1: true,
        rom: createI80386DXFloppyBootROM(), ...options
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
    test(`${backend}: disk-loaded first stage reads and executes an independent second sector`, () => {
        const media = createI80386DXFloppyStage2Image();
        media.floppyImage[0x300] = 0xa2;
        const board = boot(backend, media);
        const acks = [], posts = [], entries = [];
        for (let phase = 0; phase < 18000; phase++) {
            const receipt = board.stepPhase();
            if (receipt?.kind === 'interrupt-acknowledge') acks.push(receipt.beat);
            if (receipt?.kind === 'code-read' && [0x7c00, 0x8000].includes(receipt.address)) entries.push(receipt.address);
            if (receipt?.kind === 'io-write' && receipt.address === 0x80) posts.push(board.snapshot().postByte);
            if (posts.length === 2) break;
        }
        const result = board.runPhases(32);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.eax, 0x335742a2);
        assert.equal(result.cpu.sp, 0x8000);
        assert.equal(result.cpu.interruptCount, 2);
        assert.equal(result.pic.isr, 0);
        assert.equal(result.isa8237.transferred, 1024);
        assert.equal(result.isa8237.terminalCounts, 2);
        assert.deepEqual(entries, [0x7c00, 0x8000]);
        assert.deepEqual(acks, [1, 2, 1, 2]);
        assert.deepEqual(posts, [0xb7, 0xa2]);
        assert.deepEqual(read(board, 0x7c00, 512), media.floppyImage.subarray(0, 512));
        assert.deepEqual(read(board, 0x8000, 512), media.floppyImage.subarray(512));
        assert.deepEqual([...read(board, 0x500, 4)], [0xa2, 0x42, 0x57, 0x33]);
        assert.equal(Buffer.from(board.drainSerial()).toString('ascii'), 'Stage 2\r\n');
    });
}

test('compiled: a missing second sector reports a real diskette error and leaves the destination empty', () => {
    const media = createI80386DXFloppyStage2Image();
    const board = boot('compiled', {
        floppyImage: media.floppyImage.slice(0, 512),
        floppyGeometry: {...media.floppyGeometry, sectors: 1}
    });
    const result = board.runPhases(15000);
    assert.equal(result.cpu.status, 'halted');
    assert.ok(result.cpu.eip >= 0x7c00 && result.cpu.eip < 0x7e00);
    assert.equal(result.cpu.interruptCount, 2);
    assert.equal(result.isa8237.transferred, 512);
    assert.equal(result.isa8237.terminalCounts, 1);
    assert.equal(result.postWrites, 2);
    assert.equal(result.postByte & 0xc0, 0x40);
    assert.equal(read(board, 0x520, 1)[0], result.postByte);
    assert.deepEqual(read(board, 0x8000, 512), new Uint8Array(512));
    assert.deepEqual(board.drainSerial(), []);
});

test('compiled: the first stage refuses a bad second-sector signature after a complete transfer', () => {
    const media = createI80386DXFloppyStage2Image();
    media.floppyImage[0x3fe] = 0;
    const board = boot('compiled', media);
    const result = board.runPhases(18000);
    assert.equal(result.cpu.status, 'halted');
    assert.ok(result.cpu.eip >= 0x7c00 && result.cpu.eip < 0x7e00);
    assert.equal(result.cpu.interruptCount, 2);
    assert.equal(result.isa8237.transferred, 1024);
    assert.equal(result.postByte, 0xe1);
    assert.deepEqual(read(board, 0x8000, 512), media.floppyImage.subarray(512));
    assert.deepEqual(read(board, 0x500, 4), new Uint8Array(4));
    assert.deepEqual(board.drainSerial(), []);
});
