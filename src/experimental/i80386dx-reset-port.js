import {CircuitFault} from './digital-circuit.js';

export const RESET_PORT_BASE = 0x64;
const PULSE_RESET = 0xfe;
const PULSE_PHASES = 64;

/**
 * The part of an AT keyboard controller which programs use to restart the
 * machine: command FEh at port 64h pulses RESET of the CPU and its 387. The
 * other devices keep their state. Status reads show both buffers empty.
 */
export class Wired386DXResetPort {
    #remaining = 0;
    #level = 0;

    reset() { this.#remaining = 0; }

    validate(register, write, value) {
        if (write && value !== PULSE_RESET) {
            throw new CircuitFault('UNSUPPORTED_RESET_PORT_COMMAND',
                `port 64h only takes command FEh, not ${value.toString(16).toUpperCase().padStart(2, '0')}h`);
        }
    }

    peek() { return 0; }
    read() {}
    write() { this.#remaining = PULSE_PHASES; }

    /** The level on the CPU's RESET in this phase: the board's own reset or the pulse. */
    advance(level) {
        this.#level = Number(level === 1 || this.#remaining > 0);
        if (this.#remaining) this.#remaining--;
        return this.#level;
    }

    get idle() { return !this.#remaining && !this.#level; }

    getState() { return {remaining: this.#remaining, level: this.#level}; }
    setState({remaining, level}) {
        this.#remaining = remaining;
        this.#level = level;
    }
}
