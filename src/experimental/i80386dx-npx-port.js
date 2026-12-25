/*
 * The logic of an AT between the 387 and the CPU.
 *
 * When ERROR# falls it requests IRQ13 and holds BUSY# low, so the CPU waits at
 * its next numeric instruction until the handler writes port F0h. ERROR#
 * itself reaches the CPU only from RESET to FNINIT, which is how the CPU finds
 * the 387. A store which ends in an error leaves the CPU waiting for PEREQ, so
 * this logic raises it while it holds BUSY#. A write to port F1h resets the 387.
 */

export const NPX_PORT_BASE = 0xf0;
export const NPX_PORT_IRQ = 5; // IRQ13 on the secondary PIC

export class Wired386DXNPXPort {
    #latched = false;
    #initialized = false;
    #resetRequested = false;
    #resetLevel = 0;
    #levels = {npx_busy_n: 1, npx_error_n: 1, npx_pereq: 0};

    reset() {
        this.#latched = this.#initialized = false;
    }

    /** Any byte written to F0h releases BUSY# and the request. One to F1h also resets the 387. */
    write(register) {
        this.#latched = false;
        if (register === 1) {
            this.#initialized = false;
            this.#resetRequested = true;
        }
    }

    /** RESET of the 387 in this phase: the board's own, or one phase after a write to F1h. */
    advanceReset(level) {
        this.#resetLevel = Number(level === 1 || this.#resetRequested);
        this.#resetRequested = false;
        return this.#resetLevel;
    }

    get resetIdle() { return !this.#resetRequested && this.#resetLevel === 0; }

    /** The status lines pass through unchanged as long as ERROR# stays high. */
    get transparent() { return this.#initialized && !this.#latched && this.resetIdle; }

    // Nothing drives the lines during a read.
    peek() { return 0xff; }
    read() {}

    /** Follow the pins of the 387. */
    sample(levels) {
        if (this.#initialized && this.#levels.npx_error_n && !levels.npx_error_n) this.#latched = true;
        if (levels.npx_error_n) this.#initialized = true;
        this.#levels = levels;
    }

    get outputs() {
        const {npx_busy_n: busy, npx_error_n: error, npx_pereq: request} = this.#levels;
        return {
            busy_n: Number(busy && !this.#latched), error_n: Number(this.#initialized || error),
            pereq: Number(request || (this.#latched && busy)), irq13: Number(this.#latched)
        };
    }

    getState() {
        return {latched: this.#latched, initialized: this.#initialized, resetRequested: this.#resetRequested,
            resetLevel: this.#resetLevel, levels: this.#levels};
    }

    setState({latched, initialized, resetRequested, resetLevel, levels}) {
        this.#latched = latched;
        this.#initialized = initialized;
        this.#resetRequested = resetRequested;
        this.#resetLevel = resetLevel;
        this.#levels = levels;
    }
}
