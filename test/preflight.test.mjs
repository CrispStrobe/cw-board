// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BoardImpl } from '../src/board.js';
import { NetlistBuilder } from '../src/builder.js';
import { runCircuitPreflight, summarizePreflight } from '../src/preflight.js';

describe('CIRCUIT-PREFLIGHT: LED current-limiting resistor', () => {
  test('flags LED connected directly between VCC and GND without a resistor', () => {
    const circuit = new NetlistBuilder()
      .vcc('V1')
      .gnd('G1')
      .led('D1')
      .wire('V1.vcc', 'D1.anode')
      .wire('D1.cathode', 'G1.gnd')
      .build();

    const diags = runCircuitPreflight(circuit);
    const ledErr = diags.find(d => d.code === 'LED_NO_CURRENT_LIMIT');
    assert.ok(ledErr, 'expected LED_NO_CURRENT_LIMIT diagnostic');
    assert.equal(ledErr.severity, 'error');
    assert.ok(ledErr.partIds.includes('D1'));
    assert.match(ledErr.message, /D1/);
    assert.match(ledErr.hint, /resistor/i);
  });

  test('flags LED connected directly between MCU GPIO and GND', () => {
    const circuit = new NetlistBuilder()
      .gnd('G1')
      .mcu('U1', ['P1.0'])
      .led('D1')
      .wire('U1.P1.0', 'D1.anode')
      .wire('D1.cathode', 'G1.gnd')
      .build();

    const diags = runCircuitPreflight(circuit);
    const ledErr = diags.find(d => d.code === 'LED_NO_CURRENT_LIMIT');
    assert.ok(ledErr, 'expected LED_NO_CURRENT_LIMIT for GPIO->LED->GND');
    assert.equal(ledErr.severity, 'error');
    assert.ok(ledErr.partIds.includes('D1'));
    assert.ok(ledErr.partIds.includes('U1'));
  });

  test('flags LED connected through a switch/button without a series resistor', () => {
    const circuit = new NetlistBuilder()
      .vcc('V1')
      .gnd('G1')
      .button('BTN1')
      .led('D1')
      .wire('V1.vcc', 'BTN1.a')
      .wire('BTN1.b', 'D1.anode')
      .wire('D1.cathode', 'G1.gnd')
      .build();

    const diags = runCircuitPreflight(circuit);
    assert.ok(diags.some(d => d.code === 'LED_NO_CURRENT_LIMIT'), 'expected LED_NO_CURRENT_LIMIT through button');
  });

  test('passes when LED has a series current-limiting resistor', () => {
    const circuit = new NetlistBuilder()
      .vcc('V1')
      .gnd('G1')
      .resistor('R1', 330)
      .led('D1')
      .wire('V1.vcc', 'R1.a')
      .wire('R1.b', 'D1.anode')
      .wire('D1.cathode', 'G1.gnd')
      .build();

    const diags = runCircuitPreflight(circuit);
    assert.equal(diags.length, 0, `unexpected diagnostics: ${JSON.stringify(diags)}`);
  });
});

