/**
 * differential-solver — LAB-25: analog-style integrator with feedback.
 *
 * A teaching differential-equation solver built from the two pieces every
 * analog computer patch carries: an integrator whose output is the running sum
 * of its input (y += u * dt), and a feedback wire that feeds the output back
 * through the equation's coefficient. For the first-order decay
 *
 *     dy/dt = (input - y) / timeConstant
 *
 * the feedback path is (input - output) / timeConstant, so a zero input and an
 * initial value of 1 V decay as exp(-t / timeConstant). The integrator clamps
 * at its supply limit and reports every step it saturates, which keeps a run
 * that has left the linear region visible instead of silently reporting a
 * plausible number.
 *
 * The integration rule is explicit forward Euler: each call to step() computes
 * the feedback from the present output and advances the integrator by one
 * timestep. It is deliberately simple so the timestep dependence (LAB-25) and
 * the feedback/oscillator coupling (LAB-26) are observable rather than hidden
 * inside a black-box solver.
 *
 * @module
 */

function finiteNumber(name, value, { positive = false, nonNegative = false } = {}) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new RangeError(`${name} must be a finite number`);
    }
    if (positive && value <= 0) throw new RangeError(`${name} must be positive`);
    if (nonNegative && value < 0) throw new RangeError(`${name} must be non-negative`);
    return value;
}

function positiveLimit(value) {
    if (value === Infinity) return value;
    finiteNumber('limit', value, { positive: true });
    return value;
}

const clamp = (value, limit) => value > limit ? limit : value < -limit ? -limit : value;

export class Integrator {
    constructor({ limit = Infinity, initial = 0, time = 0 } = {}) {
        this.limit = positiveLimit(limit);
        finiteNumber('initial', initial);
        this.initial = initial;
        this.output = clamp(initial, this.limit);
        this.saturationCount = 0;
        this.firstSaturationTime = null;
        this.saturated = this.output !== initial;
        this.time = time;
    }

    /** Advance the integrator by one timestep of input (units/s) * dt. */
    step(input, dt, time = this.time + dt) {
        finiteNumber('input', input);
        finiteNumber('dt', dt, { positive: true });
        finiteNumber('time', time);
        const previous = this.output;
        const raw = previous + input * dt;
        const output = clamp(raw, this.limit);
        const clamped = output !== raw;
        if (clamped) {
            this.saturationCount++;
            if (this.firstSaturationTime === null) this.firstSaturationTime = time;
        }
        this.output = output;
        this.time = time;
        this.saturated = clamped;
        return {
            previous, input, dt, time, raw, output, clamped,
            saturated: clamped, limit: this.limit,
        };
    }

    reset({ initial = this.initial, time = 0 } = {}) {
        finiteNumber('initial', initial);
        finiteNumber('time', time);
        this.initial = initial;
        this.output = clamp(initial, this.limit);
        this.saturationCount = 0;
        this.firstSaturationTime = null;
        this.saturated = this.output !== initial;
        this.time = time;
        return this;
    }
}

export class FirstOrderSolver {
    constructor({
        timeConstant = 1, initial = 1, input = 0, dt = 0.1, limit = Infinity,
    } = {}) {
        finiteNumber('timeConstant', timeConstant, { positive: true });
        finiteNumber('initial', initial);
        finiteNumber('input', input);
        finiteNumber('dt', dt, { positive: true });
        this.timeConstant = timeConstant;
        this.initial = initial;
        this.input = input;
        this.dt = dt;
        this.integrator = new Integrator({ limit, initial, time: 0 });
        this.time = 0;
        this.trace = [];
        this._push({ time: 0, value: this.integrator.output, feedback: null, clamped: false, saturated: this.integrator.saturated });
    }

    get limit() { return this.integrator.limit; }
    get value() { return this.integrator.output; }
    get saturated() { return this.integrator.saturated; }
    get saturationCount() { return this.integrator.saturationCount; }
    get firstSaturationTime() { return this.integrator.firstSaturationTime; }

    /** Exact solution for the current constant input and initial value. */
    analyticAt(time = this.time) {
        finiteNumber('time', time);
        return this.input + (this.initial - this.input) * Math.exp(-time / this.timeConstant);
    }

    _push(entry) { this.trace.push(entry); }

    /** Execute one integrator step with the feedback wire closed. */
    step(dt = this.dt) {
        finiteNumber('dt', dt, { positive: true });
        const feedback = (this.input - this.integrator.output) / this.timeConstant;
        const result = this.integrator.step(feedback, dt, this.time + dt);
        this.time += dt;
        const sample = {
            time: this.time,
            value: result.output,
            feedback,
            clamped: result.clamped,
            saturated: result.saturated,
        };
        this._push(sample);
        return sample;
    }

    /** Run for `duration` in fixed `dt` steps and return the recorded run. */
    run(duration, { dt = this.dt } = {}) {
        finiteNumber('duration', duration, { nonNegative: true });
        finiteNumber('dt', dt, { positive: true });
        const steps = Math.round(duration / dt);
        if (Math.abs(steps * dt - duration) > 1e-9) {
            throw new RangeError('duration must be an exact multiple of dt');
        }
        const start = Math.max(0, this.trace.length - 1);
        for (let i = 0; i < steps; i++) this.step(dt);
        return {
            duration, dt, steps,
            time: this.time,
            final: this.value,
            samples: this.trace.slice(start),
            trace: this.trace,
            saturated: this.integrator.saturationCount > 0,
            saturationCount: this.integrator.saturationCount,
            firstSaturationTime: this.integrator.firstSaturationTime,
            analyticFinal: this.analyticAt(this.time),
        };
    }

    reset({ initial = this.initial, input = this.input, dt = this.dt, timeConstant = this.timeConstant } = {}) {
        finiteNumber('initial', initial);
        finiteNumber('input', input);
        finiteNumber('dt', dt, { positive: true });
        finiteNumber('timeConstant', timeConstant, { positive: true });
        this.initial = initial;
        this.input = input;
        this.dt = dt;
        this.timeConstant = timeConstant;
        this.integrator.reset({ initial, time: 0 });
        this.time = 0;
        this.trace = [];
        this._push({ time: 0, value: this.integrator.output, feedback: null, clamped: false, saturated: this.integrator.saturated });
        return this;
    }
}

export default FirstOrderSolver;
