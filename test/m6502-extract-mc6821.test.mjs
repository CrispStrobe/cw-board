// The MC6821 PIA is a shared peripheral, not an Apple-1 fixture special case:
// its DIP-40 surface is placeable in a circuit and the 6502 extractor maps its
// CS0/CS1//CS2 decode and RS1:RS0 register selects to the same `pia` chip
// vocabulary the machine config accepts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extract6502Machine } from '../src/m6502-extract.js';
import { M6502Machine } from '../src/m6502-machine.js';
import { M6821 } from '../src/m6821.js';
import { registerRetroDips } from '../src/devices/retro-dips.js';
import { getDevice } from '../src/devices.js';

registerRetroDips();

function circuitWithPia() {
  const parts = [
    { id: 'cpu1', kind: 'w65c02' },
    { id: 'ram1', kind: '62256' },
    { id: 'rom1', kind: '28c256' },
    { id: 'pia1', kind: 'mc6821' },
    { id: 'glue1', kind: '74hc00' },
    { id: 'glue2', kind: '74hc00' },
  ];
  const wires = [];
  const w = (from, ft, to, tt) => wires.push({ from, fromTerminal: ft, to, toTerminal: tt });
  for (let i = 0; i <= 14; i++) {
    w('cpu1', `a${i}`, 'ram1', `a${i}`);
    w('cpu1', `a${i}`, 'rom1', `a${i}`);
  }
  w('cpu1', 'a0', 'pia1', 'rs0');
  w('cpu1', 'a1', 'pia1', 'rs1');
  // glue1: ~A15, ~A14, RAM.CSB = NAND(~A15,~A14) at 0000-3FFF,
  // PIA./CS2 = NAND(~A15,A14) low for A15=0/A14=1, ROM.CEB = ~A15.
  w('cpu1', 'a15', 'glue1', '1a'); w('cpu1', 'a15', 'glue1', '1b');
  w('cpu1', 'a14', 'glue1', '2a'); w('cpu1', 'a14', 'glue1', '2b');
  w('glue1', '1y', 'glue1', '3a'); w('glue1', '2y', 'glue1', '3b');
  w('glue1', '3y', 'ram1', 'csb');
  w('glue1', '1y', 'glue1', '4a'); w('cpu1', 'a14', 'glue1', '4b');
  w('glue1', '4y', 'pia1', 'cs2b');
  w('glue1', '1y', 'rom1', 'ceb');
  // glue2: CS1 = ~A13, CS0 = ~A12 -> PIA window 4000-4FFF.
  w('cpu1', 'a13', 'glue2', '1a'); w('cpu1', 'a13', 'glue2', '1b');
  w('glue2', '1y', 'pia1', 'cs1');
  w('cpu1', 'a12', 'glue2', '2a'); w('cpu1', 'a12', 'glue2', '2b');
  w('glue2', '2y', 'pia1', 'cs0');
  return { parts, wires };
}

test('mc6821 exposes a DIP-40 pin surface with selects, ports and control lines', () => {
  const terminals = getDevice('mc6821').terminals;
  assert.equal(terminals.length, 40);
  for (const pin of ['vss', 'vcc', 'pa0', 'pa7', 'pb0', 'pb7', 'ca1', 'ca2',
    'cb1', 'cb2', 'cs0', 'cs1', 'cs2b', 'rs0', 'rs1', 'rw', 'resb', 'irqa', 'irqb']) {
    assert.ok(terminals.includes(pin), `mc6821 has ${pin}`);
  }
  assert.equal(terminals.indexOf('vcc'), 19, 'VCC is pin 20, not pin 40');
  assert.equal(terminals.indexOf('ca1'), 39, 'CA1 is pin 40');
});

test('the 6821 PIA extracts as a reusable pia chip window', () => {
  const r = extract6502Machine(circuitWithPia());
  assert.ok(r.ok, r.reasons.join('; '));
  assert.deepEqual(r.chips.find((c) => c.name === 'pia1'),
    { kind: 'pia', name: 'pia1', at: 0x4000, span: 0x1000 });
  assert.ok(r.lines.includes('CHIP pia1 = MC6821 AT $4000'),
    `expected the MC6821 CHIP line, got: ${JSON.stringify(r.lines)}`);
  assert.ok(r.notes.some((n) => /pia1 mirrors through \$4000-\$4FFF/.test(n)));
});

test('an extracted 6821 PIA runs on M6502Machine beside ROM and RAM', () => {
  const r = extract6502Machine(circuitWithPia());
  assert.ok(r.ok, r.reasons.join('; '));
  const m = new M6502Machine({ clockHz: 1_000_000, regions: r.regions, chips: r.chips }, {});
  assert.ok(m.chips.pia1 instanceof M6821, 'machine attached the shared M6821 core');
  m._write(0x4000, 0xff);       // DDRA
  m._write(0x4001, 0x04);       // CRA: ORA selected
  m._write(0x4000, 0x5a);       // ORA
  assert.equal(m._read(0x4000), 0x5a, 'PIA port A reads back its output');
  assert.equal(m._read(0x4ffc), 0x5a, 'coarse decode mirrors the register window');
});

test('a floating 6821 select refuses instead of guessing', () => {
  const c = circuitWithPia();
  c.wires = c.wires.filter((w) => !(w.to === 'pia1' && w.toTerminal === 'cs1'));
  const r = extract6502Machine(c);
  assert.equal(r.ok, false);
  assert.match(r.reasons.join(';'), /pia1\.cs1 is undriven/);
});
