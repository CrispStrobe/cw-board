// Canonical state is shared with NS16C550 so COM1 checkpoints can cross engines.
const RX_COUNT = 0;
const MCR = 4;
const FCR = 5;
const IRQ = 9;
const RX_START = 10;
const REGISTER_FIELDS = ['divisor', 'ier', 'lcr', 'mcr', 'fcr', 'scr'];

export class NativeI80386DXUART {
    constructor(module, onTx) {
        const {exports} = new WebAssembly.Instance(module);
        if (exports.dx_uart_version?.() !== 1) throw new RangeError('wired COM1 kernel version');
        this.kernel = exports;
        this.state = new Uint32Array(exports.memory.buffer, exports.dx_uart_state_ptr(), RX_START + 16);
        this.onTx = onTx;
        this.reset();
    }

    reset() { this.kernel.dx_uart_reset(); }
    get mcr() { return this.state[MCR]; }
    get irqAsserted() { return Boolean(this.state[IRQ]); }
    get canReceiveByte() { return this.state[RX_COUNT] < (this.state[FCR] & 1 ? 16 : 1); }
    rxPush(value) { this.kernel.dx_uart_rx(value); }
    peek(register) { return this.kernel.dx_uart_read(register, 0); }
    read(register) { return this.kernel.dx_uart_read(register, 1); }

    write(register, value) {
        const output = this.kernel.dx_uart_write(register, value);
        if (output >= 0) this.onTx?.(output);
    }

    getState() {
        return {
            rxFifo: Array.from(this.state.subarray(RX_START, RX_START + this.state[RX_COUNT])),
            ...Object.fromEntries(REGISTER_FIELDS.map((field, index) => [field, this.state[index + 1]])),
            overrun: Boolean(this.state[7]),
            thrEvent: Boolean(this.state[8]),
            irq: this.irqAsserted
        };
    }

    setState(state) {
        if (!Array.isArray(state?.rxFifo) || state.rxFifo.length > 16 ||
            !state.rxFifo.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255) ||
            !REGISTER_FIELDS.every((field, index) => Number.isInteger(state[field]) &&
                state[field] >= 0 && state[field] <= [65535, 15, 255, 31, 255, 255][index])) {
            throw new RangeError('wired COM1 checkpoint state');
        }
        this.state[RX_COUNT] = state.rxFifo.length;
        REGISTER_FIELDS.forEach((field, index) => { this.state[index + 1] = state[field]; });
        this.state[7] = Number(Boolean(state.overrun));
        this.state[8] = Number(Boolean(state.thrEvent));
        this.state[IRQ] = Number(Boolean(state.irq));
        this.state.set(state.rxFifo, RX_START);
    }
}
