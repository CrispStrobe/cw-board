import {MC146818} from '../mc146818.js';
import {CircuitFault} from './digital-circuit.js';

export const RTC_BASE = 0x70;
export const RTC_FIRST_SECOND = Date.UTC(2000, 0, 1) / 1000;
const RTC_END_SECOND = Date.UTC(2100, 0, 1) / 1000;
// The PIT runs at 1.193182 MHz, and one of its clocks is eight bus phases.
export const RTC_PHASES_PER_SECOND = 1193182 * 8;

const STATUS_A = 0x0a;
const STATUS_B = 0x0b;
const STATUS_C = 0x0c;
const INTERRUPT_ENABLES = 0x70;
const INTERRUPT_REQUEST = 0x80;
const YEAR = 0x09;
const BINARY = 0x04;
const CENTURY = 0x32;
// Divider codes 11x stop the clock. Its first update follows the release by half a second.
const DIVIDER = 0x70;
const DIVIDER_RESET = 0x60;
const DIVIDER_RUN = 0x20;

// Hard disk type 47, whose geometry the BIOS holds, for none, one or two disks.
const USER_DISK_TYPES = [[], [[0x12, 0xf0], [0x19, 47]], [[0x12, 0xff], [0x19, 47], [0x1a, 47]]];

/** Setup bytes which AT programs read, with the checksum over 10h to 2Dh. */
function setupBytes({memoryKiB, extendedKiB = 0, disketteType, equipment, hardDisks = 0}) {
    const setup = [[0x10, disketteType << 4], ...USER_DISK_TYPES[hardDisks], [0x14, equipment & 0xff], [0x15, memoryKiB & 0xff], [0x16, memoryKiB >>> 8],
        ...(extendedKiB ? [[0x17, extendedKiB & 0xff], [0x18, extendedKiB >>> 8]] : [])];
    const sum = setup.reduce((total, [, value]) => total + value, 0);
    return [...setup, [0x2e, sum >>> 8], [0x2f, sum & 0xff],
        ...(extendedKiB ? [[0x30, extendedKiB & 0xff], [0x31, extendedKiB >>> 8]] : []), [CENTURY, 0x20]];
}

/**
 * MC146818 at ports 70h and 71h. It has its own crystal and battery, so it
 * runs on through a reset. The clock catches up with the bus phases when the
 * CPU reaches it, which keeps it out of every other phase.
 */
export class Wired386DXRTC {
    #clock;
    #preview;
    #syncedAt = 0;
    // Bit 7 of port 70h, which keeps NMI from the CPU.
    #nmiMasked = false;
    // The divider bits of register A while they hold the clock, or zero.
    #held = 0;
    #interrupts;
    // The first phase that can move the interrupt request.
    #wakeAt = Infinity;

    constructor({seconds = RTC_FIRST_SECOND, interrupts = false, ...setup}) {
        if (!Number.isSafeInteger(seconds) || seconds < RTC_FIRST_SECOND || seconds >= RTC_END_SECOND) {
            throw new RangeError('rtcSeconds must be a Unix time from 2000 to 2099');
        }
        const options = {initialUnixSeconds: seconds, initialCmos: setupBytes(setup)};
        this.#clock = new MC146818(RTC_PHASES_PER_SECOND, options);
        this.#preview = new MC146818(RTC_PHASES_PER_SECOND, options);
        this.#interrupts = interrupts;
    }

