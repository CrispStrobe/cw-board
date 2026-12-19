/**
 * MFRC522 SPI reader with one simulated ISO/IEC 14443 Type A tag.
 * tagPresent toggles the field stimulus, uid is a 4-, 7- or 10-byte hex string.
 * Models the UID discovery path, FIFO, polled interrupt flags and CalcCRC.
 * RF physics, tag memory, authentication and the IRQ pin are outside this model.
 * https://www.nxp.com/docs/en/data-sheet/MFRC522.pdf
 */
import { registerDevice } from '../devices.js';

const COMMAND = 0x01, COM_IRQ = 0x04, DIV_IRQ = 0x05, ERROR = 0x06;
const FIFO_DATA = 0x09, FIFO_LEVEL = 0x0a, CONTROL = 0x0c, FRAMING = 0x0d, COLLISION = 0x0e;
const MODE = 0x11, TX_CONTROL = 0x14, CRC_HIGH = 0x21, CRC_LOW = 0x22;
const TIMER_MODE = 0x2a, TIMER_PRESCALER = 0x2b, TIMER_HIGH = 0x2c, TIMER_LOW = 0x2d;
const VERSION = 0x37;
const IDLE = 0, CALC_CRC = 3, TRANSCEIVE = 0x0c, SOFT_RESET = 0x0f;
const RC522_CLOCK = 13_560_000;
const RELEASED = { vTh: 0, rTh: 1e9 };
const DEFAULT_UID = '21324354';
const CRC_PRESETS = [0, 0x6363, 0xa671, 0xffff];

function crc(bytes, initial = 0x6363, msbFirst = false) {
    let value = initial;
    for (const byte of bytes) {
        value ^= msbFirst ? byte << 8 : byte;
        for (let bit = 0; bit < 8; bit++) {
            value = msbFirst ? ((value << 1) ^ (value & 0x8000 ? 0x1021 : 0)) & 0xffff
                : (value >>> 1) ^ (value & 1 ? 0x8408 : 0);
        }
    }
    return value;
}

function withCrc(bytes) {
    const value = crc(bytes);
    return [...bytes, value & 0xff, value >>> 8];
}

function validCrc(bytes) {
    const value = crc(bytes.slice(0, -2));
    return bytes.at(-2) === (value & 255) && bytes.at(-1) === (value >>> 8);
}

function clearSelection(state) {
    state.cardStage = 'idle';
    state.cascade = 0;
}

function resetRegisters(state) {
    state.regs.fill(0);
    state.regs[COMMAND] = 0x20;
    state.regs[COM_IRQ] = 0x14;
    state.regs[0x0b] = 0x08;
    state.regs[CONTROL] = 0x10;
    state.regs[COLLISION] = 0x80;
    state.regs[MODE] = 0x3f;
    state.regs[TX_CONTROL] = 0x80;
    state.regs[VERSION] = 0x92;
    state.fifo.length = 0;
    state.pending = null;
    state._wakeNs = null;
    clearSelection(state);
}

function syncTag(part, state) {
    const input = part.params?.uid ?? DEFAULT_UID;
    const uid = part.params?.tagPresent && typeof input === 'string' && /^(?:[\da-f]{8}|[\da-f]{14}|[\da-f]{20})$/i.test(input)
        ? input.toLowerCase() : '';
    if (uid === state.tagId) return;
    state.tagId = uid;
    state.uid = (uid.match(/../g) || []).map(byte => parseInt(byte, 16));
    clearSelection(state);
}

function replyToTag(state, frame, lastBits) {
    if (!state.uid.length || (state.regs[TX_CONTROL] & 3) !== 3) return null;
    const [command, code] = frame;
    if (lastBits === 7 && frame.length === 1 && (command === 0x26 || command === 0x52)) {
        if (command === 0x26 && state.cardStage === 'halted') return null;
        state.cardStage = 'ready';
        state.cascade = 0;
        const sizeCode = (state.uid.length - 4) / 3;
        return [4 | (sizeCode << 6), 0];
    }
    if (lastBits !== 0) return null;
    if (command === 0x50 && code === 0 && frame.length === 4 && state.cardStage === 'active' && validCrc(frame)) {
        state.cardStage = 'halted';
        return null;
    }
    if (state.cardStage !== 'ready' || command !== 0x93 + 2 * state.cascade) return null;
    const offset = state.cascade * 3;
    const more = state.uid.length - offset > 4;
    const block = more ? [0x88, ...state.uid.slice(offset, offset + 3)] : state.uid.slice(offset);
    block.push(block.reduce((bcc, byte) => bcc ^ byte, 0));
    if (code === 0x20 && frame.length === 2) return block;
    if (code !== 0x70 || frame.length !== 9 || !validCrc(frame) || !block.every((byte, i) => byte === frame[i + 2]))
        return null;
    if (more) state.cascade++;
    else state.cardStage = 'active';
    return withCrc([more ? 4 : state.uid.length === 4 ? 8 : 0]);
}

