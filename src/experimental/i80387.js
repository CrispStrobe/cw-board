/*
 * The numeric unit of an 80387: registers, 80-bit arithmetic and exceptions.
 *
 * It has no bus. `execute(opcode, input)` takes the 11-bit opcode which an ESC
 * instruction passes on (the low three bits of its first byte, then ModRM) and
 * the bytes of a memory operand. It returns the bytes to store, or null.
 * The instruction and data pointers belong to the CPU, as on a real 386.
 *
 * Basic arithmetic, conversions and comparisons are exact to the bit. The
 * transcendental results are rounded correctly, where a real 387 may be off by
 * one unit in the last place. Trigonometric operands are reduced with the
 * 66-bit pi of the hardware.
 */

export class UnsupportedI80387 extends Error {}

const IE = 0x01, DE = 0x02, ZE = 0x04, OE = 0x08, UE = 0x10, PE = 0x20, SF = 0x40, ES = 0x80;
const C0 = 0x100, C1 = 0x200, C2 = 0x400, C3 = 0x4000, BUSY = 0x8000;
const CONDITIONS = C0 | C1 | C2 | C3;

const BIAS = 16383, EXPONENT_MAX = 0x7fff, WRAP = 24576;
const INTEGER_BIT = 1n << 63n, QUIET_BIT = 1n << 62n, MASK64 = (1n << 64n) - 1n;

// `denormal` marks a value converted from a denormal single or double.
const real = (sign, exp, sig, denormal = false) => ({sign, exp, sig, denormal});
const ZERO = real(0, 0, 0n), ONE = real(0, BIAS, INTEGER_BIT);
const INDEFINITE = real(1, EXPONENT_MAX, INTEGER_BIT | QUIET_BIT);
const zero = sign => real(sign, 0, 0n);
const infinity = sign => real(sign, EXPONENT_MAX, INTEGER_BIT);

const isZero = a => a.exp === 0 && a.sig === 0n;
const isDenormal = a => (a.exp === 0 && a.sig !== 0n) || a.denormal;
const isInfinity = a => a.exp === EXPONENT_MAX && a.sig === INTEGER_BIT;
const isNaN80 = a => a.exp === EXPONENT_MAX && a.sig > INTEGER_BIT;
const isSignaling = a => isNaN80(a) && !(a.sig & QUIET_BIT);
/** Pseudo-NaN, pseudo-infinity or unnormal: a 387 refuses these. */
const isUnsupported = a => a.exp !== 0 && !(a.sig & INTEGER_BIT);
const quiet = a => real(a.sign, a.exp, a.sig | QUIET_BIT);
const negated = a => real(a.sign ^ 1, a.exp, a.sig, a.denormal);

/** The weight of a value's lowest significand bit. */
const lowest = a => Math.max(a.exp, 1) - BIAS - 63;

function bitLength(value) {
    let bits = 0;
    while (value > 0xffffffffffffffffn) {
        value >>= 64n;
        bits += 64;
    }
    const high = Number(value >> 32n);
    return bits + (high ? 64 - Math.clz32(high) : 32 - Math.clz32(Number(value)));
}

const shifted = (value, by) => by >= 0 ? value << BigInt(by) : value >> BigInt(-by);

/** Drop `drop` low bits: the rounded integer, whether it is inexact and whether it went up. */
function roundOff(value, drop, sign, mode) {
    if (drop <= 0) return {value: value << BigInt(-drop), inexact: false, up: false};
    const kept = value >> BigInt(drop), rest = value - (kept << BigInt(drop));
    if (!rest) return {value: kept, inexact: false, up: false};
    const half = 1n << BigInt(drop - 1);
    const up = mode === 0 ? rest > half || (rest === half && (kept & 1n) === 1n) :
        mode === 1 ? sign === 1 : mode === 2 ? sign === 0 : false;
    return {value: up ? kept + 1n : kept, inexact: true, up};
}

const EXTENDED = {emax: 16383, emin: -16382};
const SINGLE = {bits: 24, emax: 127, emin: -126, fraction: 23, bytes: 4};
const DOUBLE = {bits: 53, emax: 1023, emin: -1022, fraction: 52, bytes: 8};

/** A nonzero finite value `sig * 2^weight` as a register. */
function normalized(sign, sig, weight) {
    const exponent = bitLength(sig) - 1 + weight;
    if (exponent < -16382) return real(sign, 0, shifted(sig, weight + 16382 + 63));
    return real(sign, exponent + BIAS, shifted(sig, weight - exponent + 63));
}

function readLittle(bytes, first, count) {
    let value = 0n;
    for (let i = count - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[first + i]);
    return value;
}

function littleEndian(value, count) {
    const bytes = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
        bytes[i] = Number(value & 0xffn);
        value >>= 8n;
    }
    return bytes;
}

export function i80387RegisterBytes({sign, exp, sig}) {
    return littleEndian((BigInt((sign << 15) | exp) << 64n) | sig, 10);
}

export function i80387Register(bytes, first = 0) {
    const high = bytes[first + 8] | (bytes[first + 9] << 8);
    return real(high >>> 15, high & 0x7fff, readLittle(bytes, first, 8));
}

// ---------------------------------------------------------------------------
// Fixed-point elementary functions. A value v stands for v / 2^width.

/** Reduction uses 66 bits of pi: pi/2 = HALF_PI / 2^65. */
const HALF_PI = 0x3243f6a8885a308d3n;

const constants = new Map();
function constant(name, width, compute) {
    const key = `${name}:${width}`;
    let value = constants.get(key);
    if (value === undefined) {
        value = compute();
        if (constants.size > 512) constants.clear();
        constants.set(key, value);
    }
    return value;
}

/** atanh(x) or, alternating, atan(x), for a small |x|. */
function arcSeries(x, width, alternate) {
    const w = BigInt(width), square = (x * x) >> w;
    let term = x, sum = x;
    for (let n = 3n, odd = true; ; n += 2n, odd = !odd) {
        term = (term * square) >> w;
        const part = term / n;
        if (!part) return sum;
        sum += alternate && odd ? -part : part;
    }
}

const inverse = (n, width) => (1n << BigInt(width)) / BigInt(n);
const ln2 = width => constant('ln2', width, () => 2n * arcSeries(inverse(3, width), width, false));
const pi = width => constant('pi', width, () => 16n * arcSeries(inverse(5, width), width, true) -
    4n * arcSeries(inverse(239, width), width, true));

/** ln(numerator / denominator), for a ratio near one. */
const lnRatio = (numerator, denominator, width) =>
    2n * arcSeries(((numerator - denominator) << BigInt(width)) / (numerator + denominator), width, false);

