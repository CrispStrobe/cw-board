// ENG-20 · Sampling card (ADC0809 + DAC0832).
//
// Connects the machine-level ADC0809 and DAC0832 register models to a drawn
// 74HC138-selected I/O card and to voltages solved by BoardImpl (a resistive
// divider on the ADC inputs, the reference rail and a controlled source for
// the DAC loopback). The controls cut the reference or the DAC XFER line and
// show the distinct behaviour each wiring mistake produces.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extract8086Machine } from '../src/i8086-extract.js';
import { I8086Machine } from '../src/i8086-machine.js';
import { createI8086Adapter } from '../src/i8086-adapter.js';
import { BoardImpl } from '../src/board.js';
import { registerAllDevices } from '../src/register-all.js';

registerAllDevices();

// The drawn card:
//   RAM $00000-$1FFFF, ROM $E0000-$FFFFF (the reset vector).
//   I/O select = 74HC138 with G1=~MIO, G2B=A7 (so 300h-37Fh only),
//                G2A=NAND(A8,A9) (so A9:A8=11), A=A4,B=A5,C=A6:
//     Y0 (0300h-030Fh) -> inverter -> ADC0809 ALE/START/OE
//     Y1 (0310h-031Fh) -> DAC0832 /CS
function samplingCircuit({ cutXfer = false } = {}) {
  const parts = [
    { id: 'cpu1', kind: 'i8086' },
    { id: 'ram1', kind: '62256' },
    { id: 'rom1', kind: '28c256' },
    { id: 'adc1', kind: 'adc0809' },
    { id: 'dac1', kind: 'dac0832' },
    { id: 'dec1', kind: '74hc138' },
    { id: 'dec2', kind: '74hc138' },
    { id: 'nand1', kind: '74hc00' },
    { id: 'or1', kind: '74hc32' },
    { id: 'or2', kind: '74hc32' },
    { id: 'inv1', kind: '74hc04' },
    { id: 'gnd1', kind: 'gnd' },
    { id: 'vcc1', kind: 'vcc' },
  ];
  const wires = [];
  const w = (from, fromTerminal, to, toTerminal) => {
    wires.push({ from, fromTerminal, to, toTerminal });
  };
  for (let i = 0; i < 15; i++) {
    w('cpu1', `a${i}`, 'ram1', `a${i}`);
    w('cpu1', `a${i}`, 'rom1', `a${i}`);
  }
  for (let i = 0; i < 8; i++) {
    w('cpu1', `d${i}`, 'ram1', `d${i}`);
    w('cpu1', `d${i}`, 'rom1', `d${i}`);
    w('cpu1', `d${i}`, 'adc1', `d${i}`);
    w('cpu1', `d${i}`, 'dac1', `d${i}`);
  }
  // Memory decoder.
  w('gnd1', 'gnd', 'dec1', 'g2ab');
  w('gnd1', 'gnd', 'dec1', 'g2bb');
  w('cpu1', 'mio', 'dec1', 'g1');
  w('cpu1', 'a17', 'dec1', 'a');
  w('cpu1', 'a18', 'dec1', 'b');
  w('cpu1', 'a19', 'dec1', 'c');
  w('dec1', 'y0b', 'ram1', 'csb');
  w('dec1', 'y7b', 'rom1', 'ceb');
  // I/O sampling decoder.
  w('cpu1', 'mio', 'inv1', '1a');
  w('inv1', '1y', 'dec2', 'g1');
  w('cpu1', 'a8', 'nand1', '1a');
  w('cpu1', 'a9', 'nand1', '1b');
  w('nand1', '1y', 'dec2', 'g2ab');
  // A7 and A10-A15 must all be zero for the prototype-card window to decode;
  // the OR tree drives G2B active-low only then.
  w('cpu1', 'a7', 'or1', '1a'); w('cpu1', 'a10', 'or1', '1b');
  w('cpu1', 'a11', 'or1', '2a'); w('cpu1', 'a12', 'or1', '2b');
  w('cpu1', 'a13', 'or1', '3a'); w('cpu1', 'a14', 'or1', '3b');
  w('or1', '1y', 'or1', '4a'); w('or1', '2y', 'or1', '4b');
  w('cpu1', 'a15', 'or2', '1a'); w('or1', '4y', 'or2', '1b');
  w('or1', '3y', 'or2', '2a'); w('or2', '1y', 'or2', '2b');
  w('or2', '2y', 'dec2', 'g2bb');
  w('cpu1', 'a4', 'dec2', 'a');
  w('cpu1', 'a5', 'dec2', 'b');
  w('cpu1', 'a6', 'dec2', 'c');
  // ADC select -> inverter -> active-high ALE/START/OE; A0-A2 address mux.
  w('dec2', 'y0b', 'inv1', '2a');
  w('inv1', '2y', 'adc1', 'ale');
  w('inv1', '2y', 'adc1', 'start');
  w('inv1', '2y', 'adc1', 'oe');
  w('cpu1', 'a0', 'adc1', 'a0');
  w('cpu1', 'a1', 'adc1', 'a1');
  w('cpu1', 'a2', 'adc1', 'a2');
  w('cpu1', 'clk', 'adc1', 'clk');
  w('gnd1', 'gnd', 'adc1', 'gnd');
  // DAC card strobes; XFER is the control line cut by one test.
  w('dec2', 'y1b', 'dac1', 'csb');
  w('vcc1', 'vcc', 'dac1', 'ile');
  w('gnd1', 'gnd', 'dac1', 'wr1b');
  w('gnd1', 'gnd', 'dac1', 'wr2b');
  w('gnd1', 'gnd', 'dac1', 'gnd');
  if (!cutXfer) w('gnd1', 'gnd', 'dac1', 'xferb');
  return { parts, wires };
}

