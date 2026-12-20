/**
 * floating-calculator — LAB-23: teaching binary16 floating-point calculator.
 *
 * Published teaching format:
 *   binary16: 1 sign bit, 5 exponent bits (bias 15), 10 fraction bits;
 *   normal values are (-1)^sign * 1.fraction * 2^(exponent-15),
 *   subnormals are (-1)^sign * 0.fraction * 2^-14,
 *   exponent $1f with fraction 0 is ±Infinity, nonzero fraction is NaN.
 * Rounding rule: IEEE round-to-nearest, ties-to-even, with overflow to
 * signed Infinity and exact-zero cancellation producing +0.
 *
 * add()/subtract() decode both operands, align their exponents, retain exact
 * guard/tie/sticky information while rounding, and expose every intermediate
 * value in the result trace.
 *
 * @module
 */

export const FP16_FORMAT = Object.freeze({
    name: 'binary16 teaching format',
    bits: 16,
    signBits: 1,
    exponentBits: 5,
    fractionBits: 10,
    bias: 15,
    minExponent: -14,
    maxExponent: 15,
    precision: 11,
    rounding: 'roundTiesToEven',
    overflow: 'Infinity',
    subnormals: true,
});

function requireBits(bits, name = 'binary16 bits') {
    if (!Number.isInteger(bits) || bits < 0 || bits > 0xffff) {
        throw new RangeError(`${name} must be an integer 0..65535`);
    }
    return bits;
}

/** Decode one binary16 bit pattern into its fields and numeric value. */
export function decodeFp16(bits) {
    requireBits(bits);
    const sign = (bits >> 15) & 1;
    const exponentField = (bits >> 10) & 0x1f;
    const fraction = bits & 0x3ff;
    if (exponentField === 0x1f) {
        if (fraction === 0) {
            return {
                bits, sign, exponentField, fraction, kind: 'infinity',
                exponent: null, significand: null,
                value: sign ? -Infinity : Infinity,
            };
        }
        return {
            bits, sign, exponentField, fraction, kind: 'nan',
            exponent: null, significand: null, value: NaN,
        };
    }
    if (exponentField === 0) {
        if (fraction === 0) {
            return {
                bits, sign, exponentField, fraction, kind: 'zero',
                exponent: null, significand: 0,
                value: sign ? -0 : 0,
            };
        }
        return {
            bits, sign, exponentField, fraction, kind: 'subnormal',
            exponent: FP16_FORMAT.minExponent, significand: fraction,
            value: (sign ? -1 : 1) * fraction * 2 ** -24,
        };
    }
    const exponent = exponentField - FP16_FORMAT.bias;
    const significand = 1024 + fraction;
    return {
        bits, sign, exponentField, fraction, kind: 'normal',
        exponent, significand,
        value: (sign ? -1 : 1) * significand * 2 ** (exponent - 10),
    };
}

export class FloatingCalculator {
    constructor() {
        this.trace = [];
    }

    _record(operation, bitsA, bitsB, resultBits, extra = {}) {
        const result = decodeFp16(resultBits);
        const entry = {
            operation,
            operands: [bitsA, bitsB],
            resultBits,
            resultValue: result.value,
            inexact: false,
            overflow: false,
            underflow: false,
            zero: result.kind === 'zero',
            nan: result.kind === 'nan',
            infinity: result.kind === 'infinity',
            ...extra,
        };
        this.trace.push(entry);
        return entry;
    }

