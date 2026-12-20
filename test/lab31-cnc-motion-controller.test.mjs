// LAB-31: CNC motion controller. Drive a two-axis line, compare step counts
// and final position with the requested endpoint, and stop at a limit input.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CncMotionController } from '../src/cnc-motion-controller.js';

test('LAB-31: a two-axis line lands on its endpoint with exact axis step counts', () => {
    const cnc = new CncMotionController();
    cnc.moveTo({ x: 7, y: 3 });
    assert.deepEqual(cnc.state().plannedSteps, { x: 7, y: 3, total: 10 });
    const run = cnc.run();
    assert.equal(run.done, true);
    assert.equal(run.halted, false);
    assert.equal(run.steps, 10);
    assert.deepEqual(run.final.position, { x: 7, y: 3 });
    assert.deepEqual(run.final.stepCounts, { x: 7, y: 3, total: 10 });
    const xSteps = run.events.filter(e => e.axis === 'x' && e.moved).length;
    const ySteps = run.events.filter(e => e.axis === 'y' && e.moved).length;
    assert.equal(xSteps, 7);
    assert.equal(ySteps, 3);
    assert.ok(run.events.every(e => !e.halted && e.moved));
    assert.equal(run.events.at(-1).done, true);

    // Reverse and diagonal moves compare against the new requested delta.
    cnc.moveTo({ x: 2, y: -1 });
    assert.deepEqual(cnc.state().plannedSteps, { x: 5, y: 4, total: 9 });
    const back = cnc.run();
    assert.equal(back.done, true);
    assert.deepEqual(back.final.position, { x: 2, y: -1 });
    assert.deepEqual(back.final.stepCounts, { x: 12, y: 7, total: 19 });

    const third = new CncMotionController();
    third.moveTo({ x: -5, y: 2 });
    const negative = third.run();
    assert.deepEqual(negative.final.position, { x: -5, y: 2 });
    assert.deepEqual(negative.final.stepCounts, { x: 5, y: 2, total: 7 });
    // A zero-length move completes immediately with no pulses.
    third.moveTo({ x: -5, y: 2 });
    assert.equal(third.run().steps, 0);
    assert.equal(third.state().done, true);
});

test('LAB-31: an active limit input stops motion toward the limit', () => {
    const cnc = new CncMotionController();
    cnc.moveTo({ x: 10, y: 0 });
    assert.equal(cnc.step().position.x, 1);
    assert.equal(cnc.step().position.x, 2);
    cnc.setLimit('xMax', true);
    const stopped = cnc.step();
    assert.equal(stopped.halted, true);
    assert.equal(stopped.moved, false);
    assert.equal(stopped.reason, 'limit:xMax');
    assert.equal(stopped.axis, 'x');
    assert.deepEqual(stopped.position, { x: 2, y: 0 });
    assert.equal(cnc.state().position.x, 2);
    assert.equal(cnc.state().stepCounts.x, 2);
    const rest = cnc.run();
    assert.equal(rest.halted, true);
    assert.equal(rest.steps, 0);
    assert.equal(rest.final.position.x, 2, 'a limit refusal never moves the axis');
    assert.equal(rest.final.target.x, 10);

    // The same active xMax limit permits motion away from it.
    cnc.moveTo({ x: 0, y: 0 });
    const retreat = cnc.run();
    assert.equal(retreat.done, true);
    assert.equal(retreat.halted, false);
    assert.deepEqual(retreat.final.position, { x: 0, y: 0 });
    assert.equal(retreat.final.stepCounts.x, 4);

    // The minimum limit refuses negative travel in the same way.
    cnc.setLimit('xMin', true).moveTo({ x: -3, y: 0 });
    const low = cnc.step();
    assert.equal(low.halted, true);
    assert.equal(low.reason, 'limit:xMin');
    assert.deepEqual(low.position, { x: 0, y: 0 });

    // Limits are per axis: yMax stops a +y line at its current position.
    const yAxis = new CncMotionController({ limits: { yMax: true } });
    yAxis.moveTo({ x: 2, y: 3 });
    const yStop = yAxis.run();
    assert.equal(yStop.halted, true);
    assert.equal(yStop.haltReason, 'limit:yMax');
    assert.ok(yStop.final.position.y < 3);
    assert.deepEqual(yStop.final.stepCounts, {
        x: yStop.final.position.x, y: yStop.final.position.y, total: yStop.final.position.x + yStop.final.position.y,
    });
    // Clearing the limit and replanning reaches the endpoint.
    yAxis.setLimit('yMax', false).moveTo({ x: 2, y: 3 });
    const clear = yAxis.run();
    assert.equal(clear.done, true);
    assert.deepEqual(clear.final.position, { x: 2, y: 3 });
});

test('LAB-31: reset clears motion history; validation refuses bad coordinates and limits', () => {
    const cnc = new CncMotionController({ limits: { xMax: true } });
    assert.equal(cnc.limits.xMax, true);
    cnc.setLimit('xMax', false).moveTo({ x: 3, y: 1 }).run();
    assert.equal(cnc.state().stepCounts.total, 4);
    assert.ok(cnc.trace.length > 0);
    cnc.reset();
    assert.deepEqual(cnc.state().position, { x: 0, y: 0 });
    assert.deepEqual(cnc.state().stepCounts, { x: 0, y: 0, total: 0 });
    assert.equal(cnc.state().target, null);
    assert.equal(cnc.state().done, true);
    assert.equal(cnc.trace.length, 0);
    assert.equal(cnc.limits.xMax, false, 'reset clears limits by default');
    assert.equal(cnc.step().done, true, 'no move is planned after reset');
    assert.equal(cnc.step().moved, false);

    cnc.setLimit('yMin', true).reset({ keepLimits: true });
    assert.equal(cnc.limits.yMin, true, 'keepLimits preserves configured sensors');
    assert.throws(() => cnc.moveTo({ x: 1.5, y: 0 }), /safe integer step coordinate/);
    assert.throws(() => cnc.moveTo({ x: NaN, y: 0 }), /safe integer/);
    assert.throws(() => cnc.setLimit('zMax', true), /unknown limit/);
    assert.throws(() => cnc.setLimit('xMax', 1), /must be boolean/);
    assert.throws(() => cnc.run({ maxSteps: -1 }), /non-negative integer/);
    assert.throws(() => cnc.activeLimit('z', 1), /unknown axis/);
});