// The analogue part of the drawn card, solved by BoardImpl. The same part ids
// (adc1, dac1) let the adapter address the chips' real terminals.
function samplingBoard({ reference = true } = {}) {
  const board = new BoardImpl(5.0);
  const adcTerms = ['in0', 'in1', 'in2', 'in3', 'in4', 'in5', 'in6', 'in7',
    'vrefp', 'vrefm', 'vcc', 'gnd'];
  const parts = [
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'VREF', kind: 'vsource', params: { volts: 5 }, terminals: ['pos', 'neg'] },
    { id: 'DACV', kind: 'vsource', params: { volts: 0 }, terminals: ['pos', 'neg'] },
    { id: 'R0A', kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] },
    { id: 'R0B', kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] },
    { id: 'R1A', kind: 'resistor', params: { ohms: 15000 }, terminals: ['a', 'b'] },
    { id: 'R1B', kind: 'resistor', params: { ohms: 5000 }, terminals: ['a', 'b'] },
    { id: 'adc1', kind: 'adc0809', params: {}, terminals: adcTerms },
    { id: 'dac1', kind: 'dac0832', params: {}, terminals: ['vref', 'vcc', 'gnd', 'iout1', 'iout2'] },
  ];
  const t = (part, terminal) => ({ part, terminal });
  const nets = [
    { id: 'ngnd', terminals: [
      t('GND', 'gnd'), t('VREF', 'neg'), t('DACV', 'neg'),
      t('R0B', 'b'), t('R1B', 'b'), t('adc1', 'gnd'), t('adc1', 'vrefm'),
      t('adc1', 'in3'), t('adc1', 'in4'), t('adc1', 'in5'), t('adc1', 'in6'), t('adc1', 'in7'),
      t('dac1', 'gnd'), t('dac1', 'iout1'), t('dac1', 'iout2'),
    ] },
    { id: 'nvref', terminals: [
      t('VREF', 'pos'), t('R0A', 'a'), t('R1A', 'a'),
      t('adc1', 'vcc'), t('dac1', 'vcc'), t('dac1', 'vref'),
      ...(reference ? [t('adc1', 'vrefp')] : []),
    ] },
    { id: 'nch0', terminals: [t('R0A', 'b'), t('R0B', 'a'), t('adc1', 'in0')] },
    { id: 'nch1', terminals: [t('R1A', 'b'), t('R1B', 'a'), t('adc1', 'in1')] },
    { id: 'nch2', terminals: [t('DACV', 'pos'), t('adc1', 'in2')] },
  ];
  board.setNetlist(parts, nets);
  return board;
}

function boot({ cutXfer = false, reference = true } = {}) {
  const circuit = samplingCircuit({ cutXfer });
  const extraction = extract8086Machine(circuit);
  assert.ok(extraction.ok, extraction.reasons.join('; '));
  const board = samplingBoard({ reference });
  const adapter = createI8086Adapter({
    config: { clockHz: 5_000_000, regions: extraction.regions, chips: extraction.chips },
  });
  adapter.attachBoard(board);
  return { circuit, extraction, board, adapter, machine: adapter.machine };
}

