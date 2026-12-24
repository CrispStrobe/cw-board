import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DigitalCircuit, bitPins, bitDrives, readBits} from '../src/experimental/digital-circuit.js';
import {I80386DXBus, I80386DX_CONTROL_PINS} from '../src/experimental/i80386dx-bus.js';

const ADDRESS = bitPins('a', 32).slice(2);
const DATA = bitPins('d', 32);
const ENABLE = bitPins('be', 4).map(pin => `${pin}_n`);
const RELEASED = Object.fromEntries(DATA.map(pin => [pin, 'Z']));
const INACTIVE = {reset: 0, ready_n: 1, bs16_n: 1};
const ROM_WORD = 0x561234eb;
const RESET_VECTOR = 0xfffffff0;
const wire = (part, pin) => ({from: part, fromTerminal: pin, to: 'cpu', toTerminal: pin});

function fixture({disconnect, narrowRom = false, mappedAddress = RESET_VECTOR, romWord = ROM_WORD} = {}) {
    const bus = new I80386DXBus({enabled: true});
    const controlPins = Object.keys(INACTIVE).filter(pin => !narrowRom || pin !== 'bs16_n');
    const romInputs = [...ADDRESS, ...ENABLE, 'w_r', 'm_io', 'd_c'];
    const rom = {
        id: 'rom',
        pins: [...romInputs, ...DATA, ...(narrowRom ? ['bs16_n'] : [])],
        outputs: narrowRom ? [...DATA, 'bs16_n'] : DATA,
        evaluate(read) {
            const addressWord = readBits(ADDRESS, read);
            const selected = addressWord === mappedAddress / 4 && read('m_io') === 1;
            const enabled = selected && read('w_r') === 0;
            if (!narrowRom) return enabled ? bitDrives(DATA, romWord) : RELEASED;
            // Decode the lower word if either lower byte is enabled.
            const upper = read('be0_n') === 1 && read('be1_n') === 1;
            const word = upper ? romWord >>> 16 : romWord & 0xffff;
            const lines = enabled ? bitDrives(DATA, 0xffff0000 | word) : RELEASED;
            return {...lines, bs16_n: Number(!selected)};
        }
    };
    const circuit = new DigitalCircuit({
        enabled: true,
        parts: [bus.part(), {id: 'control', pins: controlPins, outputs: controlPins}, rom],
        wires: [
            ...controlPins.filter(pin => pin !== disconnect).map(pin => wire('control', pin)),
            ...[...romInputs, ...rom.outputs].filter(pin => pin !== disconnect).map(pin => wire('rom', pin))
        ]
    });
    const read = pin => circuit.require('cpu', pin);
    const set = values => {
        circuit.drive('control', values);
        circuit.settle();
    };
    const begin = (values = {}) => {
        set(values);
        const drive = bus.beginPhase(read);
        circuit.drive('cpu', drive);
        circuit.settle();
        return drive;
    };
    const end = () => bus.endPhase(read);
    const phase = values => {
        begin(values);
        return end();
    };
    set(Object.fromEntries(controlPins.map(pin => [pin, INACTIVE[pin]])));
    return {
        bus, begin, end, phase, set,
        readDataBus: () => readBits(DATA, pin => circuit.read('rom', pin)),
        reset() {
            phase({reset: 1});
            phase({reset: 0});
            phase();
        }
    };
}

