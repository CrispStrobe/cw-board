/**
 * pid-controller — LAB-29: PID control with a bounded actuator.
 *
 * `PidController` computes a proportional, integral and derivative term from a
 * measurement and a setpoint. The derivative acts on the measurement (not the
 * error) so a setpoint step does not create a derivative kick. Its output is
 * clamped to `[outputMin, outputMax]`, and conditional integration stops the
 * integral from winding further while the raw command is already saturating
 * in the direction of the error.
 *
 * The controller is deliberately independent of the plant: LAB-28's motor
 * regulator can use it, and tests can drive a fixed second-order plant with
 * two gain sets and record overshoot, settling time, steady-state error and
 * actuator saturation/recovery.
 *
 * @module
 */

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

export class PidController {
    constructor({
        kp = 1, ki = 0, kd = 0, setpoint = 0,
        outputMin = 0, outputMax = 1, integralMin = -Infinity, integralMax = Infinity,
        derivativeTau = 0, dt = 0.01,
    } = {}) {
        finite('kp', kp, { nonNegative: true });
        finite('ki', ki, { nonNegative: true });
        finite('kd', kd, { nonNegative: true });
        finite('setpoint', setpoint);
        finite('outputMin', outputMin);
        finite('outputMax', outputMax);
        if (!(outputMin < outputMax)) throw new RangeError('outputMin must be below outputMax');
        if (integralMin !== -Infinity) finite('integralMin', integralMin);
        if (integralMax !== Infinity) finite('integralMax', integralMax);
        if (!(integralMin < integralMax)) throw new RangeError('integralMin must be below integralMax');
        finite('derivativeTau', derivativeTau, { nonNegative: true });
        finite('dt', dt, { positive: true });
        this.kp = kp;
        this.ki = ki;
        this.kd = kd;
        this.setpoint = setpoint;
        this.outputMin = outputMin;
        this.outputMax = outputMax;
        this.integralMin = integralMin;
        this.integralMax = integralMax;
        this.derivativeTau = derivativeTau;
        this.dt = dt;
        this.reset();
    }

    reset({ setpoint = this.setpoint } = {}) {
        finite('setpoint', setpoint);
        this.setpoint = setpoint;
        this.integral = 0;
        this.derivative = 0;
        this.previousMeasurement = null;
        this.lastOutput = clamp(0, this.outputMin, this.outputMax);
        this.trace = [];
        return this;
    }

    setSetpoint(setpoint) {
        finite('setpoint', setpoint);
        this.setpoint = setpoint;
        return this;
    }

    /** Update from a measured plant output and return the command record. */
    update(measurement, dt = this.dt) {
        finite('measurement', measurement);
        finite('dt', dt, { positive: true });
        const error = this.setpoint - measurement;
        const rawDerivative = this.previousMeasurement === null ? 0
            : -(measurement - this.previousMeasurement) / dt;
        if (this.derivativeTau > 0) {
            const alpha = dt / (this.derivativeTau + dt);
            this.derivative += alpha * (rawDerivative - this.derivative);
        } else {
            this.derivative = rawDerivative;
        }
        if (this.derivative === 0) this.derivative = 0;
        const p = this.kp * error;
        const d = this.kd * this.derivative;
        const candidate = clamp(this.integral + this.ki * error * dt, this.integralMin, this.integralMax);
        const rawCandidate = p + candidate + d;
        const candidateSaturated = rawCandidate > this.outputMax || rawCandidate < this.outputMin;
        const pushingIntoSaturation = (rawCandidate > this.outputMax && error > 0)
            || (rawCandidate < this.outputMin && error < 0);
        if (!(candidateSaturated && pushingIntoSaturation)) this.integral = candidate;
        const raw = p + this.integral + d;
        const output = clamp(raw, this.outputMin, this.outputMax);
        const entry = {
            measurement, setpoint: this.setpoint, error,
            p, i: this.integral, d, derivative: this.derivative,
            raw, output,
            rounded: false,
            saturated: raw > this.outputMax || raw < this.outputMin,
            clamped: output !== raw,
        };
        this.previousMeasurement = measurement;
        this.lastOutput = output;
        this.trace.push(entry);
        return entry;
    }
}

export default PidController;
