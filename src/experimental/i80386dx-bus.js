import {CircuitFault, bitPins, bitDrives, readBits} from './digital-circuit.js';
import {NPX_DATA_PORT, NPX_OPCODE_PORT} from './i80386dx-npx.js';

const ADDRESS = bitPins('a', 32).slice(2);
const DATA = bitPins('d', 32);
const ENABLE = bitPins('be', 4).map(pin => `${pin}_n`);
const INPUTS = ['reset', 'ready_n', 'bs16_n'];
export const I80386DX_CONTROL_PINS = Object.freeze([...ENABLE, 'ads_n', 'w_r', 'm_io', 'd_c', 'lock_n', 'hlda']);
const CONTROL_BITS = Object.fromEntries(I80386DX_CONTROL_PINS.map((pin, index) => [pin, 1 << index]));
const BYTE_ENABLE_MASK = (1 << ENABLE.length) - 1;
/** Control levels of an unlocked bus with no open cycle. */
export const I80386DX_IDLE_CONTROL = BYTE_ENABLE_MASK | CONTROL_BITS.ads_n | CONTROL_BITS.lock_n;
const OUTPUTS = [...ADDRESS, ...DATA, ...I80386DX_CONTROL_PINS];
const HELD_CONTROL = Object.freeze(Object.fromEntries(I80386DX_CONTROL_PINS.map(pin =>
    [pin, pin === 'hlda' ? 1 : 'Z'])));
const RELEASED_ADDRESS = Object.freeze(Object.fromEntries(ADDRESS.map(pin => [pin, 'Z'])));
const RELEASED_DATA = Object.freeze(Object.fromEntries(DATA.map(pin => [pin, 'Z'])));
const INTERRUPT_ACKNOWLEDGE = 'interrupt-acknowledge';
const INTERRUPT_GAP_STATES = 4;
const CYCLES = Object.freeze({
    'code-read': [0, 1, 0],
    'memory-read': [0, 1, 1],
    'memory-write': [1, 1, 1],
    'io-read': [0, 0, 1],
    'io-write': [1, 0, 1],
    halt: [1, 1, 0],
    shutdown: [1, 1, 0]
});

// The only I/O cycles beyond the 64 KiB of ports.
const COPROCESSOR_ADDRESSES = new Set([NPX_OPCODE_PORT, NPX_DATA_PORT]);

function byteWidthMask(width) {
    return 0xffffffff >>> (32 - 8 * width);
}

function statusControl(write, memory, data) {
    return (write ? CONTROL_BITS.w_r : 0) | (memory ? CONTROL_BITS.m_io : 0) | (data ? CONTROL_BITS.d_c : 0);
}

/** Byte enables and status of a request, without ADS# and LOCK#. */
function cycleControl({kind, address, width}) {
    const enables = ((1 << width) - 1) << (address & 3);
    return (~enables & BYTE_ENABLE_MASK) | statusControl(...CYCLES[kind]);
}

function mirrorUpperWord(word) {
    return (word & 0xffff0000) | (word >>> 16);
}

function input(read, pin) {
    const level = read(pin);
    if (level !== 0 && level !== 1) {
        throw new CircuitFault(level === 'Z' ? 'FLOATING' : 'UNKNOWN', pin);
    }
    return level;
}

/** Decode a halt or shutdown cycle from bus-controller terminals; null for any other cycle. */
export function decodeI80386DXHalt(read) {
    if (read('w_r') !== 1 || read('m_io') !== 1 || read('d_c') !== 0) return null;
    const address = readBits(ADDRESS, read);
    const enables = readBits(ENABLE, read);
    if (address === 0 && enables === 0b1011) return 'halt';
    if (address === 0 && enables === 0b1110) return 'shutdown';
    throw new CircuitFault('INVALID_HALT_ADDRESS', 'expected address 0 and only BE2# or BE0#');
}

/** Decode the start of a locked INTA beat from bus-controller terminals. */
export function decodeI80386DXInterruptAcknowledge(read) {
    if (read('ads_n') !== 0 || read('lock_n') !== 0 ||
        ['m_io', 'd_c', 'w_r'].some(pin => read(pin) !== 0)) return null;

    const address = readBits(ADDRESS, read);
    if ((address !== 0 && address !== 1) || readBits(ENABLE, read) !== 0b1110) {
        throw new CircuitFault('INVALID_INTA_ADDRESS', 'expected address 4 or 0 and only BE0#');
    }
    return address === 1 ? 1 : 2;
}

