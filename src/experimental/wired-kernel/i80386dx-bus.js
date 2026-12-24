import {CircuitFault, bitPins, bitDrives, readBits} from '../digital-circuit.js';
import {describeI80386DXBus, writeBusVector, I80386DX_CONTROL_PINS} from '../i80386dx-bus.js';

const ADDRESS = bitPins('a', 32).slice(2);
const DATA = bitPins('d', 32);
const INTERRUPT_DATA = DATA.slice(0, 8);
const RELEASED_ADDRESS = Object.freeze(Object.fromEntries(ADDRESS.map(pin => [pin, 'Z'])));
const RELEASED_DATA = Object.freeze(Object.fromEntries(DATA.map(pin => [pin, 'Z'])));
const HELD_CONTROL = Object.freeze(Object.fromEntries(I80386DX_CONTROL_PINS.map(pin =>
    [pin, pin === 'hlda' ? 1 : 'Z'])));
const KINDS = [null, 'code-read', 'memory-read', 'memory-write', 'io-read', 'io-write', 'interrupt-acknowledge'];
const BATCH_CAPACITY = 1024;
const ROW_WORDS = 12;
const STATES = ['reset-required', 'reset', 'idle', 'hold', 'T1', 'T2', 'inta-gap', 'fault'];
// The versioned C state has nine header words followed by the cycle.
const STATE_WORDS = 20;
const STATE_OPEN = 2;

const NEED_READY = 2, NEED_SIZE = 4, NEED_DATA = 8, NEED_VECTOR = 16;

function input(read, pin) {
    const level = read(pin);
    if (level !== 0 && level !== 1) {
        throw new CircuitFault(level === 'Z' ? 'FLOATING' : 'UNKNOWN', pin);
    }
    return level;
}

function check(code, clockMessage) {
    if (code < 2) return;
    if (code === 2) throw new CircuitFault('CLOCK_ORDER', clockMessage);
    if (code === 3) throw new CircuitFault('RESET_REQUIRED', 'assert RESET to start or recover');
    if (code === 4) throw new CircuitFault('BUS_SIZE_MISMATCH', 'BS16# must remain asserted for the second beat');
    if (code === 6) throw new CircuitFault('BUS_UNAVAILABLE', 'requires reset and the start of an idle bus period');
    throw new RangeError('unsupported 386DX bus cycle');
}

/** A private Wasm instance owns one bus. The normal board still resolves every
 * phase externally. runResolvedPhases is for a pre-resolved pin tape.
 */
export class NativeI80386DXBus {
    #exports;
    #hold;
    #drives;
    #receipt;
    #rows;
    #state;

    constructor({enabled = false, hold = false, module} = {}) {
        if (enabled !== true) throw new CircuitFault('EXPERIMENT_DISABLED', 'enabled:true required');
        if (!(module instanceof WebAssembly.Module)) throw new TypeError('compiled wired Wasm module required');
        const {exports: e} = new WebAssembly.Instance(module, {});
        if (e.dx_bus_version?.() !== 1 || e.dx_bus_state_bytes() !== STATE_WORDS * 4) {
            throw new TypeError('386DX bus ABI mismatch');
        }
        // Closing and opening phases can read the live ABI state directly.
        this.#state = new Uint32Array(e.memory.buffer, e.dx_bus_state_ptr(), STATE_WORDS);
        this.#exports = e;
        this.#hold = hold;
        this.#drives = new Uint32Array(e.memory.buffer, e.dx_bus_drives_ptr(), 5);
        this.#receipt = new Uint32Array(e.memory.buffer, e.dx_bus_receipt_ptr(), 6);
        this.#rows = new Uint32Array(e.memory.buffer, e.dx_bus_rows_ptr(), BATCH_CAPACITY * ROW_WORDS);
        e.dx_bus_initialize(Number(hold));
    }

