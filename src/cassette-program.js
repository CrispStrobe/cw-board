/**
 * cassette-program — LAB-17: FSK cassette recorder and program loader built on
 * the LAB-14 FSK modem. A small program is framed with a magic tag, length,
 * load address and CRC-16/CCITT, serialized LSB-first as mark/space tones,
 * and saved as 16-bit mono PCM WAV audio. Replaying decodes the tones back to
 * bytes; truncated recordings fail with a CassetteLoadError instead of
 * handing a partial program to the CPU.
 *
 * @module
 */

import { DEFAULT_FSK, FskReceiver, modulateFsk } from './fsk-modem.js';
import { crc16Ccitt } from './packet-radio.js';

const MAGIC = Object.freeze([0x43, 0x41, 0x53, 0x53]); // "CASS"
const HEADER_BYTES = 8; // magic(4) + length(2) + loadAddress(2)

export class CassetteLoadError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CassetteLoadError';
    }
}

function normalizeProgramBytes(bytes) {
    if (!bytes || typeof bytes.length !== 'number') {
        throw new TypeError('cassette program bytes must be an array or Uint8Array');
    }
    const out = [];
    for (const byte of bytes) {
        if (!Number.isInteger(byte) || byte < 0 || byte > 0xff) {
            throw new RangeError('cassette program bytes must be integers 0..255');
        }
        out.push(byte);
    }
    if (out.length > 0xffff) throw new RangeError('cassette program exceeds 65535 bytes');
    return out;
}

function requireProfile(options = {}) {
    return { ...DEFAULT_FSK, ...options };
}

/** Encode program bytes into FSK cassette audio samples. */
export function encodeCassetteBytes(bytes, { loadAddress = 0, profile = {} } = {}) {
    const data = normalizeProgramBytes(bytes);
    if (!Number.isInteger(loadAddress) || loadAddress < 0 || loadAddress > 0xffff) {
        throw new RangeError('cassette loadAddress must be an integer 0..65535');
    }
    const header = [
        ...MAGIC,
        data.length & 0xff,
        (data.length >> 8) & 0xff,
        loadAddress & 0xff,
        (loadAddress >> 8) & 0xff,
    ];
    const body = [...header, ...data];
    const crc = crc16Ccitt(body);
    const frame = [...body, (crc >> 8) & 0xff, crc & 0xff];
    const bits = [];
    for (const byte of frame) {
        for (let bit = 0; bit < 8; bit++) bits.push((byte >> bit) & 1);
    }
    return modulateFsk(bits, requireProfile(profile));
}

/** Decode FSK cassette audio samples into a validated program image. */
export function decodeCassetteBytes(samples, { profile = {} } = {}) {
    const p = requireProfile(profile);
    const receiver = new FskReceiver(p);
    const result = receiver.receive(samples);
    if (result.symbolCount < HEADER_BYTES * 8) {
        throw new CassetteLoadError('truncated cassette program');
    }
    if (result.errors > 0) {
        throw new CassetteLoadError(`cassette tone errors: ${result.errors}`);
    }
    const bits = [];
    for (const symbol of result.symbols) {
        if (symbol.bit === null || symbol.bit === undefined) {
            throw new CassetteLoadError('cassette symbol could not be decoded');
        }
        bits.push(symbol.bit);
    }
    const bytes = [];
    for (let i = 0; i + 8 <= bits.length; i += 8) {
        let byte = 0;
        for (let bit = 0; bit < 8; bit++) {
            if (bits[i + bit]) byte |= 1 << bit;
        }
        bytes.push(byte);
    }
    if (bytes.length < HEADER_BYTES) {
        throw new CassetteLoadError('truncated cassette program');
    }
    for (let i = 0; i < MAGIC.length; i++) {
        if (bytes[i] !== MAGIC[i]) throw new CassetteLoadError('missing cassette framing');
    }
    const length = bytes[4] | (bytes[5] << 8);
    const loadAddress = bytes[6] | (bytes[7] << 8);
    const required = HEADER_BYTES + length + 2;
    if (bytes.length < required) {
        throw new CassetteLoadError('truncated cassette program');
    }
    const body = bytes.slice(0, HEADER_BYTES + length);
    const expectedCrc = (bytes[HEADER_BYTES + length] << 8) | bytes[HEADER_BYTES + length + 1];
    const actualCrc = crc16Ccitt(body);
    if (actualCrc !== expectedCrc) throw new CassetteLoadError('cassette checksum mismatch');
    return {
        magic: 'CASS',
        length,
        loadAddress,
        bytes: body.slice(HEADER_BYTES),
        crc: actualCrc,
        symbolCount: result.symbolCount,
        bitCount: bits.length,
    };
}

