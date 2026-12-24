import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {I80387, UnsupportedI80387, i80387Operand, i80387SkipsWait} from '../src/experimental/i80387.js';
import {INPUT_BYTES, OUTPUT_BYTES, i80387Cases, isTranscendental, runI80387Case} from '../scripts/lib/i80387-cases.mjs';

const vectors = gunzipSync(readFileSync(new URL('./fixtures/i80387-host-vectors.bin.gz', import.meta.url)));
const REGISTERS = 6, STATUS_HIGH = 3, C1 = 0x02;

/** The magnitudes of a register and its neighbour differ by one. */
const magnitude = (record, first) => (BigInt(record.readUInt16LE(first + 8) & 0x7fff) << 63n) |
    (record.readBigUInt64LE(first) & ((1n << 63n) - 1n));

test('the numeric unit agrees with 4,000 recorded instructions of an x87 unit', () => {
    const count = vectors.length / OUTPUT_BYTES, {cases, input} = i80387Cases(count, 387);
    assert.equal(count, 4000);
    let neighbours = 0, transcendental = 0;
    const covered = new Set();
    for (let i = 0; i < count; i++) {
        const expected = Buffer.from(vectors.subarray(OUTPUT_BYTES * i, OUTPUT_BYTES * (i + 1)));
        const given = input.subarray(INPUT_BYTES * i, INPUT_BYTES * (i + 1));
        for (let j = 0; j < 80; j++) expected[6 + j] ^= given[6 + j];
        for (let j = 0; j < 10; j++) expected[86 + j] ^= given[88 + j];
        const actual = runI80387Case(cases[i]);
        covered.add(cases[i].opcode);
        if (isTranscendental(cases[i].opcode)) {
            // Rounded correctly here, so C1 and the last bit may differ.
            transcendental++;
            expected[STATUS_HIGH] &= ~C1;
            actual[STATUS_HIGH] &= ~C1;
            for (const first of [REGISTERS, REGISTERS + 10]) {
                const difference = magnitude(expected, first) - magnitude(actual, first);
                if (difference === 1n || difference === -1n) {
                    neighbours++;
                    actual.copy(expected, first, first, first + 10);
                }
            }
        }
        assert.equal(actual.toString('hex'), expected.toString('hex'),
            `case ${i}, opcode ${cases[i].opcode.toString(16)}, input ${given.toString('hex')}`);
    }
    assert.ok(covered.size > 200, `${covered.size} opcodes`);
    assert.ok(neighbours < transcendental / 10, `${neighbours} of ${transcendental} are off by one`);
});

test('RESET announces a 387 on ERROR# until FNINIT', () => {
    const unit = new I80387();
    assert.equal(unit.error, true);
    unit.execute(0x3e3);
    assert.equal(unit.error, false);
    assert.deepEqual([unit.control, unit.status, unit.tag], [0x37f, 0, 0xffff]);
    assert.deepEqual([...unit.execute(0x13f)], [0x7f, 0x03]);
});

test('a loaded control word can raise and withdraw a pending exception', () => {
    const unit = new I80387();
    unit.initialize();
    unit.execute(0x1ee); // FLDZ
    unit.execute(0x1e8); // FLD1
    unit.execute(0x0f1); // FDIV ST, ST(1)
    assert.equal(unit.status & 0xff, 0x04);
    assert.equal(unit.error, false);
    unit.execute(0x12f, Uint8Array.of(0x7b, 0x03));
    assert.equal(unit.error, true);
    assert.equal(unit.status & 0x8080, 0x8080);
    unit.execute(0x12f, Uint8Array.of(0x7f, 0x03));
    assert.equal(unit.error, false);
    unit.execute(0x3e2); // FNCLEX
    assert.equal(unit.status & 0x80ff, 0);
});

test('saved state restores the registers, the stack and the exceptions', () => {
    const unit = new I80387();
    unit.initialize();
    for (const opcode of [0x1eb, 0x1e9, 0x1fa]) unit.execute(opcode); // FLDPI, FLDL2T, FSQRT
    const copy = new I80387();
    copy.restoreState(JSON.parse(JSON.stringify(unit.saveState())));
    assert.deepEqual(copy.saveState(), unit.saveState());
    unit.execute(0x6c1); // FADDP is DE C1
    copy.execute(0x6c1);
    assert.deepEqual(copy.saveState(), unit.saveState());
});

test('operands and waits follow the opcode', () => {
    assert.deepEqual(i80387Operand(0x33f), {load: 0, store: 10});
    assert.deepEqual(i80387Operand(0x7e0), {load: 0, store: 2});
    assert.equal(i80387Operand(0x537), 'save');
    assert.equal(i80387Operand(0x127), 'load-environment');
    assert.equal(i80387Operand(0x10f), null);
    const skipping = [0x3e2, 0x3e3, 0x7e0, 0x137, 0x13f, 0x537, 0x53f];
    for (const opcode of skipping) assert.equal(i80387SkipsWait(opcode), true, opcode.toString(16));
    for (const opcode of [0x127, 0x12f, 0x527, 0x0c1, 0x1f0]) assert.equal(i80387SkipsWait(opcode), false, opcode.toString(16));
    const unit = new I80387();
    assert.throws(() => unit.execute(0x2c1), UnsupportedI80387, 'FCMOV is not a 387 instruction');
    assert.throws(() => unit.execute(0x107, new Uint8Array(3)), TypeError);
});
