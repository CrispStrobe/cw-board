import {CircuitFault} from './digital-circuit.js';
import {I80387, UnsupportedI80387, i80387Operand} from './i80387.js';

/*
 * The bus side of an 80387 on the wired 386DX board.
 *
 * The CPU sends an opcode to 800000F8h and moves operands through 800000FCh.
 * PEREQ asks for each operand, BUSY# is low until the result is ready and
 * ERROR# is low while an unmasked exception is pending.
 *
 * The addresses, the pins and their meaning follow the Intel documents, and the
 * execution times are the middle of the ranges given there. Two things are choices
 * of this model: the layout of the opcode word and the order in which FNSTENV
 * and FNSAVE move the 387's own state.
 */

export const NPX_OPCODE_PORT = 0x800000f8;
export const NPX_DATA_PORT = 0x800000fc;

/** The control, status and tag words as the 387 moves them, one in each double word. */
export const NPX_ENVIRONMENT_BYTES = 12;
const ENVIRONMENT_BYTES = NPX_ENVIRONMENT_BYTES, REGISTER_BYTES = 80;
const ENVIRONMENT_TRANSFERS = {
    'load-environment': {load: ENVIRONMENT_BYTES, store: 0}, restore: {load: ENVIRONMENT_BYTES + REGISTER_BYTES, store: 0},
    'store-environment': {load: 0, store: ENVIRONMENT_BYTES}, save: {load: 0, store: ENVIRONMENT_BYTES + REGISTER_BYTES}
};

/** The bytes which this opcode moves through the data port, or null if it is undefined. */
export function npxTransfer(opcode) {
    const operand = i80387Operand(opcode);
    return typeof operand === 'string' ? ENVIRONMENT_TRANSFERS[operand] : operand;
}

const PHASES_PER_CLOCK = 2;

/*
 * Clock counts of whole instructions from section 5 of the Intel387 DX data
 * sheet (240448-005), as ranges or single figures. They assume a prefetched
 * instruction and no wait states.
 */
const IN_REGISTERS = {
    add: [12, 26], compare: [13, 21], divide: [77, 80]
};
// Real and integer operands, by the format in bits 9 and 10 of the opcode:
// 32-bit real, 32-bit integer, 64-bit real, 16-bit integer.
const FROM_MEMORY = {
    add: [[12, 29], [34, 56], [15, 34], [38, 64]],
    multiply: [[19, 32], [43, 71], [23, 53], [46, 74]],
    compare: [[13, 25], [34, 52], [14, 27], [39, 62]],
    divide: [[77, 85], [101, 114], [81, 91], [105, 124]]
};
const LOAD = [[9, 18], [26, 42], [16, 23], [42, 53]];
const STORE = [[25, 43], [57, 76], [32, 44], [58, 76]];
const OPERATIONS = ['add', 'multiply', 'compare', 'compare', 'add', 'add', 'divide', 'divide'];
/** The other memory forms, by the first three bits of the opcode and the group. */
const OTHER_MEMORY = {
    0o14: 71, 0o15: 19, 0o16: [103, 104], 0o17: 15, // FLDENV, FLDCW, FNSTENV, FNSTCW
    0o35: [12, 43], 0o37: [46, 52], // FLD and FSTP, extended real
    0o54: 308, 0o56: [375, 376], 0o57: 15, // FRSTOR, FNSAVE, FNSTSW
    0o74: [45, 97], 0o75: [26, 54], 0o76: [112, 190], 0o77: [60, 82] // FBLD, FILD, FBSTP, FISTP
};
/** D9 E0 to FF: FCHS, FABS, FTST, FXAM, the constants and the functions. */
const FUNCTIONS = {
    0x1e0: [17, 24], 0x1e1: [14, 21], 0x1e4: [17, 25], 0x1e5: [24, 37], 0x1e8: [15, 22], 0x1e9: [26, 36],
    0x1ea: [26, 36], 0x1eb: [26, 36], 0x1ec: [25, 35], 0x1ed: [26, 38], 0x1ee: [10, 17],
    0x1f0: [167, 410], 0x1f1: [99, 436], 0x1f2: [162, 430], 0x1f3: [250, 420], 0x1f4: [42, 63], 0x1f5: [81, 168],
    0x1f6: 22, 0x1f7: 21, 0x1f8: [56, 140], 0x1f9: [210, 447], 0x1fa: [97, 111], 0x1fb: [150, 650],
    0x1fc: [41, 62], 0x1fd: [44, 82], 0x1fe: [121, 680], 0x1ff: [122, 680]
};