/** atan(x) for 0 <= x <= 1. */
function arctangent(x, width) {
    const w = BigInt(width), step = Number((x << 4n) >> w);
    if (!step) return arcSeries(x, width, true);
    const base = (BigInt(step) << w) >> 4n;
    const rest = ((x - base) << w) / ((1n << w) + ((x * base) >> w));
    return constant(`atan${step}`, width, () => step === 16 ? pi(width) / 4n :
        2n * arcSeries(halfAngle(base, width), width, true)) + arcSeries(rest, width, true);
}

/** tan(a / 2) from tan(a). */
function halfAngle(tangent, width) {
    const w = BigInt(width), one = 1n << w;
    return (tangent << w) / (one + squareRoot((one * one) + tangent * tangent));
}

function squareRoot(value) {
    if (value < 2n) return value;
    let root = 1n << BigInt((bitLength(value) + 1) >> 1);
    for (;;) {
        const next = (root + value / root) >> 1n;
        if (next >= root) return root;
        root = next;
    }
}

/** e^x - 1 for a small |x|. */
function exponentialLessOne(x, width) {
    const w = BigInt(width);
    let term = x, sum = x;
    for (let n = 2n; term > 1n || term < -1n; n++) {
        term = ((term * x) >> w) / n;
        sum += term;
    }
    return sum;
}

function sineCosine(x, width) {
    const w = BigInt(width), square = (x * x) >> w;
    let sine = x, cosine = 1n << w, term = x;
    for (let n = 2n; term; n += 2n) {
        term = ((term * square) >> w) / (n * (n + 1n));
        sine += n & 2n ? -term : term;
    }
    term = cosine;
    for (let n = 1n; term; n += 2n) {
        term = ((term * square) >> w) / (n * (n + 1n));
        cosine += n & 2n ? term : -term;
    }
    return {sine, cosine};
}

const LOAD_CONSTANTS = [
    [BIAS, 0x8000000000000000n, 0],
    // log2(10), log2(e), pi, log10(2), ln(2): the significand rounded down, and
    // whether rounding to nearest takes the next one.
    [BIAS + 1, 0xd49a784bcd1b8afen, 0], [BIAS, 0xb8aa3b295c17f0bbn, 1], [BIAS + 1, 0xc90fdaa22168c234n, 1],
    [BIAS - 2, 0x9a209a84fbcff798n, 1], [BIAS - 1, 0xb17217f7d1cf79abn, 1]
];

const ADD = 0, MULTIPLY = 1, COMPARE = 2, COMPARE_POP = 3, SUBTRACT = 4, SUBTRACT_FROM = 5, DIVIDE = 6, DIVIDE_INTO = 7;

const NO_OPERAND = Object.freeze({load: 0, store: 0});
const loads = bytes => Object.freeze({load: bytes, store: 0});
const stores = bytes => Object.freeze({load: 0, store: bytes});
const MEMORY_OPERANDS = [
    new Array(8).fill(loads(4)),
    [loads(4), null, stores(4), stores(4), 'load-environment', loads(2), 'store-environment', stores(2)],
    new Array(8).fill(loads(4)),
    [loads(4), null, stores(4), stores(4), null, loads(10), null, stores(10)],
    new Array(8).fill(loads(8)),
    [loads(8), null, stores(8), stores(8), 'restore', null, 'save', stores(2)],
    new Array(8).fill(loads(2)),
    [loads(2), null, stores(2), stores(2), loads(10), loads(8), stores(10), stores(8)]
];

/**
 * The memory operand of an 11-bit opcode: `{load, store}` in bytes, one of
 * 'load-environment', 'store-environment', 'restore' and 'save', or null for an
 * opcode which a 387 does not define.
 */
export function i80387Operand(opcode) {
    if ((opcode & 0xc0) === 0xc0) return opcode === 0x7e0 ? stores(2) : NO_OPERAND;
    return MEMORY_OPERANDS[opcode >>> 8][(opcode >>> 3) & 7];
}

/** Whether the CPU sends this opcode without waiting for BUSY# and ERROR# first. */
export function i80387SkipsWait(opcode) {
    if (opcode === 0x7e0 || (opcode >= 0x3e0 && opcode <= 0x3e4)) return true;
    if ((opcode & 0xc0) === 0xc0) return false;
    const group = opcode & 0x738;
    return group === 0x130 || group === 0x138 || group === 0x530 || group === 0x538;
}

export class I80387 {
    #registers = new Array(8).fill(ZERO);
    #empty = 0xff;
    #control = 0x37f;
    #status = 0;

    constructor() { this.reset(); }

    /** The RESET input. IE is raised and unmasked, so ERROR# tells the CPU that a 387 is present. */
    reset() {
        this.initialize();
        this.#control = 0x37e;
        this.#status = IE | ES | BUSY;
    }

    /** FNINIT, which leaves the contents of the registers. */
    initialize() {
        this.#control = 0x37f;
        this.#status = 0;
        this.#empty = 0xff;
    }

