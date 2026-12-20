// LAB-13: optical modem. A UART-framed byte is driven as an active-low LED
// (idle high = dark) across a simulated light path into a phototransistor
// receiver, recovered by an edge-timed UART decoder. Blocking the beam stops
// reception; restoring it lets the next frame decode cleanly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { registerAllDevices } from '../src/register-all.js';
import { buildUartFrame, createUartRx } from '../src/devices/uart-peer.js';

registerAllDevices();

const net = (id, ...pins) => ({
    id,
    terminals: pins.map(([part, terminal]) => ({ part, terminal })),
});

function opticalRig() {
    const board = new BoardImpl(5);
    // Active-low LED drive: MCU TX high keeps cathode at VCC (LED dark, idle
    // mark); TX low sinks current and lights the LED (UART space/0). A blocked
    // beam therefore looks like idle high rather than garbage.
    board.setNetlist([
        { id: 'V', kind: 'vcc', params: {}, terminals: ['vcc'] },
        { id: 'G', kind: 'gnd', params: {}, terminals: ['gnd'] },
        { id: 'MCU', kind: 'mcu', params: {}, terminals: ['TX'] },
        { id: 'RS', kind: 'resistor', params: { ohms: 100 }, terminals: ['a', 'b'] },
        { id: 'D', kind: 'led', params: { color: 'red' }, terminals: ['anode', 'cathode'] },
        { id: 'Q', kind: 'phototransistor', params: {}, terminals: ['collector', 'emitter'] },
        { id: 'RL', kind: 'resistor', params: { ohms: 10_000 }, terminals: ['a', 'b'] },
        { id: 'P', kind: 'light_path', params: {
            from: 'D', to: 'Q', medium: 'air', distanceCm: 2, blocked: 0,
        }, terminals: [] },
    ], [
        net('vcc', ['V', 'vcc'], ['RL', 'a'], ['RS', 'a']),
        net('gnd', ['G', 'gnd'], ['Q', 'emitter']),
        net('tx', ['MCU', 'TX'], ['D', 'cathode']),
        net('a', ['RS', 'b'], ['D', 'anode']),
        net('c', ['RL', 'b'], ['Q', 'collector']),
    ]);
    board.setPower(true);
    board.setPin('TX', 'pushpull', true); // idle high -> LED dark
    board.advanceTo(1_000_000n);
    return board;
}

function modemRig() {
    const board = opticalRig();
    const baud = 1000;
    const bitNs = 1_000_000n;
    const step = bitNs / 4n;
    let boardTime = 1_000_000n;
    let nextStart = 3_000_000n;
    const rx = createUartRx(baud);
    const received = [];
    const startFrames = [];
    const signal = [];
    const sendFrame = (payload) => {
        const tStart = nextStart;
        assert.ok(tStart > boardTime, 'frame starts after the prior frame settled');
        const edges = buildUartFrame(payload, tStart, baud);
        let edgeIdx = 0;
        const frameBytes = [];
        const totalBits = payload.length * 10;
        const end = tStart + bitNs * BigInt(totalBits + 2);
        for (let tt = boardTime + step; tt <= end; tt += step) {
            board.advanceTo(tt);
            boardTime = tt;
            while (edgeIdx < edges.length && edges[edgeIdx].t <= tt) {
                board.setPin('TX', 'pushpull', edges[edgeIdx].level === 1);
                edgeIdx++;
            }
            const collector = board.nodeVoltage('c');
            const detected = collector > 2.5 ? 1 : 0;
            signal.push({ t: tt, collector, detected });
            for (const byte of rx.feed(detected, tt)) frameBytes.push(byte);
        }
        received.push(...frameBytes);
        boardTime = end;
        nextStart = end + bitNs;
        startFrames.push(tStart);
        return frameBytes;
    };
    return { board, rx, received, signal, sendFrame, get boardTime() { return boardTime; } };
}

test('LAB-13: recover a framed byte through the optical path', () => {
    const rig = modemRig();
    // Idle dark: collector high and receiver light off.
    assert.ok(rig.board.nodeVoltage('c') > 4.5, 'dark receiver idles high');
    assert.ok(rig.board.opticalReport().receivers.Q.light < 1e-12, 'idle dark LED emits no path light');

    const first = rig.sendFrame([0xa5]);
    assert.deepEqual(first, [0xa5], '0xA5 recovered through the LED/phototransistor path');
    assert.deepEqual(rig.received, [0xa5]);
    assert.equal(rig.rx.framingErrors, 0);

    const signal = rig.signal;
    assert.ok(signal.some((s) => s.collector < 1.0 && s.detected === 0), 'light pulses pull the collector low');
    assert.ok(signal.some((s) => s.collector > 4.5 && s.detected === 1), 'dark idle sits high');
    const lights = signal.map((s) => s.collector);
    assert.ok(Math.max(...lights) > 4.5 && Math.min(...lights) < 1.0,
        'receiver collector spans dark/idle and lit levels across the frame');

    const multi = rig.sendFrame([0x00, 0x55, 0xff]);
    assert.deepEqual(multi, [0x00, 0x55, 0xff]);
    assert.deepEqual(rig.received, [0xa5, 0x00, 0x55, 0xff]);
    assert.equal(rig.rx.framingErrors, 0);
});

test('LAB-13: blocking the beam stops reception; restoring it allows the next frame', () => {
    const rig = modemRig();
    assert.deepEqual(rig.sendFrame([0xa5]), [0xa5]);

    rig.board.setPartParam('P', 'blocked', 1);
    rig.board.advanceTo(rig.boardTime + 1_000_000n);
    // The blocked beam passes no light; the phototransistor stays dark/high so
    // the modem sees idle and cannot recover the frame sent during the outage.
    assert.equal(rig.board.opticalReport().receivers.Q.light, 0);
    assert.ok(rig.board.nodeVoltage('c') > 4.5, 'blocked receiver sits dark high');
    const blocked = rig.sendFrame([0x3c]);
    assert.deepEqual(blocked, [], 'blocked beam delivers no decoded bytes');
    assert.deepEqual(rig.received, [0xa5], 'received buffer unchanged during outage');
    assert.equal(rig.rx.framingErrors, 0, 'fail-safe dark idle does not inject framing garbage');

    rig.board.setPartParam('P', 'blocked', 0);
    rig.board.advanceTo(rig.boardTime + 1_000_000n);
    const restored = rig.sendFrame([0x5a]);
    assert.deepEqual(restored, [0x5a], 'restored beam allows the next frame to decode');
    assert.deepEqual(rig.received, [0xa5, 0x5a]);
    assert.equal(rig.rx.framingErrors, 0);

    // The restored link physically modulates light again.
    rig.board.setPin('TX', 'pushpull', false);
    rig.board.advanceTo(rig.boardTime + 1_000_000n);
    assert.ok(rig.board.nodeVoltage('c') < 1.0, 'restored beam drives the receiver when LED lights');
    assert.ok(rig.board.opticalReport().receivers.Q.light > 0.1);
});
