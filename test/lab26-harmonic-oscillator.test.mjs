// LAB-26: harmonic oscillator after LAB-25. Couple two integrators and check
// period and phase against the chosen coefficients over several cycles, then
// show damping after changing the feedback coefficient.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HarmonicOscillator } from '../src/harmonic-oscillator.js';

const peak = (samples, field = 'position') => samples.reduce((best, s) =>
    s[field] > best[field] ? s : best, samples[0]);

test('LAB-26: coupled integrators match period and phase over four cycles', () => {
    const osc = new HarmonicOscillator({ omega: 2 * Math.PI, initialPosition: 1, initialVelocity: 0, dt: 0.001 });
    assert.equal(osc.period, 1);
    const run = osc.run(4);
    assert.equal(run.steps, 4000);
    assert.equal(run.samples.length, 4001);
    assert.equal(run.saturated, false);
    assert.ok(osc.position instanceof Object && osc.velocity instanceof Object);
    // Phase at quarter, half, three-quarter and full periods.
    for (const [t, want] of [[0.25, 0], [0.5, -1], [0.75, 0], [1, 1], [2, 1], [4, 1]]) {
        const sample = run.samples.find((s) => Math.abs(s.time - t) < 1e-12);
        assert.ok(Math.abs(sample.position - want) < 0.02,
            `t=${t}: position ${sample.position} vs ${want}`);
    }
    // The analytic solution follows every sampled phase across all four cycles.
    let maxError = 0;
    for (const sample of run.samples) {
        const error = Math.abs(sample.position - osc.analyticAt(sample.time));
        if (error > maxError) maxError = error;
    }
    assert.ok(maxError < 0.004, `max phase error across 4 cycles: ${maxError}`);
    // Positive peaks stay one period apart and keep unit amplitude.
    const peaks = [];
    for (let k = 1; k < run.samples.length - 1; k++) {
        const a = run.samples[k - 1].position, b = run.samples[k].position, c = run.samples[k + 1].position;
        if (b > a && b >= c && b > 0.9) peaks.push(run.samples[k]);
    }
    for (let i = 1; i < peaks.length; i++) {
        assert.ok(Math.abs((peaks[i].time - peaks[i - 1].time) - 1) < 0.02,
            `peak interval ${peaks[i].time - peaks[i - 1].time}`);
    }
    assert.ok(peaks.length >= 3, `expected several positive peaks, found ${peaks.length}`);
});

test('LAB-26: chosen coefficients set the period and initial velocity sets phase', () => {
    const omega = Math.PI; // period 2
    const osc = new HarmonicOscillator({ omega, initialPosition: 0, initialVelocity: 1, dt: 0.001 });
    assert.equal(osc.period, 2);
    const run = osc.run(8); // four cycles
    const quarter = run.samples.find((s) => Math.abs(s.time - 0.5) < 1e-12);
    // x = (1/omega) sin(omega t): peak 1/omega = 1/pi at T/4
    assert.ok(Math.abs(quarter.position - 1 / Math.PI) < 0.002, `${quarter.position}`);
    const full = run.samples.find((s) => Math.abs(s.time - 2) < 1e-12);
    assert.ok(Math.abs(full.position) < 0.01);
    let maxError = 0;
    for (const s of run.samples) maxError = Math.max(maxError, Math.abs(s.position - osc.analyticAt(s.time)));
    assert.ok(maxError < 0.004, `phase error ${maxError}`);
});

test('LAB-26: damping feedback change reduces the peak after the next cycle', () => {
    const osc = new HarmonicOscillator({ omega: 2 * Math.PI, initialPosition: 1, initialVelocity: 0, dt: 0.005 });
    const first = osc.run(1);
    const before = peak(first.samples).position;
    assert.ok(Math.abs(before - 1) < 0.01, `undamped peak ${before}`);

    // Flip in damping feedback zeta = 0.2 and run two more cycles.
    osc.setDamping(0.2);
    const afterRun = osc.run(2);
    const lastCycle = afterRun.samples.filter((s) => s.time >= 2);
    const after = peak(lastCycle).position;
    assert.ok(after < before * 0.5 && after > 0.1,
        `damped peak after feedback change ${after} should be well below ${before}`);
    // A separate damped run matches the analytic envelope at the peak.
    const damped = new HarmonicOscillator({ omega: 2 * Math.PI, damping: 0.15, initialPosition: 1, initialVelocity: 0, dt: 0.002 });
    const dampedRun = damped.run(2.2);
    let maxError = 0;
    for (const s of dampedRun.samples) maxError = Math.max(maxError, Math.abs(s.position - damped.analyticAt(s.time)));
    assert.ok(maxError < 0.02, `damped analytic error ${maxError}`);
    const secondCyclePeak = peak(dampedRun.samples.filter((s) => s.time >= 0.8 && s.time <= 1.2)).position;
    assert.ok(secondCyclePeak > 0.35 && secondCyclePeak < 0.43, `damped second-cycle peak ${secondCyclePeak}`);
});

test('LAB-26: reset and validation keep bad coefficients out', () => {
    const osc = new HarmonicOscillator({ omega: 2 * Math.PI, initialPosition: 2, initialVelocity: 0, dt: 0.01 });
    assert.equal(osc.run(1).samples.length, 101);
    osc.setDamping(0.1);
    const dampedRun = osc.run(1);
    assert.ok(Math.abs(dampedRun.finalPosition) < 1.95, `damping reduced the state below the undamped start (${dampedRun.finalPosition})`);
    osc.reset({ initialPosition: 1, initialVelocity: 0, damping: 0 });
    assert.equal(osc.time, 0);
    assert.equal(osc.x, 1);
    assert.equal(osc.damping, 0);
    assert.equal(osc.trace.length, 1);
    const resetRun = osc.run(1);
    assert.ok(Math.abs(resetRun.finalPosition - 1) < 0.01, 'reset restores the undamped period');
    assert.throws(() => new HarmonicOscillator({ omega: 0 }), /omega must be positive/);
    assert.throws(() => new HarmonicOscillator({ damping: 1 }), /damping must be below 1/);
    assert.throws(() => osc.run(1, { dt: 0.3 }), /exact multiple of dt/);
    assert.throws(() => osc.setDamping(-0.1), /damping must be non-negative/);
});