for (const reuse of [false, true]) test(`packed vectors match named pins through HOLD, a locked split and INTA (reuse=${reuse})`, () => {
    const named = new I80386DXBus({enabled: true, hold: true});
    const vector = new I80386DXBus({enabled: true, hold: true});
    const target = reuse ? {} : undefined;
    const inputs = {...INACTIVE, hold: 0};
    const read = pin => inputs[pin] ?? 0;
    const phase = changes => {
        Object.assign(inputs, changes);
        const expected = named.beginPhase(read, true);
        const actual = vector.beginPhase(read, 'vector', target);
        if (reuse) assert.equal(actual, target);
        assert.equal(actual.address, expected.address);
        assert.equal(actual.data, expected.data);
        assert.deepEqual(Object.fromEntries(I80386DX_CONTROL_PINS.map((pin, index) => [
            pin, (actual.controlZ & (1 << index)) ? 'Z' : (actual.controlValue >>> index) & 1
        ])), expected.controls);
        const receipt = named.endPhase(read);
        assert.deepEqual(vector.endPhase(read), receipt);
        return {...expected, receipt};
    };

    phase({reset: 1});
    phase({reset: 0});
    phase();
    const held = phase({hold: 1});
    assert.equal(held.controls.hlda, 1);
    assert.equal(held.controls.ads_n, 'Z');
    phase();
    phase({hold: 0});
    phase();

    const write = {kind: 'memory-write', address: 0x1000, width: 4, value: 0x12345678, locked: true};
    named.submit(write);
    vector.submit(write);
    const lower = phase({ready_n: 0, bs16_n: 0});
    assert.equal(lower.controls.lock_n, 0);
    assert.deepEqual(ENABLE.map(pin => lower.controls[pin]), [0, 0, 0, 0]);
    for (let i = 0; i < 3; i++) phase();
    const upper = phase();
    assert.deepEqual(ENABLE.map(pin => upper.controls[pin]), [1, 1, 0, 0]);
    for (let i = 0; i < 3; i++) phase();
    named.releaseLock();
    vector.releaseLock();

    named.submitInterruptAcknowledge();
    vector.submitInterruptAcknowledge();
    assert.equal(phase({bs16_n: 1}).controls.lock_n, 0);
    const beats = [];
    for (let i = 0; i < 15; i++) {
        const {receipt} = phase();
        if (receipt) beats.push(receipt.beat);
    }
    assert.deepEqual(beats, [1, 2]);
});

test('the first code read recovers data from wired ROM after READY# at the end of T2', () => {
    const f = fixture();
    f.reset();
    f.bus.submit({kind: 'code-read', address: RESET_VECTOR, width: 4});
    const t1 = f.begin({ready_n: 0});
    assert.equal(readBits(ADDRESS, pin => t1[pin]), RESET_VECTOR / 4);
    assert.deepEqual([t1.ads_n, t1.w_r, t1.m_io, t1.d_c], [0, 0, 1, 0]);
    assert.deepEqual(ENABLE.map(pin => t1[pin]), [0, 0, 0, 0]);
    assert.equal(f.end(), null);
    assert.equal(f.phase(), null);
    const t2 = f.begin();
    assert.equal(t2.ads_n, 1);
    assert.equal(readBits(ADDRESS, pin => t2[pin]), RESET_VECTOR / 4);
    assert.equal(f.end(), null);
    assert.deepEqual(f.phase(), {
        kind: 'code-read', address: RESET_VECTOR, width: 4, waits: 0, value: ROM_WORD
    });
});

test('READY# repeats T2 with stable address and latches the selected byte only at completion', () => {
    const f = fixture();
    f.reset();
    f.bus.submit({kind: 'memory-read', address: RESET_VECTOR + 2, width: 1});
    f.phase();
    f.phase();
    for (let wait = 0; wait < 2; wait++) {
        const drive = f.begin();
        assert.equal(drive.ads_n, 1);
        assert.equal(drive.d_c, 1);
        assert.equal(readBits(ADDRESS, pin => drive[pin]), RESET_VECTOR / 4);
        assert.deepEqual(ENABLE.map(pin => drive[pin]), [1, 1, 0, 1]);
        assert.equal(f.end(), null);
        assert.equal(f.phase({ready_n: 1}), null);
    }
    assert.equal(f.phase(), null);
    assert.deepEqual(f.phase({ready_n: 0}), {
        kind: 'memory-read', address: RESET_VECTOR + 2, width: 1, waits: 2, value: 0x12
    });
});

test('a disconnected data line is visible even on an unselected lane at read acknowledgement', () => {
    const f = fixture({disconnect: 'd31'});
    f.reset();
    f.bus.submit({kind: 'code-read', address: RESET_VECTOR, width: 1});
    for (let phase = 0; phase < 3; phase++) assert.equal(f.phase(), null);
    assert.throws(() => f.phase({ready_n: 0}), /FLOATING: cpu\.d31/);
    assert.throws(() => f.begin(), /RESET_REQUIRED/);
    f.reset();
    assert.equal(f.phase(), null);
});

