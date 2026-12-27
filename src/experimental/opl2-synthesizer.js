/**
 * The sound of a YM3812 (OPL2), sample by sample in the chip's own integers.
 *
 * Clean-room. The registers, rates and levels follow Yamaha's application
 * manual, the two ROM tables are the formulas of "OPLx decapsulated"
 * (Gambrell and Niemitalo, 2008), and the vibrato, the noise and the drums
 * follow the measurements in github.com/andete/ym2413 of a related chip, the
 * YM2413. Speech synthesis (CSM) is left out.
 */

const EXPONENT = Uint16Array.from({length: 256}, (_, x) => (Math.round((2 ** ((255 - x) / 256) - 1) * 1024) + 1024) << 1);
const LOG_SINE = Uint16Array.from({length: 256}, (_, x) => Math.round(-Math.log2(Math.sin((x + 0.5) * Math.PI / 512)) * 256));
const SILENT = 0x1000, NEGATIVE = 0x8000;

/** Attenuation by phase for the four waves: sine, its positive half, its magnitude and its rising quarters. */
const WAVES = [0, 1, 2, 3].map(wave => Uint16Array.from({length: 1024}, (_, phase) => {
    const level = LOG_SINE[phase & 256 ? ~phase & 255 : phase & 255];
    if (wave === 0) return phase & 512 ? level | NEGATIVE : level;
    if (wave === 1) return phase & 512 ? SILENT : level;
    return wave === 3 && (phase & 256) ? SILENT : level;
}));

const MULTIPLES = [1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 20, 24, 24, 30, 30];
/** Key scale level in 0.375 dB at the highest octave, by the top four bits of the F-number. */
const KEY_SCALE = [0, 24, 32, 37, 40, 43, 45, 47, 48, 50, 51, 52, 53, 54, 55, 56];
// Register bits 7-6 give 0, 3, 1.5 and 6 dB per octave.
const KEY_SCALE_FACTOR = [0, 2, 1, 4];
/** Envelope steps out of eight, by the low two bits of the rate. */
const STEPS = [[0, 1, 0, 1, 0, 1, 0, 1], [0, 1, 0, 1, 1, 1, 0, 1], [0, 1, 1, 1, 0, 1, 1, 1], [0, 1, 1, 1, 1, 1, 1, 1]];
const FAST_STEPS = [[0, 0, 0, 0], [0, 0, 0, 1], [0, 1, 0, 1], [0, 1, 1, 1]];

const ATTACK = 0, DECAY = 1, SUSTAIN = 2, RELEASE = 3;
const QUIET = 511;
const TREMOLO_STEPS = 210, TREMOLO_SAMPLES = 64, VIBRATO_SAMPLES = 1024;
const RHYTHM = 0x20, KEY_ON = 0x20;
const BASS = 6, SNARE = 7, TOM = 8;

/** The operator of each register offset, the modulators of a channel first. */
const OPERATORS = Int8Array.from({length: 32}, (_, offset) =>
    offset < 22 && (offset & 7) < 6 ? 2 * (3 * (offset >> 3) + (offset & 7) % 3) + Number((offset & 7) > 2) : -1);

/** The increment of the envelope at this count of samples. */
function envelopeStep(rate, count) {
    const octave = rate >> 2;
    if (octave < 13) {
        const shift = 12 - octave;
        return count & ((1 << shift) - 1) ? 0 : STEPS[rate & 3][(count >> shift) & 7];
    }
    if (octave === 15) return 4;
    return (1 + FAST_STEPS[rate & 3][count & 3]) << (octave - 13);
}

class Operator {
    // Registers.
    multiple = 1;
    fastRates = false;
    sustained = false;
    vibrato = false;
    tremolo = false;
    level = 0;
    keyScale = 0;
    attack = 0;
    decay = 0;
    sustain = 0;
    release = 0;
    wave = 0;
    // From the registers and the channel's frequency.
    increment = 0;
    rates = [0, 0, 0, 0];
    attenuation = 0;
    // State. A key can come from the channel and from the rhythm register.
    keys = 0;
    stage = RELEASE;
    envelope = QUIET;
    phase = 0;

    key(source, on) {
        const before = this.keys;
        this.keys = on ? before | source : before & ~source;
        if (!before && this.keys) {
            this.phase = 0;
            this.stage = ATTACK;
            if (this.rates[ATTACK] >= 60) this.envelope = 0;
        } else if (before && !this.keys) this.stage = RELEASE;
    }

