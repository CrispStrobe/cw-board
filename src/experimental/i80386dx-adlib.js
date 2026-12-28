import {RTC_PHASES_PER_SECOND} from './i80386dx-rtc.js';
import {OPL2Synthesizer} from './opl2-synthesizer.js';

export const ADLIB_PORT_BASE = 0x388;
export const ADLIB_PORT_COUNT = 2;
// The chip's 3.579545 MHz clock is 3/8 of the board's, and it makes a sample every 72 of its clocks.
export const ADLIB_PHASES_PER_SAMPLE = 192;
export const ADLIB_SAMPLE_RATE = RTC_PHASES_PER_SECOND / ADLIB_PHASES_PER_SAMPLE;
// 288 and 1,152 of its clocks, which data sheets round to 80 and 320 microseconds.
const TIMERS = [
    {count: 0x02, start: 0x01, mask: 0x40, flag: 0x40, phases: 768},
    {count: 0x03, start: 0x02, mask: 0x20, flag: 0x20, phases: 3072}
];
const TIMER_CONTROL = 0x04, RESET_FLAGS = 0x80, ANY_FLAG = 0x80;
// A YM3812 drives these low status bits high.
const IDENTITY = 0x06;

/**
 * The program's side of an AdLib card: the address latch, the registers and
 * the two timers, which programs use to find the card. The chip's interrupt
 * is not connected. The sound itself is made outside of the board, by
 * `AdLibSynthesizer` from the writes which `onWrite(register, value, phase)`
 * reports.
 */
export class Wired386DXAdLib {
    #onWrite;
    #address = 0;
    #registers = new Uint8Array(256);
    // The phase at which each timer next sets its flag, unless it stands still.
    #due = [Infinity, Infinity];
    #flags = 0;

    constructor(onWrite) { this.#onWrite = onWrite; }

    /** RESET clears the registers. */
    reset(phase) {
        this.#address = 0;
        this.#due.fill(Infinity);
        this.#flags = 0;
        for (let register = 0; register < 256; register++) {
            if (!this.#registers[register]) continue;
            this.#registers[register] = 0;
            this.#onWrite?.(register, 0, phase);
        }
    }

    #period(index) { return (256 - this.#registers[TIMERS[index].count]) * TIMERS[index].phases; }

    /** Let the timers overflow until `phase`. Each starts again from its count. */
    #sync(phase) {
        for (const [index, {flag, mask}] of TIMERS.entries()) {
            if (this.#due[index] > phase) continue;
            const period = this.#period(index);
            this.#due[index] += (Math.floor((phase - this.#due[index]) / period) + 1) * period;
            if (!(this.#registers[TIMER_CONTROL] & mask)) this.#flags |= flag;
        }
    }

    /** The byte a read returns. The data port only takes writes. */
    peek(register, phase) {
        if (register) return 0xff;
        this.#sync(phase);
        return this.#flags | (this.#flags && ANY_FLAG) | IDENTITY;
    }

    read() {}

    write(register, value, phase) {
        if (!register) {
            this.#address = value;
            return;
        }
        this.#sync(phase);
        const address = this.#address;
        if (address === TIMER_CONTROL && (value & RESET_FLAGS)) {
            this.#flags = 0;
            return;
        }
        if (address === TIMER_CONTROL) {
            for (const [index, {start}] of TIMERS.entries()) {
                if (!(value & start)) this.#due[index] = Infinity;
                else if (this.#due[index] === Infinity) this.#due[index] = phase + this.#period(index);
            }
        }
        this.#registers[address] = value;
        this.#onWrite?.(address, value, phase);
    }

    inspect(phase) { return {status: this.peek(0, phase), keys: this.#registers.slice(0xb0, 0xb9).reduce((keys, value, voice) => keys | ((value >> 5) & 1) << voice, 0)}; }

    getState() { return {address: this.#address, registers: this.#registers.slice(), due: [...this.#due], flags: this.#flags}; }

    /** A synthesizer then hears the notes which were on. */
    setState({address, registers, due, flags}, phase) {
        this.#address = address;
        this.#registers = Uint8Array.from(registers);
        this.#due = [...due];
        this.#flags = flags;
        for (const [register, value] of this.#registers.entries()) if (value) this.#onWrite?.(register, value, phase);
    }
}

/**
 * The chip's sound, from the writes of a board. `write` takes what `onAdLib`
 * reports, and `render(phase)` returns the samples up to that phase, between
 * -1 and 1 at `ADLIB_SAMPLE_RATE`.
 */
export class AdLibSynthesizer {
    #chip = new OPL2Synthesizer();
    #writes = [];
    #samples = 0;

    /** Sound starts at `phase`, for a board from a checkpoint. */
    constructor(phase = 0) {
        this.#samples = Math.floor(phase / ADLIB_PHASES_PER_SAMPLE);
    }

    write(register, value, phase) { this.#writes.push({register, value, sample: Math.floor(phase / ADLIB_PHASES_PER_SAMPLE)}); }

    render(phase) {
        const end = Math.floor(phase / ADLIB_PHASES_PER_SAMPLE), output = new Float32Array(Math.max(0, end - this.#samples));
        let filled = 0, next = 0;
        const fill = sample => {
            const until = Math.min(output.length, filled + Math.max(0, sample - this.#samples));
            for (; filled < until; filled++, this.#samples++) output[filled] = this.#chip.sample() / 32768;
        };
        for (; next < this.#writes.length && this.#writes[next].sample <= end; next++) {
            const {register, value, sample} = this.#writes[next];
            fill(sample);
            this.#chip.write(register, value);
        }
        this.#writes.splice(0, next);
        fill(end);
        return output;
    }

    /** What the synthesizer lacks and the program used. */
    report() {
        const count = this.#chip.speechRequests;
        return {unsupported: count ? [{what: 'speech synthesis (08h bit 7)', count}] : []};
    }
}
