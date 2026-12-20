/**
 * sram-vga — VID-05: replace the discrete VGA picture ROM with writable
 * SRAM and share its single port between scanout and a CPU through a bus
 * arbiter.
 *
 * The 512Kx8 picture SRAM holds one RGB332 byte per visible pixel at
 * address v * hVisible + h (0..307199 for the documented 640x480 profile),
 * leaving the upper address range available for guard data. Scanout reads
 * one byte for every visible pixel. A CPU read or write queues a request;
 * the arbiter grants scanout priority on active video cycles and grants the
 * CPU on the first blanking cycle. Every wait cycle is counted and recorded
 * in the ownership trace.
 *
 * The SRAM bus keeps raw byte/scanout enables separate from the arbiter so
 * a miswired or forced cycle with both enables high is detected explicitly:
 * it returns a conflict witness and performs neither the read nor the write.
 *
 * @module
 */

import { VGA_COLOR_BARS, VGA_PROFILE, deriveVgaTiming } from './discrete-vga.js';

export const VGA_PICTURE_SRAM_BYTES = 0x80000;

/** Build a per-pixel RGB332 colour-bar image for the picture SRAM. */
export function colorBarPixelImage(profile = VGA_PROFILE) {
    deriveVgaTiming(profile);
    const width = profile.hVisible;
    const height = profile.vVisible;
    const image = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const bar = Math.min(
                VGA_COLOR_BARS.length - 1,
                Math.floor(x * VGA_COLOR_BARS.length / width),
            );
            image[y * width + x] = VGA_COLOR_BARS[bar].code;
        }
    }
    return image;
}

/**
 * Writable picture SRAM with a guarded raw bus cycle. The arbiter produces
 * mutually exclusive enables for normal operation; this layer still refuses
 * and records a cycle where scanout and CPU are enabled together.
 */
export class VgaPictureSram {
    constructor({ bytes = VGA_PICTURE_SRAM_BYTES, fill = 0 } = {}) {
        if (!Number.isInteger(bytes) || bytes < 1 || bytes > VGA_PICTURE_SRAM_BYTES) {
            throw new RangeError(`picture SRAM size must be 1..${VGA_PICTURE_SRAM_BYTES}`);
        }
        this.bytes = bytes;
        this.mem = new Uint8Array(bytes).fill(fill & 0xff);
        this.resetCounters();
    }

    resetCounters() {
        this.cycle = 0;
        this.lastOwner = null;
        this.lastAccess = null;
        this.lastConflict = null;
        this.conflictCount = 0;
        this.conflicts = [];
        this.reads = 0;
        this.writes = 0;
    }

    _checkAddress(addr) {
        if (!Number.isInteger(addr) || addr < 0 || addr >= this.bytes) {
            throw new RangeError(`picture SRAM address ${addr} outside 0..${this.bytes - 1}`);
        }
    }

    peek(addr) {
        this._checkAddress(addr);
        return this.mem[addr];
    }

    poke(addr, value) {
        this._checkAddress(addr);
        this.mem[addr] = value & 0xff;
    }

    /** Load a byte image at address 0; omitted high bytes are zero. */
    load(bytes) {
        if (!(bytes instanceof Uint8Array)) {
            throw new TypeError('picture SRAM image must be a Uint8Array');
        }
        if (bytes.length > this.bytes) {
            throw new RangeError(`picture image of ${bytes.length} bytes exceeds SRAM`);
        }
        this.mem.fill(0);
        this.mem.set(bytes);
    }

