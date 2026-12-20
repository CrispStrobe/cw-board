// LAB-21: BCD calculator built from 74HC283 adders and 74HC32/74HC08
// correction/invalid-input logic. Decimal correction carries 09 + 01 to 10,
// 99 + 01 gives 00 with carry out, and invalid BCD input is flagged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { registerAllDevices } from '../src/register-all.js';

registerAllDevices();

const net = (id, ...ts) => ({ id, terminals: ts.map(([part, terminal]) => ({ part, terminal })) });
const ADDER_PINS = ['a0', 'a1', 'a2', 'a3', 'b0', 'b1', 'b2', 'b3', 'cin',
    's0', 's1', 's2', 's3', 'cout', 'vcc', 'gnd'];
const GATE_PINS = ['1a', '1b', '1y', '2a', '2b', '2y', 'gnd',
    '3y', '3a', '3b', '4y', '4a', '4b', 'vcc'];
const INPUT_PINS = ['OA0', 'OA1', 'OA2', 'OA3', 'OB0', 'OB1', 'OB2', 'OB3',
    'TA0', 'TA1', 'TA2', 'TA3', 'TB0', 'TB1', 'TB2', 'TB3'];
const SPARE_PINS = ['SPARE0', 'SPARE1', 'SPARE2', 'SPARE3', 'SPARE4'];