describe('CIRCUIT-PREFLIGHT: I2C pull-up resistors', () => {
  test('warns when SDA and SCL have no pull-up resistors to VCC', () => {
    const parts = [
      { id: 'V1', kind: 'vcc', params: { volts: 3.3 }, terminals: ['vcc'] },
      { id: 'G1', kind: 'gnd', params: {}, terminals: ['gnd'] },
      { id: 'MCU', kind: 'mcu', params: {}, terminals: ['SDA', 'SCL'] },
      { id: 'U1', kind: 'sht3x', params: {}, terminals: ['vcc', 'gnd', 'sda', 'scl'] },
    ];
    const nets = [
      { id: 'vcc', terminals: [{ part: 'V1', terminal: 'vcc' }, { part: 'U1', terminal: 'vcc' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'U1', terminal: 'gnd' }] },
      { id: 'i2c_sda', terminals: [{ part: 'MCU', terminal: 'SDA' }, { part: 'U1', terminal: 'sda' }] },
      { id: 'i2c_scl', terminals: [{ part: 'MCU', terminal: 'SCL' }, { part: 'U1', terminal: 'scl' }] },
    ];

    const diags = runCircuitPreflight({ parts, nets });
    const pullups = diags.filter(d => d.code === 'I2C_MISSING_PULLUP');
    assert.equal(pullups.length, 2, 'expected warnings for both SDA and SCL');
    assert.ok(pullups.every(d => d.severity === 'warning'));
    assert.ok(pullups.some(d => /SDA/.test(d.message)));
    assert.ok(pullups.some(d => /SCL/.test(d.message)));
  });

  test('warns only on the line missing a pull-up (and rejects pull-down to GND)', () => {
    const parts = [
      { id: 'V1', kind: 'vcc', params: { volts: 3.3 }, terminals: ['vcc'] },
      { id: 'G1', kind: 'gnd', params: {}, terminals: ['gnd'] },
      { id: 'MCU', kind: 'mcu', params: {}, terminals: ['SDA', 'SCL'] },
      { id: 'U1', kind: 'sht3x', params: {}, terminals: ['vcc', 'gnd', 'sda', 'scl'] },
      { id: 'R_SDA', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
      { id: 'R_SCL_BAD', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
    ];
    const nets = [
      { id: 'vcc', terminals: [{ part: 'V1', terminal: 'vcc' }, { part: 'U1', terminal: 'vcc' }, { part: 'R_SDA', terminal: 'a' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'U1', terminal: 'gnd' }, { part: 'R_SCL_BAD', terminal: 'a' }] },
      { id: 'i2c_sda', terminals: [{ part: 'MCU', terminal: 'SDA' }, { part: 'U1', terminal: 'sda' }, { part: 'R_SDA', terminal: 'b' }] },
      { id: 'i2c_scl', terminals: [{ part: 'MCU', terminal: 'SCL' }, { part: 'U1', terminal: 'scl' }, { part: 'R_SCL_BAD', terminal: 'b' }] },
    ];

    const diags = runCircuitPreflight({ parts, nets });
    const pullups = diags.filter(d => d.code === 'I2C_MISSING_PULLUP');
    assert.equal(pullups.length, 1);
    assert.match(pullups[0].message, /SCL/);
  });

  test('passes when both SDA and SCL have pull-up resistors to VCC', () => {
    const parts = [
      { id: 'V1', kind: 'vcc', params: { volts: 3.3 }, terminals: ['vcc'] },
      { id: 'G1', kind: 'gnd', params: {}, terminals: ['gnd'] },
      { id: 'MCU', kind: 'mcu', params: {}, terminals: ['SDA', 'SCL'] },
      { id: 'U1', kind: 'sht3x', params: {}, terminals: ['vcc', 'gnd', 'sda', 'scl'] },
      { id: 'R1', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
      { id: 'R2', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
    ];
    const nets = [
      { id: 'vcc', terminals: [
        { part: 'V1', terminal: 'vcc' },
        { part: 'U1', terminal: 'vcc' },
        { part: 'R1', terminal: 'a' },
        { part: 'R2', terminal: 'a' },
      ] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'U1', terminal: 'gnd' }] },
      { id: 'i2c_sda', terminals: [{ part: 'MCU', terminal: 'SDA' }, { part: 'U1', terminal: 'sda' }, { part: 'R1', terminal: 'b' }] },
      { id: 'i2c_scl', terminals: [{ part: 'MCU', terminal: 'SCL' }, { part: 'U1', terminal: 'scl' }, { part: 'R2', terminal: 'b' }] },
    ];

    const diags = runCircuitPreflight({ parts, nets });
    assert.equal(diags.length, 0, `unexpected diagnostics: ${JSON.stringify(diags)}`);
  });
});

describe('CIRCUIT-PREFLIGHT: Unpowered rail & missing common GND', () => {
  test('flags supply rail with active ICs but no power source', () => {
    const parts = [
      { id: 'G1', kind: 'gnd', params: {}, terminals: ['gnd'] },
      { id: 'U1', kind: 'mcp23017', params: {}, terminals: ['vcc', 'gnd', 'sda', 'scl'] },
      { id: 'U2', kind: 'sht3x', params: {}, terminals: ['vcc', 'gnd', 'sda', 'scl'] },
    ];
    const nets = [
      { id: 'rail_3v3', terminals: [{ part: 'U1', terminal: 'vcc' }, { part: 'U2', terminal: 'vcc' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'U1', terminal: 'gnd' }, { part: 'U2', terminal: 'gnd' }] },
    ];

    const diags = runCircuitPreflight({ parts, nets });
    const unpowered = diags.find(d => d.code === 'UNPOWERED_RAIL');
    assert.ok(unpowered, 'expected UNPOWERED_RAIL diagnostic');
    assert.equal(unpowered.severity, 'error');
    assert.deepEqual(unpowered.partIds.sort(), ['U1', 'U2']);
  });

  test('flags missing common GND between MCU and peripheral on separate ground nets', () => {
    const parts = [
      { id: 'V1', kind: 'vcc', params: { volts: 3.3 }, terminals: ['vcc'] },
      { id: 'G1', kind: 'gnd', params: {}, terminals: ['gnd'] },
      { id: 'MCU', kind: 'mcu', params: {}, terminals: ['gnd', 'SCK', 'MOSI', 'MISO', 'CSN'] },
      { id: 'RF1', kind: 'nrf24l01', params: {}, terminals: ['vcc', 'gnd', 'ce', 'csn', 'sck', 'mosi', 'miso', 'irq'] },
      { id: 'R_DUMMY', kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] },
    ];
    const nets = [
      { id: 'vcc', terminals: [{ part: 'V1', terminal: 'vcc' }, { part: 'RF1', terminal: 'vcc' }] },
      { id: 'gnd_mcu', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'MCU', terminal: 'gnd' }] },
      // RF1.gnd is on an isolated net, not tied to MCU's GND
      { id: 'gnd_isolated', terminals: [{ part: 'RF1', terminal: 'gnd' }, { part: 'R_DUMMY', terminal: 'a' }] },
      { id: 'spi_sck', terminals: [{ part: 'MCU', terminal: 'SCK' }, { part: 'RF1', terminal: 'sck' }] },
    ];

    const diags = runCircuitPreflight({ parts, nets });
    const gndErr = diags.find(d => d.code === 'MISSING_COMMON_GND');
    assert.ok(gndErr, 'expected MISSING_COMMON_GND diagnostic');
    assert.equal(gndErr.severity, 'error');
    assert.ok(gndErr.partIds.includes('MCU'));
    assert.ok(gndErr.partIds.includes('RF1'));
  });

  test('warns when board power is switched off', () => {
    const board = new BoardImpl(5.0);
    const { parts, nets } = new NetlistBuilder()
      .vcc('V1')
      .gnd('G1')
      .resistor('R1', 1000)
      .wire('V1.vcc', 'R1.a')
      .wire('R1.b', 'G1.gnd')
      .build();
    board.setNetlist(parts, nets);
    board.setPower(false);

    const diags = runCircuitPreflight(board);
    assert.ok(diags.some(d => d.code === 'UNPOWERED_RAIL' && d.severity === 'warning'));
  });
});

