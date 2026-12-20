/**
 * ballistic-trajectory — LAB-27: two integrations of constant acceleration.
 *
 * A projectile is simulated with two pairs of integrators: horizontal position
 * integrates horizontal velocity (zero acceleration), and vertical position
 * integrates vertical velocity under constant downward gravity. Each position
 * step uses the midpoint velocity v + a*dt/2, so the integration is exact for
 * constant acceleration and the remaining error is only the ground-crossing
 * interpolation. Launch time is t=0 from (0, height).
 *
 * With no drag the independent reference is the textbook parabola:
 *   time of flight T = (vy0 + sqrt(vy0^2 + 2 g y0)) / g
 *   apex (t_apex = vy0 / g, y_apex = y0 + vy0^2 / (2 g))
 *   range = vx0 * T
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

export class BallisticTrajectory {
    constructor({ speed = 50, angleDeg = 45, height = 0, gravity = 9.81, dt = 0.005 } = {}) {
        finite('speed', speed, { positive: true });
        finite('angleDeg', angleDeg);
        finite('height', height, { nonNegative: true });
        finite('gravity', gravity, { positive: true });
        finite('dt', dt, { positive: true });
        this.speed = speed;
        this.angleDeg = angleDeg;
        this.height = height;
        this.gravity = gravity;
        this.dt = dt;
        this._init();
    }

    _init() {
        const rad = this.angleDeg * Math.PI / 180;
        this.vx0 = this.speed * Math.cos(rad);
        this.vy0 = this.speed * Math.sin(rad);
        this.time = 0;
        this.xPos = new Integrator({ initial: 0, time: 0 });
        this.yPos = new Integrator({ initial: this.height, time: 0 });
        this.xVel = new Integrator({ initial: this.vx0, time: 0 });
        this.yVel = new Integrator({ initial: this.vy0, time: 0 });
        this.apex = { time: this.vy0 > 0 ? this.vy0 / this.gravity : 0, x: this.vx0 * (this.vy0 > 0 ? this.vy0 / this.gravity : 0), y: this.height };
        this.landed = false;
        this.flightTime = null;
        this.range = null;
        this.trace = [{ time: 0, x: 0, y: this.height, vx: this.vx0, vy: this.vy0 }];
    }

    /** Analytic no-drag release: flight time, apex and horizontal range. */
    analytic() {
        const disc = this.vy0 * this.vy0 + 2 * this.gravity * this.height;
        const flightTime = (this.vy0 + Math.sqrt(disc)) / this.gravity;
        const apexTime = Math.max(0, this.vy0 / this.gravity);
        return {
            flightTime,
            apexTime,
            apex: this.height + this.vy0 * this.vy0 / (2 * this.gravity),
            range: this.vx0 * flightTime,
            apexX: this.vx0 * apexTime,
        };
    }

    step(dt = this.dt) {
        finite('dt', dt, { positive: true });
        if (this.landed) throw new RangeError('trajectory has already landed; reset before stepping');
        const nextTime = this.time + dt;
        const prevX = this.xPos.output, prevY = this.yPos.output;
        const ay = -this.gravity;
        // Midpoint velocity makes each constant-acceleration integration exact.
        this.xPos.step(this.xVel.output + 0.5 * 0 * dt, dt, nextTime);
        this.yPos.step(this.yVel.output + 0.5 * ay * dt, dt, nextTime);
        this.xVel.step(0, dt, nextTime);
        this.yVel.step(ay, dt, nextTime);
        this.time = nextTime;
        const x = this.xPos.output, y = this.yPos.output;
        const sample = { time: this.time, x, y, vx: this.xVel.output, vy: this.yVel.output };
        this.trace.push(sample);
        if (this.yVel.output <= 0 && y > this.apex.y) {
            this.apex = { time: this.time, x, y };
        }
        if (prevY >= 0 && y < 0) {
            const f = prevY / (prevY - y);
            this.flightTime = this.time - dt + f * dt;
            this.range = prevX + f * (x - prevX);
            this.landed = true;
            sample.landing = { time: this.flightTime, x: this.range };
        }
        return sample;
    }

    /** Advance until ground contact or maxTime; returns landing data and trace. */
    run({ maxTime = 60 } = {}) {
        finite('maxTime', maxTime, { positive: true });
        while (!this.landed && this.time < maxTime - 1e-12) this.step();
        return {
            landed: this.landed,
            flightTime: this.flightTime,
            range: this.range,
            apex: this.apex,
            time: this.time,
            trace: this.trace,
        };
    }

    reset({ speed = this.speed, angleDeg = this.angleDeg, height = this.height,
        gravity = this.gravity, dt = this.dt } = {}) {
        finite('speed', speed, { positive: true });
        finite('angleDeg', angleDeg);
        finite('height', height, { nonNegative: true });
        finite('gravity', gravity, { positive: true });
        finite('dt', dt, { positive: true });
        Object.assign(this, { speed, angleDeg, height, gravity, dt });
        this._init();
        return this;
    }
}

export default BallisticTrajectory;
