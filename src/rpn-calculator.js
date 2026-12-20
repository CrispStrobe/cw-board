/**
 * rpn-calculator — LAB-22: integer/stack calculator with an explicit
 * before/after trace for every operation and refusal without mutation.
 *
 * Binary operations take the top two values as (lhs, rhs) in the order the
 * user entered them: entering `7 5 -` computes 7 - 5. Underflow, divide-by-
 * zero and stack overflow return a refusal record and leave the stack exactly
 * unchanged so the caller can recover and continue.
 *
 * @module
 */

export class RpnCalculator {
    constructor({ maxDepth = 16 } = {}) {
        if (!Number.isInteger(maxDepth) || maxDepth < 2) {
            throw new RangeError('RPN maxDepth must be an integer of at least 2');
        }
        this.maxDepth = maxDepth;
        this.stack = [];
        this.trace = [];
    }

    get depth() { return this.stack.length; }
    peek() { return this.stack.length ? this.stack[this.stack.length - 1] : null; }
    snapshot() { return this.stack.slice(); }

    _record(operation, arg, before, ok, error = null) {
        const after = this.stack.slice();
        const entry = {
            index: this.trace.length,
            operation,
            arg: arg ?? null,
            before,
            after,
            ok,
            error,
        };
        this.trace.push(entry);
        return {
            ok,
            error,
            stack: after,
            value: this.stack.length ? this.stack[this.stack.length - 1] : null,
        };
    }

    enter(value) {
        const before = this.stack.slice();
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            return this._record('enter', value, before, false, 'invalid value');
        }
        if (this.stack.length >= this.maxDepth) {
            return this._record('enter', value, before, false, 'stack overflow');
        }
        this.stack.push(value);
        return this._record('enter', value, before, true);
    }

    _binary(operation, fn) {
        const before = this.stack.slice();
        if (this.stack.length < 2) {
            return this._record(operation, null, before, false, 'stack underflow');
        }
        const a = this.stack[this.stack.length - 2];
        const b = this.stack[this.stack.length - 1];
        const result = fn(a, b);
        if (typeof result !== 'number' || !Number.isFinite(result)) {
            const error = operation === 'divide' && b === 0 ? 'division by zero' : 'numeric overflow';
            return this._record(operation, null, before, false, error);
        }
        this.stack.splice(this.stack.length - 2, 2, result);
        return this._record(operation, null, before, true);
    }

    add() { return this._binary('add', (a, b) => a + b); }
    subtract() { return this._binary('subtract', (a, b) => a - b); }
    multiply() { return this._binary('multiply', (a, b) => a * b); }
    divide() { return this._binary('divide', (a, b) => a / b); }

    clear() {
        const before = this.stack.slice();
        this.stack = [];
        return this._record('clear', null, before, true);
    }
}

export default RpnCalculator;
