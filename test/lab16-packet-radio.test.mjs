// LAB-16: packet radio over a simulated shared link. Two addressed
// endpoints exchange packets, a third ignores traffic for others, dropped
// packets retry with a strict bound, and corrupted frames fail CRC before
// delivery.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    PacketRadioChannel,
    PacketRadioEndpoint,
    crc16Ccitt,
    encodePacketFrame,
} from '../src/packet-radio.js';

test('LAB-16: two endpoints exchange addressed packets while a third ignores them', () => {
    const channel = new PacketRadioChannel();
    const a = new PacketRadioEndpoint({ address: 0x11, name: 'A', channel });
    const b = new PacketRadioEndpoint({ address: 0x22, name: 'B', channel });
    const c = new PacketRadioEndpoint({ address: 0x33, name: 'C', channel });

    const aPayload = [0xde, 0xad, 0x00, 0xbe, 0xef];
    const aToB = a.send(b.address, aPayload, { maxRetries: 2 });
    assert.equal(aToB.ok, true);
    assert.equal(aToB.error, null);
    assert.equal(aToB.attempts, 1);
    assert.equal(aToB.retries, 0);
    assert.equal(aToB.events.length, 1);
    assert.equal(aToB.events[0].delivered, 1);
    assert.equal(aToB.events[0].ignored, 1);
    assert.equal(aToB.events[0].acknowledged, true);
    assert.equal(aToB.events[0].crcErrors, 0);
    assert.equal(b.received.length, 1);
    assert.deepEqual(b.received[0], {
        from: a.address, to: b.address, seq: 0, payload: aPayload,
    });
    assert.deepEqual(c.received, [], 'third endpoint ignores packet addressed to B');
    assert.equal(c.ignoredAddressFrames, 1);
    assert.equal(channel.transmissions, 1);
    assert.equal(channel.ackTransmissions, 1);

    const bToA = b.send(a.address, [0x00, 0x01, 0xff], { maxRetries: 0 });
    assert.equal(bToA.ok, true);
    assert.equal(bToA.attempts, 1);
    assert.equal(a.received.length, 1);
    assert.deepEqual(a.received[0].payload, [0x00, 0x01, 0xff]);
    assert.equal(a.received[0].from, b.address);
    assert.equal(c.received.length, 0);
    assert.equal(c.ignoredAddressFrames, 2);
    assert.equal(a.acksReceived, 1);
    assert.equal(b.acksReceived, 1);
});

test('LAB-16: dropping a packet retries within the bound and never exceeds it', () => {
    const channel = new PacketRadioChannel();
    const a = new PacketRadioEndpoint({ address: 0x11, channel });
    const b = new PacketRadioEndpoint({ address: 0x22, channel });
    const c = new PacketRadioEndpoint({ address: 0x33, channel });

    let firstDrop = 0;
    channel.impair = (meta) => {
        if (meta.direction === 'data' && meta.from === a.address && meta.attempt === 1) {
            firstDrop++;
            return { drop: true };
        }
        return null;
    };
    const payload = [0x10, 0x20, 0x30, 0x40];
    const recovered = a.send(b.address, payload, { maxRetries: 2 });
    assert.equal(firstDrop, 1);
    assert.equal(recovered.ok, true);
    assert.equal(recovered.attempts, 2);
    assert.equal(recovered.retries, 1);
    assert.equal(recovered.events[0].dropped, true);
    assert.equal(recovered.events[0].delivered, 0);
    assert.equal(recovered.events[0].ignored, 0);
    assert.equal(recovered.events[1].acknowledged, true);
    assert.equal(recovered.events[1].delivered, 1);
    assert.equal(recovered.events[1].ignored, 1);
    assert.equal(b.received.length, 1);
    assert.deepEqual(b.received[0].payload, payload, 'retried packet arrives intact once');
    assert.equal(a.retries, 1);
    assert.equal(channel.transmissions, 2);

    // A sender whose every attempt is dropped stops at maxRetries + 1 tries.
    const d = new PacketRadioEndpoint({ address: 0x44, channel });
    let seenAttempts = 0;
    channel.impair = (meta) => {
        if (meta.direction === 'data' && meta.from === d.address) {
            seenAttempts++;
            return { drop: true };
        }
        return null;
    };
    const before = b.received.length;
    const failed = d.send(b.address, [0x99, 0x88], { maxRetries: 3 });
    assert.equal(failed.ok, false);
    assert.equal(failed.error, 'no-ack');
    assert.equal(failed.attempts, 4);
    assert.equal(failed.retries, 3);
    assert.equal(failed.events.length, 4);
    assert.ok(failed.events.every((event) => event.dropped === true));
    assert.equal(seenAttempts, 4, 'channel saw exactly maxRetries + 1 attempts');
    assert.equal(b.received.length, before, 'failed packets are never delivered');
    assert.equal(d.attempts, 4);
    assert.equal(d.retries, 3);
    assert.equal(d.sent.at(-1).ok, false);

    const zeroRetry = new PacketRadioEndpoint({ address: 0x55, channel });
    channel.impair = (meta) => meta.direction === 'data' && meta.from === zeroRetry.address
        ? { drop: true } : null;
    const zeroFailed = zeroRetry.send(b.address, [0x01], { maxRetries: 0 });
    assert.equal(zeroFailed.ok, false);
    assert.equal(zeroFailed.attempts, 1);
    assert.equal(zeroFailed.retries, 0);

    // A lost ACK also retries, and duplicate suppression prevents redelivery.
    const channel2 = new PacketRadioChannel();
    const tx = new PacketRadioEndpoint({ address: 0x61, channel: channel2 });
    const rx = new PacketRadioEndpoint({ address: 0x62, channel: channel2 });
    let ackDrops = 0;
    channel2.impair = (meta) => {
        if (meta.direction === 'ack' && meta.attempt === 1) {
            ackDrops++;
            return { drop: true };
        }
        return null;
    };
    const ackRetry = tx.send(rx.address, [0x42, 0x00], { maxRetries: 2 });
    assert.equal(ackDrops, 1);
    assert.equal(ackRetry.ok, true);
    assert.equal(ackRetry.attempts, 2);
    assert.equal(ackRetry.retries, 1);
    assert.equal(ackRetry.events[0].ackDropped, true);
    assert.equal(ackRetry.events[0].acknowledged, false);
    assert.equal(rx.received.length, 1, 'duplicate retransmission is not delivered twice');
    assert.deepEqual(rx.received[0].payload, [0x42, 0x00]);
    assert.equal(rx.duplicates, 1);
});

