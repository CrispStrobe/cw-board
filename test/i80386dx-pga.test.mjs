import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createI80386DXMemoryBoard, createI80386DXTimerInterruptROM} from '../src/experimental/i80386dx-memory-board.js';
import {CompiledDigitalCircuit} from '../src/experimental/compiled-digital-circuit.js';
import {I80386DXPGA, I80386DX_PGA132, I80386DX_PGA_IDLE_INPUTS, i80386DXPackagePin} from '../src/experimental/i80386dx-pga.js';

test('Intel PGA-132 exposes distinct holes for the 20 VCC, 21 VSS, and eight NC pins', () => {
    const pga = Object.entries(I80386DX_PGA132);
    assert.equal(pga.length, 132);
    assert.ok(pga.every(([pin]) => /^[A-HJ-NP](?:[1-9]|1[0-4])$/.test(pin)));
    const pinsOf = signal => pga.filter(([, value]) => value === signal).map(([pin]) => pin);
    assert.equal(pinsOf('vcc').length, 20);
    assert.equal(pinsOf('vss').length, 21);
    assert.deepEqual(pinsOf(null), ['A4', 'B4', 'B6', 'B12', 'C6', 'C7', 'E13', 'F13']);
    assert.equal(new Set(pga.map(([, signal]) => signal)).size, 86);
    assert.throws(() => i80386DXPackagePin('vcc'), /no single/);
    const part = new I80386DXPGA({enabled: true}).part('u1');
    assert.equal(part.id, 'u1');
    assert.deepEqual(part.pins, Object.keys(I80386DX_PGA132));
    assert.ok(['H12', 'M5', 'C4', 'N2', 'E14', 'M14', 'C10'].every(pin => part.outputs.includes(pin)));
    for (const pin of ['C9', 'G13', 'C14', 'F12', 'A4', 'A1', 'A2']) assert.ok(!part.outputs.includes(pin));
});

test('the physical reset, readiness, width, address and data assignments agree with Intel table 1-1', () => {
    const assignments = {
        a2: 'C4', a16: 'G1', a31: 'N2', d0: 'H12', d16: 'N11', d31: 'M5',
        be0_n: 'E12', be1_n: 'C13', be2_n: 'B13', be3_n: 'A13', ads_n: 'E14',
        clk2: 'F12', reset: 'C9', ready_n: 'G13', bs16_n: 'C14', m_io: 'A12',
        w_r: 'B10', d_c: 'A11', lock_n: 'C10', hlda: 'M14'
    };
    for (const [signal, pin] of Object.entries(assignments)) assert.equal(i80386DXPackagePin(signal), pin);
});

function execute(options) {
    const board = createI80386DXMemoryBoard({enabled: true, ...options});
    const transfers = [];
    board.stepPhase({reset: true});
    for (let i = 0; i < 512; i++) {
        const transfer = board.stepPhase();
        if (transfer) transfers.push(transfer);
        const snapshot = board.snapshot();
        if (snapshot.cpu.status === 'halted') return {snapshot, transfers};
    }
    assert.fail('386DX did not halt within the phase budget');
}

test('the same ROM and SRAM transfers reach POST through the PGA pins in both net solvers', () => {
    const signalBoard = execute();
    const reference = execute({
        cpuPackage: 'pga132',
        editWires(wires) {
            assert.ok(wires.some(wire => wire.from === 'cpu' && wire.fromTerminal === 'H12' &&
                wire.to === 'rom0' && wire.toTerminal === 'd0'));
            assert.ok(wires.some(wire => wire.from === 'control' && wire.fromTerminal === 'ready_n' &&
                wire.to === 'cpu' && wire.toTerminal === 'G13'));
            assert.equal(wires.filter(wire => wire.to === 'cpu' && wire.from === 'inputs' &&
                wire.fromTerminal === 'vcc').length, 20);
            assert.equal(wires.filter(wire => wire.to === 'cpu' && wire.from === 'inputs' &&
                wire.fromTerminal === 'gnd').length, 21);
            return wires;
        }
    });
    const compiled = execute({cpuPackage: 'pga132', netBackend: 'compiled'});
    assert.deepEqual(reference, signalBoard);
    assert.deepEqual(compiled, reference);
    assert.equal(reference.transfers[0].address, 0xfffffff0);
    assert.equal(reference.snapshot.postByte, 0x5a);
    assert.equal(reference.snapshot.postWrites, 1);
});