function datasheetClocks(opcode) {
    const first = opcode >>> 8, group = (opcode >>> 3) & 7;
    const operation = OPERATIONS[group], format = first >>> 1;
    if ((opcode & 0xc0) !== 0xc0) {
        if (!(first & 1)) {
            const range = FROM_MEMORY[operation][format];
            // Reversed forms with integers take longer.
            if (group === 7 && format === 3) return [135, 141];
            const longer = format === 1 && group === 7 || format === 3 && group === 5;
            return longer ? range.map(clocks => clocks + 1) : range;
        }
        return OTHER_MEMORY[8 * first + group] ?? (group ? STORE : LOAD)[format];
    }
    if (first === 1 && opcode >= 0x1e0) return FUNCTIONS[opcode];
    if (first === 0 || first === 4 || first === 6) {
        const toOther = first !== 0;
        // The sheet names typical figures for a product.
        if (operation === 'multiply') return toOther ? 52 : 49;
        const range = IN_REGISTERS[operation];
        const longer = operation === 'compare' ? false : group === 4 || group === 5 ? !toOther : toOther;
        return longer ? range.map(clocks => clocks + 3) : range;
    }
    if (first === 1) return [[7, 12], [10, 17], 12][group]; // FLD, FXCH, FNOP
    if (first === 5) return group === 0 ? 18 : group < 4 ? [7, 11] : IN_REGISTERS.compare; // FFREE, FST, FUCOM
    // FNCLEX, FNINIT and FNSTSW AX.
    return {0x3e2: 11, 0x3e3: 33, 0x7e0: 13}[opcode] ?? (first === 2 ? IN_REGISTERS.compare : 12);
}

/**
 * The clocks between the last operand and the result. The sheet does not say
 * how the operands decide within a range, so this takes its middle, less the
 * two clocks of each bus cycle in which the board moves the opcode and operands.
 */
function executionClocks(opcode) {
    const clocks = datasheetClocks(opcode) ?? 12;
    const middle = typeof clocks === 'number' ? clocks : (clocks[0] + clocks[1]) / 2;
    const {load, store} = npxTransfer(opcode), bytes = load || store;
    const words = Math.ceil(bytes / 4);
    // An environment has seven double words in memory. FNSTSW AX has none there.
    const inMemory = bytes >= ENVIRONMENT_BYTES ? words + 4 : opcode === 0x7e0 ? 0 : words;
    return Math.max(2, Math.floor(middle) - 2 * (1 + words + inMemory));
}

const littleEndian = (bytes, first) =>
    (bytes[first] | (bytes[first + 1] << 8) | (bytes[first + 2] << 16) | (bytes[first + 3] << 24)) >>> 0;

export class Wired386DXNPX {
    #unit = new I80387();
    // idle, operand (data to come), executing or result (data to fetch)
    #state = 'idle';
    #opcode = 0;
    #bytes = null;
    #moved = 0;
    #until = Infinity;
    #error = 1;