    /**
     * One raw SRAM bus cycle.
     * @param {object} [opts]
     * @param {boolean} [opts.scanRead] scanout /OE (read)
     * @param {boolean} [opts.cpuEnable] CPU /CS
     * @param {boolean} [opts.cpuWrite] CPU /WE when cpuEnable is high
     * @param {number} [opts.addr]
     * @param {number} [opts.data]
     */
    cycleAccess({
        scanRead = false,
        cpuEnable = false,
        cpuWrite = false,
        addr = 0,
        data = 0,
    } = {}) {
        const cycle = this.cycle++;
        if (scanRead && cpuEnable) {
            const conflict = {
                cycle,
                reason: 'conflicting enables: scanout and CPU asserted together',
                scanRead: true,
                cpuEnable: true,
                cpuWrite: !!cpuWrite,
                addr,
                data: data & 0xff,
            };
            this.lastConflict = conflict;
            this.conflictCount++;
            if (this.conflicts.length < 64) this.conflicts.push(conflict);
            this.lastOwner = null;
            this.lastAccess = {
                cycle,
                owner: null,
                conflict,
                scanRead: true,
                cpuEnable: true,
                cpuWrite: !!cpuWrite,
                addr,
                readData: null,
                writeData: null,
            };
            return this.lastAccess;
        }
        if (scanRead) {
            this._checkAddress(addr);
            const readData = this.mem[addr];
            this.reads++;
            this.lastOwner = 'scanout';
            this.lastAccess = {
                cycle,
                owner: 'scanout',
                conflict: null,
                scanRead: true,
                cpuEnable: false,
                cpuWrite: false,
                addr,
                readData,
                writeData: null,
            };
            return this.lastAccess;
        }
        if (cpuEnable) {
            this._checkAddress(addr);
            if (cpuWrite) {
                const writeData = data & 0xff;
                this.mem[addr] = writeData;
                this.writes++;
                this.lastOwner = 'cpu';
                this.lastAccess = {
                    cycle,
                    owner: 'cpu',
                    conflict: null,
                    scanRead: false,
                    cpuEnable: true,
                    cpuWrite: true,
                    addr,
                    readData: null,
                    writeData,
                };
                return this.lastAccess;
            }
            const readData = this.mem[addr];
            this.reads++;
            this.lastOwner = 'cpu';
            this.lastAccess = {
                cycle,
                owner: 'cpu',
                conflict: null,
                scanRead: false,
                cpuEnable: true,
                cpuWrite: false,
                addr,
                readData,
                writeData: null,
            };
            return this.lastAccess;
        }
        this.lastOwner = null;
        this.lastAccess = {
            cycle,
            owner: null,
            conflict: null,
            scanRead: false,
            cpuEnable: false,
            cpuWrite: false,
            addr,
            readData: null,
            writeData: null,
        };
        return this.lastAccess;
    }
}

/**
 * Single-port SRAM arbiter. Policy: scanout owns visible-pixel cycles;
 * CPU requests wait while scanout is active and are granted first in
 * blanking, followed by 2D-engine requests. Trace stores ownership
 * transitions (bounded ring) and cumulative wait counts.
 */
export class VgaBusArbiter {
    constructor({ traceLimit = 128 } = {}) {
        if (!Number.isInteger(traceLimit) || traceLimit < 1) {
            throw new RangeError('arbiter traceLimit must be a positive integer');
        }
        this.traceLimit = traceLimit;
        this.reset();
    }

    reset() {
        this.cycle = 0;
        this.scanoutGrants = 0;
        this.cpuGrants = 0;
        this.engineGrants = 0;
        this.idleCycles = 0;
        this.cpuWaitCycles = 0;
        this.engineWaitCycles = 0;
        this.scanoutWaitCycles = 0;
        this.trace = [];
        this.lastDecision = null;
    }

    arbitrate({ scanRequest = false, cpuRequest = false, engineRequest = false } = {}) {
        const cycle = this.cycle++;
        let owner = null;
        if (scanRequest) {
            owner = 'scanout';
            if (cpuRequest) this.cpuWaitCycles++;
            if (engineRequest) this.engineWaitCycles++;
        } else if (cpuRequest) {
            owner = 'cpu';
            if (engineRequest) this.engineWaitCycles++;
        } else if (engineRequest) {
            owner = 'engine';
        }
        const cpuWait = !!(cpuRequest && owner !== 'cpu');
        const engineWait = !!(engineRequest && owner !== 'engine');
        if (owner === 'scanout') this.scanoutGrants++;
        else if (owner === 'cpu') this.cpuGrants++;
        else if (owner === 'engine') this.engineGrants++;
        else this.idleCycles++;
        if (scanRequest && owner !== 'scanout') this.scanoutWaitCycles++;
        const decision = {
            cycle,
            scanRequest: !!scanRequest,
            cpuRequest: !!cpuRequest,
            owner,
            cpuWait,
        };
        if (engineRequest) {
            decision.engineRequest = true;
            decision.engineWait = engineWait;
        }
        const previous = this.trace[this.trace.length - 1];
        if (!previous || previous.owner !== owner
            || previous.scanRequest !== decision.scanRequest
            || previous.cpuRequest !== decision.cpuRequest
            || (previous.engineRequest ?? false) !== (decision.engineRequest ?? false)) {
            this.trace.push(decision);
            if (this.trace.length > this.traceLimit) this.trace.shift();
        }
        this.lastDecision = decision;
        return decision;
    }
}