describe('CIRCUIT-PREFLIGHT: Direct shorts & output-to-output conflicts', () => {
  test('flags direct VCC-to-GND short on same net and via 0-ohm resistor', () => {
    const directShort = new NetlistBuilder()
      .vcc('V1')
      .gnd('G1')
      .wire('V1.vcc', 'G1.gnd')
      .build();
    const d1 = runCircuitPreflight(directShort);
    assert.ok(d1.some(d => d.code === 'VCC_GND_SHORT' && d.severity === 'error'));

    const zeroOhmShort = new NetlistBuilder()
      .vcc('V1')
      .gnd('G1')
      .resistor('R0', 0)
      .wire('V1.vcc', 'R0.a')
      .wire('R0.b', 'G1.gnd')
      .build();
    const d2 = runCircuitPreflight(zeroOhmShort);
    const shortErr = d2.find(d => d.code === 'VCC_GND_SHORT');
    assert.ok(shortErr, 'expected VCC_GND_SHORT via 0-ohm resistor');
    assert.ok(shortErr.partIds.includes('R0'));
  });

  test('flags conflicting logic gate outputs wired to the same net', () => {
    const parts = [
      { id: 'U1', kind: 'gate_and', params: {}, terminals: ['a', 'b', 'out'] },
      { id: 'U2', kind: 'gate_or', params: {}, terminals: ['a', 'b', 'out'] },
    ];
    const nets = [
      { id: 'clash', terminals: [{ part: 'U1', terminal: 'out' }, { part: 'U2', terminal: 'out' }] },
    ];

    const diags = runCircuitPreflight({ parts, nets });
    const conflict = diags.find(d => d.code === 'OUTPUT_CONFLICT');
    assert.ok(conflict, 'expected OUTPUT_CONFLICT diagnostic');
    assert.equal(conflict.severity, 'error');
    assert.deepEqual(conflict.partIds.sort(), ['U1', 'U2']);
  });

  test('flags two push-pull MCU pins shorted together on BoardImpl, but allows open-drain', () => {
    const board = new BoardImpl(5.0);
    const { parts, nets } = new NetlistBuilder()
      .gnd('G1')
      .mcu('MCU', ['P1.0', 'P1.1'])
      .wire('MCU.P1.0', 'MCU.P1.1')
      .build();
    board.setNetlist(parts, nets);
    board.setPin('P1.0', 'pushpull', true);
    board.setPin('P1.1', 'pushpull', false);

    const diagsPushPull = runCircuitPreflight(board);
    assert.ok(diagsPushPull.some(d => d.code === 'OUTPUT_CONFLICT' && d.severity === 'error'));

    // Switching both pins to open-drain resolves push-pull contention
    board.setPin('P1.0', 'opendrain', false);
    board.setPin('P1.1', 'opendrain', true);
    const diagsOpenDrain = runCircuitPreflight(board);
    assert.ok(!diagsOpenDrain.some(d => d.code === 'OUTPUT_CONFLICT'));
  });

  test('flags two VCC rails of different voltages tied on the same net', () => {
    const parts = [
      { id: 'V5', kind: 'vcc', params: { volts: 5.0 }, terminals: ['vcc'] },
      { id: 'V3', kind: 'vcc', params: { volts: 3.3 }, terminals: ['vcc'] },
      { id: 'G1', kind: 'gnd', params: {}, terminals: ['gnd'] },
    ];
    const nets = [
      { id: 'mixed_rail', terminals: [{ part: 'V5', terminal: 'vcc' }, { part: 'V3', terminal: 'vcc' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }] },
    ];

    const diags = runCircuitPreflight({ parts, nets });
    assert.ok(diags.some(d => d.code === 'OUTPUT_CONFLICT' && d.severity === 'error'));
  });
});