    get control() { return this.#control; }
    get status() { return this.#status; }
    /** An unmasked exception is pending. */
    get error() { return (this.#status & ES) !== 0; }

    get tag() {
        let tag = 0;
        for (let i = 0; i < 8; i++) {
            const a = this.#registers[i];
            tag |= (this.#empty & (1 << i) ? 3 : isZero(a) ? 1 :
                a.exp === 0 || a.exp === EXPONENT_MAX || isUnsupported(a) ? 2 : 0) << (2 * i);
        }
        return tag;
    }

    /** FLDENV and FRSTOR: a loaded tag only tells which registers are empty. */
    loadEnvironment({control, status, tag}) {
        this.#control = (control & 0x1f3f) | 0x40;
        this.#status = status & 0x7f7f;
        this.#empty = 0;
        for (let i = 0; i < 8; i++) if (((tag >>> (2 * i)) & 3) === 3) this.#empty |= 1 << i;
        this.#summarize();
    }

    /** FNSTENV masks every exception after the store. */
    maskExceptions() {
        this.#control |= 0x3f;
        this.#summarize();
    }

    /** The registers in stack order, as FNSAVE stores them. */
    registerBytes() {
        const bytes = new Uint8Array(80);
        for (let i = 0; i < 8; i++) bytes.set(i80387RegisterBytes(this.#registers[this.#physical(i)]), 10 * i);
        return bytes;
    }

    loadRegisterBytes(bytes, first = 0) {
        for (let i = 0; i < 8; i++) this.#registers[this.#physical(i)] = i80387Register(bytes, first + 10 * i);
    }

    saveState() {
        return {
            control: this.#control, status: this.#status, tag: this.tag, registers: [...this.registerBytes()]
        };
    }

    restoreState({control, status, tag, registers}) {
        this.loadEnvironment({control, status, tag});
        this.loadRegisterBytes(registers);
    }

    execute(opcode, input = null) {
        const first = opcode >>> 8, group = (opcode >>> 3) & 7;
        if ((opcode & 0xc0) !== 0xc0) return this.#memory(first, group, input, opcode);
        this.#registerForm(first, group, opcode & 7, opcode);
        return opcode === 0x7e0 ? littleEndian(BigInt(this.#status), 2) : null;
    }

    // -- the register stack ----------------------------------------------

    #physical(i) { return ((this.#status >>> 11) + i) & 7; }
    #isEmpty(i) { return (this.#empty & (1 << this.#physical(i))) !== 0; }
    #get(i) { return this.#registers[this.#physical(i)]; }

    #set(i, value) {
        const index = this.#physical(i);
        this.#registers[index] = value;
        this.#empty &= ~(1 << index);
    }

    #move(by) { this.#status = (this.#status & ~0x3800) | ((((this.#status >>> 11) + by) & 7) << 11); }

    #pop() {
        this.#empty |= 1 << this.#physical(0);
        this.#move(1);
    }

    #push(value) {
        this.#move(-1);
        this.#set(0, value);
    }

    // -- exceptions ------------------------------------------------------

    #summarize() {
        const pending = this.#status & ~this.#control & 0x3f;
        this.#status = pending ? this.#status | ES | BUSY : this.#status & ~(ES | BUSY);
    }

    /** Record these exceptions; true if one of them is unmasked. */
    #raise(flags) {
        this.#status |= flags;
        this.#summarize();
        return (flags & ~this.#control & 0x3f) !== 0;
    }

    #condition(bits) { this.#status = (this.#status & ~CONDITIONS) | bits; }
    #clearC1() { this.#status &= ~C1; }

    /** A stack fault; true if the masked response follows. */
    #stackFault(overflow) {
        this.#status = overflow ? this.#status | C1 : this.#status & ~C1;
        return !this.#raise(IE | SF);
    }

    #invalid() { return this.#raise(IE) ? null : INDEFINITE; }

    // -- rounding --------------------------------------------------------

    get #mode() { return (this.#control >>> 10) & 3; }
    get #precision() { return [24, 64, 53, 64][(this.#control >>> 8) & 3]; }

    /**
     * Round the nonzero `sig * 2^weight` to a register. `sticky` stands for
     * something below the lowest bit.
     */
    #round(sign, sig, weight, {sticky = false, bits = 64, flags = 0} = {}) {
        const rounded = this.#fit(sign, sig, weight, sticky, bits, EXTENDED);
        this.#status = rounded.up ? this.#status | C1 : this.#status & ~C1;
        this.#raise(rounded.flags | flags);
        if (rounded.infinite) return infinity(sign);
        return rounded.value ? normalized(sign, rounded.value, rounded.weight) : zero(sign);
    }

    #fit(sign, sig, weight, sticky, bits, {emax, emin}) {
        if (sticky) {
            const widen = Math.max(0, bits + 2 - bitLength(sig)) + 1;
            sig = (sig << BigInt(widen)) | 1n;
            weight -= widen;
        }
        const mode = this.#mode, exponent = bitLength(sig) - 1 + weight;
        let target = exponent - (bits - 1);
        let {value, inexact, up} = roundOff(sig, target - weight, sign, mode);
        const result = bitLength(value) - 1 + target;
        let flags = inexact ? PE : 0;
        const registers = emax === 16383;
        if (result > emax) {
            if (!(this.#control & OE)) {
                // Too large even for the wrapped exponent only after FSCALE.
                if (!registers) return {flags: OE, value: null};
                if (result - WRAP > emax) return {flags: OE | PE, infinite: true, up: true};
                return {flags: flags | OE, value, weight: target - WRAP, up};
            }
            const infinite = mode === 0 || (mode === 1 ? sign === 1 : mode === 2 && sign === 0);
            return {
                flags: OE | PE, infinite, up: infinite,
                value: (1n << BigInt(bits)) - 1n, weight: emax - (bits - 1)
            };
        }
        if (result < emin) {
            if (!(this.#control & UE)) {
                if (!registers) return {flags: UE, value: null};
                if (result + WRAP < emin) return {flags: UE | PE, value: 0n, weight: 0, up: false};
                return {flags: flags | UE, value, weight: target + WRAP, up};
            }
            target = emin - (bits - 1);
            ({value, inexact, up} = roundOff(sig, target - weight, sign, mode));
            flags = inexact ? UE | PE : 0;
        }
        return {flags, value, weight: target, up};
    }

    // -- arithmetic ------------------------------------------------------

    /** The NaN which two operands leave, or null after an unmasked exception. */
    #propagate(a, b) {
        if (isSignaling(a) || isSignaling(b)) {
            if (this.#raise(IE)) return null;
        }
        if (!isNaN80(b)) return quiet(a);
        if (!isNaN80(a)) return quiet(b);
        if (isSignaling(a) !== isSignaling(b)) return isSignaling(a) ? b : a;
        const left = quiet(a), right = quiet(b);
        if (left.sig !== right.sig) return left.sig > right.sig ? left : right;
        return left.sign <= right.sign ? left : right;
    }

    /** Refuse unsupported operands and pass NaNs on; undefined means neither applies. */
    #special(a, b = a) {
        if (isUnsupported(a) || isUnsupported(b)) return this.#invalid();
        if (isNaN80(a) || isNaN80(b)) return this.#propagate(a, b);
        return undefined;
    }

    /** Signal a denormal operand; true if that is unmasked. */
    #denormal(a, b = a) { return (isDenormal(a) || isDenormal(b)) && this.#raise(DE); }

    #arithmetic(operation, a, b) {
        const special = this.#special(a, b);
        if (special !== undefined) return special;
        switch (operation) {
            case ADD: return this.#add(a, b);
            case SUBTRACT: return this.#add(a, negated(b));
            case SUBTRACT_FROM: return this.#add(b, negated(a));
            case MULTIPLY: return this.#multiply(a, b);
            case DIVIDE: return this.#divide(a, b);
            default: return this.#divide(b, a);
        }
    }

    #add(a, b) {
        if (isInfinity(a) || isInfinity(b)) {
            if (isInfinity(a) && isInfinity(b) && a.sign !== b.sign) return this.#invalid();
            return this.#denormal(a, b) ? null : isInfinity(a) ? a : b;
        }
        if (this.#denormal(a, b)) return null;
        const down = this.#mode === 1 ? 1 : 0;
        if (isZero(a) && isZero(b)) return zero(a.sign === b.sign ? a.sign : down);
        const bits = this.#precision;
        if (isZero(a)) return this.#round(b.sign, b.sig, lowest(b), {bits});
        if (isZero(b)) return this.#round(a.sign, a.sig, lowest(a), {bits});
        if (lowest(a) < lowest(b)) [a, b] = [b, a];
        const distance = lowest(a) - lowest(b);
        let weight, sum;
        const signed = value => value.sign ? -value.sig : value.sig;
        if (distance > 130) {
            // The smaller operand only decides the rounding.
            weight = lowest(a) - 130;
            sum = (signed(a) << 130n) + (b.sign ? -1n : 1n);
        } else {
            weight = lowest(b);
            sum = (signed(a) << BigInt(distance)) + signed(b);
        }
        if (!sum) return zero(down);
        return this.#round(sum < 0n ? 1 : 0, sum < 0n ? -sum : sum, weight, {bits});
    }

    #multiply(a, b) {
        const sign = a.sign ^ b.sign;
        if (isInfinity(a) || isInfinity(b)) {
            if (isZero(a) || isZero(b)) return this.#invalid();
            return this.#denormal(a, b) ? null : infinity(sign);
        }
        if (this.#denormal(a, b)) return null;
        if (isZero(a) || isZero(b)) return zero(sign);
        return this.#round(sign, a.sig * b.sig, lowest(a) + lowest(b), {bits: this.#precision});
    }

    #divide(a, b) {
        const sign = a.sign ^ b.sign;
        if (isInfinity(a)) {
            if (isInfinity(b)) return this.#invalid();
            return this.#denormal(b) ? null : infinity(sign);
        }
        if (isInfinity(b)) return this.#denormal(a) ? null : zero(sign);
        if (isZero(b)) {
            if (isZero(a)) return this.#invalid();
            return this.#raise(ZE) ? null : infinity(sign);
        }
        if (this.#denormal(a, b)) return null;
        if (isZero(a)) return zero(sign);
        const widen = 130 - bitLength(a.sig) + bitLength(b.sig);
        const dividend = a.sig << BigInt(widen), quotient = dividend / b.sig;
        return this.#round(sign, quotient, lowest(a) - lowest(b) - widen,
            {sticky: quotient * b.sig !== dividend, bits: this.#precision});
    }

    #squareRoot(a) {
        const special = this.#special(a);
        if (special !== undefined) return special;
        if (isZero(a)) return a;
        if (a.sign) return this.#invalid();
        if (isInfinity(a)) return a;
        if (this.#denormal(a)) return null;
        let weight = lowest(a), widen = 200 - bitLength(a.sig);
        if ((weight - widen) & 1) widen++;
        const value = a.sig << BigInt(widen), root = squareRoot(value);
        return this.#round(0, root, (weight - widen) / 2, {sticky: root * root !== value, bits: this.#precision});
    }

    /** Set C3, C2 and C0; false if an unmasked exception stops the instruction. */
    #compare(a, b, unordered = false) {
        const nan = isNaN80(a) || isNaN80(b), refused = isUnsupported(a) || isUnsupported(b);
        this.#clearC1();
        if (nan || refused) {
            const invalid = refused || !unordered || isSignaling(a) || isSignaling(b);
            this.#condition(C3 | C2 | C0);
            return !(invalid && this.#raise(IE));
        }
        const order = this.#order(a, b);
        this.#condition(order === 0 ? C3 : order < 0 ? C0 : 0);
        return !this.#denormal(a, b);
    }

    #order(a, b) {
        if (isZero(a) && isZero(b)) return 0;
        if (a.sign !== b.sign) return a.sign ? -1 : 1;
        const exponent = Math.max(a.exp, 1) - Math.max(b.exp, 1);
        const larger = exponent || (a.sig === b.sig ? 0 : a.sig > b.sig ? 1 : -1);
        return a.sign ? -larger : larger;
    }

    // -- memory forms ----------------------------------------------------

    #memory(first, group, input, opcode) {
        const operand = i80387Operand(opcode);
        if (operand === null || typeof operand === 'string') {
            throw new UnsupportedI80387(`80387 opcode ${opcode.toString(16)} has no plain operand`);
        }
        if (operand.load && input?.length !== operand.load) throw new TypeError(`expected ${operand.load} operand bytes`);
        if (!(first & 1)) {
            this.#combineMemory(group, input, first);
            return null;
        }
        switch (opcode & 0x738) {
            case 0x100: this.#load(this.#fromFormat(input, SINGLE), true); return null;
            case 0x500: this.#load(this.#fromFormat(input, DOUBLE), true); return null;
            case 0x328: this.#load(i80387Register(input)); return null;
            case 0x300: case 0x700: case 0x728: this.#load(this.#fromInteger(input)); return null;
            case 0x720: this.#load(this.#fromDecimal(input)); return null;
            case 0x110: return this.#storeReal(SINGLE, false);
            case 0x118: return this.#storeReal(SINGLE, true);
            case 0x510: return this.#storeReal(DOUBLE, false);
            case 0x518: return this.#storeReal(DOUBLE, true);
            case 0x338: return this.#storeRegister();
            case 0x310: return this.#storeInteger(4, false);
            case 0x318: return this.#storeInteger(4, true);
            case 0x710: return this.#storeInteger(2, false);
            case 0x718: return this.#storeInteger(2, true);
            case 0x738: return this.#storeInteger(8, true);
            case 0x730: return this.#storeDecimal();
            case 0x128:
                this.#control = (input[0] | (input[1] << 8)) & 0x1f3f | 0x40;
                this.#summarize();
                return null;
            case 0x138: return littleEndian(BigInt(this.#control), 2);
            default: return littleEndian(BigInt(this.#status), 2);
        }
    }

    /** A single or double operand with its own exponent range. */
    #fromFormat(bytes, {fraction, emax, bytes: size}) {
        const value = readLittle(bytes, 0, size), sign = Number(value >> BigInt(8 * size - 1));
        const exponent = Number(value >> BigInt(fraction)) & (2 * emax + 1);
        const low = value & ((1n << BigInt(fraction)) - 1n);
        if (exponent === 2 * emax + 1) return real(sign, EXPONENT_MAX, INTEGER_BIT | (low << BigInt(63 - fraction)));
        if (!exponent) {
            if (!low) return zero(sign);
            const {exp, sig} = normalized(sign, low, 1 - emax - fraction);
            return real(sign, exp, sig, true);
        }
        return normalized(sign, low | (1n << BigInt(fraction)), exponent - emax - fraction);
    }

    #fromInteger(bytes) {
        const value = BigInt.asIntN(8 * bytes.length, readLittle(bytes, 0, bytes.length));
        if (!value) return ZERO;
        return normalized(value < 0n ? 1 : 0, value < 0n ? -value : value, 0);
    }

    #fromDecimal(bytes) {
        let value = 0n;
        for (let i = 8; i >= 0; i--) value = value * 100n + BigInt((bytes[i] >>> 4) * 10 + (bytes[i] & 15));
        const sign = bytes[9] >>> 7;
        return value ? normalized(sign, value, 0) : zero(sign);
    }

    #load(value, short = false) {
        if (!this.#isEmpty(7)) {
            if (this.#stackFault(true)) this.#push(INDEFINITE);
            return;
        }
        this.#clearC1();
        // Only the shorter formats convert, which quiets a signaling NaN. An
        // unmasked denormal operand is loaded all the same.
        const signaling = short && isSignaling(value);
        if (signaling && this.#raise(IE)) return;
        if (value.denormal) this.#raise(DE);
        this.#push(signaling ? quiet(value) : real(value.sign, value.exp, value.sig));
    }

    /** ST(0) = ST(0) op memory, or a comparison. */
    #combineMemory(group, input, first) {
        const b = first === 0 ? this.#fromFormat(input, SINGLE) : first === 4 ? this.#fromFormat(input, DOUBLE) :
            this.#fromInteger(input);
        this.#clearC1();
        const compares = group === COMPARE || group === COMPARE_POP;
        if (this.#isEmpty(0)) {
            if (compares) this.#condition(C3 | C2 | C0);
            if (!this.#stackFault(false)) return;
            if (!compares) this.#set(0, INDEFINITE);
        } else {
            const a = this.#get(0);
            if (compares) {
                if (!this.#compare(a, b)) return;
            } else {
                const result = this.#arithmetic(group, a, b);
                if (result === null) return;
                this.#set(0, result);
            }
        }
        if (group === COMPARE_POP) this.#pop();
    }

    /** The operand of a store, or null after an unmasked stack fault. */
    #stored() {
        if (!this.#isEmpty(0)) {
            this.#clearC1();
            return this.#get(0);
        }
        return this.#stackFault(false) ? INDEFINITE : null;
    }

    #storeReal(format, pop) {
        let a = this.#stored();
        if (a === null) return null;
        const {bits, emax, fraction, bytes} = format;
        const assemble = (sign, exponent, low) => littleEndian(
            (((BigInt(sign) << BigInt(8 * bytes - 1 - fraction)) | BigInt(exponent)) << BigInt(fraction)) | low, bytes);
        const top = 2 * emax + 1, fractionMask = (1n << BigInt(fraction)) - 1n;
        if (isUnsupported(a)) {
            if (this.#raise(IE)) return null;
            a = INDEFINITE;
        }
        let output;
        if (isNaN80(a)) {
            if (isSignaling(a) && this.#raise(IE)) return null;
            output = assemble(a.sign, top, (quiet(a).sig >> BigInt(63 - fraction)) & fractionMask);
        } else if (isInfinity(a)) output = assemble(a.sign, top, 0n);
        else if (isZero(a)) output = assemble(a.sign, 0, 0n);
        else {
            const {flags, value, weight, up, infinite} = this.#fit(a.sign, a.sig, lowest(a), false, bits, format);
            if (up) this.#status |= C1;
            this.#raise(flags);
            if (value === null) return null;
            if (infinite) output = assemble(a.sign, top, 0n);
            else {
                const exponent = value ? bitLength(value) - 1 + weight : format.emin - 1;
                output = exponent < format.emin ? assemble(a.sign, 0, value) :
                    assemble(a.sign, exponent + emax, shifted(value, weight - exponent + fraction) & fractionMask);
            }
        }
        if (pop) this.#pop();
        return output;
    }

    #storeRegister() {
        const a = this.#stored();
        if (a === null) return null;
        this.#pop();
        return i80387RegisterBytes(a);
    }

    /** A finite value rounded to an integer with its sign and exceptions. */
    #integer(a) {
        const drop = -lowest(a);
        // Everything below a quarter rounds alike.
        const {value, inexact, up} = drop > 70 ? roundOff(a.sig ? 1n : 0n, 7, a.sign, this.#mode) :
            roundOff(a.sig, drop, a.sign, this.#mode);
        return {value, inexact, up};
    }

    #storeWhole(limit, indefinite, encode, pop) {
        const a = this.#stored();
        if (a === null) return null;
        let output = indefinite;
        if (this.#isEmpty(0)) {
            // The stack fault has already been recorded.
        } else if (a.exp === EXPONENT_MAX || isUnsupported(a) || a.exp > BIAS + 64) {
            if (this.#raise(IE)) return null;
        } else {
            const {value, inexact, up} = this.#integer(a);
            if (value > limit(a.sign)) {
                if (this.#raise(IE)) return null;
            } else {
                output = encode(a.sign, value);
                if (up) this.#status |= C1;
                if (inexact) this.#raise(PE);
            }
        }
        if (pop) this.#pop();
        return output;
    }

    #storeInteger(bytes, pop) {
        const smallest = 1n << BigInt(8 * bytes - 1);
        return this.#storeWhole(sign => sign ? smallest : smallest - 1n, littleEndian(smallest, bytes),
            (sign, value) => littleEndian(BigInt.asUintN(8 * bytes, sign ? -value : value), bytes), pop);
    }

    #storeDecimal() {
        return this.#storeWhole(() => 10n ** 18n - 1n, Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0xc0, 0xff, 0xff),
            (sign, value) => {
                const bytes = new Uint8Array(10);
                for (let i = 0; i < 9; i++) {
                    const pair = Number(value % 100n);
                    bytes[i] = (Math.floor(pair / 10) << 4) | (pair % 10);
                    value /= 100n;
                }
                bytes[9] = sign << 7;
                return bytes;
            }, true);
    }

