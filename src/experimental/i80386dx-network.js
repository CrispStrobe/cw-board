import {NE2000} from '../ne2000.js';
import {RTC_PHASES_PER_SECOND} from './i80386dx-rtc.js';

/** The jumper settings of the card. The first of each is the usual one. */
export const NETWORK_PORT_BASES = [0x300, 0x280, 0x320, 0x340];
export const NETWORK_IRQS = [3, 5, 9, 10, 11];
export const NETWORK_PORT_SPAN = 32;
const DATA_PORT = 0x10, RESET_PORT = 0x18;
const COMMAND = 0, BOUNDARY = 3, INTERRUPT_STATUS = 7, INTERRUPT_MASK = 0x0f;
const STOP = 0x01, START = 0x02, TRANSMIT = 0x04, REMOTE = 0x38, REMOTE_READ = 0x08, REMOTE_WRITE = 0x10;
const RECEIVED = 0x01, TRANSMITTED = 0x02, REMOTE_DONE = 0x40, RESET_STATUS = 0x80;
const WORDS = 0x01;
const MONITOR = 0x20, LOOPBACK = 0x06;
const SHORTEST_FRAME = 60, LONGEST_FRAME = 1514, PAGE = 256;
// Preamble, check sequence and the gap between frames, at 10 Mbit/s.
const FRAME_OVERHEAD = 24;
const PHASES_PER_BYTE = RTC_PHASES_PER_SECOND * 8 / 10_000_000;
const WAITING_FRAMES = 256;
// Two milliseconds.
const REMINDER_PHASES = Math.ceil(RTC_PHASES_PER_SECOND / 500);
const frameTime = length => Math.ceil((length + FRAME_OVERHEAD) * PHASES_PER_BYTE);

/** `network: true` or its settings, complete. */
export function networkSettings(network) {
    if (network === true) network = {};
    if (network === null || typeof network !== 'object' || Array.isArray(network)) throw new TypeError('network');
    const {port = NETWORK_PORT_BASES[0], irq = NETWORK_IRQS[0], mac = [0x02, 0x00, 0x00, 0x8b, 0x86, 0x01], ...rest} = network;
    if (Object.keys(rest).length) throw new TypeError(`network has no setting ${Object.keys(rest)[0]}`);
    if (!NETWORK_PORT_BASES.includes(port)) throw new RangeError('network.port must be 0x280, 0x300, 0x320 or 0x340');
    if (!NETWORK_IRQS.includes(irq)) throw new RangeError('network.irq must be 3, 5, 9, 10 or 11');
    if (!(Array.isArray(mac) || mac instanceof Uint8Array) || mac.length !== 6 ||
        [...mac].some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255) || (mac[0] & 1)) {
        throw new TypeError('network.mac must be six bytes of a single station');
    }
    return {port, irq, mac: [...mac]};
}

/**
 * An NE2000 around the shared model of the chip. It adds the time a frame
 * takes at 10 Mbit/s in both directions and what the drivers of real systems
 * look for: the second half of the signature behind the station address, a
 * remote transfer of no bytes, one which goes on at the start of the ring when
 * it reaches the end, the reset status of a stopped card and page 2. An
 * abort without a transfer does not count as the end of one: the interrupt
 * handler of BSD aborts each time and would never see the last interrupt. In
 * word mode each access moves a word. A bus which splits one accesses an even
 * port and the odd one after it, and the odd one does not count: the packet
 * driver of DOS reads single bytes and gets every other byte of the station
 * address, which the card has twice.
 *
 * `link` is the wire, anything with `send(frame, card)`, such as the `Lan` of
 * `src/net`. A frame which comes in through `deliver` waits for its turn on
 * the wire, and further while the ring has no room for it: the simulated
 * hosts seldom send a frame twice, so the card does not lose one. Linux
 * takes nine frames, clears the receive status and leaves the rest in the ring
 * until another comes in. None may, so the card then raises the status again.
 * `clock` returns the board's phase.
 */
export class Wired386DXNetwork {
    #nic;
    #clock;
    #sending = null;
    #sentAt = Infinity;
    #waiting = [];
    #wireFreeAt = 0;
    #arrivesAt = Infinity;
    #held = false;
    #remindAt = Infinity;
    // The high half of the word under way, and where a write puts it.
    #high = 0xff;
    #highAt = 0;
    #counts = {sent: 0, received: 0, ignored: 0, dropped: 0};
    link = null;
    /** The request has fallen, and the wire does not show it yet. */
    lowered = false;

    constructor({mac}, clock) {
        this.#clock = clock;
        this.#nic = new NE2000({mac});
        this.#sign();
    }

    #sign() { this.#nic.prom.fill(0x57, 28, 32); }