describe('CIRCUIT-PREFLIGHT: Floating power pins on active ICs', () => {
  test('flags unconnected VCC/GND on MCP23017, SHT3x, and nRF24L01+', () => {
    const parts = [
      { id: 'V1', kind: 'vcc', params: { volts: 3.3 }, terminals: ['vcc'] },
      { id: 'G1', kind: 'gnd', params: {}, terminals: ['gnd'] },
      { id: 'MCU', kind: 'mcu', params: {}, terminals: ['SDA', 'SCL', 'SCK'] },
      { id: 'EXP1', kind: 'mcp23017', params: {}, terminals: ['vcc', 'gnd', 'sda', 'scl'] },
      { id: 'SENS1', kind: 'sht3x', params: {}, terminals: ['vcc', 'gnd', 'sda', 'scl'] },
      { id: 'RADIO1', kind: 'nrf24l01', params: {}, terminals: ['vcc', 'gnd', 'ce', 'csn', 'sck', 'mosi', 'miso', 'irq'] },
      { id: 'R1', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
      { id: 'R2', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
    ];
    const nets = [
      // EXP1 missing vcc, SENS1 missing gnd, RADIO1 missing both vcc & gnd
      { id: 'vcc', terminals: [
        { part: 'V1', terminal: 'vcc' },
        { part: 'SENS1', terminal: 'vcc' },
        { part: 'R1', terminal: 'a' },
        { part: 'R2', terminal: 'a' },
      ] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'EXP1', terminal: 'gnd' }] },
      { id: 'sda', terminals: [
        { part: 'MCU', terminal: 'SDA' },
        { part: 'EXP1', terminal: 'sda' },
        { part: 'SENS1', terminal: 'sda' },
        { part: 'R1', terminal: 'b' },
      ] },
      { id: 'scl', terminals: [
        { part: 'MCU', terminal: 'SCL' },
        { part: 'EXP1', terminal: 'scl' },
        { part: 'SENS1', terminal: 'scl' },
        { part: 'R2', terminal: 'b' },
      ] },
      { id: 'sck', terminals: [{ part: 'MCU', terminal: 'SCK' }, { part: 'RADIO1', terminal: 'sck' }] },
    ];

    const diags = runCircuitPreflight({ parts, nets });
    const floating = diags.filter(d => d.code === 'FLOATING_POWER_PIN');
    assert.equal(floating.length, 3);
    const byPart = new Map(floating.map(d => [d.partIds[0], d]));
    assert.match(byPart.get('EXP1').message, /vcc/i);
    assert.match(byPart.get('SENS1').message, /gnd/i);
    assert.match(byPart.get('RADIO1').message, /vcc/i);
    assert.match(byPart.get('RADIO1').message, /gnd/i);

    const summary = summarizePreflight(diags);
    assert.equal(summary.ok, false);
    assert.equal(summary.errorCount, 3);
  });
});
