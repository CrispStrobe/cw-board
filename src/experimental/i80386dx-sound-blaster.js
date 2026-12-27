import {ADLIB_PHASES_PER_SAMPLE} from './i80386dx-adlib.js';
import {RTC_PHASES_PER_SECOND} from './i80386dx-rtc.js';

/** The jumper settings of the card. The first of each is the usual one. */
export const SOUND_BLASTER_PORT_BASES = [0x220, 0x240];
export const SOUND_BLASTER_IRQS = [5, 7];
export const SOUND_BLASTER_PORT_SPAN = 16;
export const SOUND_BLASTER_DMA = 1;
const RESET = 6, FM_ADDRESS = 8, FM_DATA = 9, READ_DATA = 10, COMMAND = 12, READ_STATUS = 14;
const PORTS = new Set([RESET, FM_ADDRESS, FM_DATA, READ_DATA, COMMAND, READ_STATUS]);
const VERSION = [2, 1], READY = 0xaa, SILENCE = 0x80;
// 100 microseconds from the end of a reset to its answer.
const RESET_PHASES = Math.ceil(RTC_PHASES_PER_SECOND / 10_000);
const PHASES_PER_MICROSECOND = RTC_PHASES_PER_SECOND / 1_000_000;

const PARAMETERS = new Map([[0x10, 1], [0x14, 2], [0x16, 2], [0x17, 2], [0x24, 2], [0x38, 1], [0x40, 1], [0x48, 2],
    [0x74, 2], [0x75, 2], [0x76, 2], [0x77, 2], [0x80, 2], [0xe0, 1]]);
// The length comes with the command, or else from command 48h.
const TRANSFERS = new Map([[0x14, {}], [0x24, {toMemory: true}],
    [0x1c, {autoInit: true}], [0x2c, {autoInit: true, toMemory: true}],
    [0x90, {autoInit: true, highSpeed: true}], [0x91, {highSpeed: true}],
    [0x98, {autoInit: true, highSpeed: true, toMemory: true}], [0x99, {highSpeed: true, toMemory: true}]]);
// These move DREQ or the interrupt, or change when the card next does.
const MOVES_LINES = new Set([...TRANSFERS.keys(), 0x80, 0xd0, 0xd4, 0xf2]);

/** `soundBlaster: true` or its settings, complete. */
export function soundBlasterSettings(soundBlaster) {
    if (soundBlaster === true) soundBlaster = {};
    if (soundBlaster === null || typeof soundBlaster !== 'object' || Array.isArray(soundBlaster)) throw new TypeError('soundBlaster');
    const {port = SOUND_BLASTER_PORT_BASES[0], irq = SOUND_BLASTER_IRQS[0], ...rest} = soundBlaster;
    if (Object.keys(rest).length) throw new TypeError(`soundBlaster has no setting ${Object.keys(rest)[0]}`);
    if (!SOUND_BLASTER_PORT_BASES.includes(port)) throw new RangeError('soundBlaster.port must be 0x220 or 0x240');
    if (!SOUND_BLASTER_IRQS.includes(irq)) throw new RangeError('soundBlaster.irq must be 5 or 7');
    return {port, irq};
}

export const isSoundBlasterRegister = register => PORTS.has(register);

/**
 * The digital half of a Sound Blaster 2.0 with DSP version 2.01: 8-bit mono
 * sound by DMA or by single commands. `fm` is the FM half, which the card
 * also answers for at its own base port. `clock` returns the board's phase,
 * and `onSample(level, phase)` reports each change of the output, 0 to 255
 * around 128.
 *
 * The DSP asks for the next byte when it puts one out, and interrupts when it
 * has the last byte of a block. If a byte is late the level stays. The input
 * has no microphone and records silence.
 */
export class Wired386DXSoundBlaster {
    #fm;
    #clock;
    #onSample;
    #unsupported = new Set();
    #state = this.#fresh();

    constructor(fm, clock, onSample) {
        this.#fm = fm;
        this.#clock = clock;
        this.#onSample = onSample;
    }