    // The model refuses modes outside its subset with plain errors.
    #guard(action) {
        try {
            return action();
        } catch (error) {
            throw new CircuitFault('UNSUPPORTED_RTC_ACCESS', error.message);
        }
    }

    sync(phases) {
        if (!this.#held) this.#guard(() => this.#clock.advance(phases - this.#syncedAt));
        this.#syncedAt = phases;
        this.#schedule();
    }

    #schedule() {
        this.#wakeAt = !this.#held && this.#clock.ram[STATUS_B] & INTERRUPT_ENABLES ? this.#syncedAt + this.#clock.nextWake() : Infinity;
    }

    get nmiMasked() { return this.#nmiMasked; }

    get wakeAt() { return this.#wakeAt; }

    /** The level on IR8, which follows IRQ# through the board's inverter. */
    get interruptLevel() { return Number((this.#clock.ram[STATUS_C] & INTERRUPT_REQUEST) !== 0); }

    /** RESET# clears the interrupt enables and flags. Time and RAM stay. */
    reset(phases) {
        this.sync(phases);
        this.#clock.ram[STATUS_B] &= ~INTERRUPT_ENABLES;
        this.#clock.ram[STATUS_C] = 0;
        this.#nmiMasked = false;
        this.#schedule();
    }

    validate(register, write, value) {
        if (!write) return;
        if (!this.#interrupts && register === 1 && this.#clock.index === STATUS_B && (value & INTERRUPT_ENABLES)) {
            throw new CircuitFault('UNSUPPORTED_RTC_MODE', 'the board has no second PIC for IRQ8');
        }
        this.#preview.setState(this.#clock.getState());
        this.#guard(() => this.#preview.write(register, this.#dividerReset(register, value) ? this.#running(value) : this.#countable(register, value)));
    }

    /**
     * Systems which count years from 1900 write 2000 as 100, in BCD A0h. The data sheet leaves
     * such a value open, and here the clock keeps the last two digits.
     */
    #countable(register, value) {
        if (register !== 1 || this.#clock.index !== YEAR) return value;
        if (this.#clock.ram[STATUS_B] & BINARY) return value % 100;
        return value >= 0xa0 ? value - 0xa0 : value;
    }

    #dividerReset(register, value) {
        return register === 1 && this.#clock.index === STATUS_A && (value & DIVIDER_RESET) === DIVIDER_RESET;
    }

    #running(value) { return (value & ~DIVIDER) | DIVIDER_RUN; }

    peek(register) {
        const {index, ram} = this.#clock;
        // Reading register C clears it.
        if (register === 1 && index === STATUS_C) return ram[STATUS_C];
        return this.#held && register === 1 && index === STATUS_A ? (ram[STATUS_A] & ~DIVIDER) | this.#held : this.#clock.read(register);
    }

    /** Whether a read lifts IRQ#, as register C does. */
    releasesRequest(register) { return register === 1 && this.#clock.index === STATUS_C && this.interruptLevel === 1; }

    /** Whether this byte for port 70h only selects a register. */
    selectsQuietly(value) { return ((value & 0x80) !== 0) === this.#nmiMasked; }

    read(register) {
        return this.#held && register === 1 && this.#clock.index === STATUS_A ? this.peek(register) : this.#clock.read(register);
    }

    write(register, value) {
        if (register === 0) this.#nmiMasked = (value & 0x80) !== 0;
        if (this.#dividerReset(register, value)) {
            this.#held = value & DIVIDER;
            value = this.#running(value);
        } else if (this.#held && register === 1 && this.#clock.index === STATUS_A) {
            this.#held = 0;
            this.#clock.cyclePhase = RTC_PHASES_PER_SECOND / 2;
            this.#clock.periodicPhase = 0;
        }
        this.#clock.write(register, this.#countable(register, value));
        this.#schedule();
    }

    /** The time on the clock now, as Unix seconds. */
    secondsAt(phases) {
        const {seconds, cyclePhase, ram} = this.#clock;
        return this.#held || ram[STATUS_B] & 0x80 ? seconds :
            seconds + Math.floor((cyclePhase + phases - this.#syncedAt) / RTC_PHASES_PER_SECOND);
    }

    getState() {
        return {clock: this.#clock.getState(), syncedAt: this.#syncedAt, ...(this.#nmiMasked ? {nmiMasked: true} : {}),
            ...(this.#held ? {held: this.#held} : {})};
    }

    setState({clock, syncedAt, nmiMasked = false, held = 0}) {
        this.#held = held;
        this.#nmiMasked = nmiMasked;
        this.#clock.setState(clock);
        this.#syncedAt = syncedAt;
        this.#schedule();
    }
}
