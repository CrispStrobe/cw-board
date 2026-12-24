import {test} from 'node:test';
import assert from 'node:assert/strict';
import {I80386DXBus} from '../src/experimental/i80386dx-bus.js';
import {DigitalCircuit, bitPins, bitDrives} from '../src/experimental/digital-circuit.js';
import {CompiledDigitalCircuit} from '../src/experimental/compiled-digital-circuit.js';
import {
    createI80386DXMemoryBoard, createI80386DXNMIROM, createI80386DXTimerInterruptROM
} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, options) {
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, hold: true, ...options
    });
    board.stepPhase({reset: true});
    return board;
}

function until(board, predicate, options) {
    for (let phase = 0; phase < 850; phase++) {
        const receipt = board.stepPhase(options);
        if (predicate(receipt, board.snapshot())) return receipt;
    }
    assert.fail('386DX ROM did not reach expected HOLD state');
}

const dataPins = bitPins('d', 32);
const wire = (from, pin) => ({from, fromTerminal: pin, to: 'cpu', toTerminal: pin});
function rawBus(Solver) {
    const bus = new I80386DXBus({enabled: true, hold: true});
    const driverPins = ['reset', 'hold', 'bs16_n', 'ready_n'];
    const masterPins = ['a2', 'ads_n', ...dataPins];
    const circuit = new Solver({
        enabled: true, parts: [bus.part(),
            {id: 'control', pins: driverPins, outputs: driverPins},
            {id: 'master', pins: [...masterPins, 'hlda'], outputs: masterPins}],
        wires: [...driverPins.map(pin => wire('control', pin)), ...[...masterPins, 'hlda'].map(pin => wire('master', pin))]
    });
    const read = pin => circuit.require('cpu', pin);
    const begin = (inputs = {}) => {
        circuit.drive('control', inputs);
        circuit.settle();
        const pins = bus.beginPhase(read);
        circuit.drive('cpu', pins);
        circuit.settle();
        return pins;
    };
    const end = () => bus.endPhase(read);
    const phase = inputs => { begin(inputs); return end(); };
    phase({reset: 1, hold: 0, bs16_n: 1, ready_n: 0});
    phase({reset: 0});
    phase();
    return {bus, circuit, begin, end, phase};
}