    /** The first phase at which something happens by itself. */
    get wakeAt() { return Math.min(this.#sentAt, this.#arrivesAt, this.#remindAt); }
    get interruptLevel() { return this.#nic._irq; }

    /** RESET, or an access to the reset port. The frames on the wire stay there. */
    reset() {
        this.lowered ||= this.#nic._irq === 1;
        this.#nic.reset();
        this.#sign();
        this.#sending = null;
        this.#sentAt = Infinity;
        this.#remindAt = Infinity;
        this.#retry();
    }

    /** Finish the frames whose time has come. */
    sync(now) {
        // The PIC sees the request fall before it rises again.
        if (this.lowered) return;
        if (this.#sentAt <= now) {
            const frame = this.#sending;
            this.#sending = null;
            this.#sentAt = Infinity;
            this.#nic.txStatus = 0x01;
            this.#nic._setIsr(TRANSMITTED);
            // A stop takes effect after the frame.
            if (this.#nic.cr & STOP) this.#nic.isr |= RESET_STATUS;
            // In loopback the frame does not leave the chip.
            if (!(this.#nic.tcr & LOOPBACK)) {
                this.#counts.sent++;
                this.link?.send(frame, this);
            }
        }
        while (this.#arrivesAt <= now) this.#arrive();
        if (this.#remindAt <= now) {
            this.#remindAt = Infinity;
            if (this.#hasUnread() && !(this.#nic.cr & STOP)) this.#nic._setIsr(RECEIVED);
        }
    }

    /** Whether the ring has frames which the program has not released. */
    #hasUnread() {
        const {curr, bnry, pstart, pstop} = this.#nic;
        return curr !== bnry && curr !== (bnry + 1 === pstop ? pstart : bnry + 1);
    }

    /** Whether a write clears the receive status and leaves frames in the ring. */
    #leavesFrames(register, value) {
        return register === INTERRUPT_STATUS && this.#nic.page === 0 && (value & this.#nic.isr & RECEIVED) !== 0 && this.#hasUnread();
    }

    #arrive() {
        const nic = this.#nic, frame = this.#waiting[0], pages = Math.ceil((frame.length + 4) / PAGE);
        const listening = (nic.cr & (START | STOP)) === START && !(nic.rcr & MONITOR) && !(nic.tcr & LOOPBACK);
        if (listening && nic._accepts(frame) && pages < nic.pstop - nic.pstart) {
            if (!nic._hasRoom(pages)) {
                this.#held = true;
                this.#arrivesAt = Infinity;
                return;
            }
            nic.deliver(frame);
            this.#counts.received++;
        } else this.#counts.ignored++;
        this.#waiting.shift();
        this.#arrivesAt = this.#waiting.length ? this.#arrivesAt + frameTime(this.#waiting[0].length) : Infinity;
        if (!this.#waiting.length) this.#wireFreeAt = this.#clock();
    }

    /** Look again whether a held frame fits. */
    #retry() {
        if (!this.#held) return;
        this.#held = false;
        this.#arrivesAt = this.#clock();
    }

    /** A frame from the wire. */
    deliver(frame) {
        if (this.#waiting.length === WAITING_FRAMES) {
            this.#counts.dropped++;
            return;
        }
        // The wire pads a short frame.
        const bytes = new Uint8Array(Math.min(Math.max(frame.length, SHORTEST_FRAME), LONGEST_FRAME));
        bytes.set(frame.subarray(0, LONGEST_FRAME));
        this.#waiting.push(bytes);
        if (this.#waiting.length === 1) this.#arrivesAt = Math.max(this.#clock(), this.#wireFreeAt) + frameTime(bytes.length);
    }

    /** The byte a read returns. */
    peek(register) {
        const nic = this.#nic;
        if (register >= RESET_PORT) return 0xff;
        if (register >= DATA_PORT) return this.#isHighHalf(register) ? this.#high : nic._rd(nic.rsar);
        if (register === COMMAND) return nic.cr | (this.#sending ? TRANSMIT : 0);
        if (nic.page === 2) {
            return {1: nic.pstart, 2: nic.pstop, 4: nic.tpsr, 12: nic.rcr, 13: nic.tcr, 14: nic.dcr, 15: nic.imr}[register] ?? 0;
        }
        return nic.read(register);
    }

    read(register) {
        if (register >= RESET_PORT) this.reset();
        else if (register >= DATA_PORT && !this.#isHighHalf(register)) {
            this.#nic.read(DATA_PORT);
            if (this.#nic.dcr & WORDS) this.#high = this.#nic.read(DATA_PORT);
            this.#wrap();
        }
    }

    /** Whether an access to the data port is the second one of a word. */
    #isHighHalf(register) { return (register & 1) !== 0 && (this.#nic.dcr & WORDS) !== 0; }

    #writeData(register, value) {
        const nic = this.#nic;
        if (this.#isHighHalf(register)) {
            nic._wr(this.#highAt, value);
            return;
        }
        nic.write(DATA_PORT, value);
        if (nic.dcr & WORDS) {
            this.#highAt = nic.rsar;
            // Nothing drives the high lines for a single byte.
            nic.write(DATA_PORT, 0xff);
        }
        this.#wrap();
    }

    write(register, value) {
        const nic = this.#nic, raised = nic._irq;
        if (this.#leavesFrames(register, value)) this.#remindAt = this.#clock() + REMINDER_PHASES;
        if (register >= RESET_PORT) this.reset();
        else if (register >= DATA_PORT) this.#writeData(register, value);
        else if (register === COMMAND) this.#command(value);
        // The reset status is not cleared by writing to it.
        else nic.write(register, register === INTERRUPT_STATUS && nic.page === 0 ? value & ~RESET_STATUS : value);
        if (register === BOUNDARY) this.#retry();
        if (raised && !nic._irq) this.lowered = true;
    }

    /** A remote transfer which reaches the end of the ring goes on at its start. */
    #wrap() {
        const nic = this.#nic;
        if (nic.rsar === nic.pstop << 8) nic.rsar = nic.pstart << 8;
    }

    #command(value) {
        const nic = this.#nic, done = nic.isr & REMOTE_DONE;
        // Linux changes the page with neither bit set, which leaves the card on or off line.
        if (!(value & (START | STOP))) value |= nic.cr & (START | STOP);
        nic.write(COMMAND, value & ~TRANSMIT);
        nic.isr = (nic.isr & ~REMOTE_DONE) | done;
        if (value & STOP) {
            if (!this.#sending) nic.isr |= RESET_STATUS;
        } else if (value & START) nic.isr &= ~RESET_STATUS;
        nic._updateIrq();
        if (this.#startsNothing(value)) nic._setIsr(REMOTE_DONE);
        if ((value & TRANSMIT) && !(value & STOP) && !this.#sending) {
            const length = Math.min(Math.max(nic.tbcr, SHORTEST_FRAME), LONGEST_FRAME);
            this.#sending = Uint8Array.from({length}, (_, index) => nic._rd((nic.tpsr << 8) + index));
            nic.txStatus = 0;
            this.#sentAt = this.#clock() + frameTime(length);
        }
        this.#retry();
    }

    /** Whether a command starts a remote transfer of no bytes, which is over at once. */
    #startsNothing(command) {
        const remote = command & REMOTE;
        return (remote === REMOTE_READ || remote === REMOTE_WRITE) && this.#nic.rbcr === 0;
    }

    /** Whether the end of a remote transfer would raise the interrupt. */
    #endsTransfer() { return this.#nic.rbcr <= 2 && (this.#nic.imr & REMOTE_DONE) !== 0; }

    /** Whether a read neither raises an interrupt nor resets the card. */
    readsQuietly(register) { return register < DATA_PORT || (register < RESET_PORT && !this.#endsTransfer()); }

    /** Whether a write can at most lower the interrupt, and starts neither a frame nor a clock. */
    writesQuietly(register, value) {
        if (register >= RESET_PORT) return false;
        if (register >= DATA_PORT) return !this.#endsTransfer();
        if (register === COMMAND) {
            return !(value & TRANSMIT) && !this.#held && !((this.#nic.imr & REMOTE_DONE) && this.#startsNothing(value));
        }
        const {page} = this.#nic;
        return page === 1 || !(register === INTERRUPT_MASK || (register === BOUNDARY && this.#held) || this.#leavesFrames(register, value));
    }

    inspect() {
        const {isr, imr, cr} = this.#nic;
        return {mac: [...this.#nic.rom], running: (cr & (START | STOP)) === START, isr, imr,
            irq: this.interruptLevel, waiting: this.#waiting.length, ...this.#counts};
    }

    getState() {
        const nic = this.#nic;
        return {nic: nic.getState(), txStatus: nic.txStatus, rsr: nic.rsr, sending: this.#sending, sentAt: this.#sentAt, waiting: [...this.#waiting], wireFreeAt: this.#wireFreeAt,
            arrivesAt: this.#arrivesAt, held: this.#held, remindAt: this.#remindAt, high: this.#high, highAt: this.#highAt, lowered: this.lowered, counts: {...this.#counts}};
    }

    setState({nic, txStatus, rsr, sending, sentAt, waiting, wireFreeAt, arrivesAt, held, remindAt, high, highAt, lowered, counts}) {
        this.#nic.setState(nic);
        this.#nic.txStatus = txStatus;
        this.#nic.rsr = rsr;
        this.#sending = sending && Uint8Array.from(sending);
        this.#sentAt = sentAt;
        this.#waiting = waiting.map(frame => Uint8Array.from(frame));
        this.#wireFreeAt = wireFreeAt;
        this.#arrivesAt = arrivesAt;
        this.#held = held;
        this.#remindAt = remindAt;
        this.#high = high;
        this.#highAt = highAt;
        this.lowered = lowered;
        this.#counts = {...counts};
    }
}
