import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {createI80386DXBootROM, createI80386DXMemoryBoard, createI80386DXTimerInterruptROM} from '../src/experimental/i80386dx-memory-board.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const haltROM = (...program) => {
    const rom = createI80386DXBootROM();
    rom.set([...program, 0xf4], 0x100);
    return rom;
};
// Mark the RAM word which the halt address names, then stop.
const marker = haltROM(0x31, 0xc0, 0x8e, 0xd8, 0xb0, 0xa5, 0xa2, 0x02, 0x00);

function createBoard(netBackend, options) {
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, haltCycle: true, rom: marker, ...options
    });
    if (!options?.checkpoint) board.stepPhase({reset: true});
    return board;
}

function stepToHalt(board, limit = 4000) {
    const cycles = [];
    while (!['halt', 'shutdown'].includes(cycles.at(-1)?.kind)) {
        assert.ok(limit-- > 0, 'no halt or shutdown cycle');
        const transfer = board.stepPhase();
        if (transfer) cycles.push(transfer);
    }
    return cycles;
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: HLT ends in one halt cycle that leaves memory alone`, () => {
        const board = createBoard(backend);
        const plain = createBoard(backend, {haltCycle: false});
        const cycles = stepToHalt(board);
        const {kind, address, width, value} = cycles.at(-1);
        assert.deepEqual({kind, address, width, value}, {kind: 'halt', address: 2, width: 1, value: undefined});
        const before = plain.runPhases(4000);
        const {phases, cpu, haltCycles} = board.snapshot();
        assert.equal(phases, before.phases + 4);
        assert.deepEqual(cpu, before.cpu);
        assert.equal(haltCycles, 1);
        assert.equal(board.inspectMemory("ram2").bytes[0], 0xa5);
        assert.equal(board.runPhases(100).phases, phases);
        for (let i = 0; i < 20; i++) assert.equal(board.stepPhase(), null);
        assert.equal(board.snapshot().haltCycles, 1);
    });

    test(`${backend}: a triple fault ends in a shutdown cycle`, () => {
        const rom = haltROM(0x2e, 0x0f, 0x01, 0x1e, 0x40, 0x01, 0xcc); // LIDT CS:[140h]; INT3
        rom.fill(0, 0x140, 0x146);
        const board = createBoard(backend, {rom});
        const {kind, address} = stepToHalt(board).at(-1);
        assert.deepEqual({kind, address}, {kind: 'shutdown', address: 0});
        assert.equal(board.snapshot().cpu.status, 'shutdown');
        board.stepPhase({reset: true});
        assert.equal(board.snapshot().cpu.status, 'reset');
    });

    test(`${backend}: the controller needs D/C#, W/R# and the address pins`, () => {
        const tie = (pin, level) => wires => wires.map(link => link.to !== 'control' || link.toTerminal !== pin ? link :
            {...link, from: 'inputs', fromTerminal: level});
        // Tied high, D/C# makes the cycle an ordinary write.
        assert.throws(() => stepToHalt(createBoard(backend, {editWires: tie('d_c', 'vcc')})));
        assert.throws(() => stepToHalt(createBoard(backend, {editWires: tie('be2_n', 'vcc')})), {code: 'INVALID_HALT_ADDRESS'});
        const unlit = createBoard(backend, {editWires: wires => wires.map(link => link.to !== 'halt_probe' ? link :
            {...link, from: 'inputs', fromTerminal: 'vcc'})});
        stepToHalt(unlit);
        assert.equal(unlit.snapshot().haltCycles, 0);
    });
}

test('an interrupt after the halt cycle wakes the CPU in batches as on the nets', () => {
    const options = {pit: true, pic: true, interrupts: true, rom: createI80386DXTimerInterruptROM()};
    const stepped = createBoard('reference', options);
    while (stepped.snapshot().phases < 4000) stepped.stepPhase();
    const expected = stepped.snapshot();
    assert.equal(expected.haltCycles, 2);
    assert.equal(expected.cpu.interruptCount, 1);
    for (const budget of [1, 2, 7, 61, 1024]) {
        const board = createBoard('compiled', options);
        let state = board.snapshot();
        while (state.phases < 4000 && !(state.haltCycles === 2)) state = board.runPhases(Math.min(budget, 4000 - state.phases));
        while (state.phases < 4000) {
            board.stepPhase();
            state = board.snapshot();
        }
        assert.deepEqual(state, expected, `budget ${budget}`);
    }
});

test('a pipelined board also ends in one halt cycle', () => {
    const board = createBoard('compiled', {pipelining: true});
    assert.equal(stepToHalt(board).filter(({kind}) => kind === 'halt').length, 1);
    for (let i = 0; i < 20; i++) assert.equal(board.stepPhase(), null);
    assert.equal(board.snapshot().haltCycles, 1);
});

test('a checkpoint waits for the halt cycle and keeps its count', () => {
    const board = createBoard('compiled');
    while (board.snapshot().cpu.status !== 'halted') board.stepPhase();
    assert.equal(board.canCheckpoint(), false);
    stepToHalt(board);
    const restored = createBoard('compiled', {checkpoint: board.saveCheckpoint()});
    assert.deepEqual(restored.snapshot(), board.snapshot());
    assert.throws(() => createBoard('compiled', {haltCycle: false, checkpoint: board.saveCheckpoint()}));
});

test('a drawn halt probe gives the board its halt cycle', () => {
    const {board: drawn} = createI80386DXCircuitBoard(draw386Board({haltCycle: true}).document, {rom: marker});
    drawn.stepPhase({reset: true});
    assert.equal(drawn.runPhases(4000).haltCycles, 1);
});

test('phase counts agree with the snapshot API across halt and reset', () => {
    for (const netBackend of ['reference', 'compiled']) {
        const counted = createBoard(netBackend);
        const inspected = createBoard(netBackend);
        assert.throws(() => counted.advancePhases(0), RangeError);
        for (const budget of [1, 7, 13, 200, 1]) {
            const before = counted.phases;
            const elapsed = counted.advancePhases(budget);
            const state = inspected.runPhases(budget);
            assert.equal(elapsed, state.phases - before);
            assert.ok(elapsed >= 0 && elapsed <= budget);
            assert.deepEqual(counted.snapshot(), state);
        }
        assert.equal(counted.snapshot().haltCycles, 1);
        assert.equal(counted.advancePhases(4), 0);
        counted.stepPhase({reset: true});
        assert.equal(counted.advancePhases(1), 1);
    }
});

test('phase counts keep advancing through a halt that can wake on IRQ', () => {
    const options = {pit: true, pic: true, interrupts: true, rom: createI80386DXTimerInterruptROM()};
    const counted = createBoard('compiled', options);
    const inspected = createBoard('compiled', options);
    for (const budget of [16, 61, 1024, 1024, 1024, 851]) {
        const before = counted.phases;
        const elapsed = counted.advancePhases(budget);
        assert.equal(elapsed, inspected.runPhases(budget).phases - before);
        assert.ok(elapsed >= 0 && elapsed <= budget);
    }
    assert.equal(counted.snapshot().cpu.interruptCount, 1);
    assert.equal(counted.snapshot().haltCycles, 2);
    assert.equal(counted.advancePhases(1), 0);
    assert.deepEqual(counted.snapshot(), inspected.snapshot());
});
