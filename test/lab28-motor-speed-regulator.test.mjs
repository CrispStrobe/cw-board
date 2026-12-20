// LAB-28: motor speed regulator. Compare open- and closed-loop steady speed
// after a load step, and report what happens when feedback is disconnected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MotorSpeedRegulator } from '../src/motor-speed-regulator.js';

const near = (actual, expected, tolerance, label) =>
    assert.ok(Math.abs(actual - expected) <= tolerance,
        `${label}: ${actual} vs ${expected} (tol ${tolerance})`);

test('LAB-28: open-loop fixed voltage speed drops when load steps up', () => {
    const sim = new MotorSpeedRegulator({ mode: 'open', driveVoltage: 8.24, loadTorque: 0.002, dt: 0.001 });
    const first = sim.run(0.6);
    near(first.final.omega, 400, 0.5, 'open-loop no-load-step speed');
    near(first.final.appliedVoltage, 8.24, 1e-12, 'fixed drive');
    assert.equal(first.final.fault, null);
    assert.equal(first.final.integrator, 0, 'open loop has no integrator');

    sim.setLoadTorque(0.01);
    const second = sim.run(0.8);
    const expected = sim.steadyOmega(8.24, 0.01);
    near(expected, 360.2, 0.1, 'independent steady-speed formula');
    near(second.final.omega, expected, 0.5, 'open-loop loaded speed');
    assert.ok(second.final.omega < first.final.omega - 35, 'the load step visibly slows the open-loop motor');
    assert.equal(second.samples.length, 800);
    assert.ok(second.samples.every(s => s.mode === 'open' && s.appliedVoltage === 8.24));
    assert.equal(sim.report().behavior, 'open-loop: fixed drive voltage');
});

test('LAB-28: closed-loop controller restores steady speed after the same load step', () => {
    const open = new MotorSpeedRegulator({ mode: 'open', driveVoltage: 8.24, loadTorque: 0.002, dt: 0.001 });
    open.run(0.6);
    open.setLoadTorque(0.01).run(0.8);
    const openSpeed = open.omega;

    const closed = new MotorSpeedRegulator({ mode: 'closed', targetOmega: 400, loadTorque: 0.002, dt: 0.001 });
    const first = closed.run(0.6);
    near(first.final.omega, 400, 0.5, 'closed-loop initial speed');
    near(first.final.appliedVoltage, 8.24, 0.2, 'closed-loop nominal drive');
    assert.ok(first.final.integrator > 0, 'integrator found the operating voltage');

    closed.setLoadTorque(0.01);
    const second = closed.run(0.8);
    near(second.final.omega, 400, 0.5, 'closed-loop loaded speed');
    near(second.final.appliedVoltage, 9.04, 0.2, 'closed-loop raises drive to hold speed');
    assert.ok(second.final.appliedVoltage > first.final.appliedVoltage + 0.5);
    assert.ok(second.final.omega > openSpeed + 35, 'closed loop holds speed where open loop sags');
    assert.ok(second.samples.some(s => s.omega < 399 && s.omega > 0), 'load step causes a transient dip');
    assert.equal(closed.report().behavior, 'closed-loop: PI controller tracks the speed sensor');
});

test('LAB-28: disconnecting feedback saturates the drive and overspeeds until repaired', () => {
    const sim = new MotorSpeedRegulator({ mode: 'closed', targetOmega: 400, loadTorque: 0.002, dt: 0.001 });
    sim.run(0.7);
    near(sim.omega, 400, 0.5, 'settled before fault');

    sim.disconnectFeedback();
    assert.equal(sim.report().fault, 'feedback-disconnected');
    assert.match(sim.report().behavior, /speed sensor reads 0 rad\/s.*supply limit/);
    const fault = sim.run(1.0);
    assert.equal(fault.final.feedbackConnected, false);
    assert.equal(fault.final.fault, 'feedback-disconnected');
    assert.equal(fault.final.measuredOmega, 0, 'an open sensor reads zero to the controller');
    assert.equal(fault.final.appliedVoltage, sim.supplyVoltage, 'command saturates at the supply limit');
    assert.ok(fault.saturated, 'run reports actuator saturation');
    near(fault.final.omega, sim.steadyOmega(sim.supplyVoltage, 0.002), 1, 'runs up to the free speed at full supply');
    assert.ok(fault.final.omega > 550, 'the unsupervised motor is well above the 400 rad/s target');
    assert.equal(sim.report().fault, 'feedback-disconnected');

    // Repair: reconnect the sensor and step the load too; the integrator unwinds and recovers.
    sim.reconnectFeedback().setLoadTorque(0.01);
    const recovered = sim.run(0.7);
    assert.equal(recovered.final.fault, null);
    near(recovered.final.omega, 400, 0.5, 'recovered target speed');
    near(recovered.final.appliedVoltage, 9.04, 0.2, 'recovered loaded drive');
    assert.equal(sim.report().fault, null);
});

test('LAB-28: reset clears state and validation refuses invalid plant/controller inputs', () => {
    const sim = new MotorSpeedRegulator({ mode: 'closed', targetOmega: 400, dt: 0.001 });
    sim.run(0.5);
    assert.ok(sim.omega > 0 && sim.shaftAngle > 0 && sim.trace.length > 0);
    sim.reset();
    assert.equal(sim.omega, 0);
    assert.equal(sim.time, 0);
    assert.equal(sim.integrator, 0);
    assert.equal(sim.shaftAngle, 0);
    assert.equal(sim.trace.length, 0);
    assert.equal(sim.feedbackConnected, true);
    assert.equal(sim.steadyOmega(0, 0), 0);

    assert.throws(() => new MotorSpeedRegulator({ mode: 'other' }), /mode must be/);
    assert.throws(() => new MotorSpeedRegulator({ windingR: 0 }), /windingR must be positive/);
    assert.throws(() => new MotorSpeedRegulator({ supplyVoltage: -1 }), /supplyVoltage must be positive/);
    assert.throws(() => new MotorSpeedRegulator({ loadTorque: -0.1 }), /loadTorque must be non-negative/);
    assert.throws(() => sim.setLoadTorque(-1), /loadTorque must be non-negative/);
    assert.throws(() => sim.run(1, { dt: 0.3 }), /exact multiple of dt/);
});