export function describeI80386DXBus(id, hold, pipelining = false) {
    return {id, pins: [...INPUTS, ...(hold ? ['hold'] : []), ...(pipelining ? ['na_n'] : []), ...OUTPUTS], outputs: [...OUTPUTS]};
}

export function writeBusVector(target, address, data, controlValue, controlZ) {
    target.address = address;
    target.data = data;
    target.controlValue = controlValue;
    target.controlZ = controlZ;
    return target;
}

/** 32/16-bit bus phase model with optional address pipelining. See docs/I80386DX-BUS.md. */
export class I80386DXBus {
    #state = 'reset-required';
    #phase = 1;
    #open = false;
    #cycle = null;
    #cycleBuffer = {
        kind: null, address: 0, width: 0, lane: 0, write: 0, word: 0,
        waits: 0, secondBeat: false, pipelined: false, lowerWord: 0, controlValue: 0, data: null
    };
    #writeHold = null;
    #interruptBeat = 0;
    #interruptGap = 0;
    #locked = false;
    #holdEnabled;
    // The request whose address is out early, and whether NA# was sampled.
    #nextCycle;
    #next = null;
    #addressRequested = false;

    /**
     * `nextCycle` enables the NA# input. The bus calls it once NA# has been
     * sampled, for the request which certainly follows the open one, or null.
     */
    constructor({enabled = false, hold = false, nextCycle = null} = {}) {
        if (enabled !== true) throw new CircuitFault('EXPERIMENT_DISABLED', 'enabled:true required');
        this.#holdEnabled = hold;
        this.#nextCycle = nextCycle;
    }

    part(id = 'cpu') {
        return describeI80386DXBus(id, this.#holdEnabled, this.#nextCycle !== null);
    }

    get canSubmit() {
        return this.#state === 'idle' && this.#phase === 1 && !this.#open;
    }

    /** The cycle which starts in this phase after its address went out early. */
    get pipelinedCycle() {
        return this.#state === 'T1P' && this.#phase === 1 && !this.#open ? this.#cycle : null;
    }

    /** An idle bus that only alternates its two clock phases. */
    get quiescent() {
        return this.canSubmit && !this.#locked && this.#writeHold === null && this.#interruptBeat === 0;
    }

    saveState() {
        if (this.#open) throw new CircuitFault('CHECKPOINT_BUSY', 'finish the open bus phase');
        return structuredClone({
            state: this.#state, phase: this.#phase, cycle: this.#cycle,
            writeHold: this.#writeHold, interruptBeat: this.#interruptBeat,
            interruptGap: this.#interruptGap, locked: this.#locked,
            ...(this.#nextCycle ? {next: this.#next, addressRequested: this.#addressRequested} : {})
        });
    }

    restoreState(state) {
        this.#state = state.state;
        this.#phase = state.phase;
        this.#open = false;
        this.#cycle = state.cycle;
        this.#writeHold = state.writeHold;
        this.#interruptBeat = state.interruptBeat;
        this.#interruptGap = state.interruptGap;
        this.#locked = state.locked;
        this.#next = state.next ?? null;
        this.#addressRequested = state.addressRequested ?? false;
    }

    get locked() { return this.#locked; }

    releaseLock() {
        if (!this.canSubmit) throw new CircuitFault('BUS_UNAVAILABLE', 'finish the memory cycle before releasing LOCK#');
        this.#locked = false;
    }

    submit(request) {
        if (!this.canSubmit) {
            throw new CircuitFault('BUS_UNAVAILABLE', 'requires reset and the start of an idle bus period');
        }
        this.#startRequest(request);
    }

    #startRequest({kind, address, width, value, locked = false}) {
        if (!Object.hasOwn(CYCLES, kind)) throw new RangeError('unsupported 386DX bus cycle');
        const [write, memory, data] = CYCLES[kind];
        if ((locked || this.#locked) && (!memory || !data)) {
            throw new RangeError('LOCK# requires an operand memory cycle');
        }
        const maxAddress = memory ? 0xffffffff : 0xffff;
        if (!Number.isInteger(address) || address < 0 || (address > maxAddress && !COPROCESSOR_ADDRESSES.has(address)) ||
            !Number.isInteger(width) || width < 1 || width + (address & 3) > 4) {
            throw new RangeError('cycle must fit within one aligned bus word');
        }
        if (write && (!Number.isInteger(value) || value < 0 || value > byteWidthMask(width))) {
            throw new RangeError('write value does not fit the byte lanes');
        }
        if (locked) this.#locked = true;
        const control = statusControl(write, memory, data);
        this.#startCycle(kind, address, width, value, control);
    }

    /** Let the next address out if NA# was sampled and a request is pending. */
    #issueNextAddress() {
        const request = this.#nextCycle();
        // LOCK# may rise only after the last locked cycle has ended.
        if (!request || (this.#locked && !request.locked)) return;
        const {kind, address, width, value, locked = false} = request;
        this.#next = {kind, address, width, value, locked};
        this.#state = 'T2P';
    }

    /**
     * Take the state and the closing levels of an acknowledged cycle whose
     * transfer the caller has already carried out without wait states.
     * `locked` marks the last cycle of a locked sequence, whose LOCK# is
     * still low as it closes.
     */
    closeCompletedCycle(request, vector, locked = false) {
        this.submit(request);
        const {address, data, controlValue} = this.#cycle;
        this.#cycle = null;
        this.#state = 'idle';
        this.#writeHold = data;
        return writeBusVector(vector, address >>> 2, data,
            controlValue | CONTROL_BITS.ads_n | (locked ? 0 : CONTROL_BITS.lock_n), 0);
    }

    /** Take the idle levels of a bus on which nothing has followed the closed cycle. */
    closeIdlePhases(vector) {
        this.#writeHold = null;
        return writeBusVector(vector, null, null, I80386DX_IDLE_CONTROL, 0);
    }

    submitInterruptAcknowledge() {
        if (!this.canSubmit || this.#locked) {
            throw new CircuitFault('BUS_UNAVAILABLE', 'requires reset and the start of an idle bus period');
        }
        this.#startInterruptBeat(1);
    }

    #startInterruptBeat(beat) {
        this.#interruptBeat = beat;
        this.#startCycle(INTERRUPT_ACKNOWLEDGE, beat === 1 ? 4 : 0, 1, 0, 0);
    }

    #startCycle(kind, address, width, value, control) {
        const lane = address & 3;
        const enables = ((1 << width) - 1) << lane;
        const write = Number(Boolean(control & CONTROL_BITS.w_r));
        const word = write ? value << (lane * 8) : 0;
        const cycle = this.#cycleBuffer;
        cycle.kind = kind;
        cycle.address = address;
        cycle.width = width;
        cycle.lane = lane;
        cycle.write = write;
        cycle.word = word;
        cycle.waits = 0;
        cycle.secondBeat = false;
        cycle.pipelined = false;
        cycle.lowerWord = 0;
        cycle.controlValue = (~enables & BYTE_ENABLE_MASK) | control;
        // Upper-only writes always mirror their bytes to the lower pins.
        // A halt or shutdown cycle has no data to drive.
        cycle.data = write && control & CONTROL_BITS.d_c ? (lane >= 2 ? mirrorUpperWord(word) : word) >>> 0 : null;
        this.#cycle = cycle;
        this.#state = 'T1';
    }

    beginPhase(read, packed = false, vector) {
        if (this.#open) throw new CircuitFault('CLOCK_ORDER', 'endPhase required');
        const reset = input(read, 'reset');
        if (reset) this.#reset();
        if (this.#state === 'reset-required' || this.#state === 'fault') {
            throw new CircuitFault('RESET_REQUIRED', 'assert RESET to start or recover');
        }
        if (this.#state === 'reset' && !reset) this.#state = 'idle';
        if (this.#holdEnabled && !this.#locked && this.#phase === 1 && (this.#state === 'idle' || this.#state === 'hold')) {
            this.#state = input(read, 'hold') ? 'hold' : 'idle';
        }
        this.#open = true;
        const held = this.#state === 'hold';
        const cycle = this.#cycle;
        // Hold the previous write through phase one of the following state.
        const early = this.#state === 'T2P' ? this.#next : null;
        const data = held ? null : this.#phase === 1 && this.#state !== 'T2' && !early
            ? this.#writeHold : cycle?.data ?? null;
        const address = held || !cycle ? null : (early ?? cycle).address >>> 2;
        const controlValue = held ? CONTROL_BITS.hlda :
            (early ? cycleControl(early) : cycle?.controlValue ?? BYTE_ENABLE_MASK) |
            (this.#state === 'T1' || early ? 0 : CONTROL_BITS.ads_n) |
            (!this.#locked && this.#interruptBeat === 0 ? CONTROL_BITS.lock_n : 0);
        // Vector callers bind this pin order once, including the HOLD release mask.
        if (packed === 'vector') {
            return writeBusVector(vector ?? {}, address, data, controlValue, held ? CONTROL_BITS.hlda - 1 : 0);
        }
        const controls = held ? HELD_CONTROL : bitDrives(I80386DX_CONTROL_PINS, controlValue);
        if (packed) return {address, data, controls};
        return {...(address === null ? RELEASED_ADDRESS : bitDrives(ADDRESS, address)),
            ...(data === null ? RELEASED_DATA : bitDrives(DATA, data)), ...controls};
    }

    endPhase(read, readDataWord) {
        if (!this.#open) throw new CircuitFault('CLOCK_ORDER', 'beginPhase required');
        this.#open = false;
        try {
            if (input(read, 'reset')) {
                this.#reset();
                return null;
            }
            if (this.#phase === 1) {
                this.#phase = 2;
                this.#writeHold = null;
                if (this.#nextCycle && !this.#addressRequested && this.#interruptBeat === 0 &&
                    (this.#state === 'T2' || this.#state === 'T1P')) {
                    // BS16# has priority when both are asserted.
                    this.#addressRequested = input(read, 'na_n') === 0 && input(read, 'bs16_n') === 1;
                }
                return null;
            }
            this.#phase = 1;
            if (this.#state === 'T1' || this.#state === 'T1P') {
                this.#state = 'T2';
                if (this.#addressRequested) this.#issueNextAddress();
                return null;
            }
            if (this.#state === 'inta-gap') {
                if (--this.#interruptGap === 0) this.#startInterruptBeat(2);
                return null;
            }
            if (this.#state !== 'T2' && this.#state !== 'T2P') return null;

            const cycle = this.#cycle;
            if (input(read, 'ready_n')) {
                cycle.waits++;
                if (this.#addressRequested && this.#state === 'T2') this.#issueNextAddress();
                return null;
            }
            return this.#interruptBeat ? this.#acknowledgeInterrupt(read, cycle) : this.#acknowledge(read, cycle, readDataWord);
        } catch (error) {
            this.#reset();
            this.#state = 'fault';
            throw error;
        }
    }

    #acknowledgeInterrupt(read, {kind, address, width, waits}) {
        const beat = this.#interruptBeat;
        const value = beat === 2 ? readBits(DATA.slice(0, 8), pin => input(read, pin)) : undefined;
        this.#cycle = null;
        if (beat === 1) {
            this.#state = 'inta-gap';
            this.#interruptGap = INTERRUPT_GAP_STATES;
        } else {
            this.#interruptBeat = 0;
            this.#state = 'idle';
        }
        return {kind, address, width, waits, beat, value};
    }

    #acknowledge(read, cycle, readDataWord) {
        const narrow = input(read, 'bs16_n') === 0;
        if (cycle.secondBeat && !narrow) {
            throw new CircuitFault('BUS_SIZE_MISMATCH', 'BS16# must remain asserted for the second beat');
        }
        if (narrow && this.#addressRequested) {
            throw new CircuitFault('BUS_SIZE_MISMATCH', 'BS16# must stay negated once NA# has been sampled');
        }

        // Even when logical bytes are ignored, every read pin needs a defined level.
        const data = cycle.write ? 0 : readDataWord ? readDataWord() : readBits(DATA, pin => input(read, pin));
        if (cycle.write) this.#writeHold = cycle.data;
        if (narrow && !cycle.secondBeat && cycle.lane < 2 && cycle.lane + cycle.width > 2) {
            cycle.secondBeat = true;
            cycle.lowerWord = data & 0xffff;
            cycle.controlValue |= CONTROL_BITS.be0_n | CONTROL_BITS.be1_n;
            if (cycle.write) cycle.data = mirrorUpperWord(cycle.word) >>> 0;
            this.#state = 'T1';
            return null;
        }

        // An upper logical word arrives on D0–D15 for any 16-bit upper beat.
        const upperWordRemapped = narrow && (cycle.secondBeat || cycle.lane >= 2);
        const word = upperWordRemapped ? (cycle.lowerWord | (data << 16)) >>> 0 : data;
        const value = cycle.write ? undefined :
            ((word >>> (8 * cycle.lane)) & byteWidthMask(cycle.width)) >>> 0;
        const result = {kind: cycle.kind, address: cycle.address, width: cycle.width, waits: cycle.waits, value};
        if (this.#nextCycle) result.pipelined = cycle.pipelined;
        const next = this.#next;
        this.#cycle = this.#next = null;
        this.#addressRequested = false;
        this.#state = 'idle';
        if (next) {
            this.#startRequest(next);
            this.#cycle.pipelined = true;
            this.#state = 'T1P';
        }
        return result;
    }

    #reset() {
        this.#state = 'reset';
        this.#phase = 1;
        this.#cycle = this.#next = null;
        this.#addressRequested = false;
        this.#writeHold = null;
        this.#interruptBeat = 0;
        this.#interruptGap = 0;
        this.#locked = false;
    }
}
