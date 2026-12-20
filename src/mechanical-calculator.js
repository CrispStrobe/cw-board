/**
 * mechanical-calculator — LAB-24: driven-wheel mechanical calculator.
 *
 * A small decimal adding machine whose digits are physical wheels. Each wheel
 * has ten teeth (positions 0..9). Rotating a wheel from 9 to 0 lifts its carry
 * pawl; a connected carry linkage pushes the next more-significant wheel by one
 * tooth, propagating through any run of 9s. Disconnecting a linkage leaves the
 * pawl idling, so the next wheel keeps its old digit — the mechanical failure
 * mode this lab is about.
 *
 * Wheel indices follow the printed number left to right: index 0 is the most
 * significant wheel and the last index is the units wheel. A carry from wheel
 * `i` (i > 0) travels to wheel `i - 1` through the linkage at index `i - 1`.
 *
 * @module
 */

export const WHEEL_TEETH = 10;

function integerRange(name, value, min, max) {
    if (!Number.isInteger(value) || value < min || value > max) {
        throw new RangeError(`${name} must be an integer ${min}..${max}`);
    }
    return value;
}

export class MechanicalCalculator {
    constructor({ digits = 4 } = {}) {
        integerRange('digits', digits, 1, 12);
        this.digits = digits;
        this.positions = new Array(digits).fill(0);
        this.carryLinks = new Array(Math.max(0, digits - 1)).fill(true);
        this.overflow = 0;
        this.lastTrace = [];
    }

    /** Set every wheel from a digit string (e.g. '0099') or an array of digits. */
    setDigits(value) {
        const text = Array.isArray(value) ? value.join('') : String(value);
        if (!new RegExp(`^\\d{${this.digits}}$`).test(text)) {
            throw new RangeError(`expected exactly ${this.digits} decimal digits, got "${text}"`);
        }
        for (let i = 0; i < this.digits; i++) this.positions[i] = Number(text[i]);
        this.lastTrace = [];
        return this;
    }

    /** Read the visible wheel positions and the value they spell. */
    read() {
        const digits = this.positions.join('');
        return { digits, value: Number(digits), wheels: [...this.positions], overflow: this.overflow };
    }

    /** Read the linkage between wheel `fromWheel` and the next more significant wheel. */
    isCarryConnected(fromWheel) {
        integerRange('fromWheel', fromWheel, 1, this.digits - 1);
        return this.carryLinks[fromWheel - 1];
    }

    disconnectCarry(fromWheel) {
        integerRange('fromWheel', fromWheel, 1, this.digits - 1);
        this.carryLinks[fromWheel - 1] = false;
        return this;
    }

    connectCarry(fromWheel) {
        integerRange('fromWheel', fromWheel, 1, this.digits - 1);
        this.carryLinks[fromWheel - 1] = true;
        return this;
    }

    /**
     * Advance one wheel by `steps` teeth, letting each 9 -> 0 wrap propagate a
     * carry through connected linkages. Returns a trace of every wheel motion.
     */
    drive(wheelIndex, steps = 1) {
        integerRange('wheelIndex', wheelIndex, 0, this.digits - 1);
        integerRange('steps', steps, 0, 1_000_000);
        const trace = [];
        for (let step = 0; step < steps; step++) trace.push(...this._advance(wheelIndex));
        this.lastTrace = trace;
        return { ...this.read(), trace };
    }

    _advance(index) {
        const trace = [];
        const from = this.positions[index];
        const to = (from + 1) % WHEEL_TEETH;
        this.positions[index] = to;
        const wrapped = from === WHEEL_TEETH - 1;
        const event = { wheel: index, from, to, wrapped, carryTo: null, blockedBy: null };
        trace.push(event);
        if (!wrapped) return trace;

        let source = index;
        let carry = true;
        while (carry) {
            if (source === 0) {
                this.overflow++;
                trace.push({ wheel: 0, overflow: true, count: this.overflow });
                break;
            }
            carry = false;
            const linkIndex = source - 1;
            if (!this.carryLinks[linkIndex]) {
                event.blockedBy = linkIndex;
                trace.push({ fromWheel: source, toWheel: source - 1, link: linkIndex, blocked: true });
                break;
            }
            const target = source - 1;
            const before = this.positions[target];
            const after = (before + 1) % WHEEL_TEETH;
            this.positions[target] = after;
            const targetWrapped = before === WHEEL_TEETH - 1;
            const carryEvent = {
                wheel: target, from: before, to: after, wrapped: targetWrapped,
                carryTo: null, blockedBy: null, carriedFrom: source,
            };
            trace.push(carryEvent);
            if (event.carryTo === null) event.carryTo = target;
            if (targetWrapped) {
                source = target;
                carry = true;
            }
        }
        return trace;
    }

    /** Clear all wheel positions and the overflow counter; linkage settings stay. */
    reset() {
        this.positions.fill(0);
        this.overflow = 0;
        this.lastTrace = [];
        return this;
    }
}

export default MechanicalCalculator;
