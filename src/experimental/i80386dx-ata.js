import {ExperimentalATA16} from './ata16.js';

export const ATA_PORT_BASE = 0x1f0;
/** The part answers 1F0h to 1F7h and 3F6h. These are offsets from the first port. */
export const ATA_CONTROL_REGISTER = 0x3f6 - ATA_PORT_BASE;
export const ATA_PORT_SPAN = ATA_CONTROL_REGISTER + 1;
export const ATA_IRQ = 14;
const DRIVE = 6;
const STATUS = 7;
const SECOND_DRIVE = 0x10;
const DIAGNOSE = 0x90;
const IDENTIFY = 0xec;
const DRQ = 0x08;
const BUSY = 0x80;
// INTRQ is low at least this long after a command, so that the next interrupt is an edge.
const LOW_PHASES = 8;
const SECTOR_BYTES = 512;
const SECTOR_WORDS = SECTOR_BYTES / 2;
const STATE = ['error', 'features', 'sectorCount', 'sectorNumber', 'cylinderLow', 'cylinderHigh', 'driveHead', 'status',
    'command', 'control', 'buffer', 'wordIndex', 'direction', '_intersector', '_intersectorRemaining', '_irqPending', '_irqOutput'];

// The words of the drive's own description which hold text, and how long it is.
const NAMES = [[10, 20, 'serial'], [23, 8, 'revision'], [27, 40, 'model']];

/** Texts are padded with blanks, and the first character of each pair is in the high byte. */
function describe(buffer, names) {
    for (const [word, length, name] of NAMES) {
        const text = names[name].padEnd(length);
        for (let at = 0; at < length; at++) buffer[word * 2 + (at ^ 1)] = text.charCodeAt(at);
    }
}

function driveGeometry(option, path) {
    if (option === null || typeof option !== 'object') throw new TypeError(`${path} must hold an image and its geometry`);
    const {image, cylinders, heads, sectors} = option;
    if (!(image instanceof Uint8Array)) throw new TypeError(`${path}.image must be a Uint8Array`);
    for (const [name, value, limit] of [['cylinders', cylinders, 1024], ['heads', heads, 16], ['sectors', sectors, 63]]) {
        if (!Number.isInteger(value) || value < 1 || value > limit) throw new RangeError(`${path}.${name} must be 1 to ${limit}`);
    }
    if (image.length !== cylinders * heads * sectors * SECTOR_BYTES) {
        throw new RangeError(`${path}.image does not match its geometry`);
    }
    return {cylinders, heads, sectors};
}

/** The geometry of the `hardDisk` option, which INT 13h can address in full. */
export function hardDiskGeometry(option) {
    const geometry = driveGeometry(option, 'hardDisk');
    const {boot = false, second = null} = option;
    if (typeof boot !== 'boolean') throw new TypeError('hardDisk.boot');
    return {...geometry, boot, ...(second === null ? {} : {second: driveGeometry(second, 'hardDisk.second')})};
}

/**
 * One or two ATA disks with programmed I/O: a 16-bit data port, byte-wide registers
 * and INTRQ. Commands answer at once and the pause between two sectors has a fixed
 * length, so neither is a measure of any real disk.
 *
 * Both disks of a cable take each register write, and the selected one runs the
 * commands and answers. The disk model is always the first drive, which stays
 * silent while the other is selected. The second one therefore gets its drive
 * bit inverted.
 */
export class Wired386DXATA {
    #disks;
    // The one which the drive bit selects.
    #disk;
    #syncedAt = 0;
    #lowUntil = 0;
    // The first phase that can move INTRQ or the status.
    #wakeAt = Infinity;