/** Pack FSK samples as a 16-bit mono PCM WAV file. */
export function encodePcmWav(samples, sampleRate = DEFAULT_FSK.sampleRate) {
    if (!(Number.isFinite(sampleRate) && sampleRate > 0)) {
        throw new RangeError('WAV sampleRate must be positive');
    }
    const frames = samples.length;
    const output = new Uint8Array(44 + frames * 2);
    const view = new DataView(output.buffer);
    for (const [offset, label] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]) {
        for (let i = 0; i < 4; i++) output[offset + i] = label.charCodeAt(i);
    }
    view.setUint32(4, output.length - 8, true);
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, Math.round(sampleRate), true);
    view.setUint32(28, Math.round(sampleRate) * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    view.setUint32(40, frames * 2, true);
    for (let i = 0; i < frames; i++) {
        const v = Math.max(-1, Math.min(1, Number(samples[i]) || 0));
        view.setInt16(44 + i * 2, Math.round(v * 32767), true);
    }
    return output;
}

/** Parse a 16-bit mono PCM WAV file into Float64 samples. */
export function decodePcmWav(input) {
    if (!(input instanceof Uint8Array) || input.length < 44) {
        throw new RangeError('truncated WAV file');
    }
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    const text = (offset) => String.fromCharCode(...input.subarray(offset, offset + 4));
    if (text(0) !== 'RIFF' || text(8) !== 'WAVE') throw new TypeError('expected RIFF WAV');
    const end = 8 + view.getUint32(4, true);
    if (end > input.length) throw new RangeError('truncated WAV file');
    let format = null;
    let data = null;
    for (let offset = 12; offset + 8 <= end;) {
        const label = text(offset);
        const size = view.getUint32(offset + 4, true);
        const start = offset + 8;
        if (start + size > end) throw new RangeError('truncated WAV chunk');
        if (label === 'fmt ') format = { start, size };
        if (label === 'data') data = { start, size };
        offset = start + size + (size & 1);
    }
    if (!format || format.size < 16 || !data) throw new TypeError('WAV requires fmt and data chunks');
    if (view.getUint16(format.start, true) !== 1) throw new TypeError('WAV must be uncompressed PCM');
    if (view.getUint16(format.start + 2, true) !== 1) throw new TypeError('WAV must be mono');
    if (view.getUint16(format.start + 14, true) !== 16) throw new TypeError('WAV must be 16-bit');
    const sampleRate = view.getUint32(format.start + 4, true);
    if (data.size % 2 !== 0) throw new RangeError('truncated WAV data chunk');
    const frames = data.size / 2;
    const samples = new Float64Array(frames);
    for (let i = 0; i < frames; i++) {
        samples[i] = view.getInt16(data.start + i * 2, true) / 32768;
    }
    return { samples, sampleRate, channels: 1, bits: 16 };
}

/** Save a framed cassette program as a 16-bit mono PCM WAV file. */
export function encodeCassetteWav(bytes, { loadAddress = 0, profile = {} } = {}) {
    const p = requireProfile(profile);
    const samples = encodeCassetteBytes(bytes, { loadAddress, profile });
    return encodePcmWav(samples, p.sampleRate);
}

/** Load a framed cassette program from a PCM WAV recording. */
export function decodeCassetteWav(input, { profile = {} } = {}) {
    const p = requireProfile(profile);
    const { samples, sampleRate } = decodePcmWav(input);
    if (Math.round(sampleRate) !== Math.round(p.sampleRate)) {
        throw new CassetteLoadError('WAV sample rate does not match cassette profile');
    }
    return decodeCassetteBytes(samples, { profile });
}

export default encodeCassetteBytes;