test('a disconnected physical ROM data pin stops the first fetch on both solvers', () => {
    for (const netBackend of ['reference', 'compiled']) {
        for (const [pin, rom] of [['H12', 'rom0'], ['M5', 'rom3']]) {
            const board = createI80386DXMemoryBoard({
                enabled: true, cpuPackage: 'pga132', netBackend,
                editWires: wires => wires.filter(wire =>
                    !(wire.from === 'cpu' && wire.fromTerminal === pin && wire.to === rom))
            });
            board.stepPhase({reset: true});
            assert.throws(() => board.runPhases(32), new RegExp(`FLOATING: cpu\\.${pin.toLowerCase()}`));
            assert.equal(board.snapshot().cpu.retired, 0);
            assert.equal(board.snapshot().postWrites, 0);
        }
    }
});

test('missing supplies and CLK2, wrong power, and a requested HOLD fail at the package boundary', () => {
    for (const pin of ['C12', 'F2', 'F12']) {
        const board = createI80386DXMemoryBoard({
            enabled: true, cpuPackage: 'pga132',
            editWires: wires => wires.filter(wire => !(wire.to === 'cpu' && wire.toTerminal === pin))
        });
        assert.throws(() => board.stepPhase({reset: true}), new RegExp(`FLOATING: cpu\\.${pin.toLowerCase()}`));
    }
    for (const [pin, source, error] of [['C12', 'gnd', /PGA_POWER: C12/], ['D14', 'vcc', /UNSUPPORTED_INPUT: hold at PGA D14/]]) {
        const board = createI80386DXMemoryBoard({
            enabled: true, cpuPackage: 'pga132',
            editWires: wires => wires.map(wire =>
                wire.to === 'cpu' && wire.toTerminal === pin ? {...wire, fromTerminal: source} : wire)
        });
        assert.throws(() => board.stepPhase({reset: true}), error);
    }
});

test('physical NC pads cannot be used as circuit terminals', () => {
    assert.throws(() => createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132',
        editWires: wires => [...wires, {from: 'inputs', fromTerminal: 'vcc', to: 'cpu', toTerminal: 'a4'}]
    }), /PGA_NO_CONNECT/);
});

test('the topology describes installed wiring without exposing mutable solver state', () => {
    let authored;
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132',
        editWires(wires, parts) {
            const cpu = parts.find(part => part.id === 'cpu');
            assert.equal(cpu.terminals.length, 124);
            assert.ok(cpu.terminals.includes('H12'));
            assert.ok(!cpu.terminals.includes('A4'));
            cpu.terminals.length = 0;
            authored = wires.filter(wire => !(wire.from === 'cpu' && wire.fromTerminal === 'H12' && wire.to === 'rom0'));
            return authored;
        }
    });
    const topology = board.describeTopology();
    assert.equal(topology.parts.find(part => part.id === 'cpu').terminals.length, 124);
    assert.deepEqual(topology.wires, authored);
    authored[0].from = 'unknown';
    topology.wires[0].from = 'also unknown';
    assert.equal(board.describeTopology().wires[0].from, 'cpu');
    board.stepPhase({reset: true});
    assert.throws(() => board.runPhases(32), /FLOATING: cpu\.h12/);
});

