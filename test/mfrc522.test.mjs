import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BoardImpl} from '../src/board.js';
import {registerAllDevices} from '../src/register-all.js';

registerAllDevices();

function rig(uid) {
    const board = new BoardImpl(3.3);
    const pins = ['P1.0', 'P1.1', 'P1.2', 'P1.3', 'P1.4'];
    const lines = ['cs', 'sck', 'mosi', 'miso', 'rst'];
    const part = (id, kind, terminals, params = {}) => ({id, kind, terminals, params});
    const net = (id, ...pairs) => ({id, terminals: pairs.map(([part, terminal]) => ({part, terminal}))});
    board.setNetlist([
        part('supply', 'vcc', ['vcc']), part('ground', 'gnd', ['gnd']),
        part('host', 'mcu', pins), part('reader', 'mfrc522', ['vcc', 'gnd', ...lines, 'irq'], {uid, tagPresent: true}),
    ], [
        net('power', ['supply', 'vcc'], ['reader', 'vcc']),
        net('ground', ['ground', 'gnd'], ['reader', 'gnd']),
        ...lines.map((signal, i) => net(signal, ['host', pins[i]], ['reader', signal])),
    ]);
    board.setPower(true);
    const advance = us => board.advanceTo(board.getTime() + BigInt(us) * 1000n);
    const pin = (index, value) => { board.setPin(pins[index], 'pushpull', value); advance(1); };
    pin(0, true); pin(1, false); pin(4, true);
    const transfer = bytes => {
        pin(0, false);
        const response = bytes.map(value => {
            let input = 0;
            for (let bit = 7; bit >= 0; bit--) {
                pin(2, Boolean(value & (1 << bit))); pin(1, true);
                input = (input << 1) | board.readPin(pins[3]);
                pin(1, false);
            }
            return input;
        });
        pin(0, true);
        return response;
    };
    const write = (address, ...data) => transfer([address << 1, ...data]);
    const read = (address, size = 1) => transfer([
        ...Array(size).fill(0x80 | (address << 1)), 0,
    ]).slice(1);
    const crc = frame => {
        write(0x11, 0x3d); write(0x0a, 0x80); write(0x09, ...frame); write(0x01, 3);
        assert.equal(read(0x05)[0] & 4, 4);
        return [...frame, ...read(0x22), ...read(0x21)];
    };
    const request = (frame, tail = 0, waitUs = 400) => {
        write(0x01, 0); write(0x04, 0x7f); write(0x0a, 0x80); write(0x09, ...frame);
        write(0x01, 0x0c); write(0x0d, 0x80 | tail);
        assert.equal(read(0x04)[0] & 0x21, 0, 'reply is scheduled');
        advance(waitUs);
    };
    const response = () => {
        assert.equal(read(0x04)[0] & 0x20, 0x20);
        const [size] = read(0x0a);
        assert.ok(size > 0);
        return read(0x09, size);
    };
    return {board, advance, write, read, request, response, crc};
}

test('MFRC522 selects every cascade level of a synthetic 10-byte UID on SPI', () => {
    const r = rig('0102030405060708090a');
    assert.deepEqual(r.read(0x37), [0x92]);
    assert.equal(r.board.getDeviceState('reader').drives.miso.rTh, 1e9);
    r.write(0x14, 3);
    r.write(0x2a, 0x80); r.write(0x2b, 169); r.write(0x2c, 3); r.write(0x2d, 232);
    r.request([0x26], 7);
    assert.deepEqual(r.response(), [0x84, 0]);
    const levels = [[0x93, [0x88, 1, 2, 3, 0x88]], [0x95, [0x88, 4, 5, 6, 0x8f]], [0x97, [7, 8, 9, 10, 12]]];
    for (const [command, block] of levels) {
        r.request([command, 0x20]);
        assert.deepEqual(r.response(), block);
        r.request(r.crc([command, 0x70, ...block]));
        assert.deepEqual(r.response(), r.crc([command === 0x97 ? 0 : 4]));
    }
    const halt = r.crc([0x50, 0]);
    assert.deepEqual(halt, [0x50, 0, 0x57, 0xcd]);
    r.request(halt);
    r.advance(20_000);
    assert.equal(r.read(0x04)[0] & 1, 0);
    r.advance(5_000);
    assert.equal(r.read(0x04)[0] & 1, 1);
    r.request([0x26], 7);
    r.advance(25_000);
    assert.equal(r.read(0x04)[0] & 0x21, 1);
    r.request([0x52], 7);
    assert.deepEqual(r.response(), [0x84, 0]);
    r.request([0x26], 7, 0);
    r.board.setPartParam('reader', 'tagPresent', false);
    r.advance(400);
    assert.equal(r.read(0x04)[0] & 0x21, 0);
    r.advance(25_000);
    assert.equal(r.read(0x04)[0] & 0x21, 1);
});