    #fresh() {
        return {
            command: null, parameters: [], output: [], last: 0xff, inReset: false, readyAt: 0,
            timeConstant: 0, block: 0, speaker: false, sample: SILENCE, level: SILENCE, irq: 0,
            transfer: null, following: null, leaving: false, paused: false, requesting: false, held: null,
            due: Infinity, silentUntil: Infinity, interrupts: 0
        };
    }

    /** The first phase at which something happens by itself. */
    get wakeAt() { return Math.min(Math.ceil(this.#state.due), this.#state.silentUntil); }
    /**
     * The next wake time after the one ahead if that only puts out a sample
     * and asks for a byte which does not end the block. Otherwise 0.
     */
    get wakeAfterPlainByte() {
        const {transfer, requesting, due, silentUntil} = this.#state;
        if (!transfer || transfer.left < 2 || requesting || silentUntil <= due) return 0;
        return Math.min(Math.ceil(due + this.#period), silentUntil);
    }

    get interruptLevel() { return this.#state.irq; }

    // The stream's side, as the 8237's wrapper expects it.
    get requesting() { return this.#state.requesting; }
    get toMemory() { return this.#state.transfer?.toMemory ?? false; }
    get dmaByte() { return SILENCE; }

    acceptPinByte(value) {
        const state = this.#state, {transfer} = state;
        state.requesting = false;
        if (!transfer.toMemory) state.held = value;
        if (--transfer.left) return;
        this.#interrupt();
        if (state.following) state.transfer = state.following;
        else if (transfer.autoInit && !state.leaving) transfer.left = state.block + 1;
        else state.transfer = null;
        state.following = null;
        state.leaving = false;
    }

    reset(phase) {
        const {sample, level, interrupts} = this.#state;
        this.#state = {...this.#fresh(), sample, level, interrupts};
        this.#show(phase);
    }

    #interrupt() {
        this.#state.irq = 1;
        this.#state.interrupts++;
    }

    get #period() { return (256 - this.#state.timeConstant) * PHASES_PER_MICROSECOND; }

    #show(phase) {
        const state = this.#state, level = state.speaker ? state.sample : SILENCE;
        if (level === state.level) return;
        state.level = level;
        this.#onSample?.(level, phase);
    }

    /** Put out the samples whose time has come. */
    sync(now) {
        const state = this.#state;
        while (state.due <= now) {
            const phase = Math.ceil(state.due);
            if (state.held !== null) {
                state.sample = state.held;
                state.held = null;
                this.#show(phase);
            }
            state.requesting = state.transfer !== null;
            state.due = state.transfer ? state.due + this.#period : Infinity;
        }
        if (state.silentUntil <= now) {
            state.silentUntil = Infinity;
            this.#interrupt();
        }
    }

    #isBusy(phase) {
        const {inReset, readyAt, transfer} = this.#state;
        return inReset || phase < readyAt || Boolean(transfer?.highSpeed);
    }

    /** The byte a read returns. */
    peek(register, phase) {
        const {output, last, inReset, readyAt} = this.#state;
        switch (register) {
            case FM_ADDRESS: return this.#fm.peek(0, phase);
            case READ_DATA: return phase >= readyAt && output.length ? output[0] : last;
            case COMMAND: return this.#isBusy(phase) ? 0xff : 0x7f;
            case READ_STATUS: return !inReset && phase >= readyAt && output.length ? 0xff : 0x7f;
            default: return 0xff;
        }
    }

    read(register, phase = this.#clock()) {
        const state = this.#state;
        if (register === READ_DATA && phase >= state.readyAt && state.output.length) state.last = state.output.shift();
        if (register === READ_STATUS) state.irq = 0;
    }

    /** Whether a write leaves DREQ, the interrupt and the next wake time alone. */
    writesQuietly(register, value) {
        const {transfer, irq, requesting, due, silentUntil, command, parameters} = this.#state;
        if (register === RESET) return !transfer && !irq && !requesting && due === Infinity && silentUntil === Infinity;
        if (register !== COMMAND || transfer?.highSpeed) return true;
        const current = command ?? value, needed = PARAMETERS.get(current) ?? 0;
        return !MOVES_LINES.has(current) || parameters.length + Number(command !== null) < needed;
    }

    write(register, value, phase = this.#clock()) {
        if (register === FM_ADDRESS || register === FM_DATA) this.#fm.write(register - FM_ADDRESS, value, phase);
        else if (register === RESET) this.#writeReset(value & 1, phase);
        else if (register === COMMAND && !this.#isBusy(phase)) this.#take(value, phase);
    }

    #writeReset(level, phase) {
        const state = this.#state;
        if (level && state.transfer?.highSpeed) {
            // In high speed a reset only ends the transfer.
            Object.assign(state, {transfer: null, following: null, leaving: false, requesting: false});
        } else if (level) {
            this.reset(phase);
            this.#state.inReset = true;
        } else if (state.inReset) {
            state.inReset = false;
            state.readyAt = phase + RESET_PHASES;
            state.output = [READY];
        }
    }

    #take(value, phase) {
        const state = this.#state;
        if (state.command === null) state.command = value;
        else state.parameters.push(value);
        if (state.parameters.length < (PARAMETERS.get(state.command) ?? 0)) return;
        const {command, parameters} = state;
        state.command = null;
        state.parameters = [];
        this.#run(command, parameters, phase);
    }

    #run(command, [low, high], phase) {
        const state = this.#state;
        const transfer = TRANSFERS.get(command);
        if (transfer) {
            this.#start({...transfer, left: (low === undefined ? state.block : low | high << 8) + 1}, phase);
            return;
        }
        switch (command) {
            case 0x10:
                state.sample = low;
                this.#show(phase);
                break;
            case 0x20: state.output.push(SILENCE); break;
            case 0x40: state.timeConstant = low; break;
            case 0x48: state.block = low | high << 8; break;
            case 0x80: state.silentUntil = phase + Math.ceil(((low | high << 8) + 1) * this.#period); break;
            case 0xd0:
                state.paused = true;
                state.requesting = false;
                state.due = Infinity;
                break;
            case 0xd4: this.#resume(phase); break;
            case 0xd1: case 0xd3:
                state.speaker = command === 0xd1;
                this.#show(phase);
                break;
            case 0xd8: state.output.push(state.speaker ? 0xff : 0); break;
            case 0xda: state.leaving = Boolean(state.transfer?.autoInit); break;
            case 0xe0: state.output.push(~low & 0xff); break;
            case 0xe1: state.output.push(...VERSION); break;
            case 0xf2: this.#interrupt(); break;
            default: this.#unsupported.add(command);
        }
    }

    #start(transfer, phase) {
        const state = this.#state;
        // It takes over at the end of the block.
        if (state.transfer?.autoInit && !state.paused) {
            state.following = transfer;
            return;
        }
        Object.assign(state, {transfer, following: null, leaving: false, paused: true});
        this.#resume(phase);
    }

    #resume(phase) {
        const state = this.#state;
        if (!state.paused) return;
        state.paused = false;
        // A byte which still waits for its time keeps it, so blocks follow without a gap.
        if (state.due === Infinity && (state.transfer || state.held !== null)) state.due = phase + this.#period;
        state.requesting = Boolean(state.transfer && !state.transfer.toMemory && state.held === null);
    }

    inspect() {
        const {speaker, level, irq, transfer, paused, interrupts} = this.#state;
        return {speaker, level, irq: Boolean(irq), mode: !transfer ? 'idle' : paused ? 'paused' : transfer.toMemory ? 'recording' : 'playing',
            rate: 1_000_000 / (256 - this.#state.timeConstant), interrupts,
            unsupported: [...this.#unsupported].map(command => `${command.toString(16)}h`)};
    }

    getState() { return structuredClone({...this.#state, unsupported: [...this.#unsupported]}); }

    setState({unsupported, ...state}, phase) {
        this.#state = structuredClone(state);
        this.#unsupported = new Set(unsupported);
        if (state.level !== SILENCE) this.#onSample?.(state.level, phase);
    }
}

/**
 * The samples of the digital half, from the levels which `onSoundBlaster`
 * reports: `render(phase)` returns those up to that phase, between -1 and 1
 * at `ADLIB_SAMPLE_RATE`, to be added to the FM half's.
 */
export class SoundBlasterSamples {
    #changes = [];
    #level = 0;
    #samples;

    /** Sound starts at `phase`, for a board from a checkpoint. */
    constructor(phase = 0) { this.#samples = Math.floor(phase / ADLIB_PHASES_PER_SAMPLE); }

    write(level, phase) { this.#changes.push({level: (level - SILENCE) / SILENCE, phase}); }

    render(phase) {
        const end = Math.floor(phase / ADLIB_PHASES_PER_SAMPLE), output = new Float32Array(Math.max(0, end - this.#samples));
        let next = 0;
        for (let index = 0; index < output.length; index++, this.#samples++) {
            // Each sample is the mean level of its time.
            let at = this.#samples * ADLIB_PHASES_PER_SAMPLE, sum = 0;
            const until = at + ADLIB_PHASES_PER_SAMPLE;
            for (; next < this.#changes.length && this.#changes[next].phase < until; next++) {
                const change = this.#changes[next];
                sum += this.#level * Math.max(0, change.phase - at);
                at = Math.max(at, change.phase);
                this.#level = change.level;
            }
            output[index] = (sum + this.#level * (until - at)) / ADLIB_PHASES_PER_SAMPLE;
        }
        this.#changes.splice(0, next);
        return output;
    }
}
