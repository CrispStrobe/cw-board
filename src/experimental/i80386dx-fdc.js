import {DOR, ST0, imageSize, resolveGeometry} from '../upd765.js';
import {CircuitFault} from './digital-circuit.js';
import {PinTransferFDC} from './pin-transfer-fdc.js';

// Command bytes without a data transfer: SPECIFY, SENSE DRIVE STATUS,
// RECALIBRATE, SENSE INTERRUPT STATUS, READ ID in FM or MFM, and SEEK.
const SENSE_INTERRUPT = 8;
const CONTROL_COMMANDS = [3, 4, 7, SENSE_INTERRUPT, 0x0a, 0x4a, 15];
// READ TRACK, the deleted data commands and the scans, which the model lacks.
const MISSING_OPCODES = [2, 9, 0x0c, 0x11, 0x19, 0x1d];

/** Whether the uPD765 has no such command. It answers one with a status byte of 80h. */
const isInvalidCommand = value => !MISSING_OPCODES.includes(value & 0x1f) &&
    !CONTROL_COMMANDS.some(command => (command & 0x1f) === (value & 0x1f));

// The interrupt code of a status which only says that the controller left its reset.
const READY_CHANGED = 0xc0;
// How far RECALIBRATE steps: 77 cylinders on a uPD765, and 80 on an Intel 82078.
const SHORT_RECALIBRATE = 77, LONG_RECALIBRATE = 80;

/** Diskette adapter for the wired 386DX board. */
export class Wired386DXFloppy extends PinTransferFDC {
    #mediaGeometry;
    #recalibratesFully;

    constructor(image, geometry, writable, {recalibratesFully = false} = {}) {
        super();
        this.#recalibratesFully = recalibratesFully;
        this.#mediaGeometry = geometry === undefined ? undefined : resolveGeometry(geometry);
        if (image !== undefined) this.replaceImage(image, writable);
    }

    get mediaIdle() {
        return this.phase === 'command' && this.cmdBuf.length === 0 && this.driveBusy === 0;
    }

    /**
     * With `recalibratesFully`, one RECALIBRATE brings the head home from any of 80 cylinders.
     * The board has one drive, and nobody else reports a track 0.
     */
    _recalibrate() {
        const unit = this.cmdBuf[1] & 3, drive = this.drives[unit];
        if (unit) {
            this._completeSeek(unit, ST0.SE | ST0.EC | ST0.IC_ABNORMAL | unit);
            return;
        }
        if (this.#recalibratesFully && drive.track <= LONG_RECALIBRATE) drive.track = Math.min(drive.track, SHORT_RECALIBRATE);
        super._recalibrate();
    }

    /** Whether IRQ6 still announces a reset, and no driver has asked about it. */
    get #announcesReset() {
        return this.intPending && this.pendingInt.length > 0 &&
            this.pendingInt.every(({st0}) => (st0 & READY_CHANGED) === READY_CHANGED);
    }

    /**
     * A command other than SENSE INTERRUPT takes IRQ6 back after a reset. Its own end
     * then makes an edge again, which an edge-triggered PIC would miss otherwise.
     */
    _commandByte(value) {
        if (!this.cmdBuf.length && value !== SENSE_INTERRUPT && this.#announcesReset) {
            this.intPending = false;
            this._refreshIrq();
        }
        super._commandByte(value);
    }

    /** The end of a seek takes the place of reset statuses which nobody has asked for. */
    _completeSeek(drive, status) {
        this.pendingInt = this.pendingInt.filter(({st0}) => (st0 & READY_CHANGED) !== READY_CHANGED);
        super._completeSeek(drive, status);
    }

    replaceImage(image, writable) {
        if (!(image instanceof Uint8Array)) throw new TypeError('floppy image must be a Uint8Array');
        if (typeof writable !== 'boolean') throw new TypeError('floppy writable must be a boolean');
        const geometry = this.#mediaGeometry ?? resolveGeometry(undefined, image.length);
        if (imageSize(geometry) !== image.length) {
            throw new RangeError('floppy image size must match its geometry');
        }
        this.#mediaGeometry = this.insert(0, image.slice(), geometry);
        this.setWriteProtect(0, !writable);
    }

    /** Whether a FIFO write only adds to a command, with more bytes to follow and IRQ6 as it is. */
    extendsCommand(value) {
        if (this.phase !== 'command' || !(this.dor & DOR.NRESET)) return false;
        if (this.cmdBuf.length) return this.cmdBuf.length + 1 < this.cmdLen;
        if (this.#announcesReset) return false; // IRQ6 falls
        return [5, 6, 0x0d].includes(value & 0x1f) || (value !== SENSE_INTERRUPT && CONTROL_COMMANDS.includes(value));
    }

    /** Whether a read leaves IRQ6 and the DMA request as they are. */
    readsQuietly(register) {
        return register === 4 || register === 7 ||
            (register === 5 && this.phase === 'result' && (this.resultIdx > 0 || !this.intPending));
    }

    get geometry() {
        return this.drives[0].geom;
    }

    /** Whether the CPU moves the bytes of this transfer itself. */
    get #polled() {
        return this.phase === 'exec' && this.exec.pio;
    }

    get requesting() {
        return this.phase === 'exec' && !this.exec.pio && Boolean(this.dor & DOR.DMAEN);
    }

    get toMemory() {
        return this.phase === 'exec' && this.exec.toHost;
    }

    get dmaByte() {
        if (!this.requesting || !this.toMemory) throw new CircuitFault('FDC_DMA_PHASE', 'no floppy byte available for DMA');
        return this.exec.buf[this.exec.idx];
    }

    peek(register) {
        if (register === 4 || register === 7) return this.read(register);
        if (this.#polled && this.exec.toHost) return this.exec.buf[this.exec.idx];
        if (this.phase !== 'result') throw new CircuitFault('FDC_FIFO_DIRECTION', 'no floppy result to read');
        return this.resultBuf[this.resultIdx];
    }

    validate(register, write, value) {
        if (!write) {
            if (register === 2) throw new CircuitFault('FDC_WRITE_ONLY', 'digital output register');
            return;
        }
        if (register === 4) throw new CircuitFault('FDC_READ_ONLY', 'main status register');
        if (register !== 5) return;
        if (!(this.dor & DOR.NRESET)) throw new CircuitFault('FDC_HELD_RESET', 'floppy FIFO write');
        if (this.#polled && !this.exec.toHost) return;
        if (this.phase !== 'command') throw new CircuitFault('FDC_FIFO_DIRECTION', 'drain floppy results before writing a command');
        if (this.cmdBuf.length) return;
        if (![5, 6, 0x0d].includes(value & 0x1f) && !CONTROL_COMMANDS.includes(value) && !isInvalidCommand(value)) {
            throw new CircuitFault('UNSUPPORTED_FDC_COMMAND', 'wired floppy supports READ DATA, WRITE DATA, READ ID, FORMAT TRACK and controller setup');
        }
    }

    exportImage() {
        return this.drives[0].image?.slice() ?? null;
    }

    inspect() {
        return {
            dor: this.dor, irq6: Number(this.irq), phase: this.phase, requesting: this.requesting,
            diskInserted: this.drives[0].image !== null, writeProtected: this.drives[0].writeProtect,
            resultRemaining: this.resultBuf.length - this.resultIdx
        };
    }
}
