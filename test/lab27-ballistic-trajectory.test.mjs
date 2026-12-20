// LAB-27: ballistic trajectory simulator after LAB-25. Integrate constant
// acceleration twice and compare flight time, apex and range with the no-drag
// solution; verify a changed angle and reset.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BallisticTrajectory } from '../src/ballistic-trajectory.js';

const close = (actual, expected, tol, label) =>
    assert.ok(Math.abs(actual - expected) <= tol, `${label}: ${actual} vs ${expected} (tol ${tol})`);

test('LAB-27: 45-degree launch matches flight time, apex and range', () => {
    const sim = new BallisticTrajectory({ speed: 50, angleDeg: 45, height: 0, dt: 0.005 });
    const analytic = sim.analytic();
    const run = sim.run();
    assert.equal(run.landed, true);
    assert.equal(run.trace[0].x, 0);
    assert.equal(run.trace[0].y, 0);
    close(run.flightTime, analytic.flightTime, 0.01, 'time of flight');
    close(run.range, analytic.range, 0.05, 'range');
    close(run.apex.y, analytic.apex, 0.01, 'apex');
    close(run.apex.time, analytic.apexTime, 0.012, 'apex time');
    close(run.apex.x, analytic.apexX, 0.06, 'apex x');
    assert.ok(run.trace.some((s) => s.landing), 'landing event recorded');
    assert.throws(() => sim.step(), /already landed; reset/);
});

test('LAB-27: a changed initial angle changes range and apex predictably', () => {
    const flat = new BallisticTrajectory({ speed: 50, angleDeg: 45, dt: 0.005 }).run();
    const low = new BallisticTrajectory({ speed: 50, angleDeg: 30, dt: 0.005 });
    const lowAnalytic = low.analytic();
    const lowRun = low.run();
    close(lowRun.flightTime, lowAnalytic.flightTime, 0.01, '30-degree flight');
    close(lowRun.range, lowAnalytic.range, 0.05, '30-degree range');
    close(lowRun.apex.y, lowAnalytic.apex, 0.01, '30-degree apex');
    assert.ok(lowRun.range < flat.range);
    assert.ok(lowRun.apex.y < flat.apex.y);

    const steep = new BallisticTrajectory({ speed: 50, angleDeg: 60, dt: 0.005 });
    const steepRun = steep.run();
    close(steepRun.range, steep.analytic().range, 0.05, '60-degree range');
    close(steepRun.apex.y, steep.analytic().apex, 0.01, '60-degree apex');
    // 60 and 30 degrees have the same sine-symmetry range (no drag), different apex.
    close(steepRun.range, lowRun.range, 0.05, 'complementary angle range');
    assert.ok(steepRun.apex.y > lowRun.apex.y);
});

test('LAB-27: elevated launch and reset reuse the same simulator', () => {
    const sim = new BallisticTrajectory({ speed: 20, angleDeg: 45, height: 5, dt: 0.005 });
    const first = sim.run();
    close(first.flightTime, sim.analytic().flightTime, 0.01, 'elevated flight');
    close(first.range, sim.analytic().range, 0.03, 'elevated range');
    assert.ok(first.flightTime > new BallisticTrajectory({ speed: 20, angleDeg: 45 }).analytic().flightTime);

    sim.reset();
    assert.equal(sim.time, 0);
    assert.equal(sim.landed, false);
    assert.equal(sim.trace.length, 1);
    assert.equal(sim.yPos.output, 5);
    const again = sim.run();
    close(again.flightTime, first.flightTime, 1e-9, 'reset repeats the same flight');
    close(again.range, first.range, 1e-9, 'reset repeats the same range');

    // Validation refuses impossible launches.
    assert.throws(() => new BallisticTrajectory({ speed: 0 }), /speed must be positive/);
    assert.throws(() => new BallisticTrajectory({ gravity: 0 }), /gravity must be positive/);
    assert.throws(() => new BallisticTrajectory({ height: -1 }), /height must be non-negative/);
    assert.throws(() => sim.run({ maxTime: 0 }), /maxTime must be positive/);
});
