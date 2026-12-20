/**
 * compactflash — LAB-19: 8-bit CompactFlash True-IDE-style task-file subset.
 *
 * Ports are the standard eight register offsets:
 *   0 DATA, 1 ERROR/FEATURES, 2 SECTOR COUNT, 3 LBA0, 4 LBA1, 5 LBA2,
 *   6 DEVICE/HEAD, 7 STATUS/COMMAND.
 *
 * Supported commands are READ SECTORS ($20) and WRITE SECTORS ($30) for one
 * 512-byte sector per command addressed by the 24-bit LBA. A READ loads the
 * sector into a data buffer and asserts DRQ; each read from the data port
 * returns one byte until the sector is exhausted. A WRITE accepts 512 data
 * bytes into a staging buffer and commits them to the image only after the
 * final byte, so a missing card or aborted transfer preserves the last saved
 * image. Out-of-range sectors and unsupported commands set ERR with IDNF/ABRT
 * and leave the image untouched.
 *
 * Card removal (eject) leaves data/status reads at $FF, aborts active
 * transfers and records error = 'card missing'; insert() re-enables the card
 * with the saved image intact.
 *
 * @module
 */

export const CF_SECTOR_BYTES = 512;
export const CF_PORT = Object.freeze({
    DATA: 0,
    ERROR: 1,
    SECTOR_COUNT: 2,
    LBA0: 3,
    LBA1: 4,
    LBA2: 5,
    DEVICE: 6,
    STATUS_COMMAND: 7,
});
export const CF_STATUS = Object.freeze({
    BUSY: 0x80,
    DRDY: 0x40,
    DSC: 0x10,
    DRQ: 0x08,
    ERR: 0x01,
});
export const CF_ERROR = Object.freeze({
    ABRT: 0x04,
    IDNF: 0x10,
});
export const CF_COMMAND = Object.freeze({
    READ_SECTORS: 0x20,
    WRITE_SECTORS: 0x30,
});

export class CompactFlash8 {
    constructor({ image = null, sectors = 8, present = true } = {}) {
        if (image !== null && image !== undefined) {
            if (!(image instanceof Uint8Array) || image.length === 0
                || image.length % CF_SECTOR_BYTES !== 0) {
                throw new RangeError('CompactFlash image must be a non-empty multiple of 512 bytes');
            }
            this.image = image.slice();
        } else {
            if (!Number.isInteger(sectors) || sectors < 1 || sectors > 0x10000) {
                throw new RangeError('CompactFlash sectors must be an integer 1..65536');
            }
            this.image = new Uint8Array(sectors * CF_SECTOR_BYTES);
        }
        this.present = present !== false;
        this.error = this.present ? null : 'card missing';
        this.reset();
    }

    get sectorCount() {
        return this.image.length / CF_SECTOR_BYTES;
    }

    _clearTransfer() {
        this._readBuffer = null;
        this._readIndex = 0;
        this._writeBuffer = null;
        this._writeIndex = 0;
    }

    reset() {
        this._clearTransfer();
        this.registers = {
            features: 0,
            sectorCount: 1,
            lba0: 0,
            lba1: 0,
            lba2: 0,
            device: 0,
        };
        this.lastErrorRegister = 0;
        this.error = this.present ? null : 'card missing';
        this.status = this.present ? CF_STATUS.DRDY : 0;
    }

    eject() {
        this.present = false;
        this.error = 'card missing';
        this._clearTransfer();
        this.status = 0;
        this.lastErrorRegister = 0;
    }

    insert() {
        this.present = true;
        this.reset();
    }

    _lba() {
        return (this.registers.lba0 | (this.registers.lba1 << 8)
            | (this.registers.lba2 << 16)) >>> 0;
    }

    _fail(errorRegister, reason) {
        this._clearTransfer();
        this.lastErrorRegister = errorRegister & 0xff;
        this.status = CF_STATUS.DRDY | CF_STATUS.ERR;
        this.error = reason;
    }

