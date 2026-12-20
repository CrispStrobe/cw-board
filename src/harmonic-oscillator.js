/**
 * harmonic-oscillator — LAB-26: two coupled integrators with feedback.
 *
 * The position integrator integrates velocity to position; the velocity
 * integrator integrates acceleration to velocity. The feedback around both
 * pairs sets the spring coefficient (-omega^2 * x) and, optionally, a damping
 * coefficient (-2 * damping * omega * v). Advancing the velocity integrator
 * before the position integrator is the symplectic (semi-implicit) Euler
 * schedule for this system, so a conservative oscillator keeps its amplitude
 * over many cycles instead of spiralling outward.
 *
 * For the default, undamped oscillator x'' + omega^2 x = 0:
 *     x(t) = x0 cos(omega t) + (v0 / omega) sin(omega t)
 * and period 2*pi/omega. With damping zeta < 1:
 *     x(t) = exp(-zeta omega t) (x0 cos(wd t) + ((v0 + zeta omega x0)/wd) sin(wd t))
 * where wd = omega sqrt(1 - zeta^2).
 *
 * @module
 */
import { Integrator } from './differential-solver.js';

function finite(name, value, { positive = false, nonNegative = false } = {}) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new RangeError(`${name} must be a finite number`);
    }
    if (positive && value <= 0) throw new RangeError(`${name} must be positive`);
    if (nonNegative && value < 0) throw new RangeError(`${name} must be non-negative`);
    return value;
}

function validDamping(value) {
    finite('damping', value, { nonNegative: true });
    if (value >= 1) throw new RangeError('damping must be below 1 for an underdamped oscillator');
    return value;
}

export class HarmonicOscillator {
    constructor({
        omega = 2 * Math.PI, damping = 0, initialPosition = 1, initialVelocity = 0,
        dt = 0.005, limit = Infinity,
    } = {}) {
        finite('omega', omega, { positive: true });
        validDamping(damping);
        finite('initialPosition', initialPosition);
        finite('initialVelocity', initialVelocity);
        finite('dt', dt, { positive: true });
        this.omega = omega;
        this.damping = damping;
        this.initialPosition = initialPosition;
        this.initialVelocity = initialVelocity;
        this.dt = dt;
        this.limit = limit;
        this.time = 0;
        this.position = new Integrator({ initial: initialPosition, limit, time: 0 });
        this.velocity = new Integrator({ initial: initialVelocity, limit, time: 0 });
        this.trace = [];
        this._push({ time: 0, position: initialPosition, velocity: initialVelocity, acceleration: null });
    }

    get period() { return 2 * Math.PI / this.omega; }
    get angularFrequency() { return this.omega; }
    get x() { return this.position.output; }
    get v() { return this.velocity.output; }
    get saturated() { return this.position.saturated || this.velocity.saturated || this.position.saturationCount > 0 || this.velocity.saturationCount > 0; }
    get saturationCount() { return this.position.saturationCount + this.velocity.saturationCount; }

    _push(entry) { this.trace.push(entry); }

    /** Change the damping feedback coefficient between runs. */
    setDamping(damping) {
        this.damping = validDamping(damping);
        return this;
    }

    /** Exact analytic position for constant coefficients from t=0. */
    analyticAt(time = this.time) {
        finite('time', time);
        const zeta = this.damping;
        const wd = this.omega * Math.sqrt(1 - zeta * zeta);
        if (zeta === 0) {
            return this.initialPosition * Math.cos(this.omega * time)
                + (this.initialVelocity / this.omega) * Math.sin(this.omega * time);
        }
        const envelope = Math.exp(-zeta * this.omega * time);
        const sine = Math.sin(wd * time);
        return envelope * (this.initialPosition * Math.cos(wd * time)
            + ((this.initialVelocity + zeta * this.omega * this.initialPosition) / wd) * sine);
    }

    /** Advance both coupled integrators one timestep. */
    step(dt = this.dt) {
        finite('dt', dt, { positive: true });
        const nextTime = this.time + dt;
        const acceleration = -this.omega * this.omega * this.position.output
            - 2 * this.damping * this.omega * this.velocity.output;
        const velocityStep = this.velocity.step(acceleration, dt, nextTime);
        const positionStep = this.position.step(this.velocity.output, dt, nextTime);
        this.time = nextTime;
        const sample = {
            time: nextTime,
            position: positionStep.output,
            velocity: velocityStep.output,
            acceleration,
            clamped: velocityStep.clamped || positionStep.clamped,
            saturated: velocityStep.saturated || positionStep.saturated,
        };
        this._push(sample);
        return sample;
    }

    run(duration, { dt = this.dt } = {}) {
        finite('duration', duration, { nonNegative: true });
        finite('dt', dt, { positive: true });
        const steps = Math.round(duration / dt);
        if (Math.abs(steps * dt - duration) > 1e-9) {
            throw new RangeError('duration must be an exact multiple of dt');
        }
        const start = Math.max(0, this.trace.length - 1);
        for (let i = 0; i < steps; i++) this.step(dt);
        return {
            duration, dt, steps, time: this.time,
            finalPosition: this.x, finalVelocity: this.v,
            samples: this.trace.slice(start), trace: this.trace,
            saturated: this.saturationCount > 0, saturationCount: this.saturationCount,
        };
    }

    reset({ initialPosition = this.initialPosition, initialVelocity = this.initialVelocity,
        damping = this.damping, dt = this.dt, omega = this.omega } = {}) {
        finite('omega', omega, { positive: true });
        validDamping(damping);
        finite('initialPosition', initialPosition);
        finite('initialVelocity', initialVelocity);
        finite('dt', dt, { positive: true });
        this.omega = omega;
        this.damping = damping;
        this.initialPosition = initialPosition;
        this.initialVelocity = initialVelocity;
        this.dt = dt;
        this.time = 0;
        this.position.reset({ initial: initialPosition, time: 0 });
        this.velocity.reset({ initial: initialVelocity, time: 0 });
        this.trace = [];
        this._push({ time: 0, position: initialPosition, velocity: initialVelocity, acceleration: null });
        return this;
    }
}

export default HarmonicOscillator;