    constructor({second = null, ...first}) {
        this.#disks = [first, ...(second ? [second] : [])].map(({image, cylinders, heads, sectors}) =>
            new ExperimentalATA16(image, {cylinders, heads, sectors}));
        this.#restart();
    }

    /** After a reset the first drive is selected. */
    #restart() {
        if (this.#disks.length > 1) this.#disks[1].driveHead |= SECOND_DRIVE;
        this.#disk = this.#disks[0];
    }

    sync(phases) {
        for (const disk of this.#disks) disk.advance(phases - this.#syncedAt);
        this.#syncedAt = phases;
        this.#schedule();
    }

    #schedule() {
        const pause = this.#syncedAt + this.#disk.nextWake();
        this.#wakeAt = this.#lowUntil > this.#syncedAt ? Math.min(pause, this.#lowUntil) : pause;
    }

    get wakeAt() { return this.#wakeAt; }
    get interruptLevel() { return Number(this.#disk._irqOutput && this.#syncedAt >= this.#lowUntil); }

    reset(phases) {
        for (const disk of this.#disks) disk.reset();
        this.#restart();
        this.#syncedAt = phases;
        this.#lowUntil = 0;
        this.#schedule();
    }

    /** What a read would return. Reading itself moves the sector buffer on or releases INTRQ. */
    peek(register) {
        const disk = this.#disk;
        if (register === ATA_CONTROL_REGISTER) return disk.readRegister(6, {alternate: true});
        if (register === STATUS) return disk.driveHead & 0x10 && !(disk.control & 4) ? 0 : disk.status;
        if (register === DRIVE && disk === this.#disks[1]) return disk.driveHead ^ SECOND_DRIVE;
        if (register !== 0) return disk.readRegister(register);
        const {buffer, wordIndex} = disk;
        return this.#offers('read') ? buffer[wordIndex * 2] | buffer[wordIndex * 2 + 1] << 8 : 0xffff;
    }

    read(register) {
        if (register === 0) this.#disk.readData16();
        else if (register === STATUS) this.#disk.readRegister(STATUS);
        this.#schedule();
    }

    write(register, value) {
        if (register === 0) this.#disk.writeData16(value);
        else if (register === ATA_CONTROL_REGISTER) {
            const held = this.#disk.control & 4;
            for (const disk of this.#disks) disk.writeRegister(DRIVE, value, {control: true});
            if (held && !(this.#disk.control & 4)) this.#restart();
        } else {
            this.#writeRegister(register, value);
            if (register === STATUS) this.#lowUntil = this.#syncedAt + LOW_PHASES;
        }
        this.#schedule();
    }

    #writeRegister(register, value) {
        this.#passOn(register, value);
        // The disk model leaves its names empty.
        if (register !== STATUS || value !== IDENTIFY || !this.#offers('read')) return;
        const number = this.#disks.indexOf(this.#disk) + 1;
        describe(this.#disk.buffer, {serial: `WIRED386-${number}`, revision: '1.0', model: 'WIRED 386DX ATA DISK'});
    }

    #passOn(register, value) {
        const [first, second] = this.#disks;
        if (!second) return first.writeRegister(register, value);
        if (this.#disk.status & BUSY || this.#disk.control & 4) return;
        // Both drives run the diagnostics, and the first one reports for both.
        if (register === STATUS && value === DIAGNOSE) {
            this.#passOn(DRIVE, first.driveHead | SECOND_DRIVE);
            second.writeRegister(STATUS, value);
            second.readRegister(STATUS); // It raises no interrupt of its own.
            this.#passOn(DRIVE, first.driveHead & ~SECOND_DRIVE);
        }
        first.writeRegister(register, value);
        second.writeRegister(register, register === DRIVE ? value ^ SECOND_DRIVE : value);
        if (register === DRIVE) this.#disk = value & SECOND_DRIVE ? second : first;
    }

    #offers(direction) {
        const disk = this.#disk;
        return disk.direction === direction && (disk.status & DRQ) !== 0 && !(disk.control & 4) && !(disk.driveHead & 0x10);
    }

    // Up to the last word of a sector, the data port only moves the buffer on.
    #movesOn(direction, width) { return width === 2 && this.#offers(direction) && this.#disk.wordIndex < SECTOR_WORDS - 1; }

    /** Whether a read leaves the status as it is. */
    readsQuietly(register, width) { return register !== 0 || this.#movesOn('read', width); }

    /** Whether a read lowers INTRQ, as the status register does. */
    releasesRequest(register) { return register === STATUS && (this.#disk._irqPending || this.#disk._irqOutput); }
    writesQuietly(width) { return this.#movesOn('write', width); }

    inspect() {
        const [first, second] = this.#disks.map(({status, error, command}) => ({status, error, command}));
        return {...first, irq: this.interruptLevel === 1, ...(second ? {second} : {})};
    }

    // A host-side invalidation token per drive. Partial sectors live in
    // the transfer buffer and do not change the exported media yet.
    mediaRevision(drive = 0) { return this.#disks[drive]?.masterWriteRevision ?? null; }

    exportImage(drive = 0) { return this.#disks[drive]?.mediaBytes() ?? null; }

    getState() {
        const [first, second] = this.#disks.map(disk =>
            ({disk: Object.fromEntries(STATE.map(name => [name, disk[name]])), image: disk.image}));
        return {...first, syncedAt: this.#syncedAt, lowUntil: this.#lowUntil, ...(second ? {second} : {})};
    }

    setState({syncedAt, lowUntil, second, ...first}) {
        const saved = [first, second];
        for (const [index, {image}] of this.#disks.entries()) {
            const other = saved[index]?.image;
            if (!(other instanceof Uint8Array) || other.length !== image.length) {
                throw new RangeError('hard disk image in the saved state');
            }
        }
        for (const [index, target] of this.#disks.entries()) {
            Object.assign(target, saved[index].disk, {image: saved[index].image});
            // Restored bytes may differ even before the next guest write.
            target.masterWriteRevision++;
        }
        this.#disk = this.#disks.length > 1 && this.#disks[0].driveHead & SECOND_DRIVE ? this.#disks[1] : this.#disks[0];
        this.#syncedAt = syncedAt;
        this.#lowUntil = lowUntil;
        this.#schedule();
    }
}