    clockEnvelope(count) {
        if (this.stage === ATTACK && this.envelope === 0) this.stage = DECAY;
        if (this.stage === DECAY && this.envelope >= this.sustain) this.stage = SUSTAIN;
        const rate = this.rates[this.stage];
        if (rate < 4) return;
        const step = envelopeStep(rate, count);
        if (!step) return;
        if (this.stage !== ATTACK) this.envelope = Math.min(QUIET, this.envelope + step);
        else if (rate < 60) this.envelope += (~this.envelope * step) >> 3;
    }

    /** The output at this phase of 1,024. */
    output(phase, tremolo) {
        const envelope = this.envelope + this.attenuation + (this.tremolo ? tremolo : 0);
        if (envelope >= QUIET) return 0;
        const wave = WAVES[this.wave][phase & 1023], total = (wave & 0x1fff) + (envelope << 3);
        const value = EXPONENT[total & 255] >> (total >> 8);
        return wave & NEGATIVE ? -value : value;
    }
}

class Channel {
    frequency = 0;
    block = 0;
    feedback = 0;
    parallel = false;
    // The last two outputs of the modulator.
    last = 0;
    before = 0;
}

export class OPL2Synthesizer {
    #registers = new Uint8Array(256);
    #operators = Array.from({length: 18}, () => new Operator());
    #channels = Array.from({length: 9}, () => new Channel());
    #count = 0;
    #noise = 1;
    #speech = 0;

    /** How often the program asked for speech synthesis, which is not here. */
    get speechRequests() { return this.#speech; }

    write(register, value) {
        this.#registers[register] = value;
        if (register === 0x01) this.#eachOperator((operator, offset) => this.#setWave(operator, offset));
        else if (register === 0x08) {
            if (value & 0x80) this.#speech++;
            for (let index = 0; index < 9; index++) this.#tune(index);
        } else if (register === 0xbd) {
            const on = value & RHYTHM ? value : 0;
            this.#operators[2 * BASS].key(2, on & 16);
            this.#operators[2 * BASS + 1].key(2, on & 16);
            this.#operators[2 * SNARE + 1].key(2, on & 8);
            this.#operators[2 * TOM].key(2, on & 4);
            this.#operators[2 * TOM + 1].key(2, on & 2);
            this.#operators[2 * SNARE].key(2, on & 1);
        } else if ((register & 0xf0) === 0xa0 && (register & 15) < 9) this.#tune(register & 15);
        else if ((register & 0xf0) === 0xb0 && (register & 15) < 9) {
            const index = register & 15;
            this.#tune(index);
            this.#operators[2 * index].key(1, value & KEY_ON);
            this.#operators[2 * index + 1].key(1, value & KEY_ON);
        } else if ((register & 0xf0) === 0xc0 && (register & 15) < 9) {
            const channel = this.#channels[register & 15];
            channel.feedback = (value >> 1) & 7;
            channel.parallel = (value & 1) !== 0;
        } else {
            const index = OPERATORS[register & 31];
            if (index >= 0) this.#setOperator(this.#operators[index], index, register, value);
        }
    }

    #eachOperator(change) {
        for (let offset = 0; offset < 32; offset++) if (OPERATORS[offset] >= 0) change(this.#operators[OPERATORS[offset]], offset);
    }

    /** Without the bit in register 1 the chip is a YM3526 with sines only. */
    #setWave(operator, offset) { operator.wave = this.#registers[0x01] & 0x20 ? this.#registers[0xe0 + offset] & 3 : 0; }

    #setOperator(operator, index, register, value) {
        switch (register & 0xe0) {
            case 0x20:
                operator.multiple = MULTIPLES[value & 15];
                operator.fastRates = (value & 0x10) !== 0;
                operator.sustained = (value & 0x20) !== 0;
                operator.vibrato = (value & 0x40) !== 0;
                operator.tremolo = (value & 0x80) !== 0;
                break;
            case 0x40:
                operator.level = value & 0x3f;
                operator.keyScale = KEY_SCALE_FACTOR[value >> 6];
                break;
            case 0x60:
                operator.attack = value >> 4;
                operator.decay = value & 15;
                break;
            case 0x80:
                operator.sustain = value >> 4 === 15 ? 31 << 4 : (value >> 4) << 4;
                operator.release = value & 15;
                break;
            case 0xe0:
                this.#setWave(operator, register & 31);
                return;
            default: return;
        }
        this.#tuneOperator(operator, this.#channels[index >> 1]);
    }

