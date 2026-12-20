// LAB-32: line follower built from sensors, comparators and bridge drivers
// with no MCU. Left/centre/right stimuli produce corresponding wheel speeds;
// lost-line behavior is exercised explicitly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    LineFollower, ComparatorBank, HBridgeDriver, LINE_FOLLOWER_TRUTH_TABLE,
} from '../src/line-follower.js';

const sensors = (left, center, right) => ({ left, center, right });

test('LAB-32: left, centre and right stimuli drive corresponding wheel speeds', () => {
    const follower = new LineFollower();
    const center = follower.update(sensors(0.1, 0.9, 0.1));
    assert.deepEqual(center.bits, { left: false, center: true, right: false });
    assert.equal(center.mode, 'center');
    assert.equal(center.leftSpeed, 0.6);
    assert.equal(center.rightSpeed, 0.6);
    assert.equal(center.fault, null);
    assert.equal(center.bridges.left.direction, 'forward');
    assert.equal(center.bridges.right.duty, 0.6);

    const left = follower.update(sensors(0.9, 0.1, 0.1));
    assert.equal(left.mode, 'left');
    assert.equal(left.leftSpeed, 0.3, 'left inner wheel slows');
    assert.equal(left.rightSpeed, 0.8, 'right outer wheel speeds');
    assert.ok(left.leftSpeed < center.leftSpeed && left.rightSpeed > center.rightSpeed);
    assert.equal(left.bridges.left.direction, 'forward');
    assert.equal(left.bridges.right.direction, 'forward');

    const right = follower.update(sensors(0.1, 0.1, 0.9));
    assert.equal(right.mode, 'right');
    assert.equal(right.leftSpeed, 0.8);
    assert.equal(right.rightSpeed, 0.3);
    assert.ok(right.leftSpeed > left.leftSpeed && right.rightSpeed < left.rightSpeed);
});

test('LAB-32: the combinational truth table covers all eight sensor states', () => {
    const follower = new LineFollower({ cruise: 0.55, inner: 0.25, outer: 0.85 });
    const expected = {
        '000': 'lost-line', '001': 'right', '010': 'center', '011': 'right',
        '100': 'left', '101': 'straddle', '110': 'left', '111': 'wide',
    };
    assert.deepEqual(Object.keys(LINE_FOLLOWER_TRUTH_TABLE).sort(), Object.keys(expected).sort());
    for (const [key, mode] of Object.entries(expected)) {
        const left = key[0] === '1' ? 0.9 : 0.1;
        const center = key[1] === '1' ? 0.9 : 0.1;
        const right = key[2] === '1' ? 0.9 : 0.1;
        const out = follower.update(sensors(left, center, right));
        assert.equal(out.key, key);
        assert.equal(out.mode, mode, key);
        if (mode === 'lost-line') {
            assert.deepEqual([out.leftSpeed, out.rightSpeed], [0, 0]);
            assert.equal(out.fault, 'lost-line');
        } else if (mode === 'left') {
            assert.deepEqual([out.leftSpeed, out.rightSpeed], [0.25, 0.85], key);
        } else if (mode === 'right') {
            assert.deepEqual([out.leftSpeed, out.rightSpeed], [0.85, 0.25], key);
        } else {
            assert.deepEqual([out.leftSpeed, out.rightSpeed], [0.55, 0.55], key);
        }
    }
});

test('LAB-32: lost-line disables both bridges and clears when the line returns', () => {
    const follower = new LineFollower();
    follower.update(sensors(0.1, 0.9, 0.1));
    const lost = follower.update(sensors(0, 0, 0));
    assert.deepEqual(lost.bits, { left: false, center: false, right: false });
    assert.equal(lost.mode, 'lost-line');
    assert.equal(lost.fault, 'lost-line');
    assert.equal(lost.leftSpeed, 0);
    assert.equal(lost.rightSpeed, 0);
    assert.deepEqual(lost.bridges.left, { command: 0, speed: 0, direction: 'coast', duty: 0, enable: false });
    assert.deepEqual(lost.bridges.right, { command: 0, speed: 0, direction: 'coast', duty: 0, enable: false });
    assert.equal(follower.report().fault, 'lost-line');
    assert.equal(follower.report().mode, 'lost-line');

    const allBelow = follower.update(sensors(0.2, 0.1, 0.3));
    assert.equal(allBelow.mode, 'lost-line');
    assert.equal(allBelow.fault, 'lost-line');

    const recovered = follower.update(sensors(0.1, 0.7, 0.1));
    assert.equal(recovered.mode, 'center');
    assert.equal(recovered.fault, null);
    assert.deepEqual([recovered.leftSpeed, recovered.rightSpeed], [0.6, 0.6]);
    assert.equal(follower.reset().report().mode, 'idle');
});

test('LAB-32: comparator hysteresis and H-bridge commands behave as hardware stages', () => {
    const bank = new ComparatorBank({ threshold: 0.5, hysteresis: 0.05 });
    let bits = bank.read(sensors(0.53, 0.9, 0.53)).bits;
    assert.equal(bits.center, true);
    assert.equal(bits.left, false, 'inside the low band, initial false holds');
    bits = bank.read(sensors(0.56, 0.9, 0.56)).bits;
    assert.equal(bits.left, true);
    assert.equal(bits.right, true);
    bits = bank.read(sensors(0.46, 0.9, 0.48)).bits;
    assert.equal(bits.left, true, 'inside the high band, true holds');
    assert.equal(bits.right, true);
    bits = bank.read(sensors(0.44, 0.9, 0.45)).bits;
    assert.equal(bits.left, false);
    assert.equal(bits.right, false);
    assert.equal(bits.center, true);
    // Exact threshold with zero hysteresis is deterministic.
    assert.equal(new ComparatorBank({ threshold: 0.5 }).read(sensors(0.5, 0.49, 0.51)).bits.left, true);
    assert.equal(new ComparatorBank({ threshold: 0.5 }).read(sensors(0.5, 0.49, 0.51)).bits.center, false);

    const bridge = new HBridgeDriver({ maxDuty: 0.9, deadband: 0.05 });
    assert.deepEqual(bridge.drive(0.5), { command: 0.5, speed: 0.5, direction: 'forward', duty: 0.45, enable: true });
    assert.equal(bridge.drive(-0.5).direction, 'reverse');
    assert.equal(bridge.drive(0.02).direction, 'coast');
    assert.equal(bridge.drive(0).enable, false);
    assert.equal(bridge.reset().snapshot().direction, 'coast');
    assert.throws(() => bridge.drive(1.2), /-1\.\.1/);
    assert.throws(() => new LineFollower({ inner: 0.7, cruise: 0.6, outer: 0.8 }), /inner < cruise < outer/);
    assert.throws(() => new LineFollower().update(sensors(1.1, 0, 0)), /finite number in 0\.\.1/);
    assert.throws(() => new ComparatorBank({ threshold: 1 }), /between 0 and 1/);
    assert.throws(() => new ComparatorBank({ hysteresis: 0.6 }), /hysteresis/);
    assert.throws(() => new HBridgeDriver({ maxDuty: 2 }), /maxDuty/);
});
