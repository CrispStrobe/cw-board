import {CircuitFault} from './digital-circuit.js';
import {I80387, UnsupportedI80387, i80387Operand} from './i80387.js';

/*
 * The bus side of an 80387 on the wired 386DX board.
 *
 * The CPU sends an opcode to 800000F8h and moves operands through 800000FCh.
 * PEREQ asks for each operand, BUSY# is low until the result is ready and
 * ERROR# is low while an unmasked exception is pending.
 *
 * The addresses, the pins and their meaning follow the Intel documents. Three
 * things are choices of this model: the layout of the opcode word, the order in
 * which FNSTENV and FNSAVE move the 387's own state, and the execution times.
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

/** Rough execution times in CPU clocks, by the kind of operation. They are not datasheet figures. */
function executionClocks(opcode) {
    const first = opcode >>> 8, group = (opcode >>> 3) & 7;
    const register = (opcode & 0xc0) === 0xc0;
    if (register && first === 1 && opcode >= 0x1f0) {
        // FSQRT, FSCALE, FRNDINT, FPREM and the stack pointer; the rest is transcendental.
        return {0x1f5: 90, 0x1f6: 20, 0x1f7: 20, 0x1f8: 90, 0x1fa: 125, 0x1fc: 70, 0x1fd: 70}[opcode] ?? 300;
    }
    // The arithmetic opcodes have an even first byte, apart from register moves.
    if (!(first & 1) && (!register || first === 0 || first === 4 || first === 6)) {
        return group === 1 ? 45 : group >= 6 ? 90 : 30;
    }
    return 20;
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