/**
 * Discrete VGA picture source backed by writable pixel SRAM plus a CPU
 * request queue. Signal outputs match DiscreteVGA so VgaMonitor can observe
 * the same RGB and sync wires.
 */
export class SramVGA {
    constructor({
        profile = VGA_PROFILE,
        image = null,
        arbiter = null,
        sram = null,
        engine = null,
    } = {}) {
        const timing = deriveVgaTiming(profile);
        const visiblePixels = profile.hVisible * profile.vVisible;
        if (!Number.isInteger(visiblePixels) || visiblePixels < 1
            || visiblePixels > VGA_PICTURE_SRAM_BYTES) {
            throw new RangeError('VGA visible picture must fit in the 512Kx8 SRAM');
        }
        this.profile = profile;
        this._timing = timing;
        this.width = profile.hVisible;
        this.height = profile.vVisible;
        if (sram !== null && sram !== undefined) {
            if (!(sram instanceof VgaPictureSram)) {
                throw new TypeError('sram must be a VgaPictureSram');
            }
            if (sram.bytes < visiblePixels) {
                throw new RangeError('picture SRAM is smaller than the visible image');
            }
            this.sram = sram;
        } else {
            this.sram = new VgaPictureSram({ bytes: VGA_PICTURE_SRAM_BYTES });
        }
        if (arbiter !== null && arbiter !== undefined) {
            if (!(arbiter instanceof VgaBusArbiter)) {
                throw new TypeError('arbiter must be a VgaBusArbiter');
            }
            this.arbiter = arbiter;
        } else {
            this.arbiter = new VgaBusArbiter();
        }
        this.engine = null;
        if (image !== null && image !== undefined) this.loadImage(image);
        this.reset();
        if (engine !== null && engine !== undefined) this.attachEngine(engine);
    }

    /** Attach a 2D engine that requests SRAM cycles through this bus arbiter. */
    attachEngine(engine) {
        if (!engine || typeof engine.requestBus !== 'function' || typeof engine.grant !== 'function') {
            throw new TypeError('engine must implement requestBus() and grant()');
        }
        if (this.engine && this.engine !== engine) {
            throw new Error('a 2D engine is already attached');
        }
        this.engine = engine;
        return engine;
    }

    detachEngine(engine = this.engine) {
        if (engine && this.engine === engine) this.engine = null;
        return engine;
    }

    loadImage(bytes) {
        if (!(bytes instanceof Uint8Array)) {
            throw new TypeError('picture image must be a Uint8Array');
        }
        if (bytes.length > this.sram.bytes) {
            throw new RangeError(`picture image of ${bytes.length} bytes exceeds SRAM`);
        }
        this.sram.mem.fill(0);
        this.sram.mem.set(bytes);
    }

    /** Reset timing counters and pending CPU traffic; SRAM contents persist. */
    reset() {
        this.h = 0;
        this.v = 0;
        this.pixels = 0;
        this.frames = 0;
        this._cpuRequest = null;
        this._nextRequestId = 1;
        this._cpuWaitCycles = 0;
        this.cpuWaitCycles = 0;
        this.maxCpuWaitCycles = 0;
        this.cpuCompleted = 0;
        this.cpuWrites = 0;
        this.cpuReads = 0;
        this.lastCpuAccess = null;
    }

    pixelAddress(h, v) {
        return v * this.profile.hVisible + h;
    }

    get cpuPending() {
        return this._cpuRequest !== null;
    }

    _queueCpu(address, write, data) {
        this.sram._checkAddress(address);
        if (this._cpuRequest) {
            throw new Error('a CPU SRAM request is already pending');
        }
        const request = {
            id: this._nextRequestId++,
            addr: address,
            write: !!write,
            data: data & 0xff,
        };
        this._cpuRequest = request;
        return request.id;
    }