test('write data starts at T1 phase two and is held for the next phase one', () => {
    const f = fixture();
    f.reset();
    f.bus.submit({kind: 'io-write', address: 0x81, width: 2, value: 0xabcd});
    let drive = f.begin();
    assert.deepEqual([drive.ads_n, drive.w_r, drive.m_io, drive.d_c], [0, 1, 0, 1]);
    assert.deepEqual(ENABLE.map(pin => drive[pin]), [1, 0, 0, 1]);
    assert.equal(drive.d8, 'Z');
    assert.equal(f.end(), null);
    drive = f.begin();
    assert.equal(readBits(DATA, pin => drive[pin]), 0x00abcd00);
    assert.equal(f.end(), null);
    assert.equal(f.phase(), null);
    assert.equal(f.phase({ready_n: 0}).kind, 'io-write');
    drive = f.begin();
    assert.equal(drive.ads_n, 1);
    assert.equal(readBits(DATA, pin => drive[pin]), 0x00abcd00);
    assert.equal(f.end(), null);
    drive = f.begin();
    assert.equal(drive.d8, 'Z');
    assert.equal(f.end(), null);
});

test('RESET during T2 cancels the transfer without latching read data', () => {
    const f = fixture();
    f.reset();
    f.bus.submit({kind: 'memory-read', address: RESET_VECTOR, width: 4});
    for (let phase = 0; phase < 3; phase++) f.phase();
    f.begin({ready_n: 0});
    f.set({reset: 1});
    assert.equal(f.end(), null);
    f.set({reset: 0});
    assert.equal(f.phase(), null);
    assert.equal(f.phase(), null);
    assert.equal(f.phase(), null);
});

test('rejects an unreset session and an operand spanning two bus words', () => {
    assert.throws(() => new I80386DXBus(), /EXPERIMENT_DISABLED/);
    const f = fixture();
    assert.throws(() => f.begin(), /RESET_REQUIRED/);
    f.reset();
    assert.throws(() => f.bus.submit({kind: 'memory-read', address: 3, width: 2}), /aligned bus word/);
    assert.throws(() => f.bus.submit({kind: 'io-read', address: 0x10000, width: 1}), /aligned bus word/);
    assert.throws(() => f.bus.submit({kind: 'memory-write', address: 0, width: 1, value: 256}), /byte lanes/);
});

test('all ten contiguous byte selections expose the expected active-low enables and unsigned values', () => {
    const f = fixture({romWord: 0xfedcba98});
    f.reset();
    for (let lane = 0; lane < 4; lane++) {
        for (let width = 1; width + lane <= 4; width++) {
            f.bus.submit({kind: 'memory-read', address: RESET_VECTOR + lane, width});
            const drive = f.begin();
            const expected = ENABLE.map((_, i) => Number(i < lane || i >= lane + width));
            assert.deepEqual(ENABLE.map(pin => drive[pin]), expected);
            f.end();
            f.phase();
            f.phase();
            const bytes = [0x98, 0xba, 0xdc, 0xfe].slice(lane, lane + width);
            const value = bytes.reduce((sum, byte, index) => sum + byte * 256 ** index, 0);
            assert.equal(f.phase({ready_n: 0}).value, value);
        }
    }
});

test('back-to-back write and ROM fetch keep hold data for phase one and release it before the read', () => {
    const f = fixture();
    f.reset();
    f.bus.submit({kind: 'memory-write', address: 0x1000, width: 4, value: 0x12345678});
    for (let phase = 0; phase < 3; phase++) f.phase();
    assert.equal(f.phase({ready_n: 0}).kind, 'memory-write');

    f.bus.submit({kind: 'code-read', address: RESET_VECTOR, width: 4});
    const first = f.begin();
    assert.equal(first.ads_n, 0);
    assert.equal(readBits(DATA, pin => first[pin]), 0x12345678);
    assert.equal(f.end(), null);
    const second = f.begin();
    assert.equal(second.d8, 'Z');
    assert.equal(f.end(), null);
    assert.equal(f.phase(), null);
    assert.equal(f.phase().value, ROM_WORD);
});

test('a disconnected READY# cannot acknowledge a read', () => {
    const f = fixture({disconnect: 'ready_n'});
    f.reset();
    f.bus.submit({kind: 'code-read', address: RESET_VECTOR, width: 4});
    for (let phase = 0; phase < 3; phase++) assert.equal(f.phase(), null);
    assert.throws(() => f.phase({ready_n: 0}), /FLOATING: cpu\.ready_n/);
});