    // -- register forms --------------------------------------------------

    #registerForm(first, group, i, opcode) {
        switch (first) {
            case 0: return this.#combine(group, 0, 0, i, group === COMPARE_POP ? 1 : 0);
            case 4:
                // These two encodings compare like D8.
                if (group === COMPARE || group === COMPARE_POP) return this.#combine(group, 0, 0, i, group - COMPARE);
                return this.#combine(group < 4 ? group : group ^ 1, i, i, 0, 0);
            case 6:
                if (group === COMPARE) return this.#combine(COMPARE, 0, 0, i, 1);
                if (group === COMPARE_POP) {
                    if (i === 1) return this.#combine(COMPARE, 0, 0, 1, 2);
                    break;
                }
                return this.#combine(group < 4 ? group : group ^ 1, i, i, 0, 1);
            case 1:
                if (group === 0) return this.#duplicate(i);
                if (group === 1) return this.#exchange(i);
                if (group === 2 && i === 0) return undefined;
                if (group === 3) {
                    // Unlike FSTP, this encoding does not refuse an empty register.
                    if (!this.#isEmpty(0)) return this.#copy(i, true);
                    this.#clearC1();
                    return this.#pop();
                }
                if (group > 3) return this.#single(opcode & 0x1f, opcode);
                break;
            case 2:
                if (opcode === 0x2e9) return this.#combine(COMPARE, 0, 0, 1, 2, true);
                break;
            case 3:
                // The 8087 interrupt controls and the 287's FSETPM do nothing.
                if (opcode === 0x3e0 || opcode === 0x3e1 || opcode === 0x3e4) return undefined;
                if (opcode === 0x3e2) {
                    this.#status &= ~(0xff | BUSY);
                    return undefined;
                }
                if (opcode === 0x3e3) return this.initialize();
                break;
            case 5:
                if (group === 0) {
                    this.#clearC1();
                    this.#empty |= 1 << this.#physical(i);
                    return undefined;
                }
                if (group === 1) return this.#exchange(i);
                if (group === 2 || group === 3) return this.#copy(i, group === 3);
                if (group === 4 || group === 5) return this.#combine(COMPARE, 0, 0, i, group - 4, true);
                break;
            default:
                if (opcode === 0x7e0) return undefined;
                if (group === 0) {
                    this.#clearC1();
                    this.#empty |= 1 << this.#physical(i);
                    this.#pop();
                    return undefined;
                }
                if (group === 1) return this.#exchange(i);
                if (group === 2 || group === 3) return this.#copy(i, true);
        }
        throw new UnsupportedI80387(`80387 opcode ${opcode.toString(16)} is not defined`);
    }