test('LAB-16: corrupted frames fail the CRC integrity check and are never delivered', () => {
    // Standard CRC-16/CCITT (init 0xFFFF, poly 0x1021) check value.
    assert.equal(
        crc16Ccitt(Uint8Array.from('123456789', (c) => c.charCodeAt(0))),
        0x29b1,
    );

    const channel = new PacketRadioChannel();
    const a = new PacketRadioEndpoint({ address: 0x11, channel });
    const b = new PacketRadioEndpoint({ address: 0x22, channel });
    const c = new PacketRadioEndpoint({ address: 0x33, channel });

    let corruptions = 0;
    channel.impair = (meta) => {
        if (meta.direction === 'data' && meta.from === a.address && meta.attempt === 1) {
            corruptions++;
            return { corrupt: true };
        }
        return null;
    };
    const payload = [0x10, 0x20, 0x30];
    const result = a.send(b.address, payload, { maxRetries: 2 });
    assert.equal(corruptions, 1);
    assert.equal(result.ok, true);
    assert.equal(result.attempts, 2);
    assert.equal(result.retries, 1);
    assert.equal(result.events[0].corrupted, true);
    assert.equal(result.events[0].delivered, 0);
    assert.equal(result.events[0].crcErrors, 1);
    assert.equal(result.events[1].acknowledged, true);
    assert.equal(b.crcErrors, 1);
    assert.equal(b.framesRejected, 1);
    assert.equal(b.received.length, 1);
    assert.deepEqual(b.received[0].payload, payload, 'only the intact retry is delivered');
    assert.equal(c.received.length, 0);

    const goodFrame = encodePacketFrame({
        to: b.address, from: a.address, seq: 9, payload: [1, 2, 3],
    });
    const corruptedFrame = goodFrame.slice();
    corruptedFrame[4] ^= 0x01;
    assert.notEqual(
        crc16Ccitt(corruptedFrame.subarray(0, corruptedFrame.length - 2)),
        (corruptedFrame[corruptedFrame.length - 2] << 8) | corruptedFrame[corruptedFrame.length - 1],
        'payload corruption breaks the CRC check',
    );

    const e = new PacketRadioEndpoint({ address: 0x55, channel });
    channel.impair = (meta) => meta.direction === 'data' && meta.from === e.address
        ? { corrupt: true } : null;
    const before = b.received.length;
    const crcBefore = b.crcErrors;
    const failed = e.send(b.address, [0xaa, 0xbb], { maxRetries: 1 });
    assert.equal(failed.ok, false);
    assert.equal(failed.attempts, 2);
    assert.equal(failed.retries, 1);
    assert.ok(failed.events.every((event) => event.corrupted === true
        && event.delivered === 0 && event.crcErrors === 1));
    assert.equal(b.crcErrors, crcBefore + 2);
    assert.equal(b.received.length, before, 'all-corrupted traffic never delivers a payload');
    assert.equal(failed.error, 'no-ack');
});
