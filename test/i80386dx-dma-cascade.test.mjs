import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createI80386DX8237ROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const payload = Uint8Array.of(0xef, 0xcd, 0xab, 0x89);
const memory = (board, address) => board.inspectMemory('ram' + (address & 3)).bytes[address >>> 2];

function boot(netBackend, options) {
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, atDMA: true,
        rom: createI80386DX8237ROM({cascade: true}), ...options
    });
    board.stepPhase({reset: true});
    assert.equal(board.stageDMA8237(payload), true);
    return board;
}

function until(board, predicate, options) {
    for (let phase = 0; phase < 850; phase++) {
        const receipt = board.stepPhase(options);
        if (predicate(receipt, board.snapshot())) return receipt;
    }
    assert.fail('386DX did not reach expected cascade state');
}

const shortRegisterWrite = (port, value) => [0xb0, value, 0xe6, port];

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: ROM enables channel 4 and all four channel-2 beats use DACK4# before DACK2#`, () => {
        const board = boot(backend);
        assert.equal(board.snapshot().atDMA.masked, true);
        let transfers = 0;
        for (let phase = 0; phase < 1000; phase++) {
            const receipt = board.stepPhase();
            const {atDMA, hlda, isa8237, cpu} = board.snapshot();
            if (atDMA.dack4_n === 0) assert.equal(hlda, 1);
            if (receipt?.master === 'dma') {
                assert.equal(atDMA.hold, 1);
                assert.equal(atDMA.dreq4, 1);
                assert.equal(atDMA.dack4_n, 0);
                assert.equal(isa8237.handshake.dack2_n, 0);
                transfers++;
            }
            if (cpu.status === 'halted') break;
        }
        const done = board.snapshot();
        assert.equal(transfers, 4);
        assert.equal(done.postByte, 0xef);
        assert.equal(done.cpu.eax, 0x89abcdef);
        assert.equal(done.hlda, 0);
        assert.deepEqual(done.atDMA, {masked: false, cascadeMode: true, disabled: false, dreq4: 0, hold: 0, dack4_n: 1});
    });

    test(`${backend}: masking channel 4 leaves the primary requesting without owning the SRAM bus`, () => {
        const rom = createI80386DX8237ROM({cascade: true});
        rom[0x105] = 4;
        const board = boot(backend, {rom});
        const final = board.runPhases(600);
        assert.equal(final.atDMA.masked, true);
        assert.equal(final.atDMA.dreq4, 1);
        assert.equal(final.atDMA.hold, 0);
        assert.equal(final.hlda, 0);
        assert.equal(final.isa8237.transferred, 0);
        assert.equal(memory(board, 0x503), 0);
    });

    test(`${backend}: grounding cascade DREQ4 blocks primary transfers despite a queued byte`, () => {
        const board = boot(backend, {editWires: wires => wires.map(link => link.to !== 'dma_secondary' ||
            link.toTerminal !== 'dreq4' ? link : {...link, from: 'inputs', fromTerminal: 'gnd'})});
        const final = board.runPhases(600);
        assert.equal(final.atDMA.masked, false);
        assert.equal(final.atDMA.dreq4, 0);
        assert.equal(final.isa8237.transferred, 0);
        assert.equal(memory(board, 0x503), 0);
    });

    test(`${backend}: a second DREQ4 driver is checked after the PIT clock edge`, () => {
        const board = boot(backend, {
            pit: true,
            editWires: wires => [
                ...wires.map(link => link.to === 'pit' && link.toTerminal === 'clk0' ?
                    {...link, from: 'inputs', fromTerminal: 'gnd'} : link),
                {from: 'pit_clock', fromTerminal: 'clk', to: 'dma_secondary', toTerminal: 'dreq4'}
            ]
        });
        for (let phase = 0; phase < 3; phase++) board.stepPhase();
        assert.throws(() => board.stepPhase(), /CONTENTION: dma_secondary\.dreq4/);
        assert.equal(board.snapshot().atDMA.dreq4, 0);
        assert.equal(board.snapshot().isa8237.transferred, 0);
    });

    test(`${backend}: disconnecting DACK4# faults without a channel-2 write`, () => {
        const board = boot(backend, {editWires: wires => wires.filter(link => link.from !== 'dma_secondary' ||
            link.fromTerminal !== 'dack4_n')});
        assert.throws(() => board.runPhases(600), /FLOATING: dma\.cascade_ack_n/);
        assert.equal(board.snapshot().isa8237.transferred, 0);
        assert.equal(memory(board, 0x503), 0);
    });

    test(`${backend}: an independent HLDA probe follows its own wire during a DMA grant`, () => {
        const board = boot(backend, {editWires: wires => wires.map(link => link.to !== 'hlda_probe' ?
            link : {...link, from: 'inputs', fromTerminal: 'gnd'})});
        until(board, receipt => receipt?.master === 'dma');
        const {atDMA, hlda, isa8237} = board.snapshot();
        assert.equal(atDMA.dack4_n, 0);
        assert.equal(hlda, 0);
        assert.equal(isa8237.transferred, 1);
    });

    test(`${backend}: idle handshakes still sample a peripheral rewired to the PIT clock`, () => {
        const board = boot(backend, {
            pit: true,
            editWires: wires => wires.map(link => link.to !== 'dma_peripheral' || link.toTerminal !== 'dack2_n' ?
                link : {...link, from: 'pit_clock', fromTerminal: 'clk'})
        });
        const observed = new Set();
        for (let phase = 0; phase < 16; phase++) {
            board.stepPhase();
            const {pit, isa8237} = board.snapshot();
            observed.add(isa8237.handshake.dack2_n);
            assert.equal(isa8237.handshake.dack2_n, pit.clock);
            assert.equal(isa8237.transferred, 0);
        }
        assert.deepEqual(observed, new Set([0, 1]));
    });

    test(`${backend}: RESET drops both grants and preserves an acknowledged byte`, () => {
        const board = boot(backend);
        until(board, receipt => receipt?.master === 'dma');
        assert.equal(board.snapshot().atDMA.dack4_n, 0);
        board.stepPhase({reset: true});
        const reset = board.snapshot();
        assert.equal(reset.atDMA.masked, true);
        assert.equal(reset.atDMA.cascadeMode, false);
        assert.equal(reset.atDMA.dack4_n, 1);
        assert.equal(reset.hlda, 0);
        assert.equal(reset.isa8237.transferred, 0);
        assert.equal(memory(board, 0x503), 0xef);
        assert.equal(memory(board, 0x504), 0);
    });

    test(`${backend}: primary reprogramming while cascade is masked changes the first DMA address`, () => {
        const rom = createI80386DX8237ROM();
        rom.copyWithin(0x160, 0x11e, 0x130);
        rom.set([
            ...shortRegisterWrite(0x0c, 0), ...shortRegisterWrite(0x04, 0x13), ...shortRegisterWrite(0x04, 0x05),
            ...shortRegisterWrite(0xd6, 0xc0), ...shortRegisterWrite(0xd4, 0x00), 0xea, 0x60, 0x01, 0x00, 0xf0
        ], 0x11e);
        rom[0x168] = 0x13;
        const board = boot(backend, {rom});
        const first = until(board, transfer => transfer?.master === 'dma');
        assert.equal(first.address, 0x513);
        assert.equal(memory(board, 0x503), 0);
        assert.equal(memory(board, 0x513), 0xef);
        assert.equal(board.runPhases(240).postByte, 0xef);
    });
}