for (const [phase, signal, level, error] of [
    ['beginPhase', 'hold', 1, /UNSUPPORTED_INPUT: hold/],
    ['endPhase', 'vcc', 0, /PGA_POWER: A1/],
    ['endPhase', 'clk2', 'Z', /FLOATING: cpu\.f12/]
]) {
    test(`compiled: PGA input checks catch a change to ${signal} at ${phase}`, () => {
        const cpu = new I80386DXPGA({enabled: true});
        const inputs = {...I80386DX_PGA_IDLE_INPUTS, vcc: 1, vss: 0, clk2: 1, reset: 1, ready_n: 1, bs16_n: 1};
        const pins = Object.keys(inputs);
        const wires = Object.entries(I80386DX_PGA132)
            .filter(([, name]) => Object.hasOwn(inputs, name))
            .map(([pin, name]) => ({from: 'inputs', fromTerminal: name, to: 'cpu', toTerminal: pin}));
        const circuit = new CompiledDigitalCircuit({
            enabled: true, parts: [cpu.part(), {id: 'inputs', pins, outputs: pins}], wires
        });
        circuit.drive('inputs', inputs);
        circuit.settle();
        const binding = circuit.bind('cpu');
        let supplyChecks = 0;
        const read = pin => {
            if (pin === 'A1') supplyChecks++;
            return binding.require(pin);
        };
        const sampled = new Set();
        cpu.bindPackageInputs({...binding, require: read}, pin => {
            const readPin = binding.pinReader(pin);
            return () => {
                sampled.add(pin);
                return readPin();
            };
        });
        cpu.beginPhase(read);
        cpu.endPhase(read);
        assert.ok(sampled.has(i80386DXPackagePin('reset')), 'phase reads use the bound physical pins');
        assert.equal(supplyChecks, 1, 'settled, unchanged package pins are checked once');
        if (phase === 'endPhase') cpu.beginPhase(read);

        circuit.drive('inputs', {[signal]: level});
        circuit.settle();
        assert.throws(() => cpu[phase](read), error);
        assert.equal(supplyChecks, 2, 'a changed package input triggers validation');
    });
}

test('both solvers sample each CPU input through its physical pin after rewiring', () => {
    const run = (netBackend, editWires, levels = () => ({})) => {
        const outcome = {receipts: [], error: null};
        try {
            const board = createI80386DXMemoryBoard({
                enabled: true, cpuPackage: 'pga132', netBackend, pic: true, pit: true, interrupts: true,
                nmi: true, hold: true, rom: createI80386DXTimerInterruptROM(), editWires
            });
            board.stepPhase({reset: true});
            for (let phase = 0; phase < 1600; phase++) {
                const receipt = board.stepPhase(levels(phase));
                if (receipt) outcome.receipts.push([phase, receipt]);
            }
            outcome.state = board.snapshot();
        } catch (error) {
            outcome.error = error.message;
        }
        return outcome;
    };
    const compare = (...args) => {
        const compiled = run('compiled', ...args);
        assert.deepEqual(compiled, run('reference', ...args));
        return compiled;
    };
    const stock = compare(wires => wires);
    assert.equal(stock.error, null);
    assert.ok(stock.state.cpu.interruptCount > 0);
    for (const signal of ['reset', 'ready_n', 'bs16_n', 'hold', 'nmi', 'intr']) {
        const pin = i80386DXPackagePin(signal);
        const open = compare(wires => wires.filter(wire => !(wire.to === 'cpu' && wire.toTerminal === pin)));
        assert.match(open.error, new RegExp(`FLOATING: cpu\\.${pin.toLowerCase()}`), signal);
    }
    // Crossing the two switches at the socket exchanges their effects.
    const [hold, nmi] = ['hold', 'nmi'].map(i80386DXPackagePin);
    const crossed = wires => wires.map(wire => wire.to !== 'cpu' || ![hold, nmi].includes(wire.toTerminal) ? wire :
        {...wire, toTerminal: wire.toTerminal === hold ? nmi : hold});
    const pulse = name => phase => ({[name]: phase >= 200 && phase < 260});
    const held = compare(wires => wires, pulse('holdLevel'));
    const interrupted = compare(wires => wires, pulse('nmiLevel'));
    assert.notDeepEqual(held.receipts, interrupted.receipts);
    assert.deepEqual(compare(crossed, pulse('nmiLevel')).receipts, held.receipts);
    assert.deepEqual(compare(crossed, pulse('holdLevel')).receipts, interrupted.receipts);
});
