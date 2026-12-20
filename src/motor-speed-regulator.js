/**
 * motor-speed-regulator — LAB-28: open- and closed-loop motor speed control.
 *
 * Reuses the board's DC-motor mechanics: an ideal back-EMF machine
 * `V = I R + kV omega`, `torque = kT I`, with the rotor integrated by the
 * same `stepMotorVelocity()` and shaft angle by `advanceShaftAngle()` the
 * device model uses. The electrical side is quasi-static (the winding
 * inductance is ignored at this control timescale), which leaves the
 * mechanical pole and the controller visible.
 *
 * Open loop applies a fixed drive voltage. Closed loop compares the target
 * speed with the speed-sensor reading and drives an integral controller
 * (`kp` proportional + clamped integral) whose output is limited to the
 * supply voltage. A missing feedback reading (the sensor disconnected) is
 * reported explicitly as `feedback-disconnected`; the controller then reads
 * 0 rad/s and drives to its supply limit until feedback is restored.
 *
 * At a fixed voltage and load torque the motor's steady speed is
 *   omega_ss = (kT V / R - load) / (kT kV / R + friction)
 * clamped at zero when the motor cannot start the load.
 *
 * @module
 */
import { stepMotorVelocity, advanceShaftAngle } from './devices/dc-motor.js';

function finite(name, value, { positive = false, nonNegative = false } = {}) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new RangeError(`${name} must be a finite number`);
    }
    if (positive && value <= 0) throw new RangeError(`${name} must be positive`);
    if (nonNegative && value < 0) throw new RangeError(`${name} must be non-negative`);
    return value;
}

function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
}

export class MotorSpeedRegulator {
    constructor({
        mode = 'closed', targetOmega = 400, driveVoltage = 0, loadTorque = 0.002,
        windingR = 2, kV = 0.02, kT = 0.02, J = 1e-5, friction = 1e-6,
        supplyVoltage = 12, kp = 0.05, ki = 1, dt = 0.001, feedbackConnected = true,
    } = {}) {
        if (!['open', 'closed'].includes(mode)) throw new RangeError("mode must be 'open' or 'closed'");
        finite('targetOmega', targetOmega, { nonNegative: true });
        finite('loadTorque', loadTorque, { nonNegative: true });
        finite('windingR', windingR, { positive: true });
        finite('kV', kV, { positive: true });
        finite('kT', kT, { positive: true });
        finite('J', J, { positive: true });
        finite('friction', friction, { nonNegative: true });
        finite('supplyVoltage', supplyVoltage, { positive: true });
        finite('kp', kp, { nonNegative: true });
        finite('ki', ki, { nonNegative: true });
        finite('dt', dt, { positive: true });
        finite('driveVoltage', driveVoltage, { nonNegative: true });
        this.mode = mode;
        this.targetOmega = targetOmega;
        this.windingR = windingR;
        this.kV = kV;
        this.kT = kT;
        this.J = J;
        this.friction = friction;
        this.supplyVoltage = supplyVoltage;
        this.kp = kp;
        this.ki = ki;
        this.dt = dt;
        this.feedbackConnected = Boolean(feedbackConnected);
        this.driveVoltage = clamp(driveVoltage, 0, supplyVoltage);
        this.loadTorque = loadTorque;
        this.integrator = 0;
        this.appliedVoltage = this.mode === 'open' ? this.driveVoltage : 0;
        this.omega = 0;
        this.current = 0;
        this.time = 0;
        this.shaft = { angle: 0, _angleAtSec: 0 };
        this.trace = [];
    }

    get rpm() { return this.omega * 60 / (2 * Math.PI); }
    get shaftAngle() { return this.shaft.angle; }
    get feedbackFault() { return this.feedbackConnected ? null : 'feedback-disconnected'; }

    /** Steady speed for a voltage and load, from the same motor constants. */
    steadyOmega(voltage = this.appliedVoltage, loadTorque = this.loadTorque) {
        finite('voltage', voltage, { nonNegative: true });
        finite('loadTorque', loadTorque, { nonNegative: true });
        const drive = this.kT * voltage / this.windingR;
        const numerator = drive - loadTorque;
        if (numerator <= 0) return 0;
        return numerator / (this.kT * this.kV / this.windingR + this.friction);
    }

    setMode(mode) {
        if (!['open', 'closed'].includes(mode)) throw new RangeError("mode must be 'open' or 'closed'");
        this.mode = mode;
        return this;
    }

    setDriveVoltage(voltage) {
        finite('driveVoltage', voltage, { nonNegative: true });
        this.driveVoltage = clamp(voltage, 0, this.supplyVoltage);
        if (this.mode === 'open') this.appliedVoltage = this.driveVoltage;
        return this;
    }

