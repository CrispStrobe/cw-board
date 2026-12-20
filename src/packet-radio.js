/**
 * packet-radio — LAB-16: addressed packet endpoints over a simulated shared
 * radio channel with bounded retry and frame integrity checks.
 *
 * Frames are broadcast over the medium but carry explicit to/from addresses,
 * a sequence byte and a CRC-16/CCITT over the header and payload. Only an
 * endpoint matching the destination address accepts or acknowledges a frame;
 * other endpoints count it as ignored. The sender retries an unacknowledged
 * frame up to maxRetries (attempts = maxRetries + 1) and reports every
 * attempt. A channel impairment can deterministically drop or corrupt data
 * or acknowledgement frames: corrupted frames fail CRC before delivery and
 * never place a bad payload in a receiver buffer.
 *
 * @module
 */

function requireByte(value, name) {
    if (!Number.isInteger(value) || value < 0 || value > 0xff) {
        throw new RangeError(`${name} must be an integer byte 0..255`);
    }
}

function payloadBytes(payload) {
    if (!payload || typeof payload.length !== 'number') {
        throw new TypeError('packet payload must be a byte array or Uint8Array');
    }
    const out = [];
    for (const byte of payload) {
        if (!Number.isInteger(byte) || byte < 0 || byte > 0xff) {
            throw new RangeError('packet payload bytes must be integers 0..255');
        }
        out.push(byte);
    }
    if (out.length > 250) throw new RangeError('packet payload exceeds 250 bytes');
    return out;
}

/** CRC-16/CCITT (poly 0x1021, init 0xFFFF) over header + payload bytes. */
export function crc16Ccitt(bytes) {
    let crc = 0xffff;
    for (const byte of bytes) {
        crc ^= (byte & 0xff) << 8;
        for (let bit = 0; bit < 8; bit++) {
            crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
        }
    }
    return crc & 0xffff;
}

/** Encode an addressed data frame: [to, from, seq, len, payload..., crcHi, crcLo]. */
export function encodePacketFrame({ to, from, seq, payload }) {
    requireByte(to, 'to');
    requireByte(from, 'from');
    requireByte(seq, 'seq');
    const data = payloadBytes(payload);
    const body = [to, from, seq, data.length, ...data];
    const crc = crc16Ccitt(body);
    return Uint8Array.from([...body, (crc >> 8) & 0xff, crc & 0xff]);
}

/** Encode an acknowledgement frame: [to, from, 0xAC, seq, crcHi, crcLo]. */
export function encodeAckFrame(to, from, seq) {
    requireByte(to, 'to');
    requireByte(from, 'from');
    requireByte(seq, 'seq');
    const body = [to, from, 0xac, seq];
    const crc = crc16Ccitt(body);
    return Uint8Array.from([...body, (crc >> 8) & 0xff, crc & 0xff]);
}

function corruptFrameBytes(bytes) {
    const copy = Uint8Array.from(bytes);
    // Flip a payload byte for data frames (or the CRC high byte for a
    // 6-byte/empty frame) while preserving address and length fields, so
    // corruption is rejected by the integrity check, not address filtering.
    copy[4] ^= 0x01;
    return copy;
}

export class PacketRadioChannel {
    constructor({ impair = null } = {}) {
        if (impair !== null && typeof impair !== 'function') {
            throw new TypeError('channel impair must be a function or null');
        }
        this.impair = impair;
        this.endpoints = new Set();
        this.history = [];
        this.transmissions = 0;
        this.ackTransmissions = 0;
    }

    attach(endpoint) {
        if (!endpoint || typeof endpoint.receiveFrame !== 'function') {
            throw new TypeError('channel endpoint must implement receiveFrame()');
        }
        if (this.endpoints.has(endpoint)) return endpoint;
        if (endpoint.channel && endpoint.channel !== this) {
            throw new Error('endpoint is already attached to another channel');
        }
        this.endpoints.add(endpoint);
        endpoint.channel = this;
        return endpoint;
    }

    detach(endpoint) {
        if (this.endpoints.delete(endpoint) && endpoint.channel === this) {
            endpoint.channel = null;
        }
        return endpoint;
    }

    _decide(meta) {
        if (typeof this.impair !== 'function') return null;
        const decision = this.impair(meta);
        if (!decision) return null;
        if (typeof decision !== 'object') {
            throw new TypeError('channel impairment must return null or a decision object');
        }
        return decision;
    }