    _addBits(bitsA, bitsB, operation) {
        requireBits(bitsA, 'first operand');
        requireBits(bitsB, 'second operand');
        const a = decodeFp16(bitsA);
        const b = decodeFp16(bitsB);

        if (a.kind === 'nan' || b.kind === 'nan') {
            return this._record(operation, bitsA, bitsB, 0x7e00, { nan: true });
        }
        if (a.kind === 'infinity' || b.kind === 'infinity') {
            if (a.kind === 'infinity' && b.kind === 'infinity' && a.sign !== b.sign) {
                return this._record(operation, bitsA, bitsB, 0x7e00, { nan: true });
            }
            const sign = a.kind === 'infinity' ? a.sign : b.sign;
            return this._record(operation, bitsA, bitsB, (sign << 15) | 0x7c00, { infinity: true });
        }
        if (a.kind === 'zero' && b.kind === 'zero') {
            const sign = a.sign === b.sign ? a.sign : 0;
            return this._record(operation, bitsA, bitsB, sign << 15, { zero: true });
        }
        if (a.kind === 'zero') {
            return this._record(operation, bitsA, bitsB, bitsB, {
                exactCopy: 'second operand',
                exponentDelta: 0,
            });
        }
        if (b.kind === 'zero') {
            return this._record(operation, bitsA, bitsB, bitsA, {
                exactCopy: 'first operand',
                exponentDelta: 0,
            });
        }

        const minExponent = Math.min(a.exponent, b.exponent);
        const shiftA = a.exponent - minExponent;
        const shiftB = b.exponent - minExponent;
        const alignedA = (a.sign ? -1 : 1) * a.significand * 2 ** shiftA;
        const alignedB = (b.sign ? -1 : 1) * b.significand * 2 ** shiftB;
        const exactSum = alignedA + alignedB;
        const exponentDelta = Math.abs(a.exponent - b.exponent);
        const common = {
            exponentA: a.exponent,
            exponentB: b.exponent,
            exponentDelta,
            alignedSignificands: [alignedA, alignedB],
            exactSum,
            commonExponent: minExponent - 10,
            exactCancellation: false,
            guard: 0,
            tie: false,
            sticky: 0,
            roundedSignificand: 0,
            resultExponent: null,
        };
        if (exactSum === 0) {
            return this._record(operation, bitsA, bitsB, 0x0000, {
                ...common,
                exactCancellation: true,
            });
        }
        const sign = exactSum < 0 ? 1 : 0;
        const magnitude = Math.abs(exactSum);
        let p = Math.floor(Math.log2(magnitude));
        if (2 ** (p + 1) <= magnitude) p++;
        if (2 ** p > magnitude) p--;
        let exponent = p + minExponent - 10;
        let inexact = false;
        let overflow = false;

        // Subnormal result: value = fraction * 2^-24.
        if (exponent < FP16_FORMAT.minExponent) {
            const scaled = magnitude * 2 ** (minExponent + 14);
            const fraction = Math.floor(scaled);
            if (fraction >= 1024) {
                const bits = (sign << 15) | 0x0400;
                return this._record(operation, bitsA, bitsB, bits, {
                    ...common, inexact, resultExponent: -14, roundedSignificand: 1024,
                });
            }
            const out = (sign << 15) | fraction;
            return this._record(operation, bitsA, bitsB, out, {
                ...common,
                inexact,
                underflow: true,
                resultExponent: -14,
                roundedSignificand: fraction,
            });
        }

        const shift = p - 10;
        let significand;
        let guard = 0;
        let sticky = 0;
        let tie = false;
        if (shift <= 0) {
            significand = magnitude * 2 ** (-shift);
        } else {
            const unit = 2 ** shift;
            significand = Math.floor(magnitude / unit);
            const remainder = magnitude - significand * unit;
            const half = unit / 2;
            if (remainder !== 0) {
                inexact = true;
                guard = remainder >= half ? 1 : 0;
                sticky = remainder % half !== 0 ? 1 : 0;
                tie = remainder === half;
                if (remainder > half || (tie && (significand & 1) === 1)) {
                    significand++;
                }
            }
        }
        if (significand >= 2048) {
            significand = 1024;
            exponent++;
        }
        if (exponent > FP16_FORMAT.maxExponent) {
            overflow = true;
            return this._record(operation, bitsA, bitsB, (sign << 15) | 0x7c00, {
                ...common,
                guard, tie, sticky,
                inexact: true,
                overflow: true,
                roundedSignificand: 1024,
                resultExponent: exponent,
            });
        }
        const exponentField = exponent + FP16_FORMAT.bias;
        const fraction = significand - 1024;
        const out = (sign << 15) | (exponentField << 10) | fraction;
        return this._record(operation, bitsA, bitsB, out, {
            ...common,
            guard,
            tie,
            sticky,
            inexact,
            overflow,
            roundedSignificand: significand,
            resultExponent: exponent,
        });
    }

    add(bitsA, bitsB) {
        return this._addBits(bitsA, bitsB, 'add');
    }

    subtract(bitsA, bitsB) {
        requireBits(bitsB, 'second operand');
        const negated = (bitsB ^ 0x8000) & 0xffff;
        return this._addBits(bitsA, negated, 'subtract');
    }
}

export default FloatingCalculator;
