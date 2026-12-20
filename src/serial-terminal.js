/**
 * Serial terminal and byte-bridge models for LAB-12.
 *
 * SerialTerminal is a bit-timed 8N1 endpoint built on the shared UART
 * edge primitives: transmit() produces a timed edge schedule at the
 * terminal's baud, receive() feeds edges into an edge-timed decoder and
 * records decoded bytes plus framing-error events. Two terminals at the
 * same baud exchange bytes (including 0x00) both ways; a baud mismatch
 * produces framing errors on the bit-timed path.
 *
 * ByteLevelSerialBridge transports already-framed bytes without any bit
 * timing. Its describe()/limits explicitly state that limitation: it cannot
 * measure baud/bit timing or detect framing errors, so callers must not use
 * it to validate UART framing.
 *
 * @module
 */

import { buildUartFrame, createUartRx } from './devices/uart-peer.js';

export class SerialTerminal {
    constructor({ baud = 9600, name = null } = {}) {
        if (!(Number.isFinite(baud) && baud > 0)) {
            throw new RangeError('terminal baud must be a positive number');
        }
        this.name = name;
        this.baud = baud;
        this.received = [];
        this.framingErrors = 0;
        this.lastFramingError = null;
        this._rx = createUartRx(baud, {
            onFramingError: (error) => {
                this.framingErrors++;
                this.lastFramingError = error;
            },
        });
    }

    describe() {
        return {
            name: this.name,
            baud: this.baud,
            bitTimed: true,
            framingErrors: this.framingErrors,
        };
    }

    /** Build the timed 8N1 edge schedule for bytes sent at this terminal's baud. */
    transmit(bytes, t0 = 0n) {
        const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes, (b) => b & 0xff);
        const start = typeof t0 === 'bigint' ? t0 : BigInt(t0);
        return buildUartFrame(data, start, this.baud);
    }

    /** Feed a timed edge schedule into this terminal and return decoded bytes. */
    receive(edges, { trailingIdleNs = null } = {}) {
        const bitNs = BigInt(Math.round(1e9 / this.baud));
        const got = [];
        let lastLevel = 1;
        let lastT = 0n;
        for (const edge of edges) {
            const t = typeof edge.t === 'bigint' ? edge.t : BigInt(edge.t);
            for (const byte of this._rx.feed(edge.level, t)) got.push(byte);
            lastLevel = edge.level;
            lastT = t;
        }
        if (edges.length) {
            const idle = trailingIdleNs === null ? bitNs * 2n : BigInt(trailingIdleNs);
            for (const byte of this._rx.feed(lastLevel, lastT + idle)) got.push(byte);
        }
        this.received.push(...got);
        return got;
    }

    /** Byte-level delivery entry point (used by ByteLevelSerialBridge). */
    receiveBytes(bytes, _meta = {}) {
        const data = Array.from(bytes, (b) => b & 0xff);
        this.received.push(...data);
        return data;
    }
}

export const BYTE_BRIDGE_LIMITS = Object.freeze({
    bitTimed: false,
    baud: null,
    reportsFramingErrors: false,
    notes: Object.freeze([
        'Byte-level bridge transports complete bytes only.',
        'It cannot measure baud rate or bit timing and cannot detect framing errors.',
        'Use a bit-timed SerialTerminal path when validating UART framing.',
    ]),
});

export class ByteLevelSerialBridge {
    constructor({ name = 'byte-level serial bridge' } = {}) {
        this.name = name;
        this.limits = BYTE_BRIDGE_LIMITS;
        this.delivered = 0;
        /** Framing-error count is not applicable on a byte-level bridge. */
        this.framingErrors = null;
        this.lastTransfer = null;
    }

    describe() {
        return {
            name: this.name,
            bitTimed: false,
            baud: null,
            reportsFramingErrors: false,
            framingErrors: null,
            limits: [...BYTE_BRIDGE_LIMITS.notes],
        };
    }

    /** Move complete bytes between optional endpoints without bit timing. */
    transfer(bytes, { from = null, to = null } = {}) {
        const data = Array.from(bytes, (b) => b & 0xff);
        if (to && typeof to.receiveBytes === 'function') {
            to.receiveBytes(data, {
                source: from && typeof from === 'object' ? from.name : from,
                mode: 'byte-level',
            });
        }
        this.delivered += data.length;
        this.lastTransfer = data.slice();
        return data;
    }
}

export default SerialTerminal;