    _startRead() {
        const lba = this._lba();
        if (lba >= this.sectorCount) {
            this._fail(CF_ERROR.IDNF, 'sector out of range');
            return;
        }
        this._clearTransfer();
        this._readBuffer = this.image.slice(
            lba * CF_SECTOR_BYTES,
            (lba + 1) * CF_SECTOR_BYTES,
        );
        this._readIndex = 0;
        this.lastErrorRegister = 0;
        this.error = null;
        this.status = CF_STATUS.DRDY | CF_STATUS.DRQ;
    }

    _startWrite() {
        const lba = this._lba();
        if (lba >= this.sectorCount) {
            this._fail(CF_ERROR.IDNF, 'sector out of range');
            return;
        }
        this._clearTransfer();
        this._writeBuffer = new Uint8Array(CF_SECTOR_BYTES);
        this._writeIndex = 0;
        this.lastErrorRegister = 0;
        this.error = null;
        this.status = CF_STATUS.DRDY | CF_STATUS.DRQ;
    }

    readPort(port) {
        const offset = port & 7;
        if (!this.present) {
            this.error = 'card missing';
            return 0xff;
        }
        switch (offset) {
            case CF_PORT.DATA: {
                if (!this._readBuffer) return 0xff;
                const value = this._readBuffer[this._readIndex++];
                if (this._readIndex >= CF_SECTOR_BYTES) {
                    this._readBuffer = null;
                    this._readIndex = 0;
                    this.status = CF_STATUS.DRDY;
                }
                return value;
            }
            case CF_PORT.ERROR:
                return this.lastErrorRegister;
            case CF_PORT.SECTOR_COUNT:
                return this.registers.sectorCount;
            case CF_PORT.LBA0:
                return this.registers.lba0;
            case CF_PORT.LBA1:
                return this.registers.lba1;
            case CF_PORT.LBA2:
                return this.registers.lba2;
            case CF_PORT.DEVICE:
                return this.registers.device;
            case CF_PORT.STATUS_COMMAND:
                return this.status;
            default:
                return 0xff;
        }
    }

    writePort(port, value) {
        const offset = port & 7;
        const byte = value & 0xff;
        if (!this.present) {
            this.error = 'card missing';
            return;
        }
        switch (offset) {
            case CF_PORT.DATA: {
                if (!this._writeBuffer) return;
                this._writeBuffer[this._writeIndex++] = byte;
                if (this._writeIndex >= CF_SECTOR_BYTES) {
                    const lba = this._lba();
                    if (lba < this.sectorCount) {
                        this.image.set(this._writeBuffer, lba * CF_SECTOR_BYTES);
                        this.error = null;
                    } else {
                        this.lastErrorRegister = CF_ERROR.IDNF;
                        this.error = 'sector out of range';
                    }
                    this._writeBuffer = null;
                    this._writeIndex = 0;
                    this.status = CF_STATUS.DRDY | (this.error ? CF_STATUS.ERR : 0);
                }
                return;
            }
            case CF_PORT.ERROR:
                this.registers.features = byte;
                return;
            case CF_PORT.SECTOR_COUNT:
                this.registers.sectorCount = byte || 1;
                return;
            case CF_PORT.LBA0:
                this.registers.lba0 = byte;
                return;
            case CF_PORT.LBA1:
                this.registers.lba1 = byte;
                return;
            case CF_PORT.LBA2:
                this.registers.lba2 = byte;
                return;
            case CF_PORT.DEVICE:
                this.registers.device = byte;
                return;
            case CF_PORT.STATUS_COMMAND:
                if (byte === CF_COMMAND.READ_SECTORS) this._startRead();
                else if (byte === CF_COMMAND.WRITE_SECTORS) this._startWrite();
                else this._fail(CF_ERROR.ABRT, 'unsupported command');
                return;
            default:
                return;
        }
    }

    readDataPort() { return this.readPort(CF_PORT.DATA); }
    writeDataPort(value) { this.writePort(CF_PORT.DATA, value); }
    readStatusPort() { return this.readPort(CF_PORT.STATUS_COMMAND); }
    writeCommandPort(value) { this.writePort(CF_PORT.STATUS_COMMAND, value); }
}

export default CompactFlash8;
