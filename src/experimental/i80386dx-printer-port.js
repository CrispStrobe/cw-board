import {bitPins} from './digital-circuit.js';

export const PRINTER_PORT_BASE = 0x378;
/** The PIC input of the first printer port. */
export const PRINTER_IRQ = 7;
const DATA_REGISTER = 0, STATUS_REGISTER = 1, CONTROL_REGISTER = 2;
export const PRINTER_DATA = bitPins('pd', 8);
export const PRINTER_CONTROL = ['strobe_n', 'autofeed_n', 'init_n', 'select_in_n'];
export const PRINTER_STATUS = ['error_n', 'select', 'paper_out', 'ack_n', 'busy'];
const STROBE = 0x01, AUTO_FEED = 0x02, NOT_INIT = 0x04, SELECT_IN = 0x08, IRQ_ENABLE = 0x10;
// Bits without a pin read as ones.
const CONTROL_LATCH = 0x1f, CONTROL_UNUSED = 0xe0, STATUS_UNUSED = 0x07;

/**
 * The first parallel port of a PC: a data latch at 378h, the printer's status
 * at 379h and a control latch at 37Ah. BUSY and three of the control lines are
 * inverted between the bits and the pins, as on the original adapter. IRQ7
 * follows ACK# while control bit 4 is set, so its edge comes as ACK# ends.
 */
export class Wired386DXPrinterPort {
    #data = 0;
    #control = 0;

    reset() { this.#data = this.#control = 0; }

    matches(register) { return register <= CONTROL_REGISTER; }

    /** The byte a read returns, given the levels on the status pins in their order. An open pin is high. */
    peek(register, readStatus) {
        if (register === DATA_REGISTER) return this.#data;
        if (register === CONTROL_REGISTER) return this.#control | CONTROL_UNUSED;
        const [error, select, paper, ack, busy] = readStatus.map(read => read() !== 0);
        return STATUS_UNUSED | (error ? 0x08 : 0) | (select ? 0x10 : 0) | (paper ? 0x20 : 0) | (ack ? 0x40 : 0) | (busy ? 0 : 0x80);
    }

    read() {}

    write(register, value) {
        if (register === DATA_REGISTER) this.#data = value;
        else if (register === CONTROL_REGISTER) this.#control = value & CONTROL_LATCH;
    }

    get data() { return this.#data; }

    /** The levels of the control pins, in their order. */
    get controlLevels() {
        return [Number(!(this.#control & STROBE)), Number(!(this.#control & AUTO_FEED)),
            Number((this.#control & NOT_INIT) !== 0), Number(!(this.#control & SELECT_IN))];
    }

    interruptLevel(ack) { return Number((this.#control & IRQ_ENABLE) !== 0 && ack !== 0); }

    getState() { return {data: this.#data, control: this.#control}; }
    setState({data, control}) {
        this.#data = data;
        this.#control = control;
    }
}

// The time from the strobe to ACK#, and the length of ACK#.
const PRINT_PHASES = 512, ACK_PHASES = 64;

/**
 * A printer which keeps every byte it is sent. STROBE# going low takes the
 * byte on the data pins and raises BUSY. ACK# then pulses, and BUSY falls with
 * its end. INIT# drops a byte in work. The printer is always selected and adds
 * no line feeds, so it leaves SELECT IN# and AUTO FEED# alone.
 */
export class WiredPrinter {
    #strobe = 1;
    #init = 1;
    #ackAt = Infinity;
    #readyAt = Infinity;
    #ack = 1;
    #online = true;
    #paper = true;
    #printed = 0;
    output = [];

    /** The first phase whose levels differ without a change of the inputs. */
    get wakeAt() { return Math.min(this.#ackAt, this.#readyAt); }

    /** Follow the input pins and the time. `readByte` reads the data pins. */
    sample(strobe, init, readByte, now) {
        if (this.#ackAt <= now) {
            this.#ackAt = Infinity;
            this.#ack = 0;
        }
        if (this.#readyAt <= now) {
            this.#readyAt = Infinity;
            this.#ack = 1;
        }
        const fell = this.#strobe === 1 && strobe === 0;
        this.#strobe = strobe === 0 ? 0 : 1;
        this.#init = init === 0 ? 0 : 1;
        if (!this.#init) {
            this.#ackAt = this.#readyAt = Infinity;
            this.#ack = 1;
        } else if (fell && !this.busy) {
            this.output.push(readByte());
            this.#printed++;
            this.#ackAt = now + PRINT_PHASES;
            this.#readyAt = now + PRINT_PHASES + ACK_PHASES;
        }
    }

    get ready() { return this.#online && this.#paper; }
    get busy() { return !this.ready || !this.#init || this.#readyAt !== Infinity; }

    /** The levels of the status pins, in their order. */
    get statusLevels() {
        return [Number(this.ready), Number(this.#online), Number(!this.#paper), this.#ack, Number(this.busy)];
    }

    set({online = this.#online, paper = this.#paper}) {
        if (typeof online !== 'boolean' || typeof paper !== 'boolean') throw new TypeError('online and paper must be boolean');
        this.#online = online;
        this.#paper = paper;
    }

    inspect() { return {online: this.#online, paper: this.#paper, busy: this.busy, printed: this.#printed}; }

    getState() {
        return {strobe: this.#strobe, init: this.#init, ackAt: this.#ackAt, readyAt: this.#readyAt, ack: this.#ack,
            online: this.#online, paper: this.#paper, printed: this.#printed, output: [...this.output]};
    }

    setState({strobe, init, ackAt, readyAt, ack, online, paper, printed, output}) {
        this.#strobe = strobe;
        this.#init = init;
        this.#ackAt = ackAt;
        this.#readyAt = readyAt;
        this.#ack = ack;
        this.#online = online;
        this.#paper = paper;
        this.#printed = printed;
        this.output = [...output];
    }
}