    #tune(index) {
        const channel = this.#channels[index], high = this.#registers[0xb0 + index];
        channel.frequency = this.#registers[0xa0 + index] | (high & 3) << 8;
        channel.block = (high >> 2) & 7;
        this.#tuneOperator(this.#operators[2 * index], channel);
        this.#tuneOperator(this.#operators[2 * index + 1], channel);
    }

    #tuneOperator(operator, {frequency, block}) {
        operator.increment = ((frequency << block) * operator.multiple) >> 1;
        operator.attenuation = 4 * operator.level +
            operator.keyScale * Math.max(0, KEY_SCALE[frequency >> 6] - 8 * (7 - block));
        const split = (frequency >> (this.#registers[0x08] & 0x40 ? 8 : 9)) & 1;
        const offset = (2 * block + split) >> (operator.fastRates ? 0 : 2);
        const rate = value => value ? Math.min(63, 4 * value + offset) : 0;
        operator.rates = [rate(operator.attack), rate(operator.decay),
            operator.sustained ? 0 : rate(operator.release), rate(operator.release)];
    }

    #clock() {
        const count = ++this.#count, deep = (this.#registers[0xbd] & 0x40) !== 0;
        const step = Math.floor(count / VIBRATO_SAMPLES) & 7;
        for (let index = 0; index < 18; index++) {
            const operator = this.#operators[index];
            operator.clockEnvelope(count);
            let {increment} = operator;
            if (operator.vibrato && (step & 3)) {
                const {frequency, block} = this.#channels[index >> 1];
                // Halves of the top three bits of the F-number, up and then down.
                const depth = (frequency >> 7) >> ((step & 1) + (deep ? 0 : 1));
                increment = (((frequency + (step & 4 ? -depth : depth)) << block) * operator.multiple) >> 1;
            }
            operator.phase = (operator.phase + increment) & 0xfffff;
        }
    }

    /** The next sample, 16 bits signed, as the chip rounds it for its converter. */
    sample() {
        this.#clock();
        const rhythm = (this.#registers[0xbd] & RHYTHM) !== 0, tremolo = this.#tremolo();
        let sum = 0;
        for (let index = 0; index < (rhythm ? 6 : 9); index++) sum += this.#channel(index, tremolo);
        if (rhythm) sum += 2 * this.#drums(tremolo);
        // The noise shifts once for each operator.
        for (let index = 0; index < 18; index++) this.#noise = this.#noise >>> 1 | ((this.#noise ^ this.#noise >>> 14) & 1) << 22;
        return roundForConverter(Math.max(-32768, Math.min(32767, sum)));
    }

    /** A triangle of 26 steps, 4.8 dB deep or 1 dB. */
    #tremolo() {
        const position = Math.floor(this.#count / TREMOLO_SAMPLES) % TREMOLO_STEPS;
        const level = (position < TREMOLO_STEPS / 2 ? position : TREMOLO_STEPS - position) >> 2;
        return this.#registers[0xbd] & 0x80 ? level : level >> 2;
    }

    /** The modulator is one sample late: this returns the output before the one it works out. */
    #modulator(index, tremolo) {
        const channel = this.#channels[index], operator = this.#operators[2 * index];
        const feedback = channel.feedback ? (channel.last + channel.before) >> (9 - channel.feedback) : 0;
        channel.before = channel.last;
        channel.last = operator.output((operator.phase >> 10) + feedback, tremolo);
        return channel.before;
    }

    #channel(index, tremolo) {
        const modulation = this.#modulator(index, tremolo), carrier = this.#operators[2 * index + 1];
        if (this.#channels[index].parallel) return modulation + carrier.output(carrier.phase >> 10, tremolo);
        return carrier.output((carrier.phase >> 10) + modulation, tremolo);
    }

    /** The five drums in place of the last three channels. */
    #drums(tremolo) {
        const operators = this.#operators, bass = operators[2 * BASS + 1], modulation = this.#modulator(BASS, tremolo);
        const hat = operators[2 * SNARE], snare = operators[2 * SNARE + 1], tom = operators[2 * TOM], cymbal = operators[2 * TOM + 1];
        const first = hat.phase >> 10, second = cymbal.phase >> 10;
        const metal = ((first >> 2 ^ first >> 7) | (first >> 3 ^ second >> 5) | (second >> 3 ^ second >> 5)) & 1;
        const hiss = this.#noise & 1, half = (first >> 8) & 1;
        return bass.output((bass.phase >> 10) + (this.#channels[BASS].parallel ? 0 : modulation), tremolo) +
            hat.output(metal << 9 | (metal ^ hiss ? 0xd0 : 0x34), tremolo) +
            snare.output(half << 9 | (half ^ hiss) << 8, tremolo) +
            tom.output(tom.phase >> 10, tremolo) +
            cymbal.output(metal << 9 | 0x100, tremolo);
    }
}

/** The converter takes ten bits and an exponent. */
function roundForConverter(value) {
    let shift = 0;
    for (let size = value < 0 ? -value : value; size >= 512; size >>= 1) shift++;
    return (value >> shift) << shift;
}