test('a wired 16-bit ROM returns every contiguous operand with the proper physical byte enables', () => {
    const f = fixture({narrowRom: true});
    f.reset();
    for (let lane = 0; lane < 4; lane++) {
        for (let width = 1; width + lane <= 4; width++) {
            f.bus.submit({kind: 'code-read', address: RESET_VECTOR + lane, width});
            const first = f.begin({ready_n: 1});
            assert.equal(first.ads_n, 0);
            assert.deepEqual(ENABLE.map(pin => first[pin]),
                ENABLE.map((_, i) => Number(i < lane || i >= lane + width)));
            assert.equal(f.end(), null);
            f.phase();
            f.phase();
            let completion = f.phase({ready_n: 0});
            if (lane < 2 && lane + width > 2) {
                assert.equal(completion, null);
                const upper = f.begin({ready_n: 1});
                assert.equal(upper.ads_n, 0);
                assert.equal(readBits(ADDRESS, pin => upper[pin]), RESET_VECTOR / 4);
                assert.deepEqual(ENABLE.map(pin => upper[pin]), [1, 1, 0, Number(lane + width < 4)]);
                assert.equal(f.end(), null);
                f.phase();
                f.phase();
                assert.equal(f.phase(), null);
                f.phase();
                completion = f.phase({ready_n: 0});
                assert.equal(completion.waits, 1);
            }
            const bytes = [0xeb, 0x34, 0x12, 0x56].slice(lane, lane + width);
            const value = bytes.reduce((sum, byte, index) => sum + byte * 256 ** index, 0);
            assert.equal(completion.value, value);
        }
    }
});

test('upper-only writes duplicate data before the target asserts BS16#', () => {
    const f = fixture();
    f.reset();
    for (const [lane, width, value, word] of [
        [2, 1, 0x34, 0x00340034],
        [3, 1, 0xef, 0xef00ef00],
        [2, 2, 0x1234, 0x12341234]
    ]) {
        f.bus.submit({kind: 'io-write', address: 0x80 + lane, width, value});
        assert.equal(f.phase({bs16_n: 1}), null);
        const drive = f.begin();
        assert.equal(readBits(DATA, pin => drive[pin]), word);
        assert.equal(f.end(), null);
        assert.equal(f.phase(), null);
        assert.equal(f.phase({ready_n: 0, bs16_n: 0}).kind, 'io-write');
    }
});

test('a split write holds the first beat and then drives the upper word on the low data pins', () => {
    const f = fixture({narrowRom: true, mappedAddress: 0x1000});
    f.reset();
    f.bus.submit({kind: 'memory-write', address: 0x1001, width: 3, value: 0xccbbaa});
    f.phase();
    f.begin();
    assert.equal(f.readDataBus(), 0xccbbaa00);
    f.end();
    f.phase();
    assert.equal(f.phase({ready_n: 0}), null);
    assert.throws(() => f.bus.submit({kind: 'memory-read', address: 0, width: 1}), /BUS_UNAVAILABLE/);

    const upper = f.begin({ready_n: 1});
    assert.deepEqual(ENABLE.map(pin => upper[pin]), [1, 1, 0, 0]);
    assert.equal(readBits(DATA, pin => upper[pin]), 0xccbbaa00);
    f.end();
    f.begin();
    assert.equal(f.readDataBus(), 0xccbbccbb);
    f.end();
    f.phase();
    assert.equal(f.phase(), null);
    f.phase();
    assert.deepEqual(f.phase({ready_n: 0}), {
        kind: 'memory-write', address: 0x1001, width: 3, waits: 1, value: undefined
    });
});

test('a second beat must acknowledge BS16# and RESET discards any partial read', () => {
    const f = fixture();
    f.reset();
    const split = () => {
        f.bus.submit({kind: 'memory-read', address: RESET_VECTOR, width: 4});
        f.phase();
        f.phase();
        f.phase();
        assert.equal(f.phase({ready_n: 0, bs16_n: 0}), null);
    };
    split();
    f.phase();
    f.phase();
    f.phase();
    assert.throws(() => f.phase({bs16_n: 1}), /BUS_SIZE_MISMATCH/);
    f.reset();
    split();
    f.reset();
    f.bus.submit({kind: 'code-read', address: RESET_VECTOR, width: 4});
    f.phase();
    f.phase();
    f.phase();
    assert.equal(f.phase({bs16_n: 1}).value, ROM_WORD);
});

test('a BS16# change during a wait affects only the acknowledged transfer', () => {
    const f = fixture();
    f.reset();
    f.bus.submit({kind: 'memory-read', address: RESET_VECTOR, width: 4});
    f.phase();
    f.phase();
    f.phase();
    assert.equal(f.phase({ready_n: 1, bs16_n: 0}), null);
    f.phase();
    assert.equal(f.phase({ready_n: 0, bs16_n: 1}).value, ROM_WORD);
});
