/**
 * esp32-bt-air — Clean-room MPL-2.0 Bluetooth Classic (BR/EDR) & BLE virtual
 * air adapter bridging esp32sim's Wasm BT queues (`esp32sim_bt_take` /
 * `esp32sim_bt_inject`) to cw-board's shared-medium `air.js` engine.
 *
 * Spaces joined on `air.js` (default names, or suffixed with `:${band}` when a
 * band is provided for test/scene isolation):
 *   - `ble:adv`    — raw 31-byte BLE Advertising / Scan Response payloads
 *                    (includes Mould King 4.0/6.0 0xFFF0 Manufacturer Data
 *                    codec and virtual receiver).
 *   - `ble:gatt`   — ATT/L2CAP (CID 0x0004) PDUs for up to 4 concurrent LE
 *                    handles (0x0001..0x0004), including Brickwright NUS
 *                    (6e400001-b5a3-f393-e0a9-e50e24dcca9e .. 6e400004).
 *   - `btc:rfcomm` — Classic BT BR/EDR Inquiry (Extended Inquiry Result),
 *                    ACL connections (handles 0x0080..0x0083), and a minimal
 *                    clean-room L2CAP + SDP + RFCOMM SPP channel 1 responder
 *                    for virtual EV3/NXT bricks speaking uint16le-framed
 *                    Direct Commands.
 *
 * Zero external dependencies.
 *
 * @module
 */

import { joinAir, leaveAir, airSend, airOthers, airFind } from './air.js';

// ---------------------------------------------------------------------------
// Wire-format constants (esp32sim_bt_take / esp32sim_bt_inject)
// ---------------------------------------------------------------------------

/** Controller -> Host (`esp32sim_bt_take`) binary frame tags. */
export const LINK_EVENT = Object.freeze({
    ADVERTISING: 0x01,
    ADVERTISING_STOPPED: 0x02,
    SCAN: 0x03,
    SCAN_STOPPED: 0x04,
    CONNECTED: 0x05,
    DISCONNECTED: 0x06,
    RESET: 0x07,
    DATA: 0x08,
    LE_CREATE_CONN: 0x09,
    BREDR_INQUIRY: 0x10,
    BREDR_INQUIRY_CANCEL: 0x11,
    BREDR_CONNECT: 0x12,
    BREDR_DISCONNECT: 0x13,
    BREDR_REMOTE_NAME_REQ: 0x14,
    INVALID: 0xfe,
    UNSUPPORTED: 0xff,
});

/** Host -> Controller (`esp32sim_bt_inject`) binary frame tags. */
export const LINK_ACTION = Object.freeze({
    CONNECT: 0x01,
    DISCONNECT: 0x02,
    ADV_REPORT: 0x03,
    DATA: 0x04,
    BREDR_INQUIRY_RESULT: 0x10,
    BREDR_INQUIRY_COMPLETE: 0x11,
    BREDR_CONNECT_COMPLETE: 0x12,
    BREDR_REMOTE_NAME_COMPLETE: 0x13,
});

/** BLE Advertising Event Types (HCI LE Advertising Report). */
export const ADV_EVENT_TYPE = Object.freeze({
    ADV_IND: 0x00,
    ADV_DIRECT_IND: 0x01,
    ADV_SCAN_IND: 0x02,
    ADV_NONCONN_IND: 0x03,
    SCAN_RSP: 0x04,
});

export const LE_HANDLE_MIN = 0x0001;
export const LE_HANDLE_MAX = 0x0004;
export const BREDR_HANDLE_MIN = 0x0080;
export const BREDR_HANDLE_MAX = 0x0083;

export const L2CAP_CID_SIGNALING = 0x0001;
export const L2CAP_CID_ATT = 0x0004;
export const L2CAP_PSM_SDP = 0x0001;
export const L2CAP_PSM_RFCOMM = 0x0003;

/** Brickwright Nordic UART Service (NUS) UUIDs. */
export const BRICKWRIGHT_NUS = Object.freeze({
    SERVICE_UUID: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
    RX_UUID: '6e400002-b5a3-f393-e0a9-e50e24dcca9e',
    TX_UUID: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
    CTRL_UUID: '6e400004-b5a3-f393-e0a9-e50e24dcca9e',
});

export const MOULD_KING_COMPANY_ID = 0xfff0;

const DEFAULT_LOCAL_ADDR = new Uint8Array([0x01, 0x00, 0x00, 0x49, 0x53, 0x02]);
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// ---------------------------------------------------------------------------
// MAC address & byte helpers
// ---------------------------------------------------------------------------

/**
 * Format 6-byte address (HCI little-endian or explicit array) into canonical
 * uppercase colon-separated string `AA:BB:CC:DD:EE:FF` (MSB first).
 */
export function formatBtAddr(addr) {
    if (typeof addr === 'string') return addr.toUpperCase();
    const b = toBytes(addr);
    if (b.length !== 6) throw new RangeError(`BT address must be 6 bytes, got ${b.length}`);
    // HCI stores BD_ADDR little-endian: b[5] is MSB, b[0] is LSB.
    return [b[5], b[4], b[3], b[2], b[1], b[0]]
        .map((x) => x.toString(16).padStart(2, '0').toUpperCase())
        .join(':');
}

/**
 * Parse canonical `AA:BB:CC:DD:EE:FF` string (or 6-byte array) into a 6-byte
 * Uint8Array in HCI little-endian order.
 */
export function parseBtAddr(addr) {
    if (addr instanceof Uint8Array && addr.length === 6) return addr.slice();
    if (Array.isArray(addr) && addr.length === 6) return Uint8Array.from(addr);
    if (typeof addr === 'string') {
        const parts = addr.trim().split(':');
        if (parts.length !== 6) throw new RangeError(`Invalid BT address string: ${addr}`);
        const msb = parts.map((p) => {
            const v = parseInt(p, 16);
            if (!Number.isInteger(v) || v < 0 || v > 0xff) {
                throw new RangeError(`Invalid BT address octet: ${p}`);
            }
            return v;
        });
        return new Uint8Array([msb[5], msb[4], msb[3], msb[2], msb[1], msb[0]]);
    }
    throw new TypeError('BT address must be a 6-byte array or AA:BB:CC:DD:EE:FF string');
}

function toBytes(input) {
    if (input == null) return new Uint8Array(0);
    if (input instanceof Uint8Array) return input;
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    return Uint8Array.from(input);
}

function u16le(buf, off) {
    return buf[off] | (buf[off + 1] << 8);
}

function writeU16le(buf, off, val) {
    buf[off] = val & 0xff;
    buf[off + 1] = (val >> 8) & 0xff;
}

function i8(b) {
    return b > 127 ? b - 256 : b;
}