    /** ST(target) = ST(left) op ST(right), or a comparison, and then pops. */
    #combine(operation, target, left, right, pops, unordered = false) {
        const compares = operation === COMPARE || operation === COMPARE_POP;
        this.#clearC1();
        if (this.#isEmpty(left) || this.#isEmpty(right)) {
            if (compares) this.#condition(C3 | C2 | C0);
            if (!this.#stackFault(false)) return;
            if (!compares) this.#set(target, INDEFINITE);
        } else if (compares) {
            if (!this.#compare(this.#get(left), this.#get(right), unordered)) return;
        } else {
            const result = this.#arithmetic(operation, this.#get(left), this.#get(right));
            if (result === null) return;
            this.#set(target, result);
        }
        while (pops--) this.#pop();
    }

    #duplicate(i) {
        if (this.#isEmpty(i) || !this.#isEmpty(7)) {
            if (this.#stackFault(!this.#isEmpty(i))) this.#push(INDEFINITE);
        } else {
            this.#clearC1();
            this.#push(this.#get(i));
        }
    }

    #exchange(i) {
        this.#clearC1();
        if (this.#isEmpty(0) || this.#isEmpty(i)) {
            if (!this.#stackFault(false)) return;
            if (this.#isEmpty(0)) this.#set(0, INDEFINITE);
            if (this.#isEmpty(i)) this.#set(i, INDEFINITE);
        }
        const a = this.#get(0);
        this.#set(0, this.#get(i));
        this.#set(i, a);
    }

    #copy(i, pop) {
        const a = this.#stored();
        if (a === null) return;
        this.#set(i, a);
        if (pop) this.#pop();
    }

    #single(operation, opcode) {
        if (operation >= 0x08 && operation <= 0x0e) return this.#loadConstant(operation - 8);
        this.#clearC1();
        switch (operation) {
            case 0x05: return this.#examine();
            case 0x16: return this.#move(-1);
            case 0x17: return this.#move(1);
            case 0x02: case 0x03: case 0x06: case 0x07: case 0x0f:
                throw new UnsupportedI80387(`80387 opcode ${opcode.toString(16)} is not defined`);
            default:
        }
        const second = operation === 0x11 || operation === 0x13 || operation === 0x15 || operation === 0x18 ||
            operation === 0x19 || operation === 0x1d;
        const pushes = operation === 0x12 || operation === 0x14 || operation === 0x1b;
        const pops = operation === 0x11 || operation === 0x13 || operation === 0x19;
        // A set C2 will mean that the operand was not reduced completely.
        if (operation === 0x15 || operation === 0x18 || (pushes && operation !== 0x14) || operation >= 0x1e) {
            this.#status &= ~C2;
        }
        if (this.#isEmpty(0) || (second && this.#isEmpty(1))) {
            if (operation === 0x04) this.#condition(C3 | C2 | C0);
            if (!this.#stackFault(false)) return undefined;
            if (operation === 0x04) return undefined;
            if (pops) {
                this.#set(1, INDEFINITE);
                this.#pop();
            } else {
                this.#set(0, INDEFINITE);
                if (pushes) this.#push(INDEFINITE);
            }
            return undefined;
        }
        if (pushes && !this.#isEmpty(7)) {
            if (this.#stackFault(true)) {
                this.#set(0, INDEFINITE);
                this.#push(INDEFINITE);
            }
            return undefined;
        }
        const a = this.#get(0), b = second ? this.#get(1) : null;
        let result;
        switch (operation) {
            case 0x00: result = negated(a); break;
            case 0x01: result = real(0, a.exp, a.sig); break;
            case 0x04: this.#compare(a, ZERO); return undefined;
            case 0x10: result = this.#powerLessOne(a); break;
            case 0x11: result = this.#logarithm(a, b, false); break;
            case 0x12: return this.#tangent(a);
            case 0x13: result = this.#arctangent(b, a); break;
            case 0x14: return this.#extract(a);
            case 0x15: result = this.#remainder(a, b, true); break;
            case 0x18: result = this.#remainder(a, b, false); break;
            case 0x19: result = this.#logarithm(a, b, true); break;
            case 0x1a: result = this.#squareRoot(a); break;
            case 0x1b: return this.#sineAndCosine(a);
            case 0x1c: result = this.#toWhole(a); break;
            case 0x1d: result = this.#scale(a, b); break;
            default: result = this.#trigonometric(a, operation === 0x1e ? 'sine' : 'cosine');
        }
        if (result === null) return undefined;
        if (pops) this.#pop();
        this.#set(0, result);
        return undefined;
    }

    #loadConstant(index) {
        if (!this.#isEmpty(7)) {
            if (this.#stackFault(true)) this.#push(INDEFINITE);
            return;
        }
        this.#clearC1();
        if (index === 6) return void this.#push(ZERO);
        const [exponent, down, nearest] = LOAD_CONSTANTS[index], mode = this.#mode;
        const up = index > 0 && (mode === 0 ? nearest : mode === 2 ? 1 : 0);
        this.#push(real(0, exponent, down + BigInt(up)));
    }

    #examine() {
        const a = this.#get(0);
        const kind = this.#isEmpty(0) ? C3 | C0 : isUnsupported(a) ? 0 : isNaN80(a) ? C0 : isInfinity(a) ? C2 | C0 :
            isZero(a) ? C3 : a.exp === 0 ? C3 | C2 : C2;
        this.#condition(kind | (a.sign ? C1 : 0));
    }

    #toWhole(a) {
        const special = this.#special(a);
        if (special !== undefined) return special;
        if (isInfinity(a) || isZero(a)) return a;
        if (this.#denormal(a)) return null;
        if (lowest(a) >= 0) return a;
        const {value, inexact, up} = this.#integer(a);
        if (up) this.#status |= C1;
        if (inexact) this.#raise(PE);
        return value ? normalized(a.sign, value, 0) : zero(a.sign);
    }

    #scale(a, b) {
        const special = this.#special(a, b);
        if (special !== undefined) return special;
        if (isInfinity(b)) {
            if (b.sign ? isInfinity(a) : isZero(a)) return this.#invalid();
            if (this.#denormal(a)) return null;
            return b.sign ? zero(a.sign) : infinity(a.sign);
        }
        if (this.#denormal(a, b)) return null;
        if (isInfinity(a) || isZero(a)) return a;
        if (isZero(b) || b.exp < BIAS) return this.#round(a.sign, a.sig, lowest(a));
        const by = b.exp > BIAS + 16 ? 0x10000 : Number(b.sig >> BigInt(63 - (b.exp - BIAS)));
        return this.#round(a.sign, a.sig, lowest(a) + (b.sign ? -by : by));
    }

    #extract(a) {
        const special = this.#special(a);
        if (special !== undefined) {
            if (special === null) return;
            this.#set(0, special);
            this.#push(special);
        } else if (isInfinity(a)) {
            this.#set(0, infinity(0));
            this.#push(a);
        } else if (isZero(a)) {
            if (this.#raise(ZE)) return;
            this.#set(0, infinity(1));
            this.#push(a);
        } else {
            if (this.#denormal(a)) return;
            const exponent = bitLength(a.sig) - 1 + lowest(a);
            this.#set(0, exponent ? normalized(exponent < 0 ? 1 : 0, BigInt(Math.abs(exponent)), 0) : ZERO);
            this.#push(normalized(a.sign, a.sig, lowest(a) - exponent));
        }
    }

    /** FPREM, or FPREM1 with a quotient rounded to nearest. */
    #remainder(a, b, nearest) {
        const special = this.#special(a, b);
        if (special !== undefined) return special;
        if (isInfinity(a) || isZero(b)) return this.#invalid();
        if (this.#denormal(a, b)) return null;
        this.#status &= ~(C0 | C3);
        if (isZero(a) || isInfinity(b)) return a;
        const top = value => bitLength(value.sig) + lowest(value);
        const distance = top(a) - top(b);
        if (distance >= 64) {
            // Take off part of the quotient; the program repeats the instruction.
            const part = distance - ((distance & 31) | 32);
            const weight = Math.min(lowest(a), part + lowest(b));
            const rest = (a.sig << BigInt(lowest(a) - weight)) % (b.sig << BigInt(part + lowest(b) - weight));
            this.#status |= C2;
            return rest ? normalized(a.sign, rest, weight) : zero(a.sign);
        }
        const weight = Math.min(lowest(a), lowest(b));
        // A dividend far below the divisor stays, and its quotient is zero.
        if (distance < -2) return this.#round(a.sign, a.sig, lowest(a));
        const dividend = a.sig << BigInt(lowest(a) - weight), divisor = b.sig << BigInt(lowest(b) - weight);
        let quotient = dividend / divisor, rest = dividend - quotient * divisor, sign = a.sign;
        if (nearest && (2n * rest > divisor || (2n * rest === divisor && (quotient & 1n)))) {
            quotient++;
            rest = divisor - rest;
            sign ^= 1;
        }
        const low = Number(quotient & 7n);
        const result = rest ? this.#round(sign, rest, weight) : zero(a.sign);
        this.#status |= (low & 1 ? C1 : 0) | (low & 2 ? C3 : 0) | (low & 4 ? C0 : 0);
        return result;
    }

    // -- transcendental instructions ---------------------------------------

    /** Round a signed fixed-point result which is never exact. */
    #inexact(value, width) {
        return this.#round(value < 0n ? 1 : 0, value < 0n ? -value : value, -width, {sticky: true});
    }

    /** 2^x - 1 for |x| <= 1. */
    #powerLessOne(a) {
        const special = this.#special(a);
        if (special !== undefined) return special;
        if (isInfinity(a)) return a.sign ? real(1, BIAS, INTEGER_BIT) : a;
        if (isZero(a)) return a;
        if (this.#denormal(a)) return null;
        const exponent = bitLength(a.sig) - 1 + lowest(a);
        if (exponent >= 0) {
            // The result is undefined beyond one; the operand stays.
            this.#raise(PE);
            return a.sign && a.exp === BIAS && a.sig === INTEGER_BIT ? real(1, BIAS - 1, INTEGER_BIT) : a;
        }
        const signed = a.sign ? -a.sig : a.sig;
        if (exponent < -140) {
            const width = 200;
            return this.#round(a.sign, a.sig * ln2(width), lowest(a) - width, {sticky: true});
        }
        const width = 160 - exponent;
        const x = shifted(signed * ln2(width), lowest(a));
        return this.#inexact(exponentialLessOne(x, width), width);
    }

    /** y * log2(x), or y * log2(x + 1). */
    #logarithm(x, y, plusOne) {
        const special = this.#special(x, y);
        if (special !== undefined) return special;
        const sign = x.sign ^ y.sign;
        if (plusOne) {
            if (isInfinity(x)) {
                if (x.sign || isZero(y)) return this.#invalid();
                return this.#denormal(y) ? null : infinity(y.sign);
            }
            if (isInfinity(y)) {
                if (isZero(x)) return this.#invalid();
                return this.#denormal(x) ? null : infinity(sign);
            }
            if (this.#denormal(x, y)) return null;
            if (isZero(x) || isZero(y)) return zero(sign);
            // Beyond this the instruction is undefined; the operand stays.
            if (x.sign && x.exp >= BIAS) {
                this.#raise(PE);
                return x;
            }
            return this.#logarithmPlusOne(x, y);
        }
        if (x.sign && !isZero(x)) return this.#invalid();
        if (isInfinity(x)) {
            if (isZero(y)) return this.#invalid();
            return this.#denormal(y) ? null : infinity(y.sign);
        }
        if (isZero(x)) {
            if (isZero(y)) return this.#invalid();
            if (isInfinity(y)) return infinity(y.sign ^ 1);
            return this.#raise(ZE) ? null : infinity(y.sign ^ 1);
        }
        const order = this.#order(x, ONE);
        if (isInfinity(y)) {
            if (order === 0) return this.#invalid();
            return this.#denormal(x) ? null : infinity(order < 0 ? y.sign ^ 1 : y.sign);
        }
        if (this.#denormal(x, y)) return null;
        if (order === 0) return zero(y.sign);
        if (isZero(y)) return zero(order < 0 ? y.sign ^ 1 : y.sign);
        let exponent = bitLength(x.sig) - 1 + lowest(x);
        const sig = shifted(x.sig, 64 - bitLength(x.sig));
        const signed = value => y.sign ? -value : value;
        if (sig === INTEGER_BIT) {
            const product = signed(BigInt(exponent) * y.sig);
            // The hardware reports even an exact product as inexact.
            const result = this.#round(product < 0n ? 1 : 0, product < 0n ? -product : product, lowest(y));
            this.#raise(isDenormal(result) ? UE | PE : PE);
            return result;
        }
        let one = INTEGER_BIT;
        if (sig > 0xb504f333f9de6484n) {
            exponent++;
            one <<= 1n;
        }
        const width = 260;
        const log2 = (BigInt(exponent) << BigInt(width)) + (lnRatio(sig, one, width) << BigInt(width)) / ln2(width);
        const product = signed(log2 * y.sig);
        return this.#round(product < 0n ? 1 : 0, product < 0n ? -product : product, lowest(y) - width, {sticky: true});
    }

    #logarithmPlusOne(x, y) {
        const exponent = bitLength(x.sig) - 1 + lowest(x), sign = x.sign ^ y.sign;
        const width = 200;
        if (exponent < -140) {
            const product = ((x.sig * y.sig) << BigInt(2 * width)) / ln2(width);
            return this.#round(sign, product, lowest(x) + lowest(y) - width, {sticky: true});
        }
        const wide = width - Math.min(0, exponent), one = 1n << BigInt(-Math.min(0, lowest(x)));
        const value = lowest(x) > 0 ? x.sig << BigInt(lowest(x)) : x.sig;
        const signed = x.sign ? -value : value;
        // The series needs a ratio near one.
        let shift = Math.max(0, bitLength(one + signed) - bitLength(one));
        if (x.sign && 2n * (one + signed) < one) shift = bitLength(one + signed) - bitLength(one);
        const scaled = shift >= 0 ? one << BigInt(shift) : one >> BigInt(-shift);
        const log2 = (BigInt(shift) << BigInt(wide)) + (lnRatio(one + signed, scaled, wide) << BigInt(wide)) / ln2(wide);
        const magnitude = (log2 < 0n ? -log2 : log2) * y.sig;
        return this.#round(sign, magnitude, lowest(y) - wide, {sticky: true});
    }

    /** The angle of the point (x, y). */
    #arctangent(y, x) {
        const special = this.#special(y, x);
        if (special !== undefined) return special;
        const width = 200, {sign} = y;
        const angle = (quarters) => this.#round(sign, BigInt(quarters) * pi(width) / 4n, -width, {sticky: true});
        if (isInfinity(y)) {
            if (this.#denormal(x)) return null;
            return angle(isInfinity(x) ? (x.sign ? 3 : 1) : 2);
        }
        if (isInfinity(x) || isZero(y)) {
            if (this.#denormal(y, x)) return null;
            return x.sign ? angle(4) : zero(sign);
        }
        if (isZero(x)) return this.#denormal(y) ? null : angle(2);
        if (this.#denormal(y, x)) return null;
        const top = value => bitLength(value.sig) + lowest(value), distance = top(y) - top(x);
        if (distance < -140) {
            if (x.sign) return this.#round(sign, pi(width) - 1n, -width, {sticky: true});
            const widen = 200, quotient = (y.sig << BigInt(widen)) / x.sig;
            // The angle is a little less than the ratio.
            const exact = quotient * x.sig === y.sig << BigInt(widen);
            return this.#round(sign, exact ? quotient - 1n : quotient, lowest(y) - lowest(x) - widen, {sticky: true});
        }
        if (distance > 140) return this.#round(sign, pi(width) / 2n - (x.sign ? 0n : 1n), -width, {sticky: true});
        const wide = width + Math.abs(distance), weight = Math.min(lowest(y), lowest(x));
        const high = y.sig << BigInt(lowest(y) - weight), across = x.sig << BigInt(lowest(x) - weight);
        let result = high <= across ? arctangent((high << BigInt(wide)) / across, wide) :
            pi(wide) / 2n - arctangent((across << BigInt(wide)) / high, wide);
        if (x.sign) result = pi(wide) - result;
        return this.#round(sign, result, -wide, {sticky: true});
    }

    /** The sine and cosine of a finite angle below 2^63 as signed fixed-point numbers. */
    #angle(a) {
        const exponent = bitLength(a.sig) - 1 + lowest(a);
        const scale = Math.max(65, -lowest(a));
        const angle = a.sig << BigInt(lowest(a) + scale), quarter = HALF_PI << BigInt(scale - 65);
        let turns = angle / quarter, rest = angle - turns * quarter;
        if (2n * rest > quarter) {
            turns++;
            rest -= quarter;
        }
        const small = rest ? bitLength(rest < 0n ? -rest : rest) - scale : exponent;
        const width = Math.max(scale, 170 - Math.min(0, small));
        let {sine, cosine} = sineCosine(rest << BigInt(width - scale), width);
        const quadrant = Number(turns & 3n);
        if (quadrant & 1) [sine, cosine] = [cosine, -sine];
        if (quadrant & 2) [sine, cosine] = [-sine, -cosine];
        return {sine: a.sign ? -sine : sine, cosine, width};
    }

    /** What a trigonometric instruction does before it computes: a result, or undefined. */
    #trigonometricSpecial(a) {
        const special = this.#special(a);
        if (special !== undefined) return special;
        if (isInfinity(a)) return this.#invalid();
        return undefined;
    }

    #trigonometric(a, name) {
        const special = this.#trigonometricSpecial(a);
        if (special !== undefined) return special;
        if (isZero(a)) return name === 'sine' ? a : ONE;
        if (this.#denormal(a)) return null;
        if (a.exp >= BIAS + 63) {
            this.#status |= C2;
            return null;
        }
        return this.#trigonometricValue(a, name);
    }

    #trigonometricValue(a, name) {
        // Below this the angle itself, a little smaller or larger, is the result.
        if (a.exp < BIAS - 68) {
            if (name === 'cosine') return this.#round(0, (1n << 200n) - 1n, -200, {sticky: true});
            return name === 'sine' ? this.#round(a.sign, (a.sig << 80n) - 1n, lowest(a) - 80, {sticky: true}) :
                this.#round(a.sign, a.sig, lowest(a), {sticky: true});
        }
        const {sine, cosine, width} = this.#angle(a);
        if (name === 'sine') return this.#inexact(sine, width);
        if (name === 'cosine') return this.#inexact(cosine, width);
        return this.#inexact((sine << BigInt(width)) / cosine, width);
    }

    #tangent(a) {
        const special = this.#trigonometricSpecial(a);
        if (special === null) return;
        if (special !== undefined) {
            this.#set(0, special);
            this.#push(special);
            return;
        }
        if (isZero(a)) return void this.#push(ONE);
        if (this.#denormal(a)) return;
        if (a.exp >= BIAS + 63) {
            this.#status |= C2;
            return;
        }
        this.#set(0, this.#trigonometricValue(a, 'tangent'));
        this.#push(ONE);
    }

    #sineAndCosine(a) {
        const special = this.#trigonometricSpecial(a);
        if (special === null) return;
        if (special !== undefined) {
            this.#set(0, special);
            this.#push(special);
            return;
        }
        if (isZero(a)) return void this.#push(ONE);
        if (this.#denormal(a)) return;
        if (a.exp >= BIAS + 63) {
            this.#status |= C2;
            return;
        }
        this.#set(0, this.#trigonometricValue(a, 'sine'));
        this.#push(this.#trigonometricValue(a, 'cosine'));
    }
}
