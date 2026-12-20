// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import {VcdWriter, parseVcd, createVcdPlayer, encodeVcdId} from '../src/vcd.js';
import {ThermalPlant, DiscreteTransferBlock} from '../src/devices/thermal-plant.js';

test('VCD writer + parser + deterministic player round-trip digital, bus, and analog channels', () => {
    const vcd = new VcdWriter({timescale: '1ns', topScope: 'i2c_bus'});
    vcd.addSignal('scl', {type: 'wire', width: 1});
    vcd.addSignal('sda', {type: 'wire', width: 1});
    vcd.addSignal('addr', {type: 'wire', width: 8});
    vcd.addSignal('vout', {type: 'real'});

    vcd.record('scl', 0, 1);
    vcd.record('sda', 0, 1);
    vcd.record('addr', 0, 0x00);
    vcd.record('vout', 0, 0.0);

    // I2C START: SDA falls while SCL is high
    vcd.record('sda', 100, 0);
    vcd.record('scl', 200, 0);
    vcd.record('addr', 200, 0x3c);
    vcd.record('vout', 200, 3.3);
    // Duplicate value suppressed
    assert.equal(vcd.record('scl', 250, 0), false);
    vcd.record('scl', 300, 1);
    vcd.record('sda', 400, 1); // STOP

    const text = vcd.toString();
    assert.match(text, /\$timescale 1ns \$end/);
    assert.match(text, /\$var wire 1 ! scl \$end/);
    assert.match(text, /\$var real 64 \$ vout \$end/);

    const parsed = parseVcd(text);
    assert.equal(parsed.timescaleNs, 1);
    assert.equal(parsed.signals.length, 4);

    const player = createVcdPlayer(parsed, {vHigh: 3.3, vLow: 0.0});
    assert.equal(player.voltageAt('sda', 50), 3.3);
    assert.equal(player.voltageAt('sda', 100), 0.0);
    assert.equal(player.voltageAt('scl', 150), 3.3);
    assert.equal(player.voltageAt('scl', 200), 0.0);
    assert.equal(player.valueAt('addr', 250), 0x3c);
    assert.ok(Math.abs(player.voltageAt('vout', 250) - 3.3) < 1e-6);
    assert.equal(player.voltageAt('sda', 450), 3.3);
});

test('encodeVcdId spans printable ASCII and rolls cleanly past 94 signals', () => {
    assert.equal(encodeVcdId(0), '!');
    assert.equal(encodeVcdId(93), '~');
    assert.equal(encodeVcdId(94), '!!');
});

test('ThermalPlant open-loop step matches analytic exponential within 0.1% and PI loop settles', () => {
    const plant = new ThermalPlant({ambientC: 25, maxRiseC: 100, tauSec: 10, sensorMode: 'tmp36'});
    for (let i = 0; i < 100; i++) plant.step(0.1, 0.5, 0); // t = 10 s = 1 tau, heater=0.5 -> dT_inf=50 C
    const expected = 25 + 50 * (1 - Math.exp(-1));
    assert.ok(Math.abs(plant.tempC - expected) / expected < 1e-3, `got ${plant.tempC}, expected ${expected}`);
    assert.ok(Math.abs(plant.sensorVoltage() - (0.5 + expected * 0.01)) < 1e-4);

    // Closed-loop PI controller tracking 60 C setpoint
    plant.reset(25);
    let integral = 0;
    const sp = 60;
    for (let i = 0; i < 600; i++) {
        const err = sp - plant.tempC;
        integral = Math.max(-50, Math.min(50, integral + err * 0.1));
        const u = Math.max(0, Math.min(1, 0.08 * err + 0.02 * integral));
        plant.step(0.1, u, 0);
    }
    assert.ok(Math.abs(plant.tempC - sp) < 0.5, `PI loop settled at ${plant.tempC} C (target ${sp} C)`);
});

test('DiscreteTransferBlock evaluates first-order IIR low-pass filter accurately', () => {
    // y[n] = 0.25 x[n] + 0.75 y[n-1] -> H(z) = 0.25 / (1 - 0.75 z^-1)
    const lpf = new DiscreteTransferBlock({b: [0.25], a: [1, -0.75]});
    let y = 0;
    for (let n = 0; n < 40; n++) y = lpf.step(1.0);
    assert.ok(Math.abs(y - 1.0) < 1e-4, `unit step steady state ${y}`);
    lpf.reset();
    assert.equal(lpf.step(1.0), 0.25);
    assert.equal(lpf.step(0.0), 0.1875);
});
