import assert from 'node:assert/strict';
import {test} from 'node:test';
import {BoardImpl} from '../src/board.js';
import {registerAllDevices} from '../src/register-all.js';

registerAllDevices();

function rig(low = false) {
    const board = new BoardImpl(3.3);
    const part = (id, kind, terminals, params = {}) => ({id, kind, terminals, params});
    const net = (id, ...pairs) => ({id, terminals: pairs.map(([part, terminal]) => ({part, terminal}))});
    const address = low ? 0x6b : 0x6a;
    board.setNetlist([
        part('supply', 'vcc', ['vcc']), part('ground', 'gnd', ['gnd']),
        part('imu', 'qmi8658c', ['vcc', 'gnd', 'sda', 'scl', 'sa0'], {ax: 0.25, az: -1}),
        part('dataPullup', 'resistor', ['a', 'b'], {ohms: 4700}),
        part('clockPullup', 'resistor', ['a', 'b'], {ohms: 4700}),
        part('host', 'mcu', ['P1.0', 'P1.1']),
    ], [
        net('power', ['supply', 'vcc'], ['imu', 'vcc'], ['dataPullup', 'a'], ['clockPullup', 'a'],
            ...(low ? [] : [['imu', 'sa0']])),
        net('ground', ['ground', 'gnd'], ['imu', 'gnd'], ...(low ? [['imu', 'sa0']] : [])),
        net('clock', ['host', 'P1.0'], ['imu', 'scl'], ['clockPullup', 'b']),
        net('data', ['host', 'P1.1'], ['imu', 'sda'], ['dataPullup', 'b']),
    ]);
    board.setPower(true);
    const advance = us => board.advanceTo(board.getTime() + BigInt(us) * 1000n);
    const pin = (name, high) => { board.setPin(name, 'opendrain', high); advance(5); };
    const scl = value => pin('P1.0', value);
    const sda = value => pin('P1.1', value);
    const start = () => { sda(true); scl(true); sda(false); scl(false); };
    const stop = () => { sda(false); scl(true); sda(true); };
    const readData = () => board.nodeVoltage('data') > 1.65;
    const transmit = value => {
        for (let bit = 7; bit >= 0; bit--) {
            sda(Boolean(value & (1 << bit))); scl(true); scl(false);
        }
        sda(true); scl(true);
        const ack = !readData();
        scl(false);
        return ack;
    };
    const receive = ack => {
        let value = 0;
        sda(true);
        for (let bit = 0; bit < 8; bit++) {
            scl(true); value = (value << 1) | Number(readData()); scl(false);
        }
        sda(!ack); scl(true); scl(false); sda(true);
        return value;
    };
    const read = (register, count = 1) => {
        start(); assert.ok(transmit(address << 1)); assert.ok(transmit(register));
        start(); assert.ok(transmit((address << 1) | 1));
        const values = Array.from({length: count}, (_, i) => receive(i < count - 1));
        stop();
        return values;
    };
    const write = (register, value) => {
        start(); assert.ok(transmit(address << 1)); assert.ok(transmit(register));
        assert.ok(transmit(value)); stop();
    };
    return {board, advance, start, stop, transmit, read, write};
}

test('SA0 selects 0x6B, the auto-increment bit is honored, and soft reset clears configuration', () => {
    const imu = rig(true);
    imu.start();
    assert.equal(imu.transmit(0x6a << 1), false);
    imu.stop();
    assert.deepEqual(imu.read(0, 2), [5, 5]);
    imu.write(2, 0x40);
    assert.deepEqual(imu.read(0, 2), [5, 0]);
    imu.write(0x60, 0xb0);
    assert.deepEqual(imu.read(0x4d), [0]);
    imu.advance(15_000);
    assert.deepEqual(imu.read(0x4d), [0x80]);
    assert.deepEqual(imu.read(2), [0]);
});

test('SyncSample preserves the latched words until the final enabled axis byte', () => {
    const imu = rig();
    imu.write(2, 0x40);
    imu.write(3, 0x16); // ±4 g with accel-only ODR 125 Hz
    imu.write(0x0b, 1);
    imu.write(0x0a, 0x12);
    assert.deepEqual(imu.read(0x2d), [0x80]);
    imu.write(0x0a, 0);
    assert.deepEqual(imu.read(0x2d), [0]);
    imu.write(8, 0x81);
    assert.deepEqual(imu.read(0x2d), [0]);
    imu.advance(8000);
    assert.deepEqual(imu.read(0x2d), [1]);
    assert.deepEqual(imu.read(0x2d), [3]);
    imu.board.setPartParam('imu', 'ax', -1);
    imu.advance(10_000);
    assert.deepEqual(imu.read(0x35, 2), [0, 8]);
    assert.deepEqual(imu.read(0x2d), [3]);
    assert.deepEqual(imu.read(0x3a), [0xe0]);
    assert.deepEqual(imu.read(0x2d), [0]);
    imu.advance(8000);
    assert.deepEqual(imu.read(0x2d), [1]);
    assert.deepEqual(imu.read(0x35, 2), [0, 0xe0]);
});
