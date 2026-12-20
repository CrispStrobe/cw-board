// LAB-25: differential equation solver with integrator and feedback. Compare
// a first-order decay at one and two time constants with the analytic
// solution, repeat at half the timestep, and identify integrator saturation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FirstOrderSolver, Integrator } from '../src/differential-solver.js';

const sampleAt = (samples, time) => samples.find((sample) => Math.abs(sample.time - time) < 1e-12);

test('LAB-25: first-order decay at one and two time constants matches exp(-t/tau)', () => {
    const solver = new FirstOrderSolver({ timeConstant: 1, initial: 1, input: 0, dt: 0.05 });
    const run = solver.run(2);
    assert.equal(run.steps, 40);
    assert.equal(run.samples.length, 41);
    assert.equal(run.samples[0].time, 0);
    assert.equal(run.samples[0].value, 1);
    const oneTau = sampleAt(run.samples, 1);
    const twoTau = sampleAt(run.samples, 2);
    const exactOne = Math.exp(-1);
    const exactTwo = Math.exp(-2);
    assert.ok(Math.abs(oneTau.value - exactOne) < 0.025,
        `one time constant: ${oneTau.value} vs ${exactOne}`);
    assert.ok(Math.abs(twoTau.value - exactTwo) < 0.02,
        `two time constants: ${twoTau.value} vs ${exactTwo}`);
    assert.ok(oneTau.feedback < 0 && twoTau.feedback < 0, 'the feedback wire feeds the decay back negatively');
    assert.equal(solver.analyticAt(1), exactOne);
    assert.equal(solver.analyticAt(2), exactTwo);
    assert.equal(run.final, twoTau.value);
    assert.equal(run.saturated, false);

    // A second time constant changes the time scale: at t=2 it has decayed by
    // one time constant, and at t=4 by two.
    const slow = new FirstOrderSolver({ timeConstant: 2, initial: 1, input: 0, dt: 0.05 });
    const slowRun = slow.run(4);
    const slowOne = sampleAt(slowRun.samples, 2);
    const slowTwo = sampleAt(slowRun.samples, 4);
    assert.ok(Math.abs(slowOne.value - Math.exp(-1)) < 0.025,
        `tau=2 at one time constant: ${slowOne.value} vs ${Math.exp(-1)}`);
    assert.ok(Math.abs(slowTwo.value - Math.exp(-2)) < 0.02,
        `tau=2 at two time constants: ${slowTwo.value} vs ${Math.exp(-2)}`);
    assert.equal(slowRun.saturated, false);
});

test('LAB-25: halving the timestep halves the Euler error against the analytic decay', () => {
    const coarse = new FirstOrderSolver({ timeConstant: 1, initial: 1, dt: 0.2 });
    const coarseRun = coarse.run(2);
    const fine = new FirstOrderSolver({ timeConstant: 1, initial: 1, dt: 0.1 });
    const fineRun = fine.run(2);
    assert.equal(coarseRun.steps, 10);
    assert.equal(fineRun.steps, 20);
    const coarseError = Math.abs(coarseRun.final - Math.exp(-2));
    const fineError = Math.abs(fineRun.final - Math.exp(-2));
    assert.ok(coarseError > fineError && fineError > 0,
        `halving dt must shrink the error: coarse ${coarseError}, fine ${fineError}`);
    assert.ok(fineError < coarseError * 0.6,
        `half timestep should be materially more accurate: coarse ${coarseError}, fine ${fineError}`);
    assert.ok(coarseRun.final < fineRun.final,
        'explicit Euler under-predicts the decaying state and improves as dt shrinks');
    // An untraced direct Integrator agrees with the solver's decay step.
    const direct = new Integrator({ initial: 1 });
    const step = direct.step(-1, 0.1, 0.1);
    assert.equal(step.previous, 1);
    assert.equal(step.output, 0.9);
    assert.equal(direct.step(-1, 0.1, 0.2).output, 0.8);
});

test('LAB-25: saturation is reported when the integrator reaches its supply limit', () => {
    const solver = new FirstOrderSolver({ timeConstant: 1, initial: 0, input: 2, dt: 0.1, limit: 1 });
    const run = solver.run(3);
    assert.equal(run.saturated, true);
    assert.ok(run.saturationCount > 0);
    assert.ok(run.firstSaturationTime > 0 && run.firstSaturationTime <= 3);
    assert.equal(run.final, 1, 'the integrator holds at the supply limit');
    const clamped = run.samples.filter((sample) => sample.clamped);
    assert.equal(clamped.length, run.saturationCount);
    assert.equal(clamped[0].value, 1);
    assert.ok(run.analyticFinal > 1, 'the unclamped analytic target has driven past the limit');
    assert.equal(solver.saturated, true);
    assert.equal(solver.integrator.limit, 1);

    // A wider limit lets the same forcing approach its true target without clamping.
    const linear = new FirstOrderSolver({ timeConstant: 1, initial: 0, input: 2, dt: 0.1, limit: 10 });
    const linearRun = linear.run(3);
    assert.equal(linearRun.saturated, false);
    assert.equal(linearRun.saturationCount, 0);
    assert.ok(Math.abs(linearRun.final - linear.analyticAt(3)) < 0.05);
});

test('LAB-25: reset clears the trace, time and saturation history; validation refuses bad inputs', () => {
    const solver = new FirstOrderSolver({ timeConstant: 1, initial: 0, input: 4, dt: 0.1, limit: 1 });
    assert.equal(solver.run(1).saturated, true);
    assert.ok(solver.trace.length > 1);
    solver.reset({ initial: 1, input: 0 });
    assert.equal(solver.time, 0);
    assert.equal(solver.value, 1);
    assert.equal(solver.saturationCount, 0);
    assert.equal(solver.firstSaturationTime, null);
    assert.equal(solver.trace.length, 1);
    const decay = solver.run(1);
    assert.equal(decay.saturated, false);
    assert.ok(Math.abs(decay.final - Math.exp(-1)) < 0.07);

    assert.throws(() => solver.run(-1), /duration must be non-negative/);
    assert.throws(() => solver.run(1, { dt: 0.3 }), /exact multiple of dt/);
    assert.throws(() => new FirstOrderSolver({ timeConstant: 0 }), /timeConstant must be positive/);
    assert.throws(() => new FirstOrderSolver({ dt: 0 }), /dt must be positive/);
    assert.throws(() => new FirstOrderSolver({ input: NaN }), /input must be a finite number/);
    assert.throws(() => new Integrator({ limit: -1 }), /limit must be positive/);
});
