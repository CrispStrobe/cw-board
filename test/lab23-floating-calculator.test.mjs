// LAB-23: floating-point calculator. Published binary16 teaching format with
// round-to-nearest ties-to-even; verify exponent alignment, rounding ties,
// cancellation and overflow against independently encoded bit patterns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    FP16_FORMAT, FloatingCalculator, decodeFp16,
} from '../src/floating-calculator.js';

test('LAB-23: published binary16 format and independent bit-pattern encodings', () => {
    assert.deepEqual({ ...FP16_FORMAT }, {
        name: 'binary16 teaching format',
        bits: 16,
        signBits: 1,
        exponentBits: 5,
        fractionBits: 10,
        bias: 15,
        minExponent: -14,
        maxExponent: 15,
        precision: 11,
        rounding: 'roundTiesToEven',
        overflow: 'Infinity',
        subnormals: true,
    });
    const known = [
        [0x3c00, 1], [0x4000, 2], [0x3800, 0.5], [0xbc00, -1],
        [0x7bff, 65504], [0x1400, 2 ** -10], [0x0001, 2 ** -24],
    ];
    for (const [bits, value] of known) {
        assert.equal(decodeFp16(bits).value, value, `0x${bits.toString(16)}`);
    }
    assert.equal(decodeFp16(0x7c00).kind, 'infinity');
    assert.equal(decodeFp16(0xfc00).value, -Infinity);
    assert.equal(decodeFp16(0x7e00).kind, 'nan');
    assert.ok(Object.is(decodeFp16(0x8000).value, -0));
    assert.throws(() => decodeFp16(0x10000), /0\.\.65535/);
});

test('LAB-23: exponent alignment adds exact values and records aligned operands', () => {
    const calc = new FloatingCalculator();
    const sum = calc.add(0x3c00, 0x1400); // 1.0 + 2^-10
    assert.equal(sum.resultBits, 0x3c01, 'independently encoded 1 + 2^-10 is 0x3c01');
    assert.equal(sum.resultValue, 1 + 2 ** -10);
    assert.equal(sum.inexact, false);
    assert.equal(sum.overflow, false);
    assert.equal(sum.exponentDelta, 10, 'ten-bit exponent alignment');
    assert.deepEqual(sum.alignedSignificands, [1048576, 1024]);
    assert.equal(sum.exactSum, 1049600);
    assert.equal(sum.resultExponent, 0);
    assert.equal(sum.roundedSignificand, 1025);
    assert.equal(sum.guard, 0);
    assert.equal(sum.tie, false);
    assert.equal(sum.sticky, 0);

    const scaled = calc.add(0x4000, 0x3c00); // 2.0 + 1.0
    assert.equal(scaled.resultBits, 0x4200, 'independently encoded 3.0 is 0x4200');
    assert.equal(scaled.resultValue, 3);
    assert.equal(scaled.exponentDelta, 1);
    assert.equal(calc.trace.length, 2);
    assert.equal(calc.trace[0], sum);
    assert.equal(calc.trace[1], scaled);
});

test('LAB-23: rounding ties go to even and cancellation/overflow follow the rule', () => {
    const calc = new FloatingCalculator();
    // 2.0 + 2^-10 is exactly halfway between 0x4000 (even) and 0x4001 (odd).
    const tieDown = calc.add(0x4000, 0x1400);
    assert.equal(tieDown.resultBits, 0x4000);
    assert.equal(tieDown.tie, true);
    assert.equal(tieDown.inexact, true);
    assert.equal(tieDown.guard, 1);
    assert.equal(tieDown.sticky, 0);
    assert.equal(tieDown.roundedSignificand, 1024, 'even significand wins tie');

    // (2.0 + one ULP) + half ULP ties between odd 0x4001 and even 0x4002.
    const tieUp = calc.add(0x4001, 0x1400);
    assert.equal(tieUp.resultBits, 0x4002);
    assert.equal(tieUp.tie, true);
    assert.equal(tieUp.inexact, true);
    assert.equal(tieUp.roundedSignificand, 1026, 'odd significand rounds up to even');

    // Exact cancellation and cross-exponent cancellation.
    const cancel = calc.subtract(0x3c01, 0x3c00);
    assert.equal(cancel.resultBits, 0x1400, '1.0009765625 - 1 = 2^-10');
    assert.equal(cancel.exactCancellation, false);
    assert.equal(cancel.resultValue, 2 ** -10);
    const exactZero = calc.add(0x3c00, 0xbc00);
    assert.equal(exactZero.resultBits, 0x0000, '1 + -1 = +0');
    assert.equal(exactZero.exactCancellation, true);
    assert.equal(exactZero.zero, true);
    const crossCancel = calc.add(0x4000, 0xbc01); // 2 - 1.0009765625
    assert.equal(crossCancel.resultBits, 0x3bfe, 'independently encoded 1 - 2^-10 is 0x3bfe');
    assert.equal(crossCancel.resultValue, 1 - 2 ** -10);

    // 65504 + 65504 exceeds the maximum finite binary16 and overflows to +Infinity.
    const overflow = calc.add(0x7bff, 0x7bff);
    assert.equal(overflow.resultBits, 0x7c00, 'overflow rounds to +Infinity');
    assert.equal(overflow.resultValue, Infinity);
    assert.equal(overflow.overflow, true);
    assert.equal(overflow.infinity, true);
    assert.equal(overflow.inexact, true);
    const negativeOverflow = calc.add(0xfbff, 0xfbff);
    assert.equal(negativeOverflow.resultBits, 0xfc00);
    assert.equal(negativeOverflow.resultValue, -Infinity);

    const addZero = calc.add(0x3c00, 0x0000);
    assert.equal(addZero.resultBits, 0x3c00);
    assert.equal(addZero.exponentDelta, 0);
    const infPlus = calc.add(0x7c00, 0x3c00);
    assert.equal(infPlus.resultBits, 0x7c00);
    const infMinus = calc.add(0x7c00, 0xfc00);
    assert.equal(infMinus.resultBits, 0x7e00);
    assert.equal(infMinus.nan, true);
    const nanAdd = calc.add(0x7e01, 0x3c00);
    assert.equal(nanAdd.resultBits, 0x7e00);
    assert.equal(nanAdd.nan, true);
});