    setTargetOmega(omega) {
        finite('targetOmega', omega, { nonNegative: true });
        this.targetOmega = omega;
        return this;
    }

    setLoadTorque(torque) {
        finite('loadTorque', torque, { nonNegative: true });
        this.loadTorque = torque;
        return this;
    }

    disconnectFeedback() {
        this.feedbackConnected = false;
        return this;
    }

    reconnectFeedback() {
        this.feedbackConnected = true;
        return this;
    }

    /** A human-readable description of the current control behaviour. */
    report() {
        if (!this.feedbackConnected) {
            return {
                fault: 'feedback-disconnected',
                behavior: 'feedback-disconnected: the speed sensor reads 0 rad/s and a closed-loop controller drives to its supply limit',
                targetOmega: this.targetOmega, omega: this.omega, rpm: this.rpm,
                appliedVoltage: this.appliedVoltage, supplyVoltage: this.supplyVoltage,
            };
        }
        return this.mode === 'open'
            ? { fault: null, behavior: 'open-loop: fixed drive voltage', targetOmega: this.targetOmega, omega: this.omega,
                rpm: this.rpm, appliedVoltage: this.appliedVoltage, supplyVoltage: this.supplyVoltage }
            : { fault: null, behavior: 'closed-loop: PI controller tracks the speed sensor', targetOmega: this.targetOmega,
                omega: this.omega, rpm: this.rpm, appliedVoltage: this.appliedVoltage, supplyVoltage: this.supplyVoltage };
    }

    snapshot() {
        return {
            time: this.time,
            mode: this.mode,
            targetOmega: this.targetOmega,
            omega: this.omega,
            rpm: this.rpm,
            measuredOmega: this.feedbackConnected ? this.omega : 0,
            appliedVoltage: this.appliedVoltage,
            current: this.current,
            loadTorque: this.loadTorque,
            integrator: this.integrator,
            shaftAngle: this.shaft.angle,
            feedbackConnected: this.feedbackConnected,
            fault: this.feedbackFault,
        };
    }

    /** Advance the controller and motor one timestep. */
    step(dt = this.dt) {
        finite('dt', dt, { positive: true });
        const measured = this.feedbackConnected ? this.omega : 0;
        let voltage;
        if (this.mode === 'open') {
            voltage = this.driveVoltage;
        } else {
            const error = this.targetOmega - measured;
            const unsaturated = this.kp * error + this.integrator;
            voltage = clamp(unsaturated, 0, this.supplyVoltage);
            // Conditional integration: do not wind further into an active limit.
            if (!(unsaturated > this.supplyVoltage && error > 0) && !(unsaturated < 0 && error < 0)) {
                this.integrator = clamp(this.integrator + this.ki * error * dt, 0, this.supplyVoltage);
            }
        }
        this.appliedVoltage = voltage;
        const current = (voltage - this.kV * this.omega) / this.windingR;
        this.current = current;
        const nextTime = this.time + dt;
        const nextOmega = stepMotorVelocity(this.omega, this.kT * current, this.loadTorque, this.J, dt, this.friction);
        advanceShaftAngle(this.shaft, this.omega, nextOmega, dt, nextTime);
        this.omega = nextOmega;
        this.time = nextTime;
        const sample = { ...this.snapshot(), dt };
        this.trace.push(sample);
        return sample;
    }

    run(duration, { dt = this.dt } = {}) {
        finite('duration', duration, { nonNegative: true });
        finite('dt', dt, { positive: true });
        const steps = Math.round(duration / dt);
        if (Math.abs(steps * dt - duration) > 1e-9) {
            throw new RangeError('duration must be an exact multiple of dt');
        }
        const start = this.trace.length;
        for (let i = 0; i < steps; i++) this.step(dt);
        return {
            duration, dt, steps, time: this.time,
            samples: this.trace.slice(start), trace: this.trace,
            final: this.snapshot(), saturated: this.mode === 'closed' && this.appliedVoltage >= this.supplyVoltage,
        };
    }

    reset({ feedbackConnected = true } = {}) {
        this.feedbackConnected = Boolean(feedbackConnected);
        this.integrator = 0;
        this.appliedVoltage = this.mode === 'open' ? this.driveVoltage : 0;
        this.omega = 0;
        this.current = 0;
        this.time = 0;
        this.shaft = { angle: 0, _angleAtSec: 0 };
        this.trace = [];
        return this;
    }
}

export default MotorSpeedRegulator;
