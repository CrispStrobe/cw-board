// LAB-29: PID controller after LAB-28. Record overshoot, settling time and
// steady-state error for a fixed plant under two gain sets, and exercise
// actuator saturation and recovery.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PidController } from '../src/pid-controller.js';

class SecondOrderPlant {
    constructor({ omega = 4, damping = 0.3, gain = 1 } = {}) {
        this.omega = omega;
        this.damping = damping;
        this.gain = gain;
        this.position = 0;
        this.velocity = 0;
    }

    step(input, dt) {
        const acceleration = this.omega * this.omega * (this.gain * input - this.position)
            - 2 * this.damping * this.omega * this.velocity;
        this.velocity += acceleration * dt;
        this.position += this.velocity * dt;
        return this.position;
    }
}

function trial({ kp, ki, kd, setpoint = 1, duration = 14, dt = 0.005 }) {
    const plant = new SecondOrderPlant();
    const controller = new PidController({
        kp, ki, kd, setpoint, outputMin: 0, outputMax: 1.5, dt,
    });
    const samples = [];
    for (let i = 0; i < Math.round(duration / dt); i++) {
        const t = (i + 1) * dt;
        const command = controller.update(plant.position, dt);
        const position = plant.step(command.output, dt);
        samples.push({ t, position, output: command.output, error: command.error,
            saturated: command.saturated, integral: command.i });
    }
    const peak = Math.max(...samples.map(s => s.position));
    const overshoot = Math.max(0, (peak - setpoint) / setpoint);
    const band = 0.02 * setpoint;
    let settlingTime = 0;
    for (const s of samples) if (Math.abs(s.position - setpoint) > band) settlingTime = s.t;
    const tail = samples.slice(-200);
    const steadyStateError = Math.abs(setpoint - tail.reduce((sum, s) => sum + s.position, 0) / tail.length);
    const saturated = samples.filter(s => s.saturated);
    const firstSaturation = saturated[0]?.t ?? null;
    const lastSaturation = saturated.at(-1)?.t ?? null;
    return { samples, controller, plant, peak, overshoot, settlingTime, steadyStateError,
        saturationCount: saturated.length, firstSaturation, lastSaturation };
}

test('LAB-29: fixed plant records overshoot, settling and steady-state error for two gain sets', () => {
    const conservative = trial({ kp: 2, ki: 1, kd: 0.5 });
    const aggressive = trial({ kp: 8, ki: 4, kd: 0.2 });

    // Metrics recorded for both sets.
    assert.ok(conservative.overshoot < 0.005, `conservative overshoot ${conservative.overshoot}`);
    assert.ok(aggressive.overshoot > 0.02, `aggressive overshoot ${aggressive.overshoot}`);
    assert.ok(aggressive.overshoot > conservative.overshoot * 4, 'higher gains produce more overshoot');
    assert.ok(aggressive.settlingTime < conservative.settlingTime - 2,
        `aggressive settle ${aggressive.settlingTime} vs conservative ${conservative.settlingTime}`);
    assert.ok(aggressive.steadyStateError < 0.005, `steady-state error ${aggressive.steadyStateError}`);
    assert.ok(conservative.steadyStateError < 0.01, `steady-state error ${conservative.steadyStateError}`);
    assert.ok(aggressive.steadyStateError <= conservative.steadyStateError + 1e-4);
    assert.ok(Math.abs(conservative.samples.at(-1).position - 1) < 0.01);
    assert.ok(Math.abs(aggressive.samples.at(-1).position - 1) < 0.01);
});

test('LAB-29: both gain sets exercise actuator saturation and recover', () => {
    for (const gains of [{ kp: 2, ki: 1, kd: 0.5 }, { kp: 8, ki: 4, kd: 0.2 }]) {
        const run = trial(gains);
        assert.ok(run.saturationCount > 0, 'the actuator reaches its limit');
        assert.equal(run.firstSaturation, 0.005, 'saturation begins on the first control step');
        assert.ok(run.samples.some(s => s.saturated && s.output === 1.5), 'command clamps at outputMax');
        assert.ok(run.lastSaturation < run.settlingTime, 'controller leaves saturation and recovers');
        const final = run.samples.at(-1);
        assert.equal(final.saturated, false, 'final command is no longer saturating');
        assert.ok(final.output > 0 && final.output < 1.5, 'final drive is inside the actuator range');
        assert.ok(final.output < 1.2, 'final drive settles near the plant steady input');
        assert.ok(final.integral <= 1.5, 'anti-windup bounds the stored integral');
        // Leaving saturation is monotonic recovery toward the setpoint: no
        // stuck-at-rail oscillation remains in the last second.
        const tail = run.samples.slice(-200);
        assert.ok(tail.every(s => !s.saturated));
        assert.ok(Math.max(...tail.map(s => s.position)) - Math.min(...tail.map(s => s.position)) < 0.002);
    }
});

test('LAB-29: derivative acts on measurement and reset clears controller state', () => {
    const c = new PidController({ kp: 1, ki: 0, kd: 0.5, setpoint: 2, outputMin: -10, outputMax: 10, dt: 0.1 });
    const first = c.update(1, 0.1);
    assert.equal(first.d, 0, 'first update has no measurement history');
    assert.equal(first.error, 1);
    assert.equal(first.p, 1);
    const second = c.update(1, 0.1);
    assert.equal(second.d, 0, 'unchanged measurement has no derivative');
    const moved = c.update(1.1, 0.1);
    assert.ok(Math.abs(moved.d - (-0.5)) < 1e-12, 'derivative opposes rising measurement');
    c.setSetpoint(5);
    const step = c.update(1.1, 0.1);
    assert.equal(step.d, 0, 'setpoint step does not inject a derivative kick');
    assert.equal(step.error, 3.9);

    assert.ok(c.trace.length > 0);
    c.reset({ setpoint: 2 });
    assert.equal(c.integral, 0);
    assert.equal(c.derivative, 0);
    assert.equal(c.previousMeasurement, null);
    assert.equal(c.trace.length, 0);
    assert.equal(c.update(0, 0.1).d, 0);
    assert.throws(() => new PidController({ outputMin: 2, outputMax: 1 }), /outputMin must be below/);
    assert.throws(() => new PidController({ kp: -1 }), /kp must be non-negative/);
    assert.throws(() => c.update(NaN), /measurement must be a finite/);
    assert.throws(() => c.update(0, 0), /dt must be positive/);
});
