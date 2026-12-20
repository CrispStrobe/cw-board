// LAB-12: two serial terminals. Exchange a byte sequence including zero in
// both directions over the bit-timed 8N1 path; a baud mismatch must produce
// framing failures; byte-level bridges must label their timing limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    SerialTerminal,
    ByteLevelSerialBridge,
    BYTE_BRIDGE_LIMITS,
} from '../src/serial-terminal.js';

test('LAB-12: two bit-timed terminals exchange bytes including zero in both directions', () => {
    const a = new SerialTerminal({ baud: 9600, name: 'A' });
    const b = new SerialTerminal({ baud: 9600, name: 'B' });
    assert.deepEqual(a.describe(), {
        name: 'A', baud: 9600, bitTimed: true, framingErrors: 0,
    });

    const aToB = [0x00, 0x55, 0xa3, 0xff, 0x0a];
    const bToA = [0x00, 0x7f, 0x42, 0x00, 0xc0];
    const edgesAB = a.transmit(aToB, 0n);
    const edgesBA = b.transmit(bToA, 0n);
    // Both schedules occupy the same time span: full-duplex overlapping traffic.
    assert.ok(edgesAB.length > 0 && edgesBA.length > 0);
    assert.equal(edgesAB[0].t, 0n);
    assert.equal(edgesBA[0].t, 0n);

    const gotB = b.receive(edgesAB);
    const gotA = a.receive(edgesBA);
    assert.deepEqual(gotB, aToB, 'A->B bytes including zero survive');
    assert.deepEqual(gotA, bToA, 'B->A bytes including zero survive');
    assert.ok(gotB.includes(0x00) && gotA.includes(0x00), 'zero byte exchanged both ways');
    assert.equal(a.framingErrors, 0);
    assert.equal(b.framingErrors, 0);
    assert.equal(a.lastFramingError, null);
    assert.equal(b.lastFramingError, null);
    assert.deepEqual(a.received, bToA);
    assert.deepEqual(b.received, aToB);

    const a2 = new SerialTerminal({ baud: 115200, name: 'fast' });
    const b2 = new SerialTerminal({ baud: 115200, name: 'fast2' });
    const fastPayload = [0, 1, 0xaa, 0xff];
    assert.deepEqual(b2.receive(a2.transmit(fastPayload)), fastPayload);
    assert.deepEqual(a2.receive(b2.transmit([0, 0x80, 0x01])), [0, 0x80, 0x01]);
    assert.throws(() => new SerialTerminal({ baud: 0 }), /baud/);
});

test('LAB-12: a baud mismatch produces framing failures on the bit-timed path', () => {
    const sender = new SerialTerminal({ baud: 9600, name: 'sender' });
    const payload = [0x00, 0x55, 0xa3, 0xff, 0x0a, 0x00];
    const edges = sender.transmit(payload, 0n);

    const slowReceiver = new SerialTerminal({ baud: 4800, name: 'slow-4800' });
    const slowBytes = slowReceiver.receive(edges);
    assert.ok(slowReceiver.framingErrors > 0, 'half-baud receiver reports framing failures');
    assert.notDeepEqual(slowBytes, payload, 'mismatched receiver does not recover the payload');
    assert.ok(slowReceiver.lastFramingError, 'last framing error retained');
    assert.equal(slowReceiver.lastFramingError.stop, 0, 'failing stop bit is low');

    const fastReceiver = new SerialTerminal({ baud: 19200, name: 'fast-19200' });
    const fastBytes = fastReceiver.receive(edges);
    assert.ok(fastReceiver.framingErrors > 0, 'double-baud receiver reports framing failures');
    assert.notDeepEqual(fastBytes, payload, 'double-baud receiver does not recover the payload');

    const goodReceiver = new SerialTerminal({ baud: 9600, name: 'good' });
    assert.deepEqual(goodReceiver.receive(edges), payload);
    assert.equal(goodReceiver.framingErrors, 0, 'matching baud has no framing failures');
});

test('LAB-12: byte-level bridges transfer bytes but label their timing/framing limits', () => {
    const bridge = new ByteLevelSerialBridge({ name: 'byte-bridge' });
    const desc = bridge.describe();
    assert.equal(desc.name, 'byte-bridge');
    assert.equal(desc.bitTimed, false);
    assert.equal(desc.baud, null);
    assert.equal(desc.reportsFramingErrors, false);
    assert.equal(desc.framingErrors, null);
    assert.deepEqual(desc.limits, [...BYTE_BRIDGE_LIMITS.notes]);
    assert.ok(desc.limits.some((note) => /cannot measure baud rate or bit timing/i.test(note)));
    assert.ok(desc.limits.some((note) => /cannot detect framing errors/i.test(note)));
    assert.ok(BYTE_BRIDGE_LIMITS.notes.some((note) => /bit-timed SerialTerminal/i.test(note)));

    const payload = [0x00, 0x55, 0xa3, 0xff];
    const sink = {
        name: 'sink',
        received: [],
        meta: null,
        receiveBytes(bytes, meta) {
            this.received.push(Array.from(bytes));
            this.meta = meta;
        },
    };
    const moved = bridge.transfer(payload, { from: 'source', to: sink });
    assert.deepEqual(moved, payload);
    assert.deepEqual(sink.received[0], payload, 'zero and 0xff survive byte-level transfer');
    assert.deepEqual(sink.meta, { source: 'source', mode: 'byte-level' });
    assert.deepEqual(bridge.lastTransfer, payload);
    assert.equal(bridge.delivered, payload.length);

    // The byte-level bridge intentionally ignores terminal baud settings:
    // it delivers intact bytes and cannot detect a baud mismatch.
    const source = new SerialTerminal({ baud: 9600, name: 'source' });
    const target = new SerialTerminal({ baud: 19200, name: 'target' });
    const direct = [0x00, 0x42, 0xff, 0x00];
    const delivered = bridge.transfer(direct, { from: source, to: target });
    assert.deepEqual(delivered, direct);
    assert.deepEqual(target.received, direct);
    assert.equal(target.framingErrors, 0);
    assert.equal(bridge.framingErrors, null);
    assert.equal(source.framingErrors, 0);
});
