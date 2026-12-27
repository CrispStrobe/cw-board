import {CircuitFault} from './digital-circuit.js';

export const RESET_PORT_BASE = 0x60;
const DATA_REGISTER = 0, COMMAND_REGISTER = 4;
const READ_OUTPUTS = 0xd0, WRITE_OUTPUTS = 0xd1, PULSE_RESET = 0xfe, PULSE_NOTHING = 0xff;
// The controller's output lines: bit 0 is RESET, active low, and bit 1 opens the A20 gate.
const NOT_RESET = 0x01, A20_OPEN = 0x02;
const PULSE_PHASES = 64;

/**
 * The part of an AT keyboard controller which programs use to restart the
 * machine: command FEh at port 64h pulses RESET of the CPU and its 387. The
 * other devices keep their state. Status reads show an input buffer which is
 * always empty.
 *
 * With `gate`, the part also has the output line for the A20 gate. D1h and a
 * byte at port 60h set it, D0h reads it back and FFh pulses no line. Only the
 * lines for RESET and A20 exist, so the other bits read as zeros.
 */
export class Wired386DXResetPort {
    #remaining = 0;
    #level = 0;
    #gate;
    #open = false;
    #expectsOutputs = false;
    #answer = null;

    constructor({gate = false} = {}) { this.#gate = gate; }

    reset() {
        this.#remaining = 0;
        this.#open = this.#expectsOutputs = false;
        this.#answer = null;
    }

    matches(register) { return register === COMMAND_REGISTER || (this.#gate && register === DATA_REGISTER); }

    validate(register, write, value) {
        if (!write) return;
        const byte = `${value.toString(16).toUpperCase().padStart(2, '0')}h`;
        if (register === DATA_REGISTER) {
            if (!this.#expectsOutputs) throw new CircuitFault('UNSUPPORTED_KEYBOARD_DATA', `port 60h has no keyboard to take ${byte}`);
            if (!(value & NOT_RESET)) throw new CircuitFault('UNSUPPORTED_KEYBOARD_OUTPUTS', `${byte} would hold the CPU in reset`);
        } else if (value !== PULSE_RESET && !(this.#gate && [READ_OUTPUTS, WRITE_OUTPUTS, PULSE_NOTHING].includes(value))) {
            throw new CircuitFault('UNSUPPORTED_RESET_PORT_COMMAND',
                `port 64h only takes command ${this.#gate ? 'D0h, D1h, FEh or FFh' : 'FEh'}, not ${byte}`);
        }
    }

    peek(register) {
        if (register === COMMAND_REGISTER) return Number(this.#answer !== null);
        return this.#answer ?? 0;
    }

    /** Whether a read changes nothing. */
    readsQuietly(register) { return register === COMMAND_REGISTER || this.#answer === null; }

    read(register) { if (register === DATA_REGISTER) this.#answer = null; }

    write(register, value) {
        if (register === DATA_REGISTER) {
            this.#open = (value & A20_OPEN) !== 0;
            this.#expectsOutputs = false;
            return;
        }
        this.#expectsOutputs = value === WRITE_OUTPUTS;
        if (value === READ_OUTPUTS) this.#answer = this.outputs;
        if (value === PULSE_RESET) this.#remaining = PULSE_PHASES;
    }

    /** The output lines as command D0h shows them. */
    get outputs() { return NOT_RESET | (this.#open ? A20_OPEN : 0); }

    /** Whether the next byte for port 60h sets the output lines. */
    get expectsOutputs() { return this.#expectsOutputs; }

    /** Whether the controller's own line opens the A20 gate. */
    get open() { return this.#open; }

    /** The level on the CPU's RESET in this phase: the board's own reset or the pulse. */
    advance(level) {
        this.#level = Number(level === 1 || this.#remaining > 0);
        if (this.#remaining) this.#remaining--;
        return this.#level;
    }

    get idle() { return !this.#remaining && !this.#level; }

    getState() {
        return {remaining: this.#remaining, level: this.#level,
            ...(this.#gate ? {open: this.#open, expectsOutputs: this.#expectsOutputs, answer: this.#answer} : {})};
    }

    setState({remaining, level, open = false, expectsOutputs = false, answer = null}) {
        this.#remaining = remaining;
        this.#level = level;
        this.#open = open;
        this.#expectsOutputs = expectsOutputs;
        this.#answer = answer;
    }
}
