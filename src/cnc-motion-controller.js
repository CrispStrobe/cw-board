/**
 * cnc-motion-controller — LAB-31: two-axis line motion with limit inputs.
 *
 * A small CNC stepper controller. `moveTo({x, y})` plans a discrete line between
 * the current integer step position and the requested endpoint using a
 * one-axis-per-pulse Bresenham schedule. Every pulse advances one step on x or
 * y, so a completed move records exactly |dx| x-steps and |dy| y-steps and
 * lands on the requested endpoint.
 *
 * Active limit inputs stop motion toward the limit: with `xMax` active a +x
 * pulse is refused and the move halts without changing position, while a -x
 * move away from the limit is still permitted. The controller records every
 * pulse/refusal in its trace and exposes cumulative step counters.
 *
 * @module
 */

function need(condition, message) {
    if (!condition) throw new RangeError(message);
}

const LIMITS = new Set(['xMin', 'xMax', 'yMin', 'yMax']);
const AXES = new Set(['x', 'y']);

function integer(name, value) {
    need(Number.isInteger(value) && Number.isSafeInteger(value), `${name} must be a safe integer step coordinate`);
    return value;
}

function planLine(dx, dy) {
    let x = 0, y = 0;
    const ax = Math.abs(dx), ay = Math.abs(dy);
    const sequence = [];
    let err = ax - ay;
    while (x < ax || y < ay) {
        const e2 = 2 * err;
        if (e2 > -ay && x < ax) {
            err -= ay;
            x++;
            sequence.push('x');
        } else if (y < ay) {
            err += ax;
            y++;
            sequence.push('y');
        } else {
            break;
        }
    }
    return sequence;
}

export class CncMotionController {
    constructor({ limits = {} } = {}) {
        this.limits = { xMin: false, xMax: false, yMin: false, yMax: false };
        for (const [name, value] of Object.entries(limits)) this.setLimit(name, value);
        this.reset({ keepLimits: true });
    }

    setLimit(name, active) {
        need(LIMITS.has(name), `unknown limit "${name}"`);
        need(typeof active === 'boolean', `limit "${name}" must be boolean`);
        this.limits[name] = active;
        return this;
    }

    activeLimit(axis, direction) {
        need(AXES.has(axis), `unknown axis "${axis}"`);
        need(direction === -1 || direction === 1, 'direction must be -1 or 1');
        const name = `${axis}${direction > 0 ? 'Max' : 'Min'}`;
        return this.limits[name] ? name : null;
    }

    moveTo({ x, y } = {}) {
        integer('target x', x);
        integer('target y', y);
        const dx = x - this.position.x;
        const dy = y - this.position.y;
        this.target = { x, y };
        this.plan = planLine(dx, dy);
        this.planIndex = 0;
        this.moveDelta = { x: dx, y: dy };
        this.direction = { x: Math.sign(dx), y: Math.sign(dy) };
        this.plannedSteps = {
            x: Math.abs(dx), y: Math.abs(dy), total: Math.abs(dx) + Math.abs(dy),
        };
        this.moveStepCount = 0;
        this.halted = false;
        this.haltReason = null;
        this.done = this.plan.length === 0;
        return this;
    }

    /** Execute one stepper pulse, or refuse it at an active limit. */
    step() {
        if (this.done || !this.target) {
            return { axis: null, moved: false, halted: false, done: true, position: { ...this.position } };
        }
        const axis = this.plan[this.planIndex];
        const direction = this.direction[axis];
        const limit = this.activeLimit(axis, direction);
        if (limit) {
            this.halted = true;
            this.haltReason = `limit:${limit}`;
            const event = {
                axis, moved: false, halted: true, reason: this.haltReason,
                direction, limit, position: { ...this.position },
                stepCounts: { ...this.stepCounts }, done: false,
            };
            this.trace.push(event);
            return event;
        }
        const delta = direction;
        this.position[axis] += delta;
        this.stepCounts[axis]++;
        this.stepCounts.total++;
        this.moveStepCount++;
        this.planIndex++;
        this.done = this.planIndex >= this.plan.length;
        const event = {
            axis, moved: true, halted: false, reason: null,
            direction, delta, position: { ...this.position },
            stepCounts: { ...this.stepCounts },
            moveStep: this.moveStepCount,
            done: this.done,
        };
        this.trace.push(event);
        return event;
    }

    run({ maxSteps = 100000 } = {}) {
        need(Number.isInteger(maxSteps) && maxSteps >= 0, 'maxSteps must be a non-negative integer');
        const events = [];
        for (let i = 0; i < maxSteps && !this.done && !this.halted; i++) events.push(this.step());
        return {
            events,
            steps: events.length,
            halted: this.halted,
            haltReason: this.haltReason,
            done: this.done,
            final: this.state(),
        };
    }

    state() {
        return {
            position: { ...this.position },
            target: this.target ? { ...this.target } : null,
            stepCounts: { ...this.stepCounts },
            plannedSteps: this.plannedSteps ? { ...this.plannedSteps } : null,
            moveStepCount: this.moveStepCount,
            done: this.done,
            halted: this.halted,
            haltReason: this.haltReason,
            limits: { ...this.limits },
        };
    }

    reset({ keepLimits = false } = {}) {
        this.position = { x: 0, y: 0 };
        this.target = null;
        this.plan = [];
        this.planIndex = 0;
        this.moveDelta = { x: 0, y: 0 };
        this.direction = { x: 0, y: 0 };
        this.plannedSteps = null;
        this.stepCounts = { x: 0, y: 0, total: 0 };
        this.moveStepCount = 0;
        this.done = true;
        this.halted = false;
        this.haltReason = null;
        this.trace = [];
        if (!keepLimits) this.limits = { xMin: false, xMax: false, yMin: false, yMax: false };
        return this;
    }
}

export default CncMotionController;