    part(id = 'cpu') { return describeI80386DXBus(id, this.#hold); }
    get canSubmit() { return this.#exports.dx_bus_available() === 1; }
    get locked() { return this.#exports.dx_bus_locked() === 1; }

    releaseLock() {
        if (!this.canSubmit)
            throw new CircuitFault('BUS_UNAVAILABLE', 'finish the memory cycle before releasing LOCK#');
        check(this.#exports.dx_bus_unlock());
    }

    submit({kind, address, width, value, locked = false}) {
        if (!this.canSubmit) check(6);
        const id = KINDS.indexOf(kind);
        if (id < 1 || id > 5) throw new RangeError('unsupported 386DX bus cycle');
        if ((locked || this.locked) && id !== 2 && id !== 3)
            throw new RangeError('LOCK# requires an operand memory cycle');
        if (!Number.isInteger(address) || address < 0 || address > (id >= 4 ? 0xffff : 0xffffffff) ||
            !Number.isInteger(width) || width < 1 || width + (address & 3) > 4)
            throw new RangeError('cycle must fit within one aligned bus word');
        if ((id === 3 || id === 5) && (!Number.isInteger(value) || value < 0 || value >= 2 ** (8 * width)))
            throw new RangeError('write value does not fit the byte lanes');
        check(this.#exports.dx_bus_submit(id, address, width, value ?? 0, Number(Boolean(locked))));
    }

    submitInterruptAcknowledge() {
        check(this.#exports.dx_bus_submit(6, 0, 0, 0, 0));
    }

    beginPhase(read, packed = false, vector) {
        const e = this.#exports;
        if (this.#state[STATE_OPEN]) check(2, 'endPhase required');
        const reset = input(read, 'reset');
        const hold = e.dx_bus_begin_inputs(reset) ? input(read, 'hold') : 0;
        check(e.dx_bus_begin(reset, hold), 'endPhase required');
        const drives = this.#drives;
        const flags = drives[0];
        const address = flags & 1 ? drives[1] : null;
        const data = flags & 2 ? drives[2] : null;
        const controlValue = drives[3], controlZ = drives[4];
        if (packed === 'vector') return writeBusVector(vector ?? {}, address, data, controlValue, controlZ);
        const controls = controlZ ? HELD_CONTROL : bitDrives(I80386DX_CONTROL_PINS, controlValue);
        if (packed) return {address, data, controls};
        return {...(address === null ? RELEASED_ADDRESS : bitDrives(ADDRESS, address)),
            ...(data === null ? RELEASED_DATA : bitDrives(DATA, data)), ...controls};
    }

    endPhase(read, readDataWord) {
        const e = this.#exports;
        if (!this.#state[STATE_OPEN]) check(2, 'beginPhase required');
        try {
            const reset = input(read, 'reset');
            // Ask which pins an acknowledged phase would sample. The
            // query is pure and the physical READY# pin still decides
            // whether the remaining inputs are read.
            const onAcknowledge = e.dx_bus_end_inputs(reset, 0);
            const ready = onAcknowledge & NEED_READY ? input(read, 'ready_n') : 0;
            const requested = ready ? 0 : onAcknowledge;
            const narrow = requested & NEED_SIZE ? input(read, 'bs16_n') === 0 : false;
            if (requested & NEED_SIZE && e.dx_bus_second_beat() && !narrow) check(4);
            let data = 0;
            if (requested & NEED_VECTOR) data = readBits(INTERRUPT_DATA, pin => input(read, pin));
            else if (requested & NEED_DATA) data = readDataWord ? readDataWord() : readBits(DATA, pin => input(read, pin));
            const result = e.dx_bus_end(reset, ready, Number(narrow), data);
            check(result);
            return result === 1 ? this.#completion() : null;
        } catch (error) {
            e.dx_bus_fault();
            throw error;
        }
    }

    #completion() {
        const receipt = this.#receipt;
        const id = receipt[0], beat = receipt[4];
        const value = id === 3 || id === 5 || beat === 1 ? undefined : receipt[5];
        return {kind: KINDS[id], address: receipt[1], width: receipt[2], waits: receipt[3],
            ...(beat ? {beat} : {}), value};
    }

    runResolvedPhases(inputs, {trace = false} = {}) {
        if (!Array.isArray(inputs) || !inputs.length || inputs.length > BATCH_CAPACITY)
            throw new RangeError('native bus batch requires 1–1024 resolved phases');
        let row = 0;
        for (const {reset = 0, hold = 0, ready = 0, narrow = 0, data = 0} of inputs) {
            if (![reset, hold, ready, narrow].every(level => level === 0 || level === 1) ||
                !Number.isInteger(data) || data < 0 || data > 0xffffffff)
                throw new RangeError('resolved bus pin levels');
            this.#rows.set([reset, hold, ready | (narrow << 1), data], row);
            row += ROW_WORDS;
        }
        const count = this.#exports.dx_bus_run(inputs.length);
        const outcome = this.#rows[(count - 1) * ROW_WORDS + 9];
        check(outcome, 'finish the open phase before a batch');
        const result = {phases: count, transfer: outcome === 1 ? this.#completion() : null};
        if (trace) result.drives = Array.from({length: count}, (_, i) => {
            const row = i * ROW_WORDS + 4;
            const flags = this.#rows[row];
            return {address: flags & 1 ? this.#rows[row + 1] : null, data: flags & 2 ? this.#rows[row + 2] : null,
                controlValue: this.#rows[row + 3], controlZ: this.#rows[row + 4]};
        });
        return result;
    }

    saveState() {
        const [state, phase, open, held, hasHeld, interruptBeat, interruptGap, locked, ,
            id, address, width, lane, write, word, waits, second, lowerWord, controlValue, data] = this.#state;
        if (open) throw new CircuitFault('CHECKPOINT_BUSY', 'finish the open bus phase');
        return {
            state: STATES[state], phase, writeHold: hasHeld ? held : null, interruptBeat, interruptGap,
            locked: Boolean(locked), cycle: id ? {
                kind: KINDS[id], address, width, lane, write, word: word | 0, waits,
                secondBeat: Boolean(second), lowerWord, controlValue, data: write ? data : null
            } : null
        };
    }

    restoreState(state) {
        const index = STATES.indexOf(state?.state);
        const cycle = state?.cycle;
        const id = cycle ? KINDS.indexOf(cycle.kind) : 0;
        if (index < 0 || id < 0 || (state.phase !== 1 && state.phase !== 2))
            throw new CircuitFault('CHECKPOINT_INVALID', 'native bus state');
        const view = this.#state;
        view.set([index, state.phase, 0, state.writeHold ?? 0, Number(state.writeHold !== null),
            state.interruptBeat, state.interruptGap, Number(state.locked), Number(this.#hold)]);
        view.fill(0, 9);
        if (cycle) view.set([id, cycle.address, cycle.width, cycle.lane, cycle.write,
            cycle.word, cycle.waits, Number(cycle.secondBeat), cycle.lowerWord,
            cycle.controlValue, cycle.data ?? 0], 9);
    }
}
