import {test} from 'node:test';
import assert from 'node:assert/strict';
import {I8259} from '../src/i8259.js';
import {DigitalCircuit, bitPins, bitDrives} from '../src/experimental/digital-circuit.js';
import {CompiledDigitalCircuit} from '../src/experimental/compiled-digital-circuit.js';
import {I80386DXBus, decodeI80386DXInterruptAcknowledge} from '../src/experimental/i80386dx-bus.js';

const addressPins = bitPins('a', 32).slice(2);
const lanePins = bitPins('be', 4).map(pin => `${pin}_n`);
const vectorPins = bitPins('d', 8);
const released = Object.fromEntries(vectorPins.map(pin => [pin, 'Z']));
const controls = [...addressPins, ...lanePins, 'ads_n', 'lock_n', 'w_r', 'm_io', 'd_c'];

function makeBench(Solver, disconnect) {
    const bus = new I80386DXBus({enabled: true});
    const pic = new I8259();
    pic.write(0, 0x13);
    pic.write(1, 0x28);
    pic.write(1, 1);
    pic.setIRQ(3, 1);
    const circuit = new Solver({
        enabled: true,
        parts: [bus.part(),
            {id: 'controller', pins: ['reset', 'ready_n', ...controls], outputs: ['reset', 'ready_n']},
            {id: 'pic', pins: vectorPins, outputs: vectorPins}],
        wires: ['reset', 'ready_n', ...controls, ...vectorPins].filter(pin => pin !== disconnect)
            .map(pin => ({from: pin.startsWith('d') && pin !== 'd_c' ? 'pic' : 'controller',
                fromTerminal: pin, to: 'cpu', toTerminal: pin}))
    });
    let selected = null, vector;
    const before = (ready = 0, reset = 0) => {
        circuit.drive('controller', {ready_n: ready, reset});
        circuit.settle();
        const drive = bus.beginPhase(pin => circuit.require('cpu', pin));
        circuit.drive('cpu', drive);
        circuit.settle();
        const beat = decodeI80386DXInterruptAcknowledge(pin => circuit.read('controller', pin));
        if (beat !== null) selected = beat;
        circuit.drive('pic', selected === 2 ? bitDrives(vectorPins, vector) : released);
        circuit.settle();
        return drive;
    };
    const after = () => {
        const receipt = bus.endPhase(pin => circuit.require('cpu', pin));
        if (receipt) {
            assert.equal(receipt.beat, selected);
            if (selected === 1) vector = pic.acknowledge();
            selected = null;
        }
        return receipt;
    };
    const phase = (ready, reset) => { before(ready, reset); return after(); };
    phase(1, 1);
    phase(1);
    phase(1);
    return {bus, pic, before, after, phase};
}

for (const Solver of [DigitalCircuit, CompiledDigitalCircuit]) {
    const name = Solver.name;
    test(`${name}: paired INTA uses A2, a four-state gap and only D0–D7 on the second beat`, () => {
        const bench = makeBench(Solver);
        assert.equal(bench.bus.canSubmit, true);
        bench.bus.submitInterruptAcknowledge();
        let drive = bench.before();
        assert.deepEqual([drive.ads_n, drive.lock_n, drive.a2, drive.w_r, drive.m_io, drive.d_c],
            [0, 0, 1, 0, 0, 0]);
        assert.deepEqual(lanePins.map(pin => drive[pin]), [0, 1, 1, 1]);
        assert.ok(vectorPins.every(pin => drive[pin] === 'Z'));
        bench.after();
        bench.phase();
        bench.phase();
        assert.deepEqual(bench.phase(), {
            kind: 'interrupt-acknowledge', address: 4, width: 1, waits: 0, beat: 1, value: undefined
        });
        assert.equal(bench.pic.isr, 1 << 3);
        for (let phase = 0; phase < 8; phase++) {
            assert.equal(bench.bus.canSubmit, false);
            drive = bench.before();
            assert.deepEqual([drive.ads_n, drive.lock_n, drive.a2], [1, 0, 'Z']);
            assert.equal(bench.after(), null);
        }
        drive = bench.before();
        assert.deepEqual([drive.ads_n, drive.lock_n, drive.a2], [0, 0, 0]);
        bench.after();
        bench.phase();
        bench.phase();
        assert.deepEqual(bench.phase(), {
            kind: 'interrupt-acknowledge', address: 0, width: 1, waits: 0, beat: 2, value: 0x2b
        });
        assert.equal(bench.bus.canSubmit, true);
        assert.equal(bench.before().lock_n, 1);
        bench.after();
    });

    test(`${name}: READY# can stretch each beat without acknowledging the PIC twice`, () => {
        const bench = makeBench(Solver);
        bench.bus.submitInterruptAcknowledge();
        for (let phase = 0; phase < 8; phase++) assert.equal(bench.phase(1), null);
        assert.equal(bench.pic.isr, 0);
        bench.phase();
        assert.equal(bench.phase().waits, 3);
        assert.equal(bench.pic.isr, 8);
        for (let phase = 0; phase < 8; phase++) bench.phase();
        for (let phase = 0; phase < 8; phase++) assert.equal(bench.phase(1), null);
        assert.equal(bench.pic.isr, 8);
        bench.phase();
        const vector = bench.phase();
        assert.equal(vector.waits, 3);
        assert.equal(vector.value, 0x2b);
    });

    test(`${name}: RESET during the locked gap suppresses the second cycle`, () => {
        const bench = makeBench(Solver);
        bench.bus.submitInterruptAcknowledge();
        for (let phase = 0; phase < 4; phase++) bench.phase();
        bench.phase();
        assert.throws(() => bench.bus.submitInterruptAcknowledge(), /BUS_UNAVAILABLE/);
        assert.throws(() => bench.bus.submit({kind: 'io-read', address: 0x80, width: 1}), /BUS_UNAVAILABLE/);
        assert.equal(bench.before(1, 1).lock_n, 1);
        assert.equal(bench.after(), null);
        for (let phase = 0; phase < 14; phase++) {
            assert.equal(bench.before().ads_n, 1);
            assert.equal(bench.after(), null);
        }
        assert.equal(bench.bus.canSubmit, true);
    });

    test(`${name}: disconnecting a vector line faults only at the second acknowledgement`, () => {
        const bench = makeBench(Solver, 'd5');
        bench.bus.submitInterruptAcknowledge();
        for (let phase = 0; phase < 3; phase++) bench.phase();
        assert.equal(bench.phase().beat, 1);
        for (let phase = 0; phase < 11; phase++) assert.equal(bench.phase(), null);
        assert.throws(() => bench.phase(), /FLOATING: cpu\.d5/);
        assert.throws(() => bench.before(), /RESET_REQUIRED/);
    });

    test(`${name}: disconnecting A2 is visible at the interrupt decoder`, () => {
        const bench = makeBench(Solver, 'a2');
        bench.bus.submitInterruptAcknowledge();
        assert.throws(() => bench.before(), /INVALID_INTA_ADDRESS/);
        assert.equal(bench.pic.isr, 0);
    });

    test(`${name}: a withdrawn PIC request returns the spurious IRQ7 vector`, () => {
        const bench = makeBench(Solver);
        bench.pic.setIRQ(3, 0);
        bench.bus.submitInterruptAcknowledge();
        const receipts = Array.from({length: 16}, () => bench.phase()).filter(Boolean);
        assert.equal(receipts[1].value, 0x2f);
        assert.equal(bench.pic.isr, 0);
    });
}