for (const [backend, Solver] of [['reference', DigitalCircuit], ['compiled', CompiledDigitalCircuit]]) {
    test(`${backend}: LOCK# remains asserted between cycles and defers HOLD until release`, () => {
        const {bus, begin, end, phase} = rawBus(Solver);
        bus.submit({kind: 'memory-write', address: 0, width: 1, value: 0x55, locked: true});
        for (let i = 0; i < 4; i++) {
            const pins = begin({hold: 1});
            assert.equal(pins.lock_n, 0);
            assert.equal(pins.hlda, 0);
            assert.throws(() => bus.releaseLock(), {code: 'BUS_UNAVAILABLE'});
            end();
        }
        const gap = begin();
        assert.equal(gap.ads_n, 1);
        assert.equal(gap.lock_n, 0);
        assert.equal(gap.hlda, 0);
        end();
        phase();
        assert.throws(() => bus.submitInterruptAcknowledge(), {code: 'BUS_UNAVAILABLE'});
        bus.releaseLock();
        const held = begin();
        assert.equal(held.hlda, 1);
        assert.equal(held.lock_n, 'Z');
        end();
    });

    test(`${backend}: RESET clears LOCK# during a stalled memory cycle`, () => {
        const {bus, begin, end, phase} = rawBus(Solver);
        bus.submit({kind: 'memory-write', address: 0, width: 1, value: 0x55, locked: true});
        for (let i = 0; i < 4; i++) assert.equal(phase({hold: 1, ready_n: 1}), null);
        assert.equal(bus.locked, true);
        const reset = begin({reset: 1});
        assert.equal(reset.lock_n, 1);
        assert.equal(reset.hlda, 0);
        end();
        assert.equal(bus.locked, false);
        assert.equal(begin({reset: 0}).hlda, 1);
        end();
    });

    test(`${backend}: a second master drives the bus only while the CPU outputs are floating`, () => {
        const {bus, circuit, begin, end, phase} = rawBus(Solver);
        const drive = begin({hold: 1});
        assert.equal(circuit.require('master', 'hlda'), 1);
        assert.ok(Object.entries(drive).every(([pin, value]) => pin === 'hlda' || value === 'Z'));
        assert.equal(bus.canSubmit, false);
        assert.throws(() => bus.submit({kind: 'memory-read', address: 0, width: 4}), /BUS_UNAVAILABLE/);
        circuit.drive('master', {a2: 1, ads_n: 0, d0: 1});
        circuit.settle();
        assert.equal(circuit.require('cpu', 'a2'), 1);
        assert.equal(circuit.require('cpu', 'ads_n'), 0);
        assert.equal(circuit.require('cpu', 'd0'), 1);
        assert.equal(end(), null);
        assert.equal(phase(), null);
        circuit.drive('master', {a2: 'Z', ads_n: 'Z', d0: 'Z'});
        const released = begin({hold: 0});
        assert.equal(released.hlda, 0);
        assert.equal(circuit.require('cpu', 'ads_n'), 1);
        end();
        phase();
        assert.equal(bus.canSubmit, true);
    });

    test(`${backend}: HOLD waits for both beats of a split BS16# read`, () => {
        const {bus, circuit, begin, end, phase} = rawBus(Solver);
        bus.submit({kind: 'memory-read', address: 0, width: 4});
        circuit.drive('master', bitDrives(dataPins, 0x4321));
        for (let i = 0; i < 4; i++) {
            assert.equal(begin({bs16_n: 0, hold: 1}).hlda, 0);
            assert.equal(end(), null);
        }
        circuit.drive('master', bitDrives(dataPins, 0x8765));
        for (let i = 0; i < 3; i++) {
            assert.equal(begin().hlda, 0);
            assert.equal(end(), null);
        }
        assert.equal(phase().value, 0x87654321);
        assert.equal(begin().hlda, 1);
        end();
    });

    test(`${backend}: HOLD never shortens a READY# wait and the acknowledged fetch retires once`, () => {
        const board = boot(backend);
        board.stepPhase();
        board.stepPhase();
        board.stepPhase(); // The first T1 has started after the first idle bus state.
        for (let i = 0; i < 8; i++) {
            assert.equal(board.stepPhase({holdLevel: true, holdReady: true}), null);
            assert.equal(board.snapshot().hlda, 0);
        }
        const fetch = until(board, transfer => transfer?.kind === 'code-read', {holdLevel: true});
        assert.equal(fetch.address, 0xfffffff0);
        assert.ok(fetch.waits > 0);
        until(board, (_, state) => state.hlda === 1, {holdLevel: true});
        const held = board.snapshot().cpu;
        for (let i = 0; i < 12; i++) assert.equal(board.stepPhase({holdLevel: true}), null);
        assert.deepEqual(board.snapshot().cpu, held);
        assert.equal(board.runPhases(240).postByte, 0x5a);
    });

    test(`${backend}: RESET drops HLDA and a held request prevents the first reboot fetch`, () => {
        const board = boot(backend);
        until(board, (_, state) => state.hlda === 1, {holdLevel: true});
        board.stepPhase({reset: true, holdLevel: true});
        assert.equal(board.snapshot().hlda, 0);
        assert.equal(board.snapshot().cpu.status, 'reset');
        until(board, (_, state) => state.hlda === 1, {holdLevel: true});
        assert.equal(board.snapshot().cpu.retired, 0);
        const fetch = until(board, transfer => transfer?.kind === 'code-read');
        assert.equal(fetch.address, 0xfffffff0);
    });

    test(`${backend}: HOLD waits until LOCK# releases after the second INTA beat`, () => {
        const board = boot(backend, {pic: true, pit: true, interrupts: true, rom: createI80386DXTimerInterruptROM()});
        until(board, transfer => transfer?.kind === 'interrupt-acknowledge' && transfer.beat === 1);
        let second;
        for (let phase = 0; phase < 20 && !second; phase++) {
            second = board.stepPhase({holdLevel: true});
            assert.equal(board.snapshot().hlda, 0);
        }
        assert.equal(second?.beat, 2);
        until(board, (_, state) => state.hlda === 1, {holdLevel: true});
        assert.equal(board.snapshot().cpu.interruptCount, 0);
        assert.equal(board.runPhases(300).postByte, 0x86);
    });

    test(`${backend}: the CPU remembers NMI during bus hold and services it after release`, () => {
        const board = boot(backend, {nmi: true, rom: createI80386DXNMIROM()});
        assert.equal(board.runPhases(240).cpu.status, 'halted');
        until(board, (_, state) => state.hlda === 1, {holdLevel: true});
        assert.equal(board.stepPhase({holdLevel: true, nmiLevel: true}), null);
        assert.equal(board.snapshot().cpu.nmiPending, true);
        for (let i = 0; i < 12; i++) assert.equal(board.stepPhase({holdLevel: true}), null);
        assert.equal(board.snapshot().cpu.interruptCount, 0);
        const completed = board.runPhases(240);
        assert.equal(completed.postByte, 2);
        assert.equal(completed.cpu.interruptCount, 1);
    });

    test(`${backend}: grounding PGA HOLD defeats the switch and a cut wire faults`, () => {
        const ground = boot(backend, {editWires: wires => wires.map(link => link.from !== 'hold_switch' ? link : {
            ...link, from: 'inputs', fromTerminal: 'gnd'
        })});
        for (let i = 0; i < 200; i++) ground.stepPhase({holdLevel: true});
        assert.equal(ground.snapshot().hlda, 0);
        assert.equal(ground.snapshot().postByte, 0x5a);
        const cut = boot(backend, {editWires: wires => wires.filter(link => link.from !== 'hold_switch')});
        assert.throws(() => cut.stepPhase({holdLevel: true}), /FLOATING: cpu\.d14/);
    });
}
