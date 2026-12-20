// LAB-15: parallel port with request and acknowledge built from a 74HC374
// output latch, a gated capture clock (74HC04 + 74HC08) and MCU pins.
// Transfers all 256 byte values once, then holds acknowledge pending to
// prove the sender stalls without duplicating a byte until release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { registerAllDevices } from '../src/register-all.js';

registerAllDevices();

const LATCH_PINS = ['oeb', 'q0', 'd0', 'd1', 'q1', 'q2', 'd2', 'd3', 'q3', 'gnd',
    'clk', 'q4', 'd4', 'd5', 'q5', 'q6', 'd6', 'd7', 'q7', 'vcc'];
const INV_PINS = ['1a', '1y', '2a', '2y', '3a', '3y', 'gnd', '4y', '4a', '5y', '5a', '6y', '6a', 'vcc'];
const AND_PINS = ['1a', '1b', '1y', '2a', '2b', '2y', 'gnd', '3y', '3a', '3b', '4y', '4a', '4b', 'vcc'];
const MCU_PINS = [
    ...Array.from({ length: 8 }, (_, i) => `D${i}`),
    ...Array.from({ length: 8 }, (_, i) => `Q${i}`),
    'REQ', 'ACK',
    ...Array.from({ length: 8 }, (_, i) => `SPARE${i}`),
];

function handshakeRig() {
    const parts = [
        { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
        { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
        { id: 'MCU', kind: 'mcu', params: {}, terminals: MCU_PINS },
        { id: 'LATCH', kind: '74hc374', params: {}, terminals: LATCH_PINS },
        { id: 'INV', kind: '74hc04', params: {}, terminals: INV_PINS },
        { id: 'AND', kind: '74hc08', params: {}, terminals: AND_PINS },
    ];
    const nets = [];
    const net = (id, ...ts) => nets.push({ id, terminals: ts.map(([part, terminal]) => ({ part, terminal })) });
    net('vcc', ['VCC', 'vcc'], ['LATCH', 'vcc'], ['INV', 'vcc'], ['AND', 'vcc']);
    const gndTerms = [
        ['GND', 'gnd'], ['LATCH', 'gnd'], ['LATCH', 'oeb'], ['INV', 'gnd'], ['AND', 'gnd'],
    ];

    for (let i = 0; i < 8; i++) {
        net(`d${i}`, ['MCU', `D${i}`], ['LATCH', `d${i}`]);
        net(`q${i}`, ['LATCH', `q${i}`], ['MCU', `Q${i}`]);
    }
    net('req', ['MCU', 'REQ'], ['AND', '1a']);
    net('ack', ['MCU', 'ACK'], ['INV', '1a']);
    net('ack_n', ['INV', '1y'], ['AND', '1b']);
    net('cap_clk', ['AND', '1y'], ['LATCH', 'clk']);

    // Unused gates: inputs tied to ground, outputs parked on MCU spare pins.
    let spare = 0;
    for (let g = 2; g <= 6; g++) {
        gndTerms.push(['INV', `${g}a`]);
        net(`spare${spare}`, ['INV', `${g}y`], ['MCU', `SPARE${spare}`]);
        spare++;
    }
    for (let g = 2; g <= 4; g++) {
        gndTerms.push(['AND', `${g}a`], ['AND', `${g}b`]);
        net(`spare${spare}`, ['AND', `${g}y`], ['MCU', `SPARE${spare}`]);
        spare++;
    }
    net('gnd', ...gndTerms);

    const board = new BoardImpl(5.0);
    board.setNetlist(parts, nets);
    let t = 0n;
    const tick = () => { t += 10_000n; board.advanceTo(t); };
    const drive = (pin, level) => board.setPin(pin, 'pushpull', !!level);
    const setByte = (value) => {
        for (let i = 0; i < 8; i++) drive(`D${i}`, (value >> i) & 1);
    };
    const readByte = () => {
        let value = 0;
        for (let i = 0; i < 8; i++) if (board.nodeVoltage(`q${i}`) > 2.5) value |= 1 << i;
        return value;
    };
    const rig = {
        board,
        tick,
        drive,
        setByte,
        readByte,
        setReq: (level) => drive('REQ', level),
        setAck: (level) => drive('ACK', level),
        byteNet(id) { return board.nodeVoltage(id) > 2.5 ? 1 : 0; },
        completeTransfer(value) {
            setByte(value);
            drive('REQ', true);
            tick();
            const captured = readByte();
            drive('ACK', true);
            tick();
            const heldDuringAck = readByte();
            drive('REQ', false);
            tick();
            drive('ACK', false);
            tick();
            return { captured, heldDuringAck };
        },
    };
    rig.setReq(false);
    rig.setAck(false);
    rig.setByte(0);
    tick();
    return rig;
}

test('LAB-15: transfer all 256 byte values once over request/acknowledge', () => {
    const rig = handshakeRig();
    const received = [];
    for (let value = 0; value < 256; value++) {
        const { captured, heldDuringAck } = rig.completeTransfer(value);
        assert.equal(captured, value, `captured byte ${value}`);
        assert.equal(heldDuringAck, value, `latch holds ${value} while ACK is active`);
        received.push(captured);
    }
    assert.deepEqual(received, Array.from({ length: 256 }, (_, i) => i),
        'every byte transferred exactly once in order');
    assert.equal(rig.readByte(), 0xff, 'final value remains on the controller lines');
});

test('LAB-15: holding acknowledge pending stalls the sender without duplicating', () => {
    const rig = handshakeRig();
    const first = rig.completeTransfer(0xa5);
    assert.equal(first.captured, 0xa5);
    assert.equal(rig.readByte(), 0xa5);

    // Hold ACK asserted while the sender presents the next byte and raises REQ.
    // The gated capture clock stays low, so no new byte is captured.
    rig.setAck(true);
    rig.tick();
    rig.setByte(0x3c);
    rig.setReq(true);
    rig.tick();
    for (let i = 0; i < 6; i++) {
        rig.tick();
        assert.equal(rig.readByte(), 0xa5, 'held ACK stalls capture of the next byte');
    }
    // Changing the data bus while stalled still cannot make a second capture.
    rig.setByte(0x77);
    rig.tick();
    assert.equal(rig.readByte(), 0xa5);
    rig.setByte(0x3c);
    rig.tick();
    assert.equal(rig.readByte(), 0xa5);

    // Releasing ACK makes the gated clock rise once and captures 0x3C once.
    rig.setAck(false);
    rig.tick();
    assert.equal(rig.readByte(), 0x3c, 'released ACK captures the waiting byte exactly once');
    for (let i = 0; i < 5; i++) {
        rig.tick();
        assert.equal(rig.readByte(), 0x3c, 'no duplicate capture while REQ stays high');
    }

    // Finish the handshake: the sender drops REQ, and the next transfer works.
    rig.setReq(false);
    rig.tick();
    rig.setAck(true);
    rig.tick();
    assert.equal(rig.readByte(), 0x3c);
    rig.setAck(false);
    rig.tick();
    const next = rig.completeTransfer(0x00);
    assert.equal(next.captured, 0x00, 'zero is a normal byte after recovery');
    assert.equal(next.heldDuringAck, 0x00);
});
