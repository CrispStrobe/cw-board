import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    createI80386DXFloppyBootImage, createI80386DXFloppyBootROM, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, options) {
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage: 'pga132', floppy: true, atDMA: true, pic: true, interrupts: true,
        rom: createI80386DXFloppyBootROM(), ...createI80386DXFloppyBootImage(), ...options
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
    test(`${backend}: disk bytes boot from SRAM after two wired IRQ6 acknowledge cycles`, () => {
        const media = createI80386DXFloppyBootImage();
        media.floppyImage[0x100] = 0xa6; // A disk-specific marker must reach the running payload.
        const board = boot(backend, media);
        const acks = [];
        let firstBootFetch = null;
        for (let phase = 0; phase < 10000; phase++) {
            const receipt = board.stepPhase();
            if (receipt?.kind === 'interrupt-acknowledge') acks.push(receipt.beat);
            if (receipt?.kind === 'code-read' && receipt.address >= 0x7c00 && receipt.address < 0x7e00) {
                firstBootFetch ??= receipt.address;
            }
            if (receipt?.kind === 'io-write' && receipt.address === 0x80) break;
        }
        const result = board.runPhases(32);
        assert.deepEqual(acks, [1, 2]);
        assert.equal(firstBootFetch, 0x7c00);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.cs, 0);
        assert.equal(result.cpu.edx & 0xff, 0);
        assert.equal(result.cpu.sp, 0x8000);
        assert.equal(result.cpu.interruptCount, 1);
        assert.equal(result.cpu.lastVector, 0x0e);
        assert.equal(result.pic.isr, 0);
        assert.equal(result.hlda, 0);
        assert.equal(result.isa8237.transferred, 512);
        assert.equal(result.isa8237.terminalCounts, 1);
        assert.equal(result.postByte, 0xa6);
        assert.deepEqual(read(board, 0x7c00, 512), media.floppyImage);
        assert.deepEqual([...read(board, 0x500, 4)], [0xa6, 0x42, 0x57, 0x33]);
    });

    test(`${backend}: a diskette error returns through IRQ6 without entering the boot buffer`, () => {
        const board = boot(backend, {floppyImage: undefined, floppyGeometry: undefined});
        const result = board.runPhases(2000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.cs, 0xf000);
        assert.equal(result.cpu.lastVector, 0x0e);
        assert.equal(result.cpu.sp, 0x8000);
        assert.equal(result.isa8237.transferred, 0);
        assert.equal(result.postByte & 0xc0, 0x40);
        assert.equal(read(board, 0x510, 1)[0], result.postByte);
        assert.deepEqual(read(board, 0x500, 4), new Uint8Array(4));
    });
}

test('compiled: a corrupt boot signature refuses to execute the loaded SRAM payload', () => {
    const media = createI80386DXFloppyBootImage();
    media.floppyImage[0x1ff] = 0;
    const board = boot('compiled', media);
    const result = board.runPhases(10000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.cs, 0xf000);
    assert.equal(result.isa8237.transferred, 512);
    assert.equal(result.isa8237.terminalCounts, 1);
    assert.equal(result.postByte, 0xe1);
    assert.deepEqual(read(board, 0x500, 4), new Uint8Array(4));
    assert.deepEqual([...read(board, 0x7dfe, 2)], [0x55, 0]);
});

test('compiled: an early floppy TC signal cannot satisfy the DMA completeness check', () => {
    const board = boot('compiled', {editWires: wires => wires.map(link => link.to !== 'fdc_dma' || link.toTerminal !== 'tc' ?
        link : {...link, from: 'inputs', fromTerminal: 'vcc'})});
    const result = board.runPhases(2400);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.cs, 0xf000);
    assert.equal(result.cpu.lastVector, 0x0e);
    assert.equal(result.isa8237.transferred, 1);
    assert.equal(result.isa8237.terminalCounts, 0);
    assert.equal(result.postByte, 0xe2);
    assert.deepEqual(read(board, 0x500, 4), new Uint8Array(4));
});

test('compiled: grounding IRQ6 leaves a loaded sector waiting in the ROM', () => {
    const board = boot('compiled', {editWires: wires => wires.map(link => link.to !== 'pic' || link.toTerminal !== 'ir6' ?
        link : {...link, from: 'inputs', fromTerminal: 'gnd'})});
    const result = board.runPhases(7000);
    assert.equal(result.isa8237.transferred, 512);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.cs, 0xf000);
    assert.equal(result.cpu.interruptCount, 0);
    assert.equal(result.floppy.irq6, 1);
    assert.equal(result.postWrites, 0);
    assert.deepEqual(read(board, 0x500, 4), new Uint8Array(4));
});