function uuid128ToLeBytes(uuid) {
    const hex = uuid.replace(/-/g, '');
    if (hex.length !== 32) throw new RangeError(`Invalid 128-bit UUID: ${uuid}`);
    const out = new Uint8Array(16);
    for (let i = 0; i < 16; i++) {
        out[15 - i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
}

function spaceName(base, band) {
    return band ? `${base}:${band}` : base;
}

// ---------------------------------------------------------------------------
// Binary LinkEvent / LinkAction codecs
// ---------------------------------------------------------------------------

/** Encode a `LinkEvent` object into its binary wire representation. */
export function encodeLinkEvent(ev) {
    switch (ev.type) {
        case LINK_EVENT.ADVERTISING: {
            const adv = toBytes(ev.adv).slice(0, 31);
            const rsp = toBytes(ev.scanResponse).slice(0, 31);
            const out = new Uint8Array(3 + adv.length + rsp.length);
            out[0] = LINK_EVENT.ADVERTISING;
            out[1] = adv.length;
            out.set(adv, 2);
            out[2 + adv.length] = rsp.length;
            out.set(rsp, 3 + adv.length);
            return out;
        }
        case LINK_EVENT.ADVERTISING_STOPPED:
            return new Uint8Array([LINK_EVENT.ADVERTISING_STOPPED]);
        case LINK_EVENT.SCAN:
            return new Uint8Array([LINK_EVENT.SCAN, ev.active ? 1 : 0]);
        case LINK_EVENT.SCAN_STOPPED:
            return new Uint8Array([LINK_EVENT.SCAN_STOPPED]);
        case LINK_EVENT.CONNECTED: {
            const addr = parseBtAddr(ev.addr ?? DEFAULT_LOCAL_ADDR);
            const out = new Uint8Array(11);
            out[0] = LINK_EVENT.CONNECTED;
            writeU16le(out, 1, ev.handle ?? LE_HANDLE_MIN);
            out[3] = ev.role ? 1 : 0;
            out[4] = ev.addrType ?? 0;
            out.set(addr, 5);
            return out;
        }
        case LINK_EVENT.DISCONNECTED: {
            const out = new Uint8Array(4);
            out[0] = LINK_EVENT.DISCONNECTED;
            writeU16le(out, 1, ev.handle ?? LE_HANDLE_MIN);
            out[3] = ev.reason ?? 0x13;
            return out;
        }
        case LINK_EVENT.RESET:
            return new Uint8Array([LINK_EVENT.RESET]);
        case LINK_EVENT.DATA: {
            const pdu = toBytes(ev.pdu);
            const out = new Uint8Array(7 + pdu.length);
            out[0] = LINK_EVENT.DATA;
            writeU16le(out, 1, ev.handle ?? LE_HANDLE_MIN);
            writeU16le(out, 3, ev.cid ?? L2CAP_CID_ATT);
            writeU16le(out, 5, pdu.length);
            out.set(pdu, 7);
            return out;
        }
        case LINK_EVENT.LE_CREATE_CONN: {
            const addr = parseBtAddr(ev.addr);
            const out = new Uint8Array(8);
            out[0] = LINK_EVENT.LE_CREATE_CONN;
            out[1] = ev.addrType ?? 0;
            out.set(addr, 2);
            return out;
        }
        case LINK_EVENT.BREDR_INQUIRY: {
            const lap = toBytes(ev.lap ?? [0x33, 0x8b, 0x9e]);
            const out = new Uint8Array(6);
            out[0] = LINK_EVENT.BREDR_INQUIRY;
            out.set(lap.slice(0, 3), 1);
            out[4] = ev.inquiryLength ?? 4;
            out[5] = ev.numResponses ?? 0;
            return out;
        }
        case LINK_EVENT.BREDR_INQUIRY_CANCEL:
            return new Uint8Array([LINK_EVENT.BREDR_INQUIRY_CANCEL]);
        case LINK_EVENT.BREDR_CONNECT: {
            const addr = parseBtAddr(ev.addr);
            const out = new Uint8Array(12);
            out[0] = LINK_EVENT.BREDR_CONNECT;
            out.set(addr, 1);
            writeU16le(out, 7, ev.packetType ?? 0xcc18);
            out[9] = ev.pageScanRep ?? 0x01;
            writeU16le(out, 10, ev.clockOffset ?? 0);
            return out;
        }
        case LINK_EVENT.BREDR_DISCONNECT: {
            const out = new Uint8Array(4);
            out[0] = LINK_EVENT.BREDR_DISCONNECT;
            writeU16le(out, 1, ev.handle ?? BREDR_HANDLE_MIN);
            out[3] = ev.reason ?? 0x13;
            return out;
        }
        case LINK_EVENT.BREDR_REMOTE_NAME_REQ: {
            const addr = parseBtAddr(ev.addr);
            const out = new Uint8Array(7);
            out[0] = LINK_EVENT.BREDR_REMOTE_NAME_REQ;
            out.set(addr, 1);
            return out;
        }
        case LINK_EVENT.INVALID:
            return new Uint8Array([LINK_EVENT.INVALID, ev.code ?? 0]);
        case LINK_EVENT.UNSUPPORTED: {
            const out = new Uint8Array(3);
            out[0] = LINK_EVENT.UNSUPPORTED;
            writeU16le(out, 1, ev.opcode ?? 0);
            return out;
        }
        default:
            throw new RangeError(`Unknown LinkEvent type: ${ev.type}`);
    }
}

/** Decode a binary `LinkEvent` frame from `esp32sim_bt_take`. */
export function decodeLinkEvent(raw) {
    const b = toBytes(raw);
    if (b.length < 1) throw new RangeError('Empty LinkEvent frame');
    const tag = b[0];
    switch (tag) {
        case LINK_EVENT.ADVERTISING: {
            if (b.length < 3) throw new RangeError('Truncated Advertising event');
            const advLen = b[1];
            if (b.length < 3 + advLen) throw new RangeError('Truncated Advertising payload');
            const adv = b.slice(2, 2 + advLen);
            const rspLen = b[2 + advLen];
            if (b.length < 3 + advLen + rspLen) throw new RangeError('Truncated ScanResponse payload');
            const scanResponse = b.slice(3 + advLen, 3 + advLen + rspLen);
            return { type: tag, adv, scanResponse };
        }
        case LINK_EVENT.ADVERTISING_STOPPED:
        case LINK_EVENT.SCAN_STOPPED:
        case LINK_EVENT.RESET:
        case LINK_EVENT.BREDR_INQUIRY_CANCEL:
            return { type: tag };
        case LINK_EVENT.SCAN:
            if (b.length < 2) throw new RangeError('Truncated Scan event');
            return { type: tag, active: b[1] !== 0 };
        case LINK_EVENT.CONNECTED:
            if (b.length < 11) throw new RangeError('Truncated Connected event');
            return {
                type: tag,
                handle: u16le(b, 1),
                role: b[3],
                addrType: b[4],
                addr: b.slice(5, 11),
            };
        case LINK_EVENT.DISCONNECTED:
        case LINK_EVENT.BREDR_DISCONNECT:
            if (b.length < 4) throw new RangeError('Truncated Disconnected event');
            return { type: tag, handle: u16le(b, 1), reason: b[3] };
        case LINK_EVENT.DATA: {
            if (b.length < 7) throw new RangeError('Truncated Data event');
            const handle = u16le(b, 1);
            const cid = u16le(b, 3);
            const len = u16le(b, 5);
            if (b.length < 7 + len) throw new RangeError('Truncated Data PDU');
            return { type: tag, handle, cid, pdu: b.slice(7, 7 + len) };
        }
        case LINK_EVENT.LE_CREATE_CONN:
            if (b.length < 8) throw new RangeError('Truncated LeCreateConn event');
            return { type: tag, addrType: b[1], addr: b.slice(2, 8) };
        case LINK_EVENT.BREDR_INQUIRY:
            if (b.length < 6) throw new RangeError('Truncated BredrInquiry event');
            return { type: tag, lap: b.slice(1, 4), inquiryLength: b[4], numResponses: b[5] };
        case LINK_EVENT.BREDR_CONNECT:
            if (b.length < 12) throw new RangeError('Truncated BredrConnect event');
            return {
                type: tag,
                addr: b.slice(1, 7),
                packetType: u16le(b, 7),
                pageScanRep: b[9],
                clockOffset: u16le(b, 10),
            };
        case LINK_EVENT.BREDR_REMOTE_NAME_REQ:
            if (b.length < 7) throw new RangeError('Truncated BredrRemoteNameReq event');
            return { type: tag, addr: b.slice(1, 7) };
        case LINK_EVENT.INVALID:
            return { type: tag, code: b[1] ?? 0 };
        case LINK_EVENT.UNSUPPORTED:
            return { type: tag, opcode: b.length >= 3 ? u16le(b, 1) : 0 };
        default:
            throw new RangeError(`Unknown LinkEvent tag: 0x${tag.toString(16)}`);
    }
}

/** Encode a `LinkAction` object into its binary wire representation for `esp32sim_bt_inject`. */
export function encodeLinkAction(action) {
    switch (action.type) {
        case LINK_ACTION.CONNECT: {
            const addr = parseBtAddr(action.addr ?? DEFAULT_LOCAL_ADDR);
            const out = new Uint8Array(11);
            out[0] = LINK_ACTION.CONNECT;
            writeU16le(out, 1, action.handle ?? LE_HANDLE_MIN);
            out[3] = action.role ? 1 : 0;
            out[4] = action.addrType ?? 0;
            out.set(addr, 5);
            return out;
        }
        case LINK_ACTION.DISCONNECT: {
            const out = new Uint8Array(4);
            out[0] = LINK_ACTION.DISCONNECT;
            writeU16le(out, 1, action.handle ?? LE_HANDLE_MIN);
            out[3] = action.reason ?? 0x13;
            return out;
        }
        case LINK_ACTION.ADV_REPORT: {
            const addr = parseBtAddr(action.addr);
            const adv = toBytes(action.adv).slice(0, 31);
            const rsp = toBytes(action.scanResponse).slice(0, 31);
            const out = new Uint8Array(12 + adv.length + rsp.length);
            out[0] = LINK_ACTION.ADV_REPORT;
            out[1] = action.eventType ?? ADV_EVENT_TYPE.ADV_IND;
            out[2] = action.addrType ?? 0;
            out.set(addr, 3);
            out[9] = (action.rssi ?? -55) & 0xff;
            out[10] = adv.length;
            out.set(adv, 11);
            out[11 + adv.length] = rsp.length;
            out.set(rsp, 12 + adv.length);
            return out;
        }
        case LINK_ACTION.DATA: {
            const pdu = toBytes(action.pdu);
            const out = new Uint8Array(7 + pdu.length);
            out[0] = LINK_ACTION.DATA;
            writeU16le(out, 1, action.handle ?? LE_HANDLE_MIN);
            writeU16le(out, 3, action.cid ?? L2CAP_CID_ATT);
            writeU16le(out, 5, pdu.length);
            out.set(pdu, 7);
            return out;
        }
        case LINK_ACTION.BREDR_INQUIRY_RESULT: {
            const addr = parseBtAddr(action.addr);
            const cod = toBytes(action.cod ?? [0x04, 0x08, 0x00]); // Toy / Robot CoD
            const eir = toBytes(action.eir).slice(0, 240);
            const out = new Uint8Array(15 + eir.length);
            out[0] = LINK_ACTION.BREDR_INQUIRY_RESULT;
            out.set(addr, 1);
            out[7] = action.pageScanRep ?? 0x01;
            out.set(cod.slice(0, 3), 8);
            writeU16le(out, 11, action.clockOffset ?? 0);
            out[13] = (action.rssi ?? -50) & 0xff;
            out[14] = eir.length;
            out.set(eir, 15);
            return out;
        }
        case LINK_ACTION.BREDR_INQUIRY_COMPLETE:
            return new Uint8Array([LINK_ACTION.BREDR_INQUIRY_COMPLETE, action.status ?? 0]);
        case LINK_ACTION.BREDR_CONNECT_COMPLETE: {
            const addr = parseBtAddr(action.addr);
            const out = new Uint8Array(10);
            out[0] = LINK_ACTION.BREDR_CONNECT_COMPLETE;
            out[1] = action.status ?? 0;
            writeU16le(out, 2, action.handle ?? BREDR_HANDLE_MIN);
            out.set(addr, 4);
            return out;
        }
        case LINK_ACTION.BREDR_REMOTE_NAME_COMPLETE: {
            const addr = parseBtAddr(action.addr);
            const nameBytes = textEncoder.encode(action.name ?? '').slice(0, 248);
            const out = new Uint8Array(9 + nameBytes.length);
            out[0] = LINK_ACTION.BREDR_REMOTE_NAME_COMPLETE;
            out[1] = action.status ?? 0;
            out.set(addr, 2);
            out[8] = nameBytes.length;
            out.set(nameBytes, 9);
            return out;
        }
        default:
            throw new RangeError(`Unknown LinkAction type: ${action.type}`);
    }
}

/** Decode a binary `LinkAction` frame (useful for Wasm harnesses and tests). */
export function decodeLinkAction(raw) {
    const b = toBytes(raw);
    if (b.length < 1) throw new RangeError('Empty LinkAction frame');
    const tag = b[0];
    switch (tag) {
        case LINK_ACTION.CONNECT:
            if (b.length < 11) throw new RangeError('Truncated Connect action');
            return { type: tag, handle: u16le(b, 1), role: b[3], addrType: b[4], addr: b.slice(5, 11) };
        case LINK_ACTION.DISCONNECT:
            if (b.length < 4) throw new RangeError('Truncated Disconnect action');
            return { type: tag, handle: u16le(b, 1), reason: b[3] };
        case LINK_ACTION.ADV_REPORT: {
            if (b.length < 12) throw new RangeError('Truncated AdvReport action');
            const advLen = b[10];
            if (b.length < 12 + advLen) throw new RangeError('Truncated AdvReport adv');
            const adv = b.slice(11, 11 + advLen);
            const rspLen = b[11 + advLen];
            if (b.length < 12 + advLen + rspLen) throw new RangeError('Truncated AdvReport rsp');
            const scanResponse = b.slice(12 + advLen, 12 + advLen + rspLen);
            return {
                type: tag,
                eventType: b[1],
                addrType: b[2],
                addr: b.slice(3, 9),
                rssi: i8(b[9]),
                adv,
                scanResponse,
            };
        }
        case LINK_ACTION.DATA: {
            if (b.length < 7) throw new RangeError('Truncated Data action');
            const handle = u16le(b, 1);
            const cid = u16le(b, 3);
            const len = u16le(b, 5);
            if (b.length < 7 + len) throw new RangeError('Truncated Data action PDU');
            return { type: tag, handle, cid, pdu: b.slice(7, 7 + len) };
        }
        case LINK_ACTION.BREDR_INQUIRY_RESULT: {
            if (b.length < 15) throw new RangeError('Truncated BredrInquiryResult action');
            const eirLen = b[14];
            if (b.length < 15 + eirLen) throw new RangeError('Truncated BredrInquiryResult EIR');
            return {
                type: tag,
                addr: b.slice(1, 7),
                pageScanRep: b[7],
                cod: b.slice(8, 11),
                clockOffset: u16le(b, 11),
                rssi: i8(b[13]),
                eir: b.slice(15, 15 + eirLen),
            };
        }
        case LINK_ACTION.BREDR_INQUIRY_COMPLETE:
            return { type: tag, status: b[1] ?? 0 };
        case LINK_ACTION.BREDR_CONNECT_COMPLETE:
            if (b.length < 10) throw new RangeError('Truncated BredrConnectComplete action');
            return { type: tag, status: b[1], handle: u16le(b, 2), addr: b.slice(4, 10) };
        case LINK_ACTION.BREDR_REMOTE_NAME_COMPLETE: {
            if (b.length < 9) throw new RangeError('Truncated BredrRemoteNameComplete action');
            const nameLen = b[8];
            if (b.length < 9 + nameLen) throw new RangeError('Truncated BredrRemoteNameComplete name');
            return {
                type: tag,
                status: b[1],
                addr: b.slice(2, 8),
                name: textDecoder.decode(b.slice(9, 9 + nameLen)),
            };
        }
        default:
            throw new RangeError(`Unknown LinkAction tag: 0x${tag.toString(16)}`);
    }
}

// ---------------------------------------------------------------------------
// BLE AD Structures & Mould King 4.0/6.0 (0xFFF0) Manufacturer Data Codec
// ---------------------------------------------------------------------------

/** Parse standard BLE Advertising Data (AD) LTV structures. */
export function parseBleAdStructures(advBytes) {
    const b = toBytes(advBytes);
    const out = [];
    let i = 0;
    while (i < b.length) {
        const len = b[i];
        if (len === 0) break;
        if (i + 1 + len > b.length) break;
        const type = b[i + 1];
        const data = b.slice(i + 2, i + 1 + len);
        out.push({ type, data });
        i += 1 + len;
    }
    return out;
}

/** Build a BLE Advertising / EIR payload from `[{ type, data }]` structures (<= maxLen bytes). */
export function buildBleAdStructures(structures, maxLen = 31) {
    const chunks = [];
    let total = 0;
    for (const s of structures) {
        const data = toBytes(s.data);
        const entryLen = 2 + data.length;
        if (total + entryLen > maxLen) break;
        chunks.push(new Uint8Array([1 + data.length, s.type & 0xff, ...data]));
        total += entryLen;
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
        out.set(c, off);
        off += c.length;
    }
    return out;
}

/**
 * Clamp a normalized motor level in [-1, 1] into a Mould King 4-bit nibble:
 *   0x8 = neutral/stop (0.0)
 *   0x9..0xF = forward (+1/7 .. +7/7)
 *   0x7..0x1 = reverse (-1/7 .. -7/7)
 */
function levelToMkNibble(level) {
    const clamped = Math.max(-1, Math.min(1, Number(level) || 0));
    const step = Math.round(clamped * 7); // -7..+7
    return (8 + step) & 0x0f;
}

function mkNibbleToLevel(nibble) {
    const n = nibble & 0x0f;
    if (n === 0 || n === 8) return 0;
    return (n - 8) / 7;
}

/**
 * Encode a Mould King 4.0 (4-channel A..D) or 6.0 (6-channel A..F) BLE
 * Advertising payload using AD Type 0xFF with Company ID 0xFFF0.
 *
 * Wire format inside 0xFF Manufacturer Data:
 *   [0xF0, 0xFF, versionTag, 0x7B, 0xA7, ...channelNibbles, checksum]
 *   - versionTag 0x6D ('4.0'): 2 packed nibble bytes (AB, CD) -> 4 channels A..D
 *   - versionTag 0x61 ('6.0'): 3 packed nibble bytes (AB, CD, EF) -> 6 channels A..F
 */
export function encodeMouldKingAdv({ version = '4.0', channels = {}, flags = 0x06 } = {}) {
    const is6 = version === '6.0' || version === 6;
    const tag = is6 ? 0x61 : 0x6d;
    const chA = levelToMkNibble(channels.A ?? 0);
    const chB = levelToMkNibble(channels.B ?? 0);
    const chC = levelToMkNibble(channels.C ?? 0);
    const chD = levelToMkNibble(channels.D ?? 0);
    const body = is6
        ? [
              tag,
              0x7b,
              0xa7,
              (chA << 4) | chB,
              (chC << 4) | chD,
              (levelToMkNibble(channels.E ?? 0) << 4) | levelToMkNibble(channels.F ?? 0),
          ]
        : [tag, 0x7b, 0xa7, (chA << 4) | chB, (chC << 4) | chD];
    let xor = 0;
    for (const byte of body) xor ^= byte;
    const mfg = new Uint8Array([
        MOULD_KING_COMPANY_ID & 0xff,
        (MOULD_KING_COMPANY_ID >> 8) & 0xff,
        ...body,
        xor & 0xff,
    ]);
    return buildBleAdStructures([
        { type: 0x01, data: [flags] },
        { type: 0xff, data: mfg },
    ], 31);
}

/**
 * Decode a Mould King 4.0 / 6.0 BLE Advertising payload (AD type 0xFF,
 * Company ID 0xFFF0). Returns `null` if the payload is not a Mould King 0xFFF0
 * advertisement.
 */
export function decodeMouldKingAdv(advBytes) {
    const structs = parseBleAdStructures(advBytes);
    for (const s of structs) {
        if (s.type !== 0xff || s.data.length < 7) continue;
        const companyId = u16le(s.data, 0);
        if (companyId !== MOULD_KING_COMPANY_ID) continue;
        const payload = s.data.slice(2);
        const tag = payload[0];
        // Verify Mould King magic bytes 0x7B, 0xA7
        if (payload[1] !== 0x7b || payload[2] !== 0xa7) continue;

        if (tag === 0x6d && payload.length >= 5) {
            // Mould King 4.0: 4 channels (A..D). Supports both packed nibbles (len 5-6)
            // and 4 full bytes centered at 0x80 (len 7-8, e.g. [6D,7B,A7,80,80,80,80,92]).
            let channels;
            if (payload.length >= 7) {
                channels = {
                    A: mkNibbleToLevel(payload[3] >> 4),
                    B: mkNibbleToLevel(payload[4] >> 4),
                    C: mkNibbleToLevel(payload[5] >> 4),
                    D: mkNibbleToLevel(payload[6] >> 4),
                };
            } else {
                channels = {
                    A: mkNibbleToLevel(payload[3] >> 4),
                    B: mkNibbleToLevel(payload[3] & 0x0f),
                    C: mkNibbleToLevel(payload[4] >> 4),
                    D: mkNibbleToLevel(payload[4] & 0x0f),
                };
            }
            return { companyId, version: '4.0', channels, raw: payload };
        }
        if (tag === 0x61 && payload.length >= 6) {
            // Mould King 6.0: 6 channels (A..F) packed as 3 nibble pairs.
            const channels = {
                A: mkNibbleToLevel(payload[3] >> 4),
                B: mkNibbleToLevel(payload[3] & 0x0f),
                C: mkNibbleToLevel(payload[4] >> 4),
                D: mkNibbleToLevel(payload[4] & 0x0f),
                E: mkNibbleToLevel(payload[5] >> 4),
                F: mkNibbleToLevel(payload[5] & 0x0f),
            };
            return { companyId, version: '6.0', channels, raw: payload };
        }
    }
    return null;
}

/**
 * Virtual Mould King 4.0/6.0 BLE hub sitting on the `ble:adv` air space.
 * Receives raw 31-byte BLE Advertising payloads from `esp32sim` (or any other
 * air member) and updates its decoded motor channel state.
 */
export class MouldKingVirtualReceiver {
    constructor({ addr = 'MK:40:00:00:00:01', band = '', onMotorUpdate = null } = {}) {
        this.addr = addr.toUpperCase();
        this.band = band;
        this.onMotorUpdate = onMotorUpdate;
        this.version = null;
        this.channels = { A: 0, B: 0, C: 0, D: 0 };
        this.packets = [];
        this._member = joinAir(spaceName('ble:adv', band), {
            addr: () => this.addr,
            state: this,
            deliver: (pkt, fromAddr) => {
                if (!pkt || pkt.type !== 'ble-adv') return;
                const decoded = decodeMouldKingAdv(pkt.adv);
                if (!decoded) return;
                this.version = decoded.version;
                this.channels = { ...decoded.channels };
                const record = { fromAddr, ...decoded };
                this.packets.push(record);
                if (this.onMotorUpdate) this.onMotorUpdate(record);
            },
        });
    }

    dispose() {
        leaveAir(this._member);
    }
}

// ---------------------------------------------------------------------------
// Virtual BLE GATT NUS Peer (`ble:adv` + `ble:gatt`)
// ---------------------------------------------------------------------------

/**
 * Clean-room virtual BLE GATT Peripheral implementing the Brickwright Nordic
 * UART Service (`6e400001-b5a3-f393-e0a9-e50e24dcca9e` .. `6e400004`).
 *
 * Attribute table:
 *   0x0001: Primary Service (0x2800) = 6e400001-... (NUS)
 *   0x0002: Characteristic Decl (0x2803) -> RX (props=0x0C Write|WriteNoRsp, val=0x0003)
 *   0x0003: RX Value (6e400002-...)
 *   0x0004: Characteristic Decl (0x2803) -> TX (props=0x10 Notify, val=0x0005)
 *   0x0005: TX Value (6e400003-...)
 *   0x0006: TX CCCD (0x2902)
 *   0x0007: Characteristic Decl (0x2803) -> CTRL (props=0x0A Read|Write, val=0x0008)
 *   0x0008: CTRL Value (6e400004-...)
 */
export class VirtualGattNusPeer {
    constructor({
        addr = 'B0:01:02:03:04:05',
        addrType = 0,
        name = 'Brickwright-NUS',
        rssi = -52,
        band = '',
        onRx = null,
        onCtrlWrite = null,
    } = {}) {
        this.addrBytes = parseBtAddr(addr);
        this.addr = formatBtAddr(this.addrBytes);
        this.addrType = addrType;
        this.name = name;
        this.rssi = rssi;
        this.band = band;
        this.onRx = onRx;
        this.onCtrlWrite = onCtrlWrite;
        this.mtu = 23;
        this.txCccd = 0x0000;
        this.ctrlValue = new Uint8Array([0x01]);
        this.rxLog = [];
        this.connectedPeer = null;
        this.connectedHandle = null;

        this.advertisement = {
            eventType: ADV_EVENT_TYPE.ADV_IND,
            addrType: this.addrType,
            addr: this.addrBytes,
            rssi: this.rssi,
            adv: buildBleAdStructures([
                { type: 0x01, data: [0x06] },
                { type: 0x07, data: uuid128ToLeBytes(BRICKWRIGHT_NUS.SERVICE_UUID) },
            ], 31),
            scanResponse: buildBleAdStructures([
                { type: 0x09, data: textEncoder.encode(this.name) },
            ], 31),
        };

        this._advMember = joinAir(spaceName('ble:adv', band), {
            addr: () => this.addr,
            state: this,
            deliver: () => {},
        });

        this._gattMember = joinAir(spaceName('ble:gatt', band), {
            addr: () => this.addr,
            state: this,
            deliver: (pkt, fromAddr) => this._onGattMessage(pkt, fromAddr),
        });
    }

    /** Broadcast an ADV_IND / ADV_NONCONN_IND packet on `ble:adv`. */
    advertise(eventType = ADV_EVENT_TYPE.ADV_IND) {
        return airSend(this._advMember, {
            type: 'ble-adv',
            eventType,
            addrType: this.addrType,
            addr: this.addrBytes,
            rssi: this.rssi,
            adv: this.advertisement.adv,
            scanResponse: this.advertisement.scanResponse,
        });
    }

    /** Send an ATT Handle Value Notification (0x1B) on the NUS TX handle (0x0005). */
    notify(payload) {
        if (!this.connectedPeer || this.connectedHandle == null) return false;
        if ((this.txCccd & 0x0001) === 0) return false;
        const data = toBytes(payload);
        const pdu = new Uint8Array(3 + data.length);
        pdu[0] = 0x1b; // ATT_HANDLE_VALUE_NTF
        writeU16le(pdu, 1, 0x0005);
        pdu.set(data, 3);
        airSend(this._gattMember, {
            type: 'gatt-att',
            handle: this.connectedHandle,
            cid: L2CAP_CID_ATT,
            pdu,
        }, this.connectedPeer);
        return true;
    }

    _sendAtt(pdu, toAddr, handle) {
        airSend(this._gattMember, {
            type: 'gatt-att',
            handle,
            cid: L2CAP_CID_ATT,
            pdu,
        }, toAddr);
    }

    _sendAttError(reqOpcode, attrHandle, errorCode, toAddr, connHandle) {
        const pdu = new Uint8Array(5);
        pdu[0] = 0x01; // ATT_ERROR_RSP
        pdu[1] = reqOpcode;
        writeU16le(pdu, 2, attrHandle);
        pdu[4] = errorCode;
        this._sendAtt(pdu, toAddr, connHandle);
    }

    _onGattMessage(pkt, fromAddr) {
        if (!pkt) return;
        if (pkt.type === 'gatt-connect') {
            this.connectedPeer = fromAddr;
            this.connectedHandle = pkt.handle;
            return;
        }
        if (pkt.type === 'gatt-disconnect') {
            if (this.connectedPeer === fromAddr) {
                this.connectedPeer = null;
                this.connectedHandle = null;
                this.txCccd = 0;
            }
            return;
        }
        if (pkt.type !== 'gatt-att' || pkt.cid !== L2CAP_CID_ATT) return;
        const pdu = toBytes(pkt.pdu);
        if (pdu.length < 1) return;
        const op = pdu[0];
        const connHandle = pkt.handle;
        this.connectedPeer = fromAddr;
        this.connectedHandle = connHandle;

        if (op === 0x02 && pdu.length >= 3) {
            // Exchange MTU Request -> Response (server MTU 247)
            const clientMtu = u16le(pdu, 1);
            this.mtu = Math.max(23, Math.min(247, clientMtu));
            const rsp = new Uint8Array(3);
            rsp[0] = 0x03;
            writeU16le(rsp, 1, 247);
            this._sendAtt(rsp, fromAddr, connHandle);
            return;
        }

        if (op === 0x10 && pdu.length >= 7) {
            // Read By Group Type Request (Primary Services 0x2800)
            const startH = u16le(pdu, 1);
            const endH = u16le(pdu, 3);
            const groupUuid = u16le(pdu, 5);
            if (groupUuid === 0x2800 && startH <= 0x0001 && endH >= 0x0001) {
                const svcUuid = uuid128ToLeBytes(BRICKWRIGHT_NUS.SERVICE_UUID);
                const rsp = new Uint8Array(2 + 4 + 16);
                rsp[0] = 0x11; // ATT_READ_BY_GROUP_TYPE_RSP
                rsp[1] = 20;   // length of each attribute data entry
                writeU16le(rsp, 2, 0x0001);
                writeU16le(rsp, 4, 0x0008);
                rsp.set(svcUuid, 6);
                this._sendAtt(rsp, fromAddr, connHandle);
            } else {
                this._sendAttError(op, startH, 0x0a /* Attribute Not Found */, fromAddr, connHandle);
            }
            return;
        }

        if (op === 0x08 && pdu.length >= 7) {
            // Read By Type Request (Characteristics 0x2803)
            const startH = u16le(pdu, 1);
            const endH = u16le(pdu, 3);
            const typeUuid = u16le(pdu, 5);
            if (typeUuid === 0x2803) {
                const chars = [
                    { decl: 0x0002, props: 0x0c, val: 0x0003, uuid: BRICKWRIGHT_NUS.RX_UUID },
                    { decl: 0x0004, props: 0x10, val: 0x0005, uuid: BRICKWRIGHT_NUS.TX_UUID },
                    { decl: 0x0007, props: 0x0a, val: 0x0008, uuid: BRICKWRIGHT_NUS.CTRL_UUID },
                ].filter((c) => c.decl >= startH && c.decl <= endH);
                if (chars.length > 0) {
                    const entryLen = 2 + 1 + 2 + 16; // 21 bytes
                    const rsp = new Uint8Array(2 + chars.length * entryLen);
                    rsp[0] = 0x09; // ATT_READ_BY_TYPE_RSP
                    rsp[1] = entryLen;
                    let off = 2;
                    for (const c of chars) {
                        writeU16le(rsp, off, c.decl);
                        rsp[off + 2] = c.props;
                        writeU16le(rsp, off + 3, c.val);
                        rsp.set(uuid128ToLeBytes(c.uuid), off + 5);
                        off += entryLen;
                    }
                    this._sendAtt(rsp, fromAddr, connHandle);
                    return;
                }
            }
            this._sendAttError(op, startH, 0x0a, fromAddr, connHandle);
            return;
        }

        if (op === 0x04 && pdu.length >= 5) {
            // Find Information Request (CCCD 0x2902 at handle 0x0006)
            const startH = u16le(pdu, 1);
            const endH = u16le(pdu, 3);
            if (startH <= 0x0006 && endH >= 0x0006) {
                const rsp = new Uint8Array(6);
                rsp[0] = 0x05; // ATT_FIND_INFO_RSP
                rsp[1] = 0x01; // 16-bit UUIDs
                writeU16le(rsp, 2, 0x0006);
                writeU16le(rsp, 4, 0x2902);
                this._sendAtt(rsp, fromAddr, connHandle);
            } else {
                this._sendAttError(op, startH, 0x0a, fromAddr, connHandle);
            }
            return;
        }

        if (op === 0x0a && pdu.length >= 3) {
            // Read Request
            const attrH = u16le(pdu, 1);
            if (attrH === 0x0006) {
                const rsp = new Uint8Array(3);
                rsp[0] = 0x0b;
                writeU16le(rsp, 1, this.txCccd);
                this._sendAtt(rsp, fromAddr, connHandle);
            } else if (attrH === 0x0008) {
                const rsp = new Uint8Array(1 + this.ctrlValue.length);
                rsp[0] = 0x0b;
                rsp.set(this.ctrlValue, 1);
                this._sendAtt(rsp, fromAddr, connHandle);
            } else {
                this._sendAttError(op, attrH, 0x02 /* Read Not Permitted */, fromAddr, connHandle);
            }
            return;
        }

        if ((op === 0x12 || op === 0x52) && pdu.length >= 3) {
            // Write Request (0x12) or Write Command (0x52)
            const attrH = u16le(pdu, 1);
            const val = pdu.slice(3);
            if (attrH === 0x0003) {
                this.rxLog.push(val);
                if (op === 0x12) this._sendAtt(new Uint8Array([0x13]), fromAddr, connHandle);
                if (this.onRx) this.onRx(val, connHandle, this);
                return;
            }
            if (attrH === 0x0006 && val.length >= 2) {
                this.txCccd = u16le(val, 0);
                if (op === 0x12) this._sendAtt(new Uint8Array([0x13]), fromAddr, connHandle);
                return;
            }
            if (attrH === 0x0008) {
                this.ctrlValue = val.slice();
                if (op === 0x12) this._sendAtt(new Uint8Array([0x13]), fromAddr, connHandle);
                if (this.onCtrlWrite) this.onCtrlWrite(val, connHandle, this);
                return;
            }
            if (op === 0x12) {
                this._sendAttError(op, attrH, 0x03 /* Write Not Permitted */, fromAddr, connHandle);
            }
        }
    }

    dispose() {
        leaveAir(this._advMember);
        leaveAir(this._gattMember);
    }
}

// ---------------------------------------------------------------------------
// Classic BT BR/EDR: L2CAP + SDP + RFCOMM SPP Channel 1 + Virtual EV3/NXT Peer
// ---------------------------------------------------------------------------

/**
 * Compute ETSI TS 07.10 / Bluetooth RFCOMM 8-bit FCS (polynomial x^8+x^2+x+1,
 * reversed 0xE0) over the first `len` bytes of `buf`.
 */
export function rfcommFcs(buf, len = buf.length) {
    let fcs = 0xff;
    for (let i = 0; i < len; i++) {
        fcs ^= buf[i];
        for (let bit = 0; bit < 8; bit++) {
            fcs = (fcs & 1) ? ((fcs >>> 1) ^ 0xe0) : (fcs >>> 1);
        }
    }
    return (0xff - fcs) & 0xff;
}

/** Build an RFCOMM frame (`SABM`, `UA`, `DM`, `DISC`, `UIH`). */
export function buildRfcommFrame({ dlci, cr = 0, control, info = new Uint8Array(0), credits = null }) {
    const payload = toBytes(info);
    const addr = ((dlci & 0x3f) << 2) | ((cr ? 1 : 0) << 1) | 0x01;
    const isUih = (control & 0xef) === 0xef;
    const hasCredits = isUih && credits !== null;
    const ctrl = hasCredits ? (control | 0x10) : control;
    const twoByteLen = payload.length > 127;
    const hdrLen = 2 + (twoByteLen ? 2 : 1);
    const total = hdrLen + (hasCredits ? 1 : 0) + payload.length + 1;
    const out = new Uint8Array(total);
    out[0] = addr;
    out[1] = ctrl;
    if (twoByteLen) {
        out[2] = ((payload.length & 0x7f) << 1); // EA=0
        out[3] = (payload.length >> 7) & 0xff;
    } else {
        out[2] = ((payload.length & 0x7f) << 1) | 0x01; // EA=1
    }
    let off = hdrLen;
    if (hasCredits) {
        out[off++] = credits & 0xff;
    }
    out.set(payload, off);
    // RFCOMM spec: for UIH frames, FCS is calculated over Address + Control (2 bytes);
    // for SABM/UA/DM/DISC, FCS is calculated over Address + Control + Length.
    out[total - 1] = rfcommFcs(out, isUih ? 2 : hdrLen);
    return out;
}

/** Parse an RFCOMM frame into `{ dlci, cr, control, pf, info, credits, fcsOk }`. */
export function parseRfcommFrame(raw) {
    const b = toBytes(raw);
    if (b.length < 4) return null;
    const addr = b[0];
    const control = b[1];
    const dlci = (addr >> 2) & 0x3f;
    const cr = (addr >> 1) & 0x01;
    const pf = (control & 0x10) !== 0;
    const isUih = (control & 0xef) === 0xef;
    let infoLen;
    let off;
    if ((b[2] & 0x01) === 1) {
        infoLen = b[2] >> 1;
        off = 3;
    } else {
        if (b.length < 5) return null;
        infoLen = (b[2] >> 1) | (b[3] << 7);
        off = 4;
    }
    const fcsLen = isUih ? 2 : off;
    let credits = null;
    if (isUih && pf && dlci !== 0 && off < b.length - 1) {
        credits = b[off++];
    }
    if (off + infoLen + 1 > b.length) return null;
    const info = b.slice(off, off + infoLen);
    const fcs = b[off + infoLen];
    const fcsOk = rfcommFcs(b, fcsLen) === fcs;
    return { dlci, cr, control, pf, info, credits, fcsOk };
}

/**
 * Build a minimal SDP ServiceSearchAttributeResponse (PDU ID 0x07) advertising
 * Serial Port Profile (0x1101) on RFCOMM `channel` (default 1).
 */
function buildSdpSppResponse(txId, channel = 1) {
    // Attribute list for SPP record:
    //   0x0000 ServiceRecordHandle: uint32 0x00010001
    //   0x0001 ServiceClassIDList: seq [ uuid16 0x1101 ]
    //   0x0004 ProtocolDescriptorList: seq [ seq [ uuid16 0x0100 ], seq [ uuid16 0x0003, uint8 channel ] ]
    const recordAttrs = [
        // Attr 0x0000: uint16(0x0000), uint32(0x00010001)
        0x09, 0x00, 0x00, 0x0a, 0x00, 0x01, 0x00, 0x01,
        // Attr 0x0001: uint16(0x0001), seq(3) [ uuid16(0x1101) ]
        0x09, 0x00, 0x01, 0x35, 0x03, 0x19, 0x11, 0x01,
        // Attr 0x0004: uint16(0x0004), seq(12) [ seq(3)[uuid16(0x0100)], seq(5)[uuid16(0x0003), uint8(ch)] ]
        0x09, 0x00, 0x04, 0x35, 0x0c,
        0x35, 0x03, 0x19, 0x01, 0x00,
        0x35, 0x05, 0x19, 0x00, 0x03, 0x08, channel & 0xff,
    ];
    // Outer sequence of attribute lists: seq [ seq [ recordAttrs ] ]
    const innerSeq = [0x35, recordAttrs.length, ...recordAttrs];
    const attrLists = [0x35, innerSeq.length, ...innerSeq];
    // Parameter payload: AttributeListsByteCount (u16be) + attrLists + ContinuationState (0x00)
    const paramLen = 2 + attrLists.length + 1;
    const pdu = new Uint8Array(5 + paramLen);
    pdu[0] = 0x07; // SDP_ServiceSearchAttributeResponse
    pdu[1] = (txId >> 8) & 0xff;
    pdu[2] = txId & 0xff;
    pdu[3] = (paramLen >> 8) & 0xff;
    pdu[4] = paramLen & 0xff;
    pdu[5] = (attrLists.length >> 8) & 0xff;
    pdu[6] = attrLists.length & 0xff;
    pdu.set(attrLists, 7);
    pdu[7 + attrLists.length] = 0x00; // no continuation
    return pdu;
}

/**
 * Minimal clean-room Classic BT BR/EDR L2CAP + SDP + RFCOMM SPP Channel 1
 * virtual responder sitting on `btc:rfcomm`.
 */
export class VirtualRfcommSppPeer {
    constructor({
        addr = '00:16:53:40:00:01',
        name = 'EV3',
        cod = [0x04, 0x08, 0x00],
        rssi = -48,
        rfcommChannel = 1,
        band = '',
        onData = null,
    } = {}) {
        this.addrBytes = parseBtAddr(addr);
        this.addr = formatBtAddr(this.addrBytes);
        this.name = name;
        this.cod = toBytes(cod);
        this.rssi = rssi;
        this.rfcommChannel = rfcommChannel;
        this.band = band;
        this.onData = onData;

        // Exposed for BR/EDR Inquiry discovery by Esp32BtAirAdapter.
        this.bredr = {
            addr: this.addrBytes,
            name: this.name,
            cod: this.cod,
            rssi: this.rssi,
            pageScanRep: 0x01,
            clockOffset: 0x0000,
            uuids16: [0x1101], // Serial Port Profile
        };

        this._nextLocalCid = 0x0040;
        this._nextSigId = 1;
        this._channelsByLocalCid = new Map(); // dcid -> { psm, scid, dcid, peerAddr, aclHandle, cfgSent }
        this._rfcommOpenDlcis = new Set();
        this._rfcommChannel = null; // active L2CAP channel for PSM 0x0003
        this._aclHandle = null;
        this._peerAddr = null;

        this._member = joinAir(spaceName('btc:rfcomm', band), {
            addr: () => this.addr,
            state: this,
            deliver: (pkt, fromAddr) => this._onMessage(pkt, fromAddr),
        });
    }

    /** Build an Extended Inquiry Result (EIR) payload with Complete Local Name + SPP 0x1101. */
    buildEir() {
        return buildBleAdStructures([
            { type: 0x09, data: textEncoder.encode(this.name) },
            { type: 0x03, data: [0x01, 0x11] }, // 16-bit UUID 0x1101 (SPP)
        ], 240);
    }

    /** Send raw bytes over the open RFCOMM SPP data channel (default DLCI = channel << 1). */
    sendRfcommData(bytes, dlci = this.rfcommChannel << 1) {
        if (!this._rfcommChannel) return false;
        const frame = buildRfcommFrame({
            dlci,
            cr: 0,
            control: 0xef, // UIH
            info: toBytes(bytes),
        });
        this._sendL2cap(this._rfcommChannel.aclHandle, this._rfcommChannel.scid, frame, this._rfcommChannel.peerAddr);
        return true;
    }

    _sendL2cap(handle, cid, pdu, toAddr) {
        airSend(this._member, {
            type: 'bredr-l2cap',
            handle,
            cid,
            pdu,
        }, toAddr);
    }

    _onMessage(pkt, fromAddr) {
        if (!pkt) return;
        if (pkt.type === 'bredr-connect') {
            this._aclHandle = pkt.handle;
            this._peerAddr = fromAddr;
            return;
        }
        if (pkt.type === 'bredr-disconnect') {
            this._channelsByLocalCid.clear();
            this._rfcommOpenDlcis.clear();
            this._rfcommChannel = null;
            this._aclHandle = null;
            this._peerAddr = null;
            return;
        }
        if (pkt.type !== 'bredr-l2cap') return;
        const pdu = toBytes(pkt.pdu);
        if (pkt.cid === L2CAP_CID_SIGNALING) {
            this._handleL2capSignaling(pkt.handle, pdu, fromAddr);
            return;
        }
        const ch = this._channelsByLocalCid.get(pkt.cid);
        if (!ch) return;
        if (ch.psm === L2CAP_PSM_SDP) {
            this._handleSdp(ch, pdu);
        } else if (ch.psm === L2CAP_PSM_RFCOMM) {
            this._handleRfcomm(ch, pdu);
        }
    }

    _handleL2capSignaling(handle, pdu, fromAddr) {
        if (pdu.length < 4) return;
        const code = pdu[0];
        const id = pdu[1];
        const len = u16le(pdu, 2);
        if (pdu.length < 4 + len) return;

        if (code === 0x02 && len >= 4) {
            // L2CAP Connection Request
            const psm = u16le(pdu, 4);
            const scid = u16le(pdu, 6);
            if (psm === L2CAP_PSM_SDP || psm === L2CAP_PSM_RFCOMM) {
                const dcid = this._nextLocalCid++;
                const ch = { psm, scid, dcid, peerAddr: fromAddr, aclHandle: handle, cfgSent: false };
                this._channelsByLocalCid.set(dcid, ch);
                if (psm === L2CAP_PSM_RFCOMM) this._rfcommChannel = ch;
                const rsp = new Uint8Array(12);
                rsp[0] = 0x03; // Connection Response
                rsp[1] = id;
                writeU16le(rsp, 2, 8);
                writeU16le(rsp, 4, dcid);
                writeU16le(rsp, 6, scid);
                writeU16le(rsp, 8, 0x0000);  // Result: Success
                writeU16le(rsp, 10, 0x0000); // Status: No further info
                this._sendL2cap(handle, L2CAP_CID_SIGNALING, rsp, fromAddr);
            } else {
                const rsp = new Uint8Array(12);
                rsp[0] = 0x03;
                rsp[1] = id;
                writeU16le(rsp, 2, 8);
                writeU16le(rsp, 4, 0x0000);
                writeU16le(rsp, 6, scid);
                writeU16le(rsp, 8, 0x0002); // PSM not supported
                writeU16le(rsp, 10, 0x0000);
                this._sendL2cap(handle, L2CAP_CID_SIGNALING, rsp, fromAddr);
            }
            return;
        }

        if (code === 0x04 && len >= 4) {
            // L2CAP Configuration Request
            const dcid = u16le(pdu, 4);
            const ch = this._channelsByLocalCid.get(dcid);
            if (!ch) return;
            const rsp = new Uint8Array(10);
            rsp[0] = 0x05; // Configuration Response
            rsp[1] = id;
            writeU16le(rsp, 2, 6);
            writeU16le(rsp, 4, ch.scid);
            writeU16le(rsp, 6, 0x0000); // flags
            writeU16le(rsp, 8, 0x0000); // Success
            this._sendL2cap(handle, L2CAP_CID_SIGNALING, rsp, fromAddr);

            // Send our own Configuration Request if not yet sent
            if (!ch.cfgSent) {
                ch.cfgSent = true;
                const req = new Uint8Array(8);
                req[0] = 0x04;
                req[1] = this._nextSigId++;
                writeU16le(req, 2, 4);
                writeU16le(req, 4, ch.scid);
                writeU16le(req, 6, 0x0000);
                this._sendL2cap(handle, L2CAP_CID_SIGNALING, req, fromAddr);
            }
            return;
        }

        if (code === 0x06 && len >= 4) {
            // L2CAP Disconnection Request
            const dcid = u16le(pdu, 4);
            const scid = u16le(pdu, 6);
            const ch = this._channelsByLocalCid.get(dcid);
            if (ch && ch === this._rfcommChannel) this._rfcommChannel = null;
            this._channelsByLocalCid.delete(dcid);
            const rsp = new Uint8Array(8);
            rsp[0] = 0x07;
            rsp[1] = id;
            writeU16le(rsp, 2, 4);
            writeU16le(rsp, 4, dcid);
            writeU16le(rsp, 6, scid);
            this._sendL2cap(handle, L2CAP_CID_SIGNALING, rsp, fromAddr);
            return;
        }

        if (code === 0x0a && len >= 2) {
            // L2CAP Information Request
            const infoType = u16le(pdu, 4);
            const rsp = new Uint8Array(12);
            rsp[0] = 0x0b;
            rsp[1] = id;
            writeU16le(rsp, 2, 8);
            writeU16le(rsp, 4, infoType);
            writeU16le(rsp, 6, 0x0000); // Success
            // Extended features mask (0x0002) -> 0x00000000
            this._sendL2cap(handle, L2CAP_CID_SIGNALING, rsp, fromAddr);
        }
    }

    _handleSdp(ch, pdu) {
        if (pdu.length < 5) return;
        const pduId = pdu[0];
        const txId = (pdu[1] << 8) | pdu[2];
        if (pduId === 0x06) {
            // SDP_ServiceSearchAttributeRequest -> respond with SPP channel record
            const rsp = buildSdpSppResponse(txId, this.rfcommChannel);
            this._sendL2cap(ch.aclHandle, ch.scid, rsp, ch.peerAddr);
        }
    }

    _handleRfcomm(ch, pdu) {
        const frame = parseRfcommFrame(pdu);
        if (!frame || !frame.fcsOk) return;
        const baseCtrl = frame.control & 0xef;

        if (baseCtrl === 0x2f) {
            // SABM -> reply UA (0x73)
            this._rfcommOpenDlcis.add(frame.dlci);
            const ua = buildRfcommFrame({ dlci: frame.dlci, cr: frame.cr, control: 0x73 });
            this._sendL2cap(ch.aclHandle, ch.scid, ua, ch.peerAddr);
            return;
        }

        if (baseCtrl === 0x43) {
            // DISC -> reply UA (0x73)
            this._rfcommOpenDlcis.delete(frame.dlci);
            const ua = buildRfcommFrame({ dlci: frame.dlci, cr: frame.cr, control: 0x73 });
            this._sendL2cap(ch.aclHandle, ch.scid, ua, ch.peerAddr);
            return;
        }

        if (baseCtrl === 0xef) {
            // UIH
            if (frame.dlci === 0) {
                this._handleRfcommMuxControl(ch, frame.info);
            } else if (frame.info.length > 0 && this.onData) {
                this.onData(frame.info, frame.dlci, this);
            }
        }
    }

    _handleRfcommMuxControl(ch, info) {
        if (info.length < 2) return;
        const msgType = info[0];
        const msgLen = info[1] >> 1;
        const value = info.slice(2, 2 + msgLen);
        const baseType = msgType & 0xfd; // clear C/R bit (bit 1)

        if (baseType === 0x81 && value.length >= 8) {
            // PN (Parameter Negotiation): echo response with C/R=0 (0x81)
            const rspVal = value.slice();
            // If initiator requested credit-based flow (0xF0), confirm with 0xE0
            if ((rspVal[1] & 0xf0) === 0xf0) rspVal[1] = (rspVal[1] & 0x0f) | 0xe0;
            const payload = new Uint8Array(2 + rspVal.length);
            payload[0] = 0x81; // PN response
            payload[1] = (rspVal.length << 1) | 0x01;
            payload.set(rspVal, 2);
            const uih = buildRfcommFrame({ dlci: 0, cr: 0, control: 0xef, info: payload });
            this._sendL2cap(ch.aclHandle, ch.scid, uih, ch.peerAddr);
            return;
        }

        if (baseType === 0xe1 && value.length >= 2) {
            // MSC (Modem Status Command): reply MSC response (0xE1)
            const payload = new Uint8Array(2 + value.length);
            payload[0] = 0xe1; // MSC response
            payload[1] = (value.length << 1) | 0x01;
            payload.set(value, 2);
            const uih = buildRfcommFrame({ dlci: 0, cr: 0, control: 0xef, info: payload });
            this._sendL2cap(ch.aclHandle, ch.scid, uih, ch.peerAddr);
            return;
        }

        if (baseType === 0x91 || baseType === 0x51) {
            // RPN or RLS: reply with C/R cleared
            const payload = new Uint8Array(2 + value.length);
            payload[0] = baseType;
            payload[1] = (value.length << 1) | 0x01;
            payload.set(value, 2);
            const uih = buildRfcommFrame({ dlci: 0, cr: 0, control: 0xef, info: payload });
            this._sendL2cap(ch.aclHandle, ch.scid, uih, ch.peerAddr);
        }
    }

    dispose() {
        leaveAir(this._member);
    }
}

/**
 * Virtual LEGO Mindstorms EV3 / NXT brick over Classic BT RFCOMM SPP channel 1.
 * Reassembles `uint16le`-length-prefixed Direct Command frames from the RFCOMM
 * byte stream and returns `uint16le`-length-prefixed Direct Reply frames.
 */
export class VirtualEv3BrickPeer extends VirtualRfcommSppPeer {
    constructor({
        addr = '00:16:53:40:00:01',
        name = 'EV3',
        brickType = 'ev3',
        band = '',
        onDirectCommand = null,
    } = {}) {
        super({
            addr,
            name,
            band,
            rfcommChannel: 1,
            onData: (chunk, dlci) => this._onStreamChunk(chunk, dlci),
        });
        this.brickType = brickType;
        this.onDirectCommand = onDirectCommand;
        this._rxBuf = new Uint8Array(0);
        this.commands = [];
    }

    _onStreamChunk(chunk, dlci) {
        const merged = new Uint8Array(this._rxBuf.length + chunk.length);
        merged.set(this._rxBuf, 0);
        merged.set(chunk, this._rxBuf.length);
        this._rxBuf = merged;

        while (this._rxBuf.length >= 2) {
            const frameLen = u16le(this._rxBuf, 0);
            if (this._rxBuf.length < 2 + frameLen) break;
            const body = this._rxBuf.slice(2, 2 + frameLen);
            this._rxBuf = this._rxBuf.slice(2 + frameLen);
            this._handleDirectCommand(body, dlci);
        }
    }

    _handleDirectCommand(body, dlci) {
        if (this.brickType === 'nxt') {
            if (body.length < 2) return;
            const cmdType = body[0];
            const cmd = body[1];
            const params = body.slice(2);
            const rec = { brickType: 'nxt', cmdType, cmd, params, body };
            this.commands.push(rec);
            if (cmdType === 0x00) {
                const custom = this.onDirectCommand ? this.onDirectCommand(rec) : null;
                const replyBody = custom ? toBytes(custom) : new Uint8Array([0x02, cmd, 0x00]);
                const framed = new Uint8Array(2 + replyBody.length);
                writeU16le(framed, 0, replyBody.length);
                framed.set(replyBody, 2);
                this.sendRfcommData(framed, dlci);
            } else if (this.onDirectCommand) {
                this.onDirectCommand(rec);
            }
            return;
        }

        // EV3 Direct Command: [msgCounter(u16le), cmdType(u8), alloc(u16le), ...bytecode]
        if (body.length < 3) return;
        const msgCounter = u16le(body, 0);
        const cmdType = body[2];
        const alloc = body.length >= 5 ? u16le(body, 3) : 0;
        const globalBytes = alloc & 0x03ff;
        const bytecode = body.length >= 5 ? body.slice(5) : new Uint8Array(0);
        const rec = { brickType: 'ev3', msgCounter, cmdType, globalBytes, bytecode, body };
        this.commands.push(rec);

        const custom = this.onDirectCommand ? this.onDirectCommand(rec) : null;
        if (cmdType === 0x00) {
            // DIRECT_COMMAND_REPLY -> [len(u16le), msgCounter(u16le), 0x02 (DIRECT_REPLY), ...globals]
            const globals = custom ? toBytes(custom) : new Uint8Array(globalBytes);
            const replyLen = 3 + globals.length;
            const framed = new Uint8Array(2 + replyLen);
            writeU16le(framed, 0, replyLen);
            writeU16le(framed, 2, msgCounter);
            framed[4] = 0x02; // DIRECT_REPLY (OK)
            framed.set(globals, 5);
            this.sendRfcommData(framed, dlci);
        }
    }
}

// ---------------------------------------------------------------------------
// Esp32BtAirAdapter — Bridges esp32sim Wasm BT queues <-> cw-board air.js
// ---------------------------------------------------------------------------

/**
 * Adapter connecting an `esp32sim` instance's binary BT link queues
 * (`esp32sim_bt_take` / `esp32sim_bt_inject`) to `cw-board`'s `air.js` spaces:
 * `ble:adv`, `ble:gatt`, and `btc:rfcomm`.
 */
export class Esp32BtAirAdapter {
    /**
     * @param {object} options
     * @param {object} options.wasm   Wasm exports or JS mock exposing `esp32sim_bt_take` and `esp32sim_bt_inject`
     * @param {number} [options.emuPtr=0] Emulator pointer for raw Wasm ABI calls
     * @param {string|Uint8Array} [options.addr] Local Bluetooth MAC address
     * @param {string} [options.band=''] Optional air band suffix for isolation
     */
    constructor({ wasm, emuPtr = 0, addr = DEFAULT_LOCAL_ADDR, band = '' } = {}) {
        if (!wasm) throw new TypeError('Esp32BtAirAdapter requires a wasm bridge object');
        this.wasm = wasm;
        this.emuPtr = emuPtr;
        this.localAddrBytes = parseBtAddr(addr);
        this.localAddr = formatBtAddr(this.localAddrBytes);
        this.band = band;

        this.advertising = false;
        this.advPayload = new Uint8Array(0);
        this.scanResponsePayload = new Uint8Array(0);
        this.scanning = false;
        this.activeScan = false;

        /** Active LE connections: handle (0x0001..0x0004) -> { handle, peerAddr, addrType, role } */
        this.leConnections = new Map();
        /** Active BR/EDR connections: handle (0x0080..0x0083) -> { handle, peerAddr } */
        this.bredrConnections = new Map();

        this._advMember = joinAir(spaceName('ble:adv', band), {
            addr: () => this.localAddr,
            state: this,
            deliver: (pkt, fromAddr) => this._onAirAdv(pkt, fromAddr),
        });

        this._gattMember = joinAir(spaceName('ble:gatt', band), {
            addr: () => this.localAddr,
            state: this,
            deliver: (pkt, fromAddr) => this._onAirGatt(pkt, fromAddr),
        });

        this._rfcommMember = joinAir(spaceName('btc:rfcomm', band), {
            addr: () => this.localAddr,
            state: this,
            deliver: (pkt, fromAddr) => this._onAirRfcomm(pkt, fromAddr),
        });
    }

    /** Leave all air.js spaces and clear connection tables. */
    dispose() {
        leaveAir(this._advMember);
        leaveAir(this._gattMember);
        leaveAir(this._rfcommMember);
        this.leConnections.clear();
        this.bredrConnections.clear();
    }

    // -- Low-level Wasm ABI bridge ------------------------------------------

    /** Take one binary LinkEvent frame from esp32sim, or `null` if queue is empty. */
    _wasmTake() {
        if (typeof this.wasm.esp32sim_bt_ptr === 'function' && this.wasm.memory) {
            const len = this.wasm.esp32sim_bt_take(this.emuPtr);
            if (!len) return null;
            const ptr = this.wasm.esp32sim_bt_ptr(this.emuPtr);
            return new Uint8Array(this.wasm.memory.buffer, ptr, len).slice();
        }
        const raw = this.wasm.esp32sim_bt_take(this.emuPtr);
        if (!raw || raw.length === 0) return null;
        return toBytes(raw);
    }

    /** Inject one binary LinkAction frame into esp32sim. */
    injectAction(action) {
        const bytes = action instanceof Uint8Array ? action : encodeLinkAction(action);
        if (this.wasm.memory && typeof this.wasm.esp32sim_alloc === 'function') {
            const ptr = this.wasm.esp32sim_alloc(bytes.length);
            new Uint8Array(this.wasm.memory.buffer, ptr, bytes.length).set(bytes);
            try {
                return this.wasm.esp32sim_bt_inject(this.emuPtr, ptr, bytes.length);
            } finally {
                if (typeof this.wasm.esp32sim_free === 'function') {
                    this.wasm.esp32sim_free(ptr, bytes.length);
                }
            }
        }
        return this.wasm.esp32sim_bt_inject(bytes);
    }

    /** Drain up to `maxEvents` pending LinkEvents from esp32sim into air.js. */
    poll(maxEvents = 64) {
        let processed = 0;
        while (processed < maxEvents) {
            const raw = this._wasmTake();
            if (!raw) break;
            const ev = decodeLinkEvent(raw);
            this._handleLinkEvent(ev);
            processed++;
        }
        return processed;
    }

    // -- Handle allocation --------------------------------------------------

    _allocLeHandle() {
        for (let h = LE_HANDLE_MIN; h <= LE_HANDLE_MAX; h++) {
            if (!this.leConnections.has(h)) return h;
        }
        return null;
    }

    _allocBredrHandle() {
        for (let h = BREDR_HANDLE_MIN; h <= BREDR_HANDLE_MAX; h++) {
            if (!this.bredrConnections.has(h)) return h;
        }
        return null;
    }

    _findLeHandleByPeer(peerAddr) {
        for (const [h, conn] of this.leConnections) {
            if (conn.peerAddr === peerAddr) return h;
        }
        return null;
    }

    _findBredrHandleByPeer(peerAddr) {
        for (const [h, conn] of this.bredrConnections) {
            if (conn.peerAddr === peerAddr) return h;
        }
        return null;
    }

    // -- LinkEvent dispatch (esp32sim -> air.js) ----------------------------

    _handleLinkEvent(ev) {
        switch (ev.type) {
            case LINK_EVENT.ADVERTISING:
                this.advertising = true;
                this.advPayload = ev.adv.slice(0, 31);
                this.scanResponsePayload = ev.scanResponse.slice(0, 31);
                airSend(this._advMember, {
                    type: 'ble-adv',
                    eventType: ADV_EVENT_TYPE.ADV_IND,
                    addrType: 0,
                    addr: this.localAddrBytes,
                    rssi: -45,
                    adv: this.advPayload,
                    scanResponse: this.scanResponsePayload,
                });
                break;

            case LINK_EVENT.ADVERTISING_STOPPED:
                this.advertising = false;
                break;

            case LINK_EVENT.SCAN:
                this.scanning = true;
                this.activeScan = ev.active;
                // Report any virtual peripherals currently advertising on `ble:adv`
                for (const other of airOthers(this._advMember)) {
                    const advSpec = other.state?.advertisement;
                    if (!advSpec) continue;
                    this.injectAction({
                        type: LINK_ACTION.ADV_REPORT,
                        eventType: advSpec.eventType ?? ADV_EVENT_TYPE.ADV_IND,
                        addrType: advSpec.addrType ?? 0,
                        addr: advSpec.addr ?? parseBtAddr(other.addr()),
                        rssi: advSpec.rssi ?? -55,
                        adv: advSpec.adv ?? new Uint8Array(0),
                        scanResponse: ev.active ? (advSpec.scanResponse ?? new Uint8Array(0)) : new Uint8Array(0),
                    });
                }
                break;

            case LINK_EVENT.SCAN_STOPPED:
                this.scanning = false;
                this.activeScan = false;
                break;

            case LINK_EVENT.LE_CREATE_CONN: {
                const peerAddr = formatBtAddr(ev.addr);
                const handle = this._allocLeHandle();
                const peer = airFind(this._gattMember, peerAddr);
                if (handle === null || !peer) break;
                this.leConnections.set(handle, {
                    handle,
                    peerAddr,
                    addrType: ev.addrType,
                    role: 1, // guest is central
                });
                airSend(this._gattMember, { type: 'gatt-connect', handle }, peerAddr);
                this.injectAction({
                    type: LINK_ACTION.CONNECT,
                    handle,
                    role: 1,
                    addrType: ev.addrType,
                    addr: ev.addr,
                });
                break;
            }

            case LINK_EVENT.CONNECTED: {
                const peerAddr = formatBtAddr(ev.addr);
                if (ev.handle >= LE_HANDLE_MIN && ev.handle <= LE_HANDLE_MAX) {
                    this.leConnections.set(ev.handle, {
                        handle: ev.handle,
                        peerAddr,
                        addrType: ev.addrType,
                        role: ev.role,
                    });
                    airSend(this._gattMember, { type: 'gatt-connect', handle: ev.handle }, peerAddr);
                } else if (ev.handle >= BREDR_HANDLE_MIN && ev.handle <= BREDR_HANDLE_MAX) {
                    this.bredrConnections.set(ev.handle, { handle: ev.handle, peerAddr });
                    airSend(this._rfcommMember, { type: 'bredr-connect', handle: ev.handle }, peerAddr);
                }
                break;
            }

            case LINK_EVENT.DISCONNECTED: {
                const le = this.leConnections.get(ev.handle);
                if (le) {
                    this.leConnections.delete(ev.handle);
                    airSend(this._gattMember, {
                        type: 'gatt-disconnect',
                        handle: ev.handle,
                        reason: ev.reason,
                    }, le.peerAddr);
                }
                const br = this.bredrConnections.get(ev.handle);
                if (br) {
                    this.bredrConnections.delete(ev.handle);
                    airSend(this._rfcommMember, {
                        type: 'bredr-disconnect',
                        handle: ev.handle,
                        reason: ev.reason,
                    }, br.peerAddr);
                }
                break;
            }

            case LINK_EVENT.RESET:
                for (const [handle, conn] of this.leConnections) {
                    airSend(this._gattMember, { type: 'gatt-disconnect', handle, reason: 0x16 }, conn.peerAddr);
                }
                for (const [handle, conn] of this.bredrConnections) {
                    airSend(this._rfcommMember, { type: 'bredr-disconnect', handle, reason: 0x16 }, conn.peerAddr);
                }
                this.leConnections.clear();
                this.bredrConnections.clear();
                this.advertising = false;
                this.scanning = false;
                break;

            case LINK_EVENT.DATA: {
                if (ev.handle >= LE_HANDLE_MIN && ev.handle <= LE_HANDLE_MAX) {
                    const conn = this.leConnections.get(ev.handle);
                    if (conn) {
                        airSend(this._gattMember, {
                            type: 'gatt-att',
                            handle: ev.handle,
                            cid: ev.cid,
                            pdu: ev.pdu,
                        }, conn.peerAddr);
                    }
                } else if (ev.handle >= BREDR_HANDLE_MIN && ev.handle <= BREDR_HANDLE_MAX) {
                    const conn = this.bredrConnections.get(ev.handle);
                    if (conn) {
                        airSend(this._rfcommMember, {
                            type: 'bredr-l2cap',
                            handle: ev.handle,
                            cid: ev.cid,
                            pdu: ev.pdu,
                        }, conn.peerAddr);
                    }
                }
                break;
            }

            case LINK_EVENT.BREDR_INQUIRY: {
                const limit = ev.numResponses > 0 ? ev.numResponses : Infinity;
                let count = 0;
                for (const other of airOthers(this._rfcommMember)) {
                    if (count >= limit) break;
                    const meta = other.state?.bredr;
                    if (!meta) continue;
                    const eir = typeof other.state.buildEir === 'function'
                        ? other.state.buildEir()
                        : buildBleAdStructures([
                              { type: 0x09, data: textEncoder.encode(meta.name ?? '') },
                          ], 240);
                    this.injectAction({
                        type: LINK_ACTION.BREDR_INQUIRY_RESULT,
                        addr: meta.addr ?? parseBtAddr(other.addr()),
                        pageScanRep: meta.pageScanRep ?? 0x01,
                        cod: meta.cod ?? [0x04, 0x08, 0x00],
                        clockOffset: meta.clockOffset ?? 0,
                        rssi: meta.rssi ?? -50,
                        eir,
                    });
                    count++;
                }
                this.injectAction({ type: LINK_ACTION.BREDR_INQUIRY_COMPLETE, status: 0x00 });
                break;
            }

            case LINK_EVENT.BREDR_REMOTE_NAME_REQ: {
                const peerAddr = formatBtAddr(ev.addr);
                const peer = airFind(this._rfcommMember, peerAddr);
                if (peer && peer.state?.bredr) {
                    this.injectAction({
                        type: LINK_ACTION.BREDR_REMOTE_NAME_COMPLETE,
                        status: 0x00,
                        addr: ev.addr,
                        name: peer.state.bredr.name ?? '',
                    });
                } else {
                    this.injectAction({
                        type: LINK_ACTION.BREDR_REMOTE_NAME_COMPLETE,
                        status: 0x04, // Page Timeout
                        addr: ev.addr,
                        name: '',
                    });
                }
                break;
            }

            case LINK_EVENT.BREDR_CONNECT: {
                const peerAddr = formatBtAddr(ev.addr);
                const peer = airFind(this._rfcommMember, peerAddr);
                const handle = peer ? this._allocBredrHandle() : null;
                if (handle === null) {
                    this.injectAction({
                        type: LINK_ACTION.BREDR_CONNECT_COMPLETE,
                        status: 0x04, // Page Timeout / No Free Handle
                        handle: 0x0000,
                        addr: ev.addr,
                    });
                    break;
                }
                this.bredrConnections.set(handle, { handle, peerAddr });
                airSend(this._rfcommMember, { type: 'bredr-connect', handle }, peerAddr);
                this.injectAction({
                    type: LINK_ACTION.BREDR_CONNECT_COMPLETE,
                    status: 0x00,
                    handle,
                    addr: ev.addr,
                });
                break;
            }

            case LINK_EVENT.BREDR_DISCONNECT: {
                const conn = this.bredrConnections.get(ev.handle);
                if (conn) {
                    this.bredrConnections.delete(ev.handle);
                    airSend(this._rfcommMember, {
                        type: 'bredr-disconnect',
                        handle: ev.handle,
                        reason: ev.reason,
                    }, conn.peerAddr);
                }
                break;
            }

            default:
                break;
        }
    }

    // -- Incoming air.js handlers (air.js -> esp32sim) ----------------------

    _onAirAdv(pkt, fromAddr) {
        if (!pkt || pkt.type !== 'ble-adv') return;
        if (!this.scanning) return;
        const evType = pkt.eventType ?? ADV_EVENT_TYPE.ADV_IND;
        if (
            evType !== ADV_EVENT_TYPE.ADV_IND &&
            evType !== ADV_EVENT_TYPE.ADV_NONCONN_IND &&
            evType !== ADV_EVENT_TYPE.ADV_SCAN_IND &&
            evType !== ADV_EVENT_TYPE.SCAN_RSP
        ) {
            return;
        }
        this.injectAction({
            type: LINK_ACTION.ADV_REPORT,
            eventType: evType,
            addrType: pkt.addrType ?? 0,
            addr: pkt.addr ?? parseBtAddr(fromAddr),
            rssi: pkt.rssi ?? -55,
            adv: pkt.adv ?? new Uint8Array(0),
            scanResponse: this.activeScan ? (pkt.scanResponse ?? new Uint8Array(0)) : new Uint8Array(0),
        });
    }

    _onAirGatt(pkt, fromAddr) {
        if (!pkt) return;
        if (pkt.type === 'gatt-connect') {
            const existing = this._findLeHandleByPeer(fromAddr);
            const handle = existing ?? this._allocLeHandle();
            if (handle === null) return;
            this.leConnections.set(handle, {
                handle,
                peerAddr: fromAddr,
                addrType: pkt.addrType ?? 0,
                role: 0, // guest is peripheral
            });
            this.injectAction({
                type: LINK_ACTION.CONNECT,
                handle,
                role: 0,
                addrType: pkt.addrType ?? 0,
                addr: pkt.addr ?? parseBtAddr(fromAddr),
            });
            return;
        }

        if (pkt.type === 'gatt-disconnect') {
            const handle = pkt.handle ?? this._findLeHandleByPeer(fromAddr);
            if (handle == null) return;
            this.leConnections.delete(handle);
            this.injectAction({
                type: LINK_ACTION.DISCONNECT,
                handle,
                reason: pkt.reason ?? 0x13,
            });
            return;
        }

        if (pkt.type === 'gatt-att') {
            const handle = pkt.handle ?? this._findLeHandleByPeer(fromAddr);
            if (handle == null || !this.leConnections.has(handle)) return;
            this.injectAction({
                type: LINK_ACTION.DATA,
                handle,
                cid: pkt.cid ?? L2CAP_CID_ATT,
                pdu: toBytes(pkt.pdu),
            });
        }
    }

    _onAirRfcomm(pkt, fromAddr) {
        if (!pkt) return;
        if (pkt.type === 'bredr-l2cap') {
            const handle = pkt.handle ?? this._findBredrHandleByPeer(fromAddr);
            if (handle == null || !this.bredrConnections.has(handle)) return;
            this.injectAction({
                type: LINK_ACTION.DATA,
                handle,
                cid: pkt.cid,
                pdu: toBytes(pkt.pdu),
            });
            return;
        }
        if (pkt.type === 'bredr-disconnect') {
            const handle = pkt.handle ?? this._findBredrHandleByPeer(fromAddr);
            if (handle == null) return;
            this.bredrConnections.delete(handle);
            this.injectAction({
                type: LINK_ACTION.DISCONNECT,
                handle,
                reason: pkt.reason ?? 0x13,
            });
        }
    }
}

export default Esp32BtAirAdapter;