function bcdRig() {
    const parts = [
        { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
        { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
        { id: 'MCU', kind: 'mcu', params: {}, terminals: [...INPUT_PINS, ...SPARE_PINS] },
    ];
    const nets = new Map();
    const join = (id, part, terminal) => {
        if (!nets.has(id)) nets.set(id, []);
        nets.get(id).push({ part, terminal });
    };
    join('vcc', 'VCC', 'vcc');
    join('gnd', 'GND', 'gnd');
    for (const pin of INPUT_PINS) join(pin, 'MCU', pin);

    function addGateChip(id, kind) {
        parts.push({ id, kind, params: {}, terminals: GATE_PINS });
        join('vcc', id, 'vcc');
        join('gnd', id, 'gnd');
    }
    function gate(chip, number, aNet, bNet, outNet) {
        const prefix = `${number}`;
        join(aNet, chip, `${prefix}a`);
        join(bNet, chip, `${prefix}b`);
        join(outNet, chip, `${prefix}y`);
    }
    function addAdder(id) {
        parts.push({ id, kind: '74hc283', params: {}, terminals: ADDER_PINS });
        join('vcc', id, 'vcc');
        join('gnd', id, 'gnd');
    }
    function adder(id, aNets, bNets, cinNet, sNets, coutNet) {
        for (let i = 0; i < 4; i++) {
            join(aNets[i], id, `a${i}`);
            join(bNets[i], id, `b${i}`);
            join(sNets[i], id, `s${i}`);
        }
        join(cinNet, id, 'cin');
        join(coutNet, id, 'cout');
    }

    // Four 74HC283 adders: binary sum then +6 correction for each digit.
    addAdder('ADD0');
    addAdder('ADD0C');
    addAdder('ADD1');
    addAdder('ADD1C');
    adder('ADD0', ['OA0', 'OA1', 'OA2', 'OA3'], ['OB0', 'OB1', 'OB2', 'OB3'],
        'gnd', ['n0_s0', 'n0_s1', 'n0_s2', 'n0_s3'], 'first_c0');
    adder('ADD0C', ['n0_s0', 'n0_s1', 'n0_s2', 'n0_s3'], ['gnd', 'corr0', 'corr0', 'gnd'],
        'gnd', ['out0_0', 'out0_1', 'out0_2', 'out0_3'], 'second_c0');
    adder('ADD1', ['TA0', 'TA1', 'TA2', 'TA3'], ['TB0', 'TB1', 'TB2', 'TB3'],
        'decCarry0', ['n1_s0', 'n1_s1', 'n1_s2', 'n1_s3'], 'first_c1');
    adder('ADD1C', ['n1_s0', 'n1_s1', 'n1_s2', 'n1_s3'], ['gnd', 'corr1', 'corr1', 'gnd'],
        'gnd', ['out1_0', 'out1_1', 'out1_2', 'out1_3'], 'second_c1');

    // OR gates: decimal correction and carry, plus invalid-input detection.
    addGateChip('OR1', '74hc32');
    gate('OR1', 1, 'n0_s2', 'n0_s1', 's0_or');
    gate('OR1', 2, 'first_c0', 'gt9_0', 'corr0');
    gate('OR1', 3, 'n1_s2', 'n1_s1', 's1_or');
    gate('OR1', 4, 'first_c1', 'gt9_1', 'corr1');

    addGateChip('OR2', '74hc32');
    gate('OR2', 1, 'first_c0', 'second_c0', 'decCarry0');
    gate('OR2', 2, 'first_c1', 'second_c1', 'decCarry1');
    gate('OR2', 3, 'OA2', 'OA1', 'a0_or');
    gate('OR2', 4, 'OB2', 'OB1', 'b0_or');

    addGateChip('OR3', '74hc32');
    gate('OR3', 1, 'TA2', 'TA1', 'a1_or');
    gate('OR3', 2, 'TB2', 'TB1', 'b1_or');
    gate('OR3', 3, 'invA0', 'invB0', 'inv0');
    gate('OR3', 4, 'invA1', 'invB1', 'inv1');

    addGateChip('OR4', '74hc32');
    gate('OR4', 1, 'inv0', 'inv1', 'invalid');
    gate('OR4', 2, 'gnd', 'gnd', 'spare0');
    gate('OR4', 3, 'gnd', 'gnd', 'spare1');
    gate('OR4', 4, 'gnd', 'gnd', 'spare2');

    // AND gates: >9 detection of binary sums and >9 invalid-input detection.
    addGateChip('AND1', '74hc08');
    gate('AND1', 1, 'n0_s3', 's0_or', 'gt9_0');
    gate('AND1', 2, 'n1_s3', 's1_or', 'gt9_1');
    gate('AND1', 3, 'OA3', 'a0_or', 'invA0');
    gate('AND1', 4, 'OB3', 'b0_or', 'invB0');

    addGateChip('AND2', '74hc08');
    gate('AND2', 1, 'TA3', 'a1_or', 'invA1');
    gate('AND2', 2, 'TB3', 'b1_or', 'invB1');
    gate('AND2', 3, 'gnd', 'gnd', 'spare3');
    gate('AND2', 4, 'gnd', 'gnd', 'spare4');

    for (let i = 0; i < SPARE_PINS.length; i++) join(`spare${i}`, 'MCU', SPARE_PINS[i]);

    const board = new BoardImpl(5.0);
    board.setNetlist(parts, [...nets.entries()].map(([id, terminals]) => ({ id, terminals })));
    let t = 0n;
    const drive = (pin, level) => board.setPin(pin, 'pushpull', !!level);
    const high = (netId) => board.nodeVoltage(netId) > 2.5;
    const readDigit = (prefix) => {
        let value = 0;
        for (let i = 0; i < 4; i++) if (high(`${prefix}${i}`)) value |= 1 << i;
        return value;
    };
    const setDigit = (prefix, value) => {
        for (let i = 0; i < 4; i++) drive(`${prefix}${i}`, (value >> i) & 1);
    };
    const calculate = (a, b) => {
        const a0 = a % 100;
        const b0 = b % 100;
        setDigit('OA', a0 % 10);
        setDigit('OB', b0 % 10);
        setDigit('TA', Math.floor(a0 / 10));
        setDigit('TB', Math.floor(b0 / 10));
        t += 10_000n;
        board.advanceTo(t);
        return {
            ones: readDigit('out0_'),
            tens: readDigit('out1_'),
            carry: high('decCarry1') ? 1 : 0,
            invalid: high('invalid'),
            corrOnes: high('corr0'),
            corrTens: high('corr1'),
        };
    };
    return { board, calculate };
}

test('LAB-21: decimal correction carries 09 + 01 to 10 and 99 + 01 to 100', () => {
    const rig = bcdRig();
    const ninePlusOne = rig.calculate(9, 1);
    assert.equal(ninePlusOne.ones, 0, '9 + 1 ones digit corrected to 0');
    assert.equal(ninePlusOne.tens, 1, 'carry propagated into tens');
    assert.equal(ninePlusOne.carry, 0, 'no hundreds carry for 09 + 01');
    assert.equal(ninePlusOne.corrOnes, true, 'ones correction (+6) asserted');
    assert.equal(ninePlusOne.corrTens, false);
    assert.equal(ninePlusOne.invalid, false);

    const ninetyNinePlusOne = rig.calculate(99, 1);
    assert.equal(ninetyNinePlusOne.ones, 0);
    assert.equal(ninetyNinePlusOne.tens, 0);
    assert.equal(ninetyNinePlusOne.carry, 1, '99 + 01 raises the hundreds carry');
    assert.equal(ninetyNinePlusOne.corrOnes, true);
    assert.equal(ninetyNinePlusOne.corrTens, true, '9 + carry corrects tens too');
    assert.equal(ninetyNinePlusOne.invalid, false);
});

test('LAB-21: valid BCD vectors agree with independent decimal arithmetic', () => {
    const rig = bcdRig();
    const vectors = [
        [0, 0, 0], [4, 5, 9], [9, 0, 9], [8, 7, 15], [45, 55, 100],
        [58, 27, 85], [99, 99, 198], [10, 90, 100], [7, 3, 10],
    ];
    for (const [a, b, expected] of vectors) {
        const actual = rig.calculate(a, b);
        assert.equal(actual.ones, expected % 10, `${a}+${b} ones`);
        assert.equal(actual.tens, Math.floor(expected / 10) % 10, `${a}+${b} tens`);
        assert.equal(actual.carry, Math.floor(expected / 100), `${a}+${b} carry`);
        assert.equal(actual.invalid, false, `${a}+${b} valid inputs not flagged`);
    }
});

test('LAB-21: invalid BCD input is identified by the detector', () => {
    const rig = bcdRig();
    // Drive an invalid digit through the same pins and read the flag/digits.
    const driveInvalid = (pinValues) => {
        for (const [pin, value] of Object.entries(pinValues)) {
            for (let i = 0; i < 4; i++) rig.board.setPin(`${pin}${i}`, 'pushpull', !!((value >> i) & 1));
        }
        rig.board.advanceTo(10_000_000n);
        return rig.board.nodeVoltage('invalid') > 2.5;
    };
    assert.equal(driveInvalid({ OA: 0, OB: 0, TA: 0, TB: 0 }), false);
    assert.equal(driveInvalid({ OA: 0x0a, OB: 0, TA: 0, TB: 0 }), true, 'ones A = 10 invalid');
    assert.equal(driveInvalid({ OA: 0, OB: 0x0f, TA: 0, TB: 0 }), true, 'ones B = 15 invalid');
    assert.equal(driveInvalid({ OA: 0, OB: 0, TA: 0x0b, TB: 0 }), true, 'tens A = 11 invalid');
    assert.equal(driveInvalid({ OA: 0, OB: 0, TA: 0, TB: 0x0c }), true, 'tens B = 12 invalid');
    assert.equal(driveInvalid({ OA: 9, OB: 9, TA: 9, TB: 9 }), false, '99 + 99 inputs still valid');
});
