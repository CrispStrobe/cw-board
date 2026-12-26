import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    createI80386DXFloppyDemoImage, createI80386DXFloppyROM, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, {count, pic, cascade = true, ...options} = {}) {
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage: 'pga132', floppy: true, atDMA: cascade, pic,
        rom: createI80386DXFloppyROM({count, cascade, pic}), ...createI80386DXFloppyDemoImage(), ...options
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

test('compiled settled outputs match reference phases during floppy DMA and timer ticks', () => {
    const reference = boot('reference', {count: 4, pic: true, pit: true});
    const compiled = boot('compiled', {count: 4, pic: true, pit: true});
    for (let phase = 0; phase < 1600; phase++) {
        const inputs = {holdReady: phase % 17 < 3};
        assert.deepEqual(compiled.stepPhase(inputs), reference.stepPhase(inputs));
        const state = compiled.snapshot();
        assert.deepEqual(state, reference.snapshot());
        if (state.cpu.status === 'halted') {
            assert.equal(state.isa8237.transferred, 4);
            assert.ok(state.pit.ticks > 0);
            assert.deepEqual(read(compiled, 0x600, 4), read(reference, 0x600, 4));
            return;
        }
    }
    assert.fail('floppy ROM did not finish the short DMA transfer');
});

test('compiled: a decrementing channel stores a diskette sector backwards', () => {
    const rom = createI80386DXFloppyROM();
    const setup = [0xb0, 0x00, 0xe6, 0x04, 0xb0, 0x06, 0xe6, 0x04, 0xb0, 0xff, 0xe6, 0x05, 0xb0, 0x01, 0xe6, 0x05, 0xb0, 0x46];
    const at = rom.findIndex((_, start) => setup.every((byte, index) => rom[start + index] === byte));
    rom[at + 1] = 0xff; // The last byte of the buffer at 0600h
    rom[at + 5] = 0x07;
    rom[at + 17] = 0x66;
    const board = boot('compiled', {rom});
    const snapshot = board.runPhases(10000);
    assert.equal(snapshot.cpu.status, 'halted');
    assert.equal(snapshot.isa8237.transferred, 512);
    assert.equal(snapshot.isa8237.channel2.curAddr, 0x5ff);
    assert.deepEqual(read(board, 0x600, 512), createI80386DXFloppyDemoImage().floppyImage.reverse());
});

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: ROM reads all 512 diskette bytes through the cascade and polls wired IRQ6`, () => {
        const board = boot(backend, {pic: true});
        assert.equal(board.stageDMA8237(Uint8Array.of(0xff)), false);
        assert.equal(board.setDMA8237Request(2, false), false);
        const snapshot = board.runPhases(10000);
        assert.equal(snapshot.cpu.status, 'halted');
        assert.equal(snapshot.cpu.eax, 0xc9a47f5a);
        assert.equal(snapshot.postByte, 0x5a);
        assert.equal(snapshot.isa8237.transferred, 512);
        assert.equal(snapshot.isa8237.terminalCounts, 1);
        assert.equal(snapshot.floppy.phase, 'command');
        assert.equal(snapshot.floppy.irq6, 0);
        assert.equal(snapshot.pic.isr, 0);
        assert.deepEqual(read(board, 0x600, 512), createI80386DXFloppyDemoImage().floppyImage);
        assert.deepEqual([...read(board, 0x510, 7)], [0, 0, 0, 1, 0, 1, 2]);
        assert.equal(read(board, 0x518, 1)[0], 0x86);
    });

    test(`${backend}: without media the ROM reports an FDC error and performs no DMA`, () => {
        const board = boot(backend, {floppyImage: undefined, floppyGeometry: undefined});
        const snapshot = board.runPhases(2000);
        assert.equal(snapshot.cpu.status, 'halted');
        assert.equal(snapshot.floppy.diskInserted, false);
        assert.equal(snapshot.isa8237.transferred, 0);
        assert.equal(snapshot.postByte & 0xc0, 0x40);
        assert.equal(read(board, 0x510, 1)[0], snapshot.postByte);
        assert.deepEqual(read(board, 0x600, 4), new Uint8Array(4));
    });

    test(`${backend}: grounding DREQ2 keeps the floppy request off the DMA controller`, () => {
        const board = boot(backend, {count: 4, editWires: wires => wires.map(link => link.to !== 'isa_dma' ||
            link.toTerminal !== 'dreq2' ? link : {...link, from: 'inputs', fromTerminal: 'gnd'})});
        const snapshot = board.runPhases(1300);
        assert.equal(snapshot.floppy.phase, 'exec');
        assert.equal(snapshot.floppy.requesting, true);
        assert.equal(snapshot.isa8237.transferred, 0);
        assert.equal(snapshot.hlda, 0);
        assert.deepEqual(read(board, 0x600, 4), new Uint8Array(4));
    });

    test(`${backend}: a disconnected floppy DACK2# faults before SRAM receives a byte`, () => {
        const board = boot(backend, {count: 4, editWires: wires => wires.filter(link => link.to !== 'fdc_dma' ||
            link.toTerminal !== 'dack2_n')});
        assert.throws(() => board.runPhases(1300), /FLOATING: fdc_dma\.dack2_n/);
        assert.equal(board.snapshot().isa8237.transferred, 0);
        assert.deepEqual(read(board, 0x600, 4), new Uint8Array(4));
    });

    test(`${backend}: a short transfer reaches result phase only when TC reaches the floppy`, () => {
        const board = boot(backend, {count: 4, cascade: false});
        assert.equal(board.runPhases(1300).cpu.status, 'halted');
        assert.deepEqual([...read(board, 0x600, 5)], [0x5a, 0x7f, 0xa4, 0xc9, 0]);
        const insulated = boot(backend, {count: 4, cascade: false, editWires: wires => wires.map(link =>
            link.to === 'fdc_dma' && link.toTerminal === 'tc' ? {...link, from: 'inputs', fromTerminal: 'gnd'} : link)});
        const done = insulated.runPhases(1300);
        assert.equal(done.isa8237.transferred, 4);
        assert.equal(done.isa8237.terminalCounts, 1);
        assert.equal(done.floppy.phase, 'exec');
        assert.equal(done.postWrites, 0);
    });

    test(`${backend}: the floppy byte traverses its physical source data pins`, () => {
        const board = boot(backend, {count: 4, editWires: wires => wires.map(link =>
            link.from === 'fdc_dma' && (link.fromTerminal === 'd0' || link.fromTerminal === 'd1') ?
                {...link, fromTerminal: link.fromTerminal === 'd0' ? 'd1' : 'd0'} : link)});
        const done = board.runPhases(1300);
        assert.equal(done.cpu.status, 'halted');
        assert.equal(done.postByte, 0x59);
        assert.deepEqual([...read(board, 0x600, 4)], [0x59, 0x7f, 0xa4, 0xc9]);
    });
}

