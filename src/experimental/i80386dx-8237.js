import {I8237} from '../i8237.js';
import {CircuitFault} from './digital-circuit.js';
import {I80386DX_EXTENDED_BASE} from './i80386dx-a20.js';

/** The end of the memory bank group which holds the address, or 0 where the board has no memory. */
export function memoryEnd(address, sramBytes, extendedBytes) {
    if (address < sramBytes) return sramBytes;
    const end = I80386DX_EXTENDED_BASE + extendedBytes;
    return address >= I80386DX_EXTENDED_BASE && address < end ? end : 0;
}

function requirePage(address, {sramBytes, extendedBytes}) {
    if (!memoryEnd(address, sramBytes, extendedBytes)) {
        throw new CircuitFault('UNSUPPORTED_DMA_PAGE', 'DMA page is outside wired SRAM');
    }
}

const pagePort = (core, mapPort) => ({
    read: register => core.readPage(mapPort(register)),
    write: (register, value) => core.writePage(mapPort(register), value),
    getState: () => core.getState(),
    setState: state => core.setState(state)
});

// Ports 81h to 83h.
const PAGE_CHANNELS = [undefined, 2, 3, 1];

const wiredMode = (value, firstChannel, lastChannel, allowVerify = false) => {
    const channel = value & 3;
    const direction = value & 0x0c;
    return channel >= firstChannel && channel <= lastChannel &&
        (direction === 4 || direction === 8 || (allowVerify && direction === 0)) &&
        value >>> 6 !== 3;
};

/** A wired DMA channel and its staged peripheral stream. */
export class Wired386DX8237 {
    #peripheral = null;
    #requestEnabled = true;
    #moved = 0;
    #terminalCounts = 0;
    #externalEnds = 0;

    constructor({core = new I8237(), channel = 2, width = 1, systemChannel = channel, sramBytes = 0x10000, extendedBytes = 0, attached = null, connected = [channel]} = {}) {
        this.core = core;
        this.channel = channel;
        // The byte channels whose DREQ reaches a device.
        this.connected = connected;
        this.width = width;
        this.systemChannel = systemChannel;
        this.sramBytes = sramBytes;
        this.extendedBytes = extendedBytes;
        this.attached = attached;
        if (width === 1) {
            this.preview = new I8237();
            this.page = pagePort(core, register => 0x80 + register);
            this.pagePreview = pagePort(this.preview, register => 0x80 + register);
        }
    }

    reset() {
        this.core.reset();
        this.resetStream();
    }

    resetStream() {
        this.#peripheral = null;
        this.#requestEnabled = true;
        this.#moved = 0;
        this.#terminalCounts = 0;
        this.#externalEnds = 0;
    }

    validate = (register, write, value) => {
        if (!write) return;
        // Settings of a channel have no effect while no DREQ reaches it.
        // A software request would start a transfer without a device. Bit 2 clear takes one back.
        if (register === 9 && (value & 4)) {
            throw new CircuitFault('UNSUPPORTED_DMA_CHANNEL', 'a software request needs a connected device');
        }
        if ((register === 11 && !this.#acceptsMode(value)) || (register === 8 && value !== 0 && value !== 4)) {
            throw new CircuitFault('UNSUPPORTED_DMA_MODE', `requires byte transfers with single, block or demand mode on channel ${this.connected.join(' and ')}`);
        }
    };

    #acceptsMode(value) {
        return !this.connected.includes(value & 3) || wiredMode(value, 1, 2, (value & 3) === 2 && Boolean(this.attached));
    }

    validatePage = (register, write, value) => {
        if (write && this.connected.includes(PAGE_CHANNELS[register])) requirePage(value << 16, this);
    };

    /** Whether a register write only programs the channel, as no request waits for it. */
    programsQuietly(register, value) {
        const {core} = this;
        if (core.hrq || core.channels.some(channel => channel.dreqLevel || channel.swRequest)) return false;
        switch (register) {
            case 8: case 9: case 13: return false;
            case 11: return this.#acceptsMode(value);
            default: return true;
        }
    }

    stage(dataOrLength) {
        if (this.attached || this.#hasUnit) return false;
        const ArrayType = this.width === 1 ? Uint8Array : Uint16Array;
        const intoMemory = dataOrLength instanceof ArrayType;
        const length = intoMemory ? dataOrLength.length : dataOrLength;
        if (!Number.isInteger(length) || length < 1 || length > 0x10000) {
            throw new RangeError('DMA peripheral requires 1–65536 transfer units');
        }
        this.#requestEnabled = true;
        this.#peripheral = {intoMemory, data: intoMemory ? ArrayType.from(dataOrLength) : new ArrayType(length), offset: 0, terminated: false};
        return true;
    }

    setRequest(asserted) {
        if (this.attached) return false;
        this.#requestEnabled = asserted;
        return true;
    }

    get requesting() {
        return this.attached ? this.attached.requesting : this.#requestEnabled && this.#hasUnit;
    }

    get #hasUnit() {
        const device = this.#peripheral;
        return Boolean(device && !device.terminated && device.offset < device.data.length);
    }