describe('ENG-20 — sampling card', () => {
  it('extracts the drawn ADC and DAC selects and the XFER connection', () => {
    const { extraction } = boot();
    const adc = extraction.chips.find((c) => c.kind === 'adc0809');
    const dac = extraction.chips.find((c) => c.kind === 'dac0832');
    assert.equal(adc.name, 'adc1');
    assert.equal(adc.at, 0x300);
    assert.equal(adc.span, 16);
    assert.equal(dac.name, 'dac1');
    assert.equal(dac.at, 0x310);
    assert.equal(dac.span, 16);
    assert.equal(dac.transfer, undefined, 'wired XFER leaves the DAC transfer path enabled');
    assert.ok(extraction.lines.some((l) => /CHIP adc1 = ADC0809 AT PORT 0300h/.test(l)));
    assert.ok(extraction.lines.some((l) => /CHIP dac1 = DAC0832 AT PORT 0310h/.test(l)));
  });

  it('solves the drawn divider voltages and converts two channels to distinct codes at the EOC deadline', () => {
    const { board, machine } = boot();
    assert.ok(Math.abs(board.readAnalog('adc1.in0') - 2.5) < 1e-6);
    assert.ok(Math.abs(board.readAnalog('adc1.in1') - 1.25) < 1e-6);
    assert.ok(Math.abs(board.readAnalog('adc1.vrefp') - 5.0) < 1e-6);
    assert.equal(machine.chips.adc1.vref, 5.0, 'reference is the solved REF+ - REF- difference');

    const adc = machine.chips.adc1;
    machine._out(0x300, 0);                    // channel 0, START
    assert.equal(machine._in(0x308), 0x00, 'EOC low while converting');
    machine._advanceChips(adc.convCycles - 1);
    assert.equal(machine._in(0x308), 0x00, 'EOC still low one cycle before the modelled deadline');
    machine._advanceChips(1);
    assert.equal(machine._in(0x308), 0x01, 'EOC rises exactly at the modelled deadline');
    const code0 = machine._in(0x300);
    assert.equal(code0, 128, '2.5 V of 5 V is code 128');

    machine._out(0x301, 0);                    // channel 1
    assert.equal(machine._in(0x300), 128, 'conversion in flight leaves the previous result latched');
    assert.equal(machine._in(0x308), 0x00);
    machine._advanceChips(adc.convCycles);
    assert.equal(machine._in(0x308), 0x01);
    const code1 = machine._in(0x300);
    assert.equal(code1, 64, '1.25 V of 5 V is code 64');
    assert.notEqual(code0, code1, 'the two channels produce distinct codes');
  });

  it('stages DAC data until transfer and closes the analogue loopback within one LSB', () => {
    const { board, adapter, machine, extraction } = boot();
    assert.equal(extraction.chips.find((c) => c.kind === 'dac0832').transfer, undefined);
    const dac = machine.chips.dac1;
    const adc = machine.chips.adc1;

    machine._out(0x310, 0x40);                 // single-buffered write
    assert.equal(dac.counts, 0x40);
    machine._out(0x311, 0x9b);                 // stage only
    assert.equal(dac.input, 0x9b);
    assert.equal(dac.counts, 0x40, 'staged data must not move the ladder');
    assert.equal(machine._in(0x310), 0xff, 'the DAC is write-only (open bus on read)');
    machine._out(0x312, 0);                    // XFER strobe
    assert.equal(dac.counts, 0x9b, 'transfer moves the staged byte to the DAC latch');

    const vOut = machine.analogOutputs()[0].volts;
    assert.ok(Math.abs(vOut - (0x9b * 5 / 256)) < 1e-12);
    board.setPartParam('DACV', 'volts', vOut); // put the solved DAC voltage on the loopback node
    adapter.syncInputs();
    assert.ok(Math.abs(board.readAnalog('adc1.in2') - vOut) < 1e-9);

    machine._out(0x302, 0);                    // convert ADC channel 2
    machine._advanceChips(adc.convCycles);
    assert.equal(machine._in(0x308), 0x01);
    const code = machine._in(0x300);
    assert.ok(Math.abs(code - 0x9b) <= 1,
      `loopback code ${code} must match DAC code 155 within one LSB`);
  });

  it('disconnecting the ADC reference collapses the distinct codes', () => {
    const { board, machine } = boot({ reference: false });
    assert.equal(board.readAnalog('adc1.vrefp'), 0);
    assert.equal(machine.chips.adc1.vref, 0, 'cut REF+ makes the solved reference difference zero');
    const adc = machine.chips.adc1;
    const sample = (port) => {
      machine._out(port, 0);
      machine._advanceChips(adc.convCycles);
      return machine._in(0x300);
    };
    const a = sample(0x300);
    const b = sample(0x301);
    assert.equal(a, 0xff, 'without a reference a positive input saturates');
    assert.equal(b, 0xff);
    assert.equal(a, b, 'the two channels are no longer distinguishable');
  });

  it('cutting the DAC XFER line leaves staged data waiting forever', () => {
    const { extraction, machine } = boot({ cutXfer: true });
    const dacCfg = extraction.chips.find((c) => c.kind === 'dac0832');
    assert.equal(dacCfg.transfer, false);
    assert.ok(extraction.notes.some((n) => /dac1 XFER line is not connected/.test(n)));
    const dac = machine.chips.dac1;
    assert.equal(dac.transferEnabled, false);
    machine._out(0x311, 0x9b);                 // stage
    assert.equal(dac.input, 0x9b);
    machine._out(0x312, 0);                    // XFER strobe with the line cut
    assert.equal(dac.counts, 0, 'staged data never reaches the ladder');
    machine._out(0x310, 0x55);                 // single-buffered path also needs the latch
    assert.equal(dac.input, 0x55);
    assert.equal(dac.counts, 0);
  });
});