test('compiled DMA resamples a held physical request after master clear', () => {
    const rom = createI80386DX8237ROM({cascade: true});
    rom.copyWithin(0x104, 0x100, 0x140);
    rom.set(shortRegisterWrite(0x0d, 0), 0x100);
    const board = boot('compiled', {rom});

    until(board, receipt => receipt?.kind === 'io-write' && receipt.address === 0x0d);
    assert.equal(board.snapshot().isa8237.channel2.dreqLevel, false);
    board.stepPhase();
    assert.equal(board.snapshot().isa8237.channel2.dreqLevel, true);
    assert.equal(board.runPhases(600).isa8237.transferred, payload.length);
    assert.equal(memory(board, 0x503), payload[0]);
});

test('compiled DMA wakes from quiet polling after a peripheral stages its first request', () => {
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', atDMA: true,
        rom: createI80386DX8237ROM({cascade: true})
    });
    board.stepPhase({reset: true});
    board.runPhases(240);
    const before = board.snapshot();
    assert.equal(before.isa8237.transferred, 0);
    assert.equal(before.atDMA.hold, 0);

    assert.equal(board.stageDMA8237(payload), true);
    assert.equal(board.runPhases(500).isa8237.transferred, payload.length);
    assert.equal(memory(board, 0x503), payload[0]);
});