    sampleRequest(dreq = true) {
        const asserted = Boolean(dreq);
        // Ports, reset and transfer completion already update arbitration.
        if (asserted !== this.core.channels[this.channel].dreqLevel) this.core.dreq(this.channel, asserted);
    }

    nextTransfer({granted = false} = {}) {
        const channel = granted ? this.core.channels[this.channel] : this.core.pendingChannel();
        if (channel?.n !== this.channel) return null;
        const device = this.#peripheral;
        if (!(this.attached ? this.attached.requesting : this.#hasUnit)) {
            throw new CircuitFault('DMA_PERIPHERAL_UNDERRUN', 'the granted stream has no transfer unit');
        }
        const intoMemory = this.attached ? this.attached.toMemory : device.intoMemory;
        const verify = Boolean(this.attached && intoMemory && channel.transferType === 0);
        if ((!verify && channel.transferType !== (intoMemory ? 1 : 2)) ||
            channel.mode === 3) {
            throw new CircuitFault('DMA_PERIPHERAL_DIRECTION', 'program the DMA channel for the attached stream');
        }
        const page = this.width === 1 ? channel.page : channel.page & 0xfe;
        const address = (page << 16) | (channel.curAddr * this.width);
        if (verify) return {kind: 'verify', address, width: this.width};
        if (address + this.width > memoryEnd(address, this.sramBytes, this.extendedBytes)) throw new CircuitFault('DMA_SRAM_SELECT', 'DMA address is outside wired SRAM');
        return {
            kind: intoMemory ? 'memory-write' : 'memory-read',
            address, width: this.width, value: !this.attached && intoMemory ? this.writeUnit : 0
        };
    }

    get writeUnit() {
        return this.attached ? this.attached.dmaByte : this.#peripheral.data[this.#peripheral.offset];
    }

    /** Single-mode floppy bytes to or from SRAM before the one ending a sector, the count or the page. */
    get plainFloppyBytes() {
        const channel = this.core.channels[this.channel];
        if (!this.attached?.requesting || this.core.pendingChannel() !== channel || !channel.dreqLevel ||
            channel.mode !== 1 || channel.transferType !== (this.attached.toMemory ? 1 : 2) || channel.decrement) return 0;
        const {idx, secLen} = this.attached.exec;
        const address = channel.page * 0x10000 + channel.curAddr;
        return Math.max(0, Math.min(secLen - 1 - idx, channel.curCount, 0xffff - channel.curAddr,
            memoryEnd(address, this.sramBytes, this.extendedBytes) - address));
    }

    /** Whether a request of the attached device now moves a single-mode byte to or from memory which does not end the count. */
    get takesPlainByte() {
        const {core} = this, channel = core.channels[this.channel];
        // Bit 2 of the command disables the controller.
        return !(core.command & 4) && !channel.masked && channel.mode === 1 && channel.curCount > 0 &&
            channel.transferType === (this.attached.toMemory ? 1 : 2) &&
            !core.channels.some(({dreqLevel, swRequest}) => dreqLevel || swRequest) &&
            memoryEnd(channel.page * 0x10000 + channel.curAddr, this.sramBytes, this.extendedBytes) > 0;
    }

    continuesGrant(requestLevel) {
        const {mode} = this.core.channels[this.channel];
        return mode === 2 || (mode === 0 && requestLevel === 1);
    }

    get terminalUnit() {
        return this.core.channels[this.channel].curCount === 0;
    }

    acknowledge({kind}, {readValue, terminalCount, endOfProcess}) {
        const device = this.#peripheral;
        const wasTerminal = this.terminalUnit;
        // The wired master has already transferred the unit. Advance only
        // the 8237 counters so the byte-oriented callback cannot narrow a word.
        if (!this.core.completeExternalTransfer(this.channel, {endOfProcess})) {
            throw new CircuitFault('DMA_COUNTER_MISMATCH', 'DMA acknowledged without a serviceable channel');
        }
        if (this.attached) {
            this.attached.acceptPinByte(readValue ?? 0, terminalCount);
        } else {
            if (kind === 'memory-read') device.data[device.offset] = readValue;
            device.offset++;
            if (terminalCount || endOfProcess) device.terminated = true;
        }
        if (wasTerminal) this.#terminalCounts++;
        if (endOfProcess) this.#externalEnds++;
        this.#moved++;
        return !wasTerminal && !endOfProcess && this.core.channels[this.channel].mode !== 1;
    }

    saveStream() {
        return structuredClone({
            peripheral: this.#peripheral, requestEnabled: this.#requestEnabled,
            moved: this.#moved, terminalCounts: this.#terminalCounts, externalEnds: this.#externalEnds
        });
    }

    restoreStream(state) {
        this.#peripheral = state.peripheral;
        this.#requestEnabled = state.requestEnabled;
        this.#moved = state.moved;
        this.#terminalCounts = state.terminalCounts;
        this.#externalEnds = state.externalEnds;
    }

    output() {
        const device = this.#peripheral;
        if (device && !device.intoMemory) return device.data.slice(0, device.offset);
        return this.width === 1 ? new Uint8Array() : new Uint16Array();
    }

    inspect() {
        const state = this.core.getState();
        return {[`channel${this.systemChannel}`]: {...state.channels[this.channel]}, status: state.status,
            transferred: this.#moved, terminalCounts: this.#terminalCounts, externalEnds: this.#externalEnds,
            requesting: this.requesting};
    }
}

const spacedPort = core => ({
    read: port => core.read(port >>> 1),
    write: (port, value) => core.write(port >>> 1, value),
    getState: () => core.getState(),
    setState: state => core.setState(state)
});

// Board ports 89h, 8Ah and 8Bh map to the XT-style core slots for
// internal channels 2, 3 and 1, respectively. Port 88h is not connected.
const SECONDARY_PAGE_SLOTS = [undefined, 0x81, 0x82, 0x83];
const secondaryPageSlot = register => SECONDARY_PAGE_SLOTS[register];

/** The secondary 8237 serves channel 4 cascade and word channels 5–7. */
export class Wired386DX8237Cascade {
    #core = new I8237();
    #preview = new I8237();
    port = spacedPort(this.#core);
    preview = spacedPort(this.#preview);
    page = pagePort(this.#core, secondaryPageSlot);
    pagePreview = pagePort(this.#preview, secondaryPageSlot);
    constructor(sramBytes, extendedBytes = 0) {
        this.sramBytes = sramBytes;
        this.extendedBytes = extendedBytes;
        this.words = new Map([5, 6, 7].map(systemChannel => [systemChannel,
            new Wired386DX8237({core: this.#core, channel: systemChannel - 4, width: 2, systemChannel, sramBytes, extendedBytes})]));
    }

    reset() {
        this.#core.reset();
        for (const word of this.words.values()) word.resetStream();
    }

    get requesting() {
        for (const word of this.words.values()) if (word.requesting) return true;
        return false;
    }

    get pendingWord() {
        if (!this.#core.hrq) return undefined;
        const channel = this.#core.pendingChannel();
        return channel ? this.words.get(channel.n + 4) : undefined;
    }

    validatePage = (_, write, value) => {
        // A16 comes from the word address counter, so bit 0 of the page latch
        // does not contribute to the AT physical address.
        if (write) requirePage((value & 0xfe) << 16, this);
    };

    validate(port, write, value) {
        const register = port >>> 1;
        if ((port & 1) || register < 2) {
            throw new CircuitFault('UNSUPPORTED_DMA_CASCADE_PORT', 'secondary DMA exposes even control and word-channel ports only');
        }
        if (!write) return;
        const supported = {
            8: [0, 4], 9: [0], 14: []
        };
        if ((register === 11 && value !== 0xc0 && !wiredMode(value, 1, 3)) ||
            (register === 10 && value > 7) || (register === 15 && value > 15) ||
            (Object.hasOwn(supported, register) && !supported[register].includes(value))) {
            throw new CircuitFault('UNSUPPORTED_DMA_CASCADE_MODE', 'secondary DMA supports channel 4 cascade and word transfers');
        }
    }

    request(dreq4) {
        // The shared I8237 core excludes cascade channels from byte service.
        // This channel grants its child the bus without advancing a local counter.
        const channel = this.#core.channels[0];
        const asserted = dreq4 === undefined || Boolean(dreq4);
        if (asserted !== channel.dreqLevel) this.#core.dreq(0, asserted);
        return Boolean(dreq4 && !channel.masked && channel.mode === 3 && !(this.#core.command & 4));
    }

    inspect() {
        const channel = this.#core.channels[0];
        return {masked: channel.masked, cascadeMode: channel.mode === 3, disabled: Boolean(this.#core.command & 4)};
    }
}