test('floppy media geometry must match its image size', () => {
    assert.throws(() => boot('compiled', {floppyImage: new Uint8Array(511)}), /image size must match/);
});

// The page register and the word page register each reach the memory from 1 MiB up.
const extendedBoard = {sramBytes: 0xa0000, extendedMemory: true};
const extendedBytes = (board, address, length) => {
    const banks = [0, 1, 2, 3].map(lane => board.inspectMemory(`xram${lane}`).bytes);
    return Uint8Array.from({length}, (_, index) => banks[(address + index) & 3][((address + index) & 0x1fffff) >>> 2]);
};

function pagedROM(page, setup = []) {
    const rom = createI80386DXFloppyROM();
    const at = rom.findIndex((_, start) => [0xb0, 0x00, 0xe6, 0x81].every((byte, index) => rom[start + index] === byte));
    rom[at + 1] = page;
    rom.copyWithin(0x100 + setup.length, 0x100, 0x400);
    rom.set(setup, 0x100);
    return rom;
}

test('a diskette sector reaches extended memory, the same way for every backend and batch length', () => {
    const {floppyImage} = createI80386DXFloppyDemoImage();
    const states = [['reference', 1], ['compiled', 1], ['compiled', 33], ['compiled', 5000]].map(([backend, budget]) => {
        const board = boot(backend, {rom: pagedROM(0x2f), ...extendedBoard});
        let state = board.snapshot();
        while (state.cpu.status !== 'halted') {
            assert.ok(state.phases < 20000, 'the program did not end');
            state = board.runPhases(budget);
        }
        assert.equal(state.isa8237.transferred, 512);
        assert.deepEqual(extendedBytes(board, 0x2f0600, 512), floppyImage);
        assert.deepEqual(read(board, 0x600, 4), new Uint8Array(4));
        return state;
    });
    for (const state of states) assert.deepEqual(state, states[0]);
});

test('the A20 gate acts on DMA addresses too', () => {
    for (const budget of [1, 5000]) {
        // Close the gate in port 92h first.
        const board = boot('compiled', {rom: pagedROM(0x10, [0xb0, 0x00, 0xe6, 0x92]), ...extendedBoard});
        let state = board.snapshot();
        while (state.cpu.status !== 'halted') state = board.runPhases(budget);
        assert.deepEqual(read(board, 0x600, 512), createI80386DXFloppyDemoImage().floppyImage);
        assert.deepEqual(extendedBytes(board, 0x100600, 4), new Uint8Array(4));
    }
});

test('DMA pages without memory still fault', () => {
    for (const [page, options] of [[0x0a, extendedBoard], [0x0f, extendedBoard], [0x30, extendedBoard], [0x10, {sramBytes: 0xa0000}]]) {
        assert.throws(() => boot('compiled', {rom: pagedROM(page), ...options}).runPhases(20000), /UNSUPPORTED_DMA_PAGE/);
    }
    const large = boot('compiled', {rom: pagedROM(0x4f), sramBytes: 0xa0000, extendedMemory: 0x400000});
    assert.equal(large.runPhases(20000).isa8237.transferred, 512);
});
