import {ExperimentalATA16} from './ata16.js';

export const ATA_PORT_BASE = 0x1f0;
/** The part answers 1F0h to 1F7h and 3F6h. These are offsets from the first port. */
export const ATA_CONTROL_REGISTER = 0x3f6 - ATA_PORT_BASE;
export const ATA_PORT_SPAN = ATA_CONTROL_REGISTER + 1;
export const ATA_IRQ = 14;
const STATUS = 7;
const DRQ = 0x08;
// INTRQ is low at least this long after a command, so that the next interrupt is an edge.
const LOW_PHASES = 8;
const SECTOR_BYTES = 512;
const SECTOR_WORDS = SECTOR_BYTES / 2;
const STATE = ['error', 'features', 'sectorCount', 'sectorNumber', 'cylinderLow', 'cylinderHigh', 'driveHead', 'status',
    'command', 'control', 'buffer', 'wordIndex', 'direction', '_intersector', '_intersectorRemaining', '_irqPending', '_irqOutput'];

/** The geometry of the `hardDisk` option, which INT 13h can address in full. */
export function hardDiskGeometry(option) {
    if (option === null || typeof option !== 'object') throw new TypeError('hardDisk must hold an image and its geometry');
    const {image, cylinders, heads, sectors, boot = false} = option;
    if (!(image instanceof Uint8Array)) throw new TypeError('hardDisk.image must be a Uint8Array');
    if (typeof boot !== 'boolean') throw new TypeError('hardDisk.boot');
    for (const [name, value, limit] of [['cylinders', cylinders, 1024], ['heads', heads, 16], ['sectors', sectors, 63]]) {
        if (!Number.isInteger(value) || value < 1 || value > limit) throw new RangeError(`hardDisk.${name} must be 1 to ${limit}`);
    }
    if (image.length !== cylinders * heads * sectors * SECTOR_BYTES) {
        throw new RangeError('hardDisk.image does not match its geometry');
    }
    return {cylinders, heads, sectors, boot};
}

/**
 * One ATA disk with programmed I/O: a 16-bit data port, byte-wide registers and
 * INTRQ. Commands answer at once and the pause between two sectors has a fixed
 * length, so neither is a measure of any real disk.
 */
export class Wired386DXATA {
    #disk;
    #syncedAt = 0;
    #lowUntil = 0;
    // The first phase that can move INTRQ or the status.
    #wakeAt = Infinity;

    constructor({image, cylinders, heads, sectors}) {
        this.#disk = new ExperimentalATA16(image, {cylinders, heads, sectors});
    }

    sync(phases) {
        this.#disk.advance(phases - this.#syncedAt);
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
        this.#disk.reset();
        this.#syncedAt = phases;
        this.#lowUntil = 0;
        this.#schedule();
    }

    /** What a read would return. Reading itself moves the sector buffer on or releases INTRQ. */
    peek(register) {
        const disk = this.#disk;
        if (register === ATA_CONTROL_REGISTER) return disk.readRegister(6, {alternate: true});
        if (register === STATUS) return disk.driveHead & 0x10 && !(disk.control & 4) ? 0 : disk.status;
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
        else if (register === ATA_CONTROL_REGISTER) this.#disk.writeRegister(6, value, {control: true});
        else {
            this.#disk.writeRegister(register, value);
            if (register === STATUS) this.#lowUntil = this.#syncedAt + LOW_PHASES;
        }
        this.#schedule();
    }

    #offers(direction) {
        const disk = this.#disk;
        return disk.direction === direction && (disk.status & DRQ) !== 0 && !(disk.control & 4) && !(disk.driveHead & 0x10);
    }

    // Up to the last word of a sector, the data port only moves the buffer on.
    #movesOn(direction, width) { return width === 2 && this.#offers(direction) && this.#disk.wordIndex < SECTOR_WORDS - 1; }

    /** Whether a read leaves INTRQ and the status as they are. */
    readsQuietly(register, width) { return register === 0 ? this.#movesOn('read', width) : register !== STATUS; }
    writesQuietly(width) { return this.#movesOn('write', width); }

    inspect() {
        const {status, error, command} = this.#disk;
        return {status, error, command, irq: this.interruptLevel === 1};
    }

    exportImage() { return this.#disk.mediaBytes(); }

    getState() {
        return {disk: Object.fromEntries(STATE.map(name => [name, this.#disk[name]])), image: this.#disk.image,
            syncedAt: this.#syncedAt, lowUntil: this.#lowUntil};
    }

    setState({disk, image, syncedAt, lowUntil}) {
        if (!(image instanceof Uint8Array) || image.length !== this.#disk.image.length) {
            throw new RangeError('hard disk image in the saved state');
        }
        Object.assign(this.#disk, disk, {image});
        this.#syncedAt = syncedAt;
        this.#lowUntil = lowUntil;
        this.#schedule();
    }
}