function beginExchange(state, lastBits, time) {
    const {regs} = state;
    const response = replyToTag(state, state.fifo, lastBits);
    const prescaler = ((regs[TIMER_MODE] & 15) << 8) | regs[TIMER_PRESCALER];
    const reload = (regs[TIMER_HIGH] << 8) | regs[TIMER_LOW];
    state.fifo.length = 0;
    regs[ERROR] = 0;
    regs[CONTROL] &= ~7;
    regs[COM_IRQ] |= 0x40;
    const expiresAt = reload && (regs[TIMER_MODE] & 0x80)
        ? time + BigInt(Math.ceil(reload * (2 * prescaler + 1) * 1e9 / RC522_CLOCK)) : null;
    const responseAt = time + 300_000n;
    const receive = response && (expiresAt === null || responseAt < expiresAt);
    if (!receive && expiresAt === null) return;
    state.pending = {response: receive ? response : null, tagId: state.tagId, expiresAt};
    state._wakeNs = receive ? responseAt : expiresAt;
}

function finishExchange(state, time) {
    if (!state.pending || time < state._wakeNs) return;
    const {response, tagId, expiresAt} = state.pending;
    state.pending = null;
    state._wakeNs = null;
    if (response && tagId === state.tagId) {
        state.fifo.push(...response);
        state.regs[COM_IRQ] |= 0x30;
        state.regs[COMMAND] &= 0xf0;
    } else if (expiresAt !== null && time >= expiresAt) state.regs[COM_IRQ] |= 1;
    else if (expiresAt !== null) {
        state.pending = {response: null, tagId, expiresAt};
        state._wakeNs = expiresAt;
    }
}

function writeRegister(state, address, value, time) {
    const {regs, fifo} = state;
    switch (address) {
        case VERSION: return;
        case COM_IRQ:
        case DIV_IRQ:
            if (value & 0x80) regs[address] |= value & 0x7f;
            else regs[address] &= ~(value & 0x7f);
            return;
        case FIFO_DATA:
            if (fifo.length < 64) fifo.push(value);
            else { regs[ERROR] |= 0x10; regs[COM_IRQ] |= 2; }
            return;
        case FIFO_LEVEL:
            if (value & 0x80) { fifo.length = 0; regs[ERROR] &= ~0x10; }
            return;
        case COMMAND: {
            const command = value & 15;
            if (command === SOFT_RESET) { resetRegisters(state); return; }
            if (command === IDLE) { state.pending = null; state._wakeNs = null; }
            if (command === CALC_CRC) {
                const result = crc(fifo, CRC_PRESETS[regs[MODE] & 3], Boolean(regs[MODE] & 0x80));
                regs[CRC_LOW] = result & 255;
                regs[CRC_HIGH] = result >>> 8;
                regs[DIV_IRQ] |= 4;
                fifo.length = 0;
            }
            break;
        }
        case FRAMING:
            if ((value & 0x80) && (regs[COMMAND] & 15) === TRANSCEIVE && state.pending === null)
                beginExchange(state, value & 7, time);
            value &= 0x7f;
            break;
        case TX_CONTROL:
            if ((value & 3) !== 3) clearSelection(state);
            break;
        default: break;
    }
    regs[address] = value;
}

function loadRead(state, header) {
    state.address = (header >> 1) & 63;
    state.outByte = state.address === FIFO_DATA ? (state.fifo[0] ?? 0)
        : state.address === FIFO_LEVEL ? state.fifo.length : state.regs[state.address];
}

function acceptSpiByte(state, value, time) {
    if (state.address === null) {
        state.reading = Boolean(value & 0x80);
        if (state.reading) loadRead(state, value);
        else state.address = (value >> 1) & 63;
    } else if (state.reading) {
        if (state.address === FIFO_DATA) state.fifo.shift();
        if (value & 0x80) loadRead(state, value);
        else state.outByte = 0;
    } else writeRegister(state, state.address, value, time);
}

export function registerMFRC522() {
    registerDevice('mfrc522', {
        terminals: ['vcc', 'gnd', 'cs', 'sck', 'mosi', 'miso', 'rst', 'irq'],

        init() {
            const state = {regs: new Uint8Array(64), fifo: [], tagId: '', uid: [],
                drives: {miso: RELEASED}, selected: false, sck: false, resetHeld: false};
            resetRegisters(state);
            return state;
        },

        reset(part, state) {
            resetRegisters(state);
            state.drives.miso = RELEASED;
            state.selected = false;
            state.sck = false;
            state.resetHeld = false;
        },

        update(part, state, read, time) {
            syncTag(part, state);
            const vcc = read('vcc');
            const high = terminal => read(terminal) > vcc / 2;
            const resetHeld = vcc < 2.5 || (read.connected('rst') && !high('rst'));
            if (resetHeld && !state.resetHeld) resetRegisters(state);
            state.resetHeld = resetHeld;
            finishExchange(state, time);
            const selected = !resetHeld && !high('cs');
            const sck = high('sck');
            let drive = state.drives.miso;
            if (selected && !state.selected) {
                state.address = null;
                state.outByte = 0;
                state.inByte = 0;
                state.bits = 0;
                drive = {vTh: 0, rTh: 50};
            }
            if (selected && sck && !state.sck) {
                state.inByte = (state.inByte << 1) | Number(high('mosi'));
                if (++state.bits === 8) {
                    acceptSpiByte(state, state.inByte, time);
                    state.bits = 0;
                    state.inByte = 0;
                }
            }
            if (selected && !sck && state.sck) {
                const bit = (state.outByte >> (7 - state.bits)) & 1;
                const volts = bit ? vcc : 0;
                if (drive.vTh !== volts) drive = {vTh: volts, rTh: 50};
            }
            if (!selected) drive = RELEASED;
            state.selected = selected;
            state.sck = sck;
            const changed = drive !== state.drives.miso;
            state.drives.miso = drive;
            return changed;
        },
    });
}