    exchange(sender, frame, attempt) {
        this.transmissions++;
        const event = {
            attempt,
            from: frame.from,
            to: frame.to,
            seq: frame.seq,
            dropped: false,
            corrupted: false,
            delivered: 0,
            ignored: 0,
            crcErrors: 0,
            ackDropped: false,
            ackCorrupted: false,
            acknowledged: false,
        };
        const dataDecision = this._decide({
            direction: 'data',
            attempt,
            from: frame.from,
            to: frame.to,
            seq: frame.seq,
            payloadLength: frame.payload.length,
            frame: frame.bytes,
        });
        if (dataDecision?.drop) {
            event.dropped = true;
            this.history.push(event);
            return { acked: false, event };
        }
        let bytes = frame.bytes;
        if (dataDecision?.corrupt) {
            bytes = corruptFrameBytes(bytes);
            event.corrupted = true;
        }

        let ackBytes = null;
        for (const endpoint of this.endpoints) {
            if (endpoint === sender) continue;
            if (endpoint.address !== frame.to) {
                endpoint.noteIgnored(frame);
                event.ignored++;
                continue;
            }
            const outcome = endpoint.receiveFrame(bytes, {
                from: frame.from,
                seq: frame.seq,
                attempt,
            });
            if (!outcome.crcOk) {
                if (outcome.crcError) event.crcErrors++;
                continue;
            }
            event.delivered++;
            ackBytes = encodeAckFrame(frame.from, endpoint.address, frame.seq);
        }
        if (ackBytes === null) {
            this.history.push(event);
            return { acked: false, event };
        }

        this.ackTransmissions++;
        const ackDecision = this._decide({
            direction: 'ack',
            attempt,
            from: frame.to,
            to: frame.from,
            seq: frame.seq,
            frame: ackBytes,
        });
        if (ackDecision?.drop) {
            event.ackDropped = true;
            this.history.push(event);
            return { acked: false, event };
        }
        if (ackDecision?.corrupt) {
            ackBytes = corruptFrameBytes(ackBytes);
            event.ackCorrupted = true;
        }
        const acked = sender.receiveAckFrame(ackBytes, { from: frame.to, attempt });
        event.acknowledged = acked;
        this.history.push(event);
        return { acked, event };
    }
}

export class PacketRadioEndpoint {
    constructor({ address, channel = null, name = null } = {}) {
        requireByte(address, 'radio address');
        this.address = address;
        this.name = name;
        this.channel = null;
        this.received = [];
        this.sent = [];
        this.attempts = 0;
        this.retries = 0;
        this.crcErrors = 0;
        this.framesRejected = 0;
        this.ignoredAddressFrames = 0;
        this.duplicates = 0;
        this.acksReceived = 0;
        this.ackCrcErrors = 0;
        this.ackRejected = 0;
        this._nextSeq = 0;
        this._lastSeq = new Map();
        if (channel) channel.attach(this);
    }

    noteIgnored(_frame) {
        this.ignoredAddressFrames++;
    }

    receiveFrame(bytes, meta = {}) {
        if (bytes.length < 6) {
            this.framesRejected++;
            this.crcErrors++;
            return { crcOk: false, crcError: true, reason: 'short' };
        }
        const expected = (bytes[bytes.length - 2] << 8) | bytes[bytes.length - 1];
        const actual = crc16Ccitt(bytes.subarray(0, bytes.length - 2));
        if (actual !== expected) {
            this.framesRejected++;
            this.crcErrors++;
            return { crcOk: false, crcError: true, reason: 'crc' };
        }
        const to = bytes[0];
        const from = bytes[1];
        const seq = bytes[2];
        const length = bytes[3];
        if (to !== this.address) {
            this.noteIgnored({ from, to, seq });
            return { crcOk: true, ignored: true };
        }
        if (length !== bytes.length - 6) {
            this.framesRejected++;
            return { crcOk: true, crcError: false, reason: 'length' };
        }
        const payload = Array.from(bytes.subarray(4, 4 + length));
        if (this._lastSeq.get(from) === seq) {
            this.duplicates++;
            return { crcOk: true, duplicate: true };
        }
        this._lastSeq.set(from, seq);
        const packet = { from, to, seq, payload };
        this.received.push(packet);
        return { crcOk: true, duplicate: false, packet };
    }

    receiveAckFrame(bytes, meta = {}) {
        if (bytes.length !== 6) {
            this.ackCrcErrors++;
            this.ackRejected++;
            return false;
        }
        const expected = (bytes[4] << 8) | bytes[5];
        const actual = crc16Ccitt(bytes.subarray(0, 4));
        if (actual !== expected) {
            this.ackCrcErrors++;
            this.ackRejected++;
            return false;
        }
        if (bytes[0] !== this.address || bytes[2] !== 0xac
            || (meta.from !== undefined && bytes[1] !== meta.from)) {
            this.ackRejected++;
            return false;
        }
        this.acksReceived++;
        return true;
    }

    send(toAddress, payload, { maxRetries = 3 } = {}) {
        requireByte(toAddress, 'packet destination address');
        if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 255) {
            throw new RangeError('maxRetries must be an integer 0..255');
        }
        if (!this.channel) throw new Error('endpoint is not attached to a channel');
        const data = payloadBytes(payload);
        const seq = this._nextSeq & 0xff;
        this._nextSeq = (this._nextSeq + 1) & 0xff;
        const bytes = encodePacketFrame({ to: toAddress, from: this.address, seq, payload: data });
        const frame = { to: toAddress, from: this.address, seq, payload: data, bytes };
        const events = [];
        let acknowledged = false;
        for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
            this.attempts++;
            if (attempt > 1) this.retries++;
            const result = this.channel.exchange(this, frame, attempt);
            events.push(result.event);
            if (result.acked) {
                acknowledged = true;
                break;
            }
        }
        const outcome = {
            ok: acknowledged,
            to: toAddress,
            seq,
            attempts: events.length,
            retries: events.length - 1,
            maxRetries,
            acknowledged,
            events,
            error: acknowledged ? null : 'no-ack',
        };
        this.sent.push({
            to: toAddress,
            seq,
            payload: data.slice(),
            ok: acknowledged,
            attempts: events.length,
            retries: events.length - 1,
        });
        return outcome;
    }
}

export default PacketRadioEndpoint;
