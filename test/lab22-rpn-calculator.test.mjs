// LAB-22: reverse-Polish calculator. Evaluate `7 5 - 3 *` to 6, expose every
// stack transition, and refuse underflow (and other bad operations) without
// changing the stack.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RpnCalculator } from '../src/rpn-calculator.js';

test('LAB-22: 7 5 - 3 * evaluates to 6 with every stack transition recorded', () => {
    const calc = new RpnCalculator();
    assert.equal(calc.depth, 0);
    assert.equal(calc.peek(), null);

    assert.equal(calc.enter(7).ok, true);
    assert.equal(calc.enter(5).ok, true);
    assert.equal(calc.subtract().ok, true);
    assert.equal(calc.enter(3).ok, true);
    const final = calc.multiply();

    assert.equal(final.ok, true);
    assert.equal(final.value, 6);
    assert.equal(final.error, null);
    assert.deepEqual(calc.snapshot(), [6]);
    assert.equal(calc.peek(), 6);
    assert.equal(calc.depth, 1);

    assert.deepEqual(calc.trace.map((step) => ({
        index: step.index,
        operation: step.operation,
        arg: step.arg,
        before: step.before,
        after: step.after,
        ok: step.ok,
        error: step.error,
    })), [
        { index: 0, operation: 'enter', arg: 7, before: [], after: [7], ok: true, error: null },
        { index: 1, operation: 'enter', arg: 5, before: [7], after: [7, 5], ok: true, error: null },
        { index: 2, operation: 'subtract', arg: null, before: [7, 5], after: [2], ok: true, error: null },
        { index: 3, operation: 'enter', arg: 3, before: [2], after: [2, 3], ok: true, error: null },
        { index: 4, operation: 'multiply', arg: null, before: [2, 3], after: [6], ok: true, error: null },
    ]);
});

test('LAB-22: underflow and other refusals leave the stack unchanged and recoverable', () => {
    const empty = new RpnCalculator();
    for (const op of ['subtract', 'multiply', 'divide']) {
        const refused = empty[op]();
        assert.equal(refused.ok, false);
        assert.equal(refused.error, 'stack underflow');
        assert.deepEqual(refused.stack, []);
        assert.equal(empty.depth, 0);
        const step = empty.trace[empty.trace.length - 1];
        assert.equal(step.ok, false);
        assert.deepEqual(step.before, []);
        assert.deepEqual(step.after, []);
        assert.equal(step.operation, op);
    }

    const calc = new RpnCalculator();
    calc.enter(9);
    const underflow = calc.subtract();
    assert.equal(underflow.ok, false);
    assert.equal(underflow.error, 'stack underflow');
    assert.deepEqual(underflow.stack, [9], 'single operand stack untouched by underflow');
    assert.deepEqual(calc.snapshot(), [9]);
    assert.deepEqual(calc.trace.at(-1).before, [9]);
    assert.deepEqual(calc.trace.at(-1).after, [9]);
    // Recovery: the stack was not corrupted, so normal work continues.
    calc.enter(4);
    assert.equal(calc.add().value, 13);
    assert.deepEqual(calc.snapshot(), [13]);
    assert.equal(calc.multiply().error, 'stack underflow');
    assert.deepEqual(calc.snapshot(), [13]);

    calc.enter(8);
    calc.enter(0);
    const div0 = calc.divide();
    assert.equal(div0.ok, false);
    assert.equal(div0.error, 'division by zero');
    assert.deepEqual(div0.stack, [13, 8, 0], 'division by zero leaves operands intact');
    calc.clear();
    calc.enter(8);
    calc.enter(2);
    assert.equal(calc.divide().value, 4, '8 / 2 succeeds after the refused 0 divisor');
    assert.deepEqual(calc.snapshot(), [4]);

    const capped = new RpnCalculator({ maxDepth: 2 });
    assert.equal(capped.enter(1).ok, true);
    assert.equal(capped.enter(2).ok, true);
    const overflow = capped.enter(3);
    assert.equal(overflow.ok, false);
    assert.equal(overflow.error, 'stack overflow');
    assert.deepEqual(capped.snapshot(), [1, 2], 'overflow leaves stack unchanged');
    assert.equal(capped.enter(NaN).error, 'invalid value');
    assert.deepEqual(capped.snapshot(), [1, 2]);
    assert.throws(() => new RpnCalculator({ maxDepth: 1 }), /maxDepth/);

    const cleared = capped.clear();
    assert.equal(cleared.ok, true);
    assert.deepEqual(cleared.stack, []);
    assert.equal(capped.depth, 0);
    assert.equal(capped.peek(), null);
    assert.deepEqual(capped.trace.at(-1).before, [1, 2]);
});
