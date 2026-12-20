// LAB-24: mechanical calculator with driven digit wheels. Read 0099 + 1 from
// the physical wheel positions, reset, then disconnect a carry linkage and
// observe the wrong higher digit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MechanicalCalculator, WHEEL_TEETH } from '../src/mechanical-calculator.js';

test('LAB-24: driven wheels read 0099 + 1 as 0100 and reset returns 0000', () => {
    const calc = new MechanicalCalculator({ digits: 4 });
    assert.equal(WHEEL_TEETH, 10);
    assert.deepEqual(calc.setDigits('0099').read(), {
        digits: '0099', value: 99, wheels: [0, 0, 9, 9], overflow: 0,
    });
    assert.equal(calc.isCarryConnected(1), true);
    assert.equal(calc.isCarryConnected(2), true);
    assert.equal(calc.isCarryConnected(3), true);

    const result = calc.drive(3, 1); // one tooth on the units wheel
    assert.equal(result.digits, '0100');
    assert.equal(result.value, 100);
    assert.deepEqual(result.wheels, [0, 1, 0, 0]);
    assert.equal(result.overflow, 0);
    // Every wheel motion is traced: units 9->0, tens 9->0, hundreds 9->0,
    // thousands 0->1 via three consecutive connected carries.
    assert.deepEqual(
        result.trace.filter((e) => !e.overflow).map((e) => [e.wheel, e.from, e.to, e.wrapped]),
        [[3, 9, 0, true], [2, 9, 0, true], [1, 0, 1, false]],
    );
    assert.deepEqual(result.trace.filter((e) => e.carriedFrom !== undefined).map((e) => [e.carriedFrom, e.wheel]),
        [[3, 2], [2, 1]]);
    assert.equal(result.trace[0].carryTo, 2);

    const cleared = calc.reset().read();
    assert.deepEqual(cleared, { digits: '0000', value: 0, wheels: [0, 0, 0, 0], overflow: 0 });
    assert.equal(calc.lastTrace.length, 0);
});

test('LAB-24: ordinary tooth steps wrap only their own wheel and no-carry adds are exact', () => {
    const calc = new MechanicalCalculator({ digits: 4 }).setDigits('0005');
    const stepped = calc.drive(3, 3);
    assert.equal(stepped.digits, '0008');
    assert.equal(stepped.trace.length, 3);
    assert.equal(stepped.trace.every((e) => e.wheel === 3 && !e.wrapped), true);
    assert.equal(calc.drive(3, 1).digits, '0009');
    const carry = calc.drive(3, 1);
    assert.equal(carry.digits, '0010');
    assert.equal(carry.value, 10);
    assert.deepEqual(carry.wheels, [0, 0, 1, 0]);

    // Driving a middle wheel leaves its neighbours alone until it wraps.
    const middle = new MechanicalCalculator({ digits: 4 }).setDigits('0190').drive(2, 1);
    assert.equal(middle.digits, '0200');
    assert.deepEqual(middle.wheels, [0, 2, 0, 0]);
});

test('LAB-24: disconnecting a carry linkage leaves the wrong higher digit', () => {
    const calc = new MechanicalCalculator({ digits: 4 }).setDigits('0099');
    // Cut the carry path from the tens wheel (index 2) to the hundreds wheel (1).
    assert.equal(calc.disconnectCarry(2), calc);
    assert.equal(calc.isCarryConnected(2), false);
    assert.equal(calc.isCarryConnected(3), true, 'the units -> tens linkage is still intact');

    const broken = calc.drive(3, 1);
    assert.equal(broken.digits, '0000', 'ones carries to tens, but the tens pawl cannot reach hundreds, so the hundreds 1 is lost');
    assert.equal(broken.value, 0);
    assert.deepEqual(broken.wheels, [0, 0, 0, 0]);
    const blocked = broken.trace.find((e) => e.blocked);
    assert.deepEqual({ fromWheel: blocked.fromWheel, toWheel: blocked.toWheel, link: blocked.link, blocked: blocked.blocked },
        { fromWheel: 2, toWheel: 1, link: 1, blocked: true });
    assert.equal(broken.trace[0].carryTo, 2);
    assert.equal(broken.trace[0].blockedBy, 1, 'the blocked linkage is recorded on the originating carry');

    // Reconnecting and adding the same pulse reaches the correct higher digit.
    calc.reset().setDigits('0099').connectCarry(2);
    assert.equal(calc.drive(3, 1).digits, '0100');

    // Disconnecting units -> tens suppresses the first carry entirely, leaving 0090.
    const lowCut = new MechanicalCalculator({ digits: 4 }).setDigits('0099').disconnectCarry(3);
    assert.equal(lowCut.drive(3, 1).digits, '0090');
    assert.equal(lowCut.lastTrace[0].carryTo, null);
    assert.equal(lowCut.lastTrace[0].blockedBy, 2);
});

test('LAB-24: reset clears an overflow and validation refuses bad wheels or digits', () => {
    const calc = new MechanicalCalculator({ digits: 2 }).setDigits('99');
    const overflow = calc.drive(1, 1);
    assert.equal(overflow.digits, '00');
    assert.equal(overflow.overflow, 1);
    assert.equal(overflow.trace.some((e) => e.overflow === true), true);
    assert.deepEqual(calc.reset().read(), { digits: '00', value: 0, wheels: [0, 0], overflow: 0 });
    assert.throws(() => calc.setDigits('100'), /exactly 2 decimal digits/);
    assert.throws(() => calc.setDigits('x'), /exactly 2 decimal digits/);
    assert.throws(() => calc.drive(2, 1), /wheelIndex must be an integer 0\.\.1/);
    assert.throws(() => calc.drive(1, -1), /steps must be an integer/);
    assert.throws(() => calc.disconnectCarry(0), /fromWheel must be an integer 1\.\.1/);
    assert.throws(() => new MechanicalCalculator({ digits: 0 }), /digits must be an integer 1\.\.12/);
});
