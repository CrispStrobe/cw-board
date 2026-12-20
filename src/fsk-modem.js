/**
 * fsk-modem — LAB-14: continuous-phase audio FSK modulator and a
 * per-symbol frequency receiver with an explicit tested bandwidth.
 *
 * The default profile is 100 baud with mark = 1200 Hz (bit 1) and space =
 * 2200 Hz (bit 0) at 48 kHz audio, giving 480 samples (12/22 whole cycles)
 * per symbol so a zero-crossing estimator can trace each symbol's tone
 * without tone transitions inside the measurement window.
 *
 * demodulateFsk() measures each symbol window's frequency on the audio
 * stream and classifies it as mark or space only when the measured frequency
 * lies within ±bandwidthHz of the receiver's tuned mark/space frequencies.
 * Symbols outside both passbands are reported as errors with the nearest
 * frequency error in Hz, so receiver detuning beyond the tested bandwidth
 * produces a measurable bit error count instead of silently aliasing tones.
 *
 * @module
 */

export const DEFAULT_FSK = Object.freeze({
    baud: 100,
    sampleRate: 48_000,
    markHz: 1200,
    spaceHz: 2200,
    bandwidthHz: 250,
});

function validateBits(bits) {
    if (!bits || typeof bits.length !== 'number') {
        throw new TypeError('FSK bits must be an array, Uint8Array or iterable');
    }
    const out = [];
    for (const bit of bits) {
        const value = Number(bit);
        if (value !== 0 && value !== 1) throw new RangeError('FSK bits must be 0 or 1');
        out.push(value);
    }
    return out;
}

function validateProfile(options = {}) {
    const p = { ...DEFAULT_FSK, ...options };
    if (!(Number.isFinite(p.baud) && p.baud > 0)) throw new RangeError('FSK baud must be positive');
    if (!(Number.isFinite(p.sampleRate) && p.sampleRate > 0)) {
        throw new RangeError('FSK sampleRate must be positive');
    }
    if (!(Number.isFinite(p.markHz) && p.markHz > 0) || !(Number.isFinite(p.spaceHz) && p.spaceHz > 0)) {
        throw new RangeError('FSK markHz and spaceHz must be positive');
    }
    if (!(Number.isFinite(p.bandwidthHz) && p.bandwidthHz >= 0)) {
        throw new RangeError('FSK bandwidthHz must be non-negative');
    }
    const samplesPerSymbol = Math.round(p.sampleRate / p.baud);
    if (samplesPerSymbol < 2) throw new RangeError('FSK needs at least two samples per symbol');
    return { ...p, samplesPerSymbol };
}

/** Synthesize continuous-phase FSK audio for bits (1 = mark, 0 = space). */
export function modulateFsk(bits, options = {}) {
    const sequence = validateBits(bits);
    const p = validateProfile(options);
    const samples = new Float64Array(sequence.length * p.samplesPerSymbol);
    let phase = 0;
    let pos = 0;
    for (const bit of sequence) {
        const freq = bit ? p.markHz : p.spaceHz;
        const step = 2 * Math.PI * freq / p.sampleRate;
        for (let n = 0; n < p.samplesPerSymbol; n++) {
            samples[pos++] = Math.sin(phase);
            phase += step;
            if (phase >= 2 * Math.PI) phase -= 2 * Math.PI;
        }
    }
    return samples;
}

/**
 * Estimate a tone's frequency from interpolated positive-going zero
 * crossings. A window with fewer than two crossings returns null.
 */
export function measureToneFrequency(samples, sampleRate) {
    if (!(Number.isFinite(sampleRate) && sampleRate > 0)) {
        throw new RangeError('sampleRate must be positive');
    }
    const crossings = [];
    let prev = Number(samples[0]) || 0;
    for (let i = 1; i < samples.length; i++) {
        const curr = Number(samples[i]) || 0;
        if (prev <= 0 && curr > 0) {
            const frac = prev === curr ? 0 : (-prev) / (curr - prev);
            crossings.push((i - 1) + frac);
        }
        prev = curr;
    }
    if (crossings.length < 2) return null;
    const span = crossings[crossings.length - 1] - crossings[0];
    if (!(span > 0)) return null;
    return (crossings.length - 1) * sampleRate / span;
}

/** Stateful receiver wrapper around demodulateFsk's explicit bandwidth. */
export class FskReceiver {
    constructor(options = {}) {
        this.profile = validateProfile(options);
        this.lastResult = null;
    }

    /** Demodulate audio samples into per-symbol trace and recovered bits. */
    receive(samples) {
        const p = this.profile;
        const symbolCount = Math.floor(samples.length / p.samplesPerSymbol);
        const bits = [];
        const symbols = [];
        let errors = 0;
        for (let index = 0; index < symbolCount; index++) {
            const start = index * p.samplesPerSymbol;
            const window = samples.subarray(start, start + p.samplesPerSymbol);
            const frequencyHz = measureToneFrequency(window, p.sampleRate);
            const markErrorHz = frequencyHz === null ? Infinity : Math.abs(frequencyHz - p.markHz);
            const spaceErrorHz = frequencyHz === null ? Infinity : Math.abs(frequencyHz - p.spaceHz);
            let bit = null;
            let tone = null;
            let error = false;
            let nearestErrorHz = null;
            if (markErrorHz <= p.bandwidthHz && markErrorHz <= spaceErrorHz) {
                bit = 1;
                tone = 'mark';
            } else if (spaceErrorHz <= p.bandwidthHz) {
                bit = 0;
                tone = 'space';
            } else {
                error = true;
                errors++;
                nearestErrorHz = Math.min(markErrorHz, spaceErrorHz);
            }
            bits.push(bit);
            symbols.push({
                index,
                frequencyHz,
                bit,
                tone,
                error,
                markErrorHz,
                spaceErrorHz,
                nearestErrorHz,
            });
        }
        const result = {
            profile: { ...p },
            bits,
            symbols,
            errors,
            symbolCount,
        };
        this.lastResult = result;
        return result;
    }
}

/** One-shot FSK demodulation. */
export function demodulateFsk(samples, options = {}) {
    return new FskReceiver(options).receive(samples);
}