    get busy() { return this.#state !== 'idle'; }
    get requesting() { return this.#state === 'operand' || this.#state === 'result'; }
    /** ERROR# is low. It follows the numeric unit once the operation has ended. */
    get error() { return this.#error; }
    /** The phase in which the levels change without a bus cycle. */
    get wakeAt() { return this.#until; }
    /** ERROR# is high and stays there when the operation ends. */
    get errorFree() { return !this.#error && !this.#unit.error; }

    /** Whether this write ends without a protocol error. */
    accepts(port, value) {
        return port === NPX_OPCODE_PORT ? !this.requesting && npxTransfer(value) !== null : this.#state === 'operand';
    }

    /** Whether a result waits at the data port. */
    offers(port) { return port === NPX_DATA_PORT && this.#state === 'result'; }

    reset() {
        this.#unit.reset();
        this.#state = 'idle';
        this.#bytes = null;
        this.#until = Infinity;
        this.#error = 1;
    }

    /** End an operation whose time is over at `phase`. */
    sync(phase) {
        if (this.#state !== 'executing' || phase < this.#until) return;
        this.#until = Infinity;
        this.#error = Number(this.#unit.error);
        this.#state = this.#bytes ? 'result' : 'idle';
        this.#moved = 0;
    }

    /** A write cycle which ends in `phase`. */
    write(port, value, phase) {
        if (port === NPX_OPCODE_PORT) return this.#start(value, phase);
        if (this.#state !== 'operand') throw new CircuitFault('NPX_PROTOCOL', 'the 387 did not ask for an operand');
        for (let i = 0; i < 4 && this.#moved < this.#bytes.length; i++) this.#bytes[this.#moved++] = (value >>> (8 * i)) & 255;
        if (this.#moved === this.#bytes.length) this.#execute(this.#bytes, phase);
    }

    #start(opcode, phase) {
        if (this.requesting) throw new CircuitFault('NPX_PROTOCOL', 'an operand transfer is still open');
        const transfer = npxTransfer(opcode);
        if (!transfer) throw new CircuitFault('UNSUPPORTED_NPX_OPCODE', `387 opcode ${opcode.toString(16)}h`);
        this.#opcode = opcode;
        if (transfer.load) {
            // An operation still running has already left its result.
            this.#until = Infinity;
            this.#error = Number(this.#unit.error);
            this.#state = 'operand';
            this.#bytes = new Uint8Array(transfer.load);
            this.#moved = 0;
        } else this.#execute(null, phase);
    }

    #execute(input, phase) {
        const unit = this.#unit, opcode = this.#opcode, operand = i80387Operand(opcode);
        try {
            if (typeof operand !== 'string') this.#bytes = unit.execute(opcode, input);
            else if (input) {
                unit.loadEnvironment({
                    control: input[0] | (input[1] << 8), status: input[4] | (input[5] << 8), tag: input[8] | (input[9] << 8)
                });
                if (operand === 'restore') unit.loadRegisterBytes(input, ENVIRONMENT_BYTES);
                this.#bytes = null;
            } else {
                const {control, status, tag} = unit;
                this.#bytes = new Uint8Array(npxTransfer(opcode).store);
                for (const [i, word] of [control, status, tag].entries()) {
                    this.#bytes[4 * i] = word & 255;
                    this.#bytes[4 * i + 1] = word >>> 8;
                }
                if (operand === 'save') {
                    this.#bytes.set(unit.registerBytes(), ENVIRONMENT_BYTES);
                    unit.initialize();
                } else unit.maskExceptions();
            }
        } catch (error) {
            if (!(error instanceof UnsupportedI80387)) throw error;
            throw new CircuitFault('UNSUPPORTED_NPX_OPCODE', error.message);
        }
        const start = this.#state === 'executing' ? Math.max(this.#until, phase) : phase;
        this.#state = 'executing';
        this.#until = start + PHASES_PER_CLOCK * executionClocks(opcode);
    }

    /** The word which a read cycle finds on the data pins. */
    peek(port) {
        // No instruction reads the opcode port; it shows the status word.
        if (port === NPX_OPCODE_PORT) return this.#unit.status;
        // The logic of an AT makes the CPU finish a store which ended in an error.
        if (this.#state === 'idle' && this.#error) return 0xffffffff;
        if (this.#state !== 'result') throw new CircuitFault('NPX_PROTOCOL', 'the 387 has no result to read');
        return littleEndian(this.#bytes, this.#moved);
    }

    /** A read cycle has ended. */
    read(port) {
        if (port === NPX_OPCODE_PORT || this.#state !== 'result') return;
        this.#moved += 4;
        if (this.#moved < this.#bytes.length) return;
        this.#state = 'idle';
        this.#bytes = null;
    }

    inspect() {
        const {control, status, tag} = this.#unit;
        return {busy: this.busy, request: this.requesting, error: Boolean(this.#error), control, status, tag};
    }

    registerBytes() { return this.#unit.registerBytes(); }

    getState() {
        return {
            unit: this.#unit.saveState(), state: this.#state, opcode: this.#opcode, bytes: this.#bytes && [...this.#bytes],
            moved: this.#moved, until: this.#until, error: this.#error
        };
    }

    setState({unit, state, opcode, bytes, moved, until, error}) {
        this.#unit.restoreState(unit);
        this.#state = state;
        this.#opcode = opcode;
        this.#bytes = bytes && Uint8Array.from(bytes);
        this.#moved = moved;
        this.#until = until;
        this.#error = error;
    }
}