    /** Queue a CPU byte write; completes at the first granted cycle. */
    cpuWrite(address, data) {
        if (!Number.isInteger(data)) throw new TypeError('CPU write data must be an integer byte');
        return this._queueCpu(address, true, data);
    }

    /** Queue a CPU byte read; result appears in lastCpuAccess.data. */
    cpuRead(address) {
        return this._queueCpu(address, false, 0);
    }

    /** Emit the current signal, arbitrate/access SRAM, then advance a pixel. */
    step() {
        const p = this.profile;
        const timing = this._timing;
        const h = this.h;
        const v = this.v;
        const blanking = h >= p.hVisible || v >= p.vVisible;
        const scanRequest = !blanking;
        const request = this._cpuRequest;
        const cpuRequest = request !== null;
        const engine = this.engine;
        const engineReq = engine ? engine.requestBus() : null;
        const decision = this.arbiter.arbitrate({
            scanRequest,
            cpuRequest,
            ...(engineReq ? { engineRequest: true } : {}),
        });

        let code = 0;
        if (decision.owner === 'scanout') {
            const access = this.sram.cycleAccess({
                scanRead: true,
                addr: this.pixelAddress(h, v),
            });
            code = access.readData;
        } else if (decision.owner === 'cpu') {
            const access = this.sram.cycleAccess({
                cpuEnable: true,
                cpuWrite: request.write,
                addr: request.addr,
                data: request.data,
            });
            const waitCycles = this._cpuWaitCycles;
            this._cpuWaitCycles = 0;
            this._cpuRequest = null;
            this.lastCpuAccess = {
                id: request.id,
                addr: request.addr,
                write: request.write,
                data: request.write ? (request.data & 0xff) : access.readData,
                readData: access.readData,
                writeData: access.writeData,
                waitCycles,
                cycle: decision.cycle,
                owner: 'cpu',
            };
            this.cpuCompleted++;
            if (request.write) this.cpuWrites++;
            else this.cpuReads++;
            if (waitCycles > this.maxCpuWaitCycles) this.maxCpuWaitCycles = waitCycles;
        } else if (decision.owner === 'engine') {
            const access = this.sram.cycleAccess({
                cpuEnable: true,
                cpuWrite: !!engineReq.write,
                addr: engineReq.addr,
                data: engineReq.data ?? 0,
            });
            engine.grant(engineReq, access, decision);
        } else {
            this.sram.cycleAccess({});
        }

        if (cpuRequest && decision.owner !== 'cpu') {
            this._cpuWaitCycles++;
            this.cpuWaitCycles++;
        }
        if (engineReq && decision.owner !== 'engine' && typeof engine.noteWait === 'function') {
            engine.noteWait();
        }

        let rVolts = 0;
        let gVolts = 0;
        let bVolts = 0;
        if (!blanking && decision.owner === 'scanout') {
            const fs = p.rgbFullScaleVolts;
            rVolts = fs * (((code >> 5) & 7) / 7);
            gVolts = fs * (((code >> 2) & 7) / 7);
            bVolts = fs * ((code & 3) / 3);
        }
        const hSyncActive = h >= timing.hSyncStart && h < timing.hSyncEnd;
        const vSyncActive = v >= timing.vSyncStart && v < timing.vSyncEnd;
        const signal = {
            h,
            v,
            pixel: this.pixels,
            frame: this.frames,
            blanking,
            active: !blanking,
            hsync: !hSyncActive,
            vsync: !vSyncActive,
            hSyncActive,
            vSyncActive,
            code,
            rVolts,
            gVolts,
            bVolts,
            busOwner: decision.owner,
            busBusy: decision.owner !== null,
            cpuWaiting: cpuRequest && decision.owner !== 'cpu',
            cpuGranted: decision.owner === 'cpu' ? request.id : null,
            cpuWrite: decision.owner === 'cpu' ? request.write : false,
            ...(engine ? {
                engineRequest: !!engineReq,
                engineWaiting: !!engineReq && decision.owner !== 'engine',
                engineGranted: decision.owner === 'engine',
            } : {}),
        };

        this.pixels++;
        this.h++;
        if (this.h >= p.hTotal) {
            this.h = 0;
            this.v++;
            if (this.v >= p.vTotal) {
                this.v = 0;
                this.frames++;
            }
        }
        return signal;
    }
}

export default SramVGA;
