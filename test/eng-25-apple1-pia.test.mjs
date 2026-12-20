// ENG-25 · Apple-1-style terminal with a 6820/6821-compatible PIA.
//
// The W65C02 runs an original monitor ROM at E000h with a PIA at D010h:
//   D010 KBD   (ORA/DDRA), D011 KBDCR (CRA)
//   D012 DSP   (ORB/DDRB), D013 DSPCR (CRB)
// Key ready is CRA bit7 (CA1 edge), acknowledged by reading KBD; the display
// handshake is CRB bit7 (CB1 rising edge) before writing DSP. The monitor
// takes a strobed key as a zero-page address and displays the memory byte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { M6502Machine } from '../src/m6502-machine.js';
import { assembleW65C02 } from '../src/m6502-assemble.js';
import { M6821 } from '../src/m6821.js';

const KBD = '$D010', KBDCR = '$D011', DSP = '$D012', DSPCR = '$D013';

const MONITOR = `
START:
  LDA #$00
  STA ${KBDCR}      ; CRA: select DDRA, CA1 falling, IRQ off
  STA ${DSPCR}      ; CRB: select DDRB, CB1 falling, IRQ off
  LDA #$FF
  STA ${DSP}        ; DDRB = all outputs
  LDA #$04
  STA ${KBDCR}      ; CRA: ORA data selected, CA1 falling
  LDA #$06
  STA ${DSPCR}      ; CRB: ORB data, CB1 rising ready
LOOP:
  LDA ${KBDCR}
  BPL LOOP          ; wait for CRA7 key-ready strobe
  LDA ${KBD}        ; read key byte, clears CRA7
  TAX               ; key selects a zero-page memory address
  LDA $0000,X       ; monitor reads the memory byte
  PHA
WAITD:
  LDA ${DSPCR}
  BPL WAITD         ; wait for CRB7 display-ready handshake
  PLA
  STA ${DSP}        ; display the memory byte
  LDA ${DSP}        ; acknowledge the display (clears CRB7)
  JMP LOOP
`;

function bootMonitor() {
  const assembled = assembleW65C02(MONITOR, { origin: 0xE000 });
  const symbols = assembled.symbols;
  let pb = 0;
  const machine = new M6502Machine({
    clockHz: 1_000_000,
    regions: [
      { kind: 'ram', start: 0x0000, end: 0x7fff },
      { kind: 'rom', start: 0xe000, end: 0xffff },
    ],
    chips: [{ kind: 'pia', name: 'pia1', at: 0xD010 }],
  }, {
    onPinChange(pin, level) {
      const m = /^pia1\.PB(\d)$/.exec(pin);
      if (m) {
        const bit = Number(m[1]);
        if (level) pb |= 1 << bit; else pb &= ~(1 << bit);
      }
    },
  });
  machine.loadRom(assembled.bytes, 0xe000);
  machine.mem[0xfffc] = assembled.entry & 0xff;
  machine.mem[0xfffd] = (assembled.entry >> 8) & 0xff;
  machine.reset();
  return { machine, pia: machine.chips.pia1, symbols, displayByte: () => pb };
}

function runTo(machine, pc, limit = 5000) {
  let n = 0;
  while (machine.cpu.pc !== pc && n++ < limit) machine.step();
  assert.equal(machine.cpu.pc, pc, `reached PC $${pc.toString(16)}`);
  return n;
}
function runUntil(machine, fn, limit = 5000) {
  let n = 0;
  while (!fn() && n++ < limit) machine.step();
  assert.ok(fn(), 'condition reached');
  return n;
}

test('the original monitor accepts a strobed key and displays a memory byte', () => {
  const { machine, pia, symbols, displayByte } = bootMonitor();
  machine.mem[0x41] = 0x5a;
  runTo(machine, symbols.get('LOOP'));
  assert.equal(pia.cra & 0x80, 0, 'no key ready yet');
  // Display is ready before the key arrives: one CB1 rising edge.
  pia.setCB1(0); pia.setCB1(1);
  assert.ok(pia.crb & 0x80, 'CRB7 display-ready flag set');
  pia.strobeKey(0x41);
  assert.ok(pia.cra & 0x80, 'CA1 strobe sets CRA7 ready');
  runUntil(machine, () => pia.orb === 0x5a);
  assert.equal(displayByte(), 0x5a, 'the PIA PB pins carry the displayed memory byte');
  machine.step();             // the monitor's LDA DSP acknowledge
  assert.equal(pia.crb & 0x80, 0, 'LDA DSP acknowledged CRB7');
  assert.equal(pia.cra & 0x80, 0, 'reading KBD acknowledged CRA7');
});

test('ready: key strobe sets CRA7, ORA read returns the byte and clears it, IRQ follows enable', () => {
  const pia = new M6821();
  pia.write(1, 0x04);       // CRA: ORA selected, CA1 falling, IRQ off
  assert.equal(pia.read(1) & 0x80, 0);
  pia.strobeKey(0x41);
  assert.ok(pia.read(1) & 0x80, 'CA1 falling edge sets ready');
  assert.equal(pia.irqAsserted, false, 'IRQ masked while CRA bit0 is clear');
  assert.equal(pia.read(0), 0x41, 'ORA returns the key byte');
  assert.equal(pia.read(1) & 0x80, 0, 'ORA read clears ready');
  pia.write(1, 0x05);       // enable CA1 IRQ
  pia.strobeKey(0x42);
  assert.equal(pia.irqAsserted, true, 'enabled CA1 flag asserts IRQB');
  assert.equal(pia.read(0), 0x42);
  assert.equal(pia.irqAsserted, false, 'reading ORA clears IRQB');
});

test('busy: the monitor waits while CRB7 is clear and writes only when CB1 goes ready', () => {
  const { machine, pia, symbols, displayByte } = bootMonitor();
  machine.mem[0x42] = 0x99;
  runTo(machine, symbols.get('LOOP'));
  pia.strobeKey(0x42);
  runTo(machine, symbols.get('WAITD'));
  assert.equal(pia.crb & 0x80, 0, 'display is busy (CRB7 clear)');
  for (let i = 0; i < 300; i++) machine.step();
  assert.equal(pia.orb & 0xff, 0, 'no display write happened while busy');
  assert.equal(displayByte(), 0, 'display pins stayed clear while busy');
  assert.equal(machine.cpu.pc, symbols.get('WAITD'), 'monitor is parked in the WAITD loop');
  pia.setCB1(0); pia.setCB1(1);
  assert.ok(pia.crb & 0x80, 'CB1 rising edge signals display ready');
  runUntil(machine, () => pia.orb === 0x99);
  assert.equal(displayByte(), 0x99, 'the waiting byte is written after ready');
});

test('lost strobe: a second key before KBD is read does not queue a second flag', () => {
  const pia = new M6821();
  pia.write(1, 0x04);       // ORA selected, CA1 falling
  pia.strobeKey(0x11);
  assert.ok(pia.read(1) & 0x80, 'first strobe sets ready');
  // Do not read KBD: strobe a second key while the first flag is still set.
  pia.strobeKey(0x22);
  assert.deepEqual(pia.getState().cra & 0xc0, 0x80, 'still exactly one ready flag');
  assert.equal(pia.read(0), 0x22, 'the PIA holds the latest key byte');
  assert.equal(pia.read(1) & 0x80, 0, 'one ORA read clears the only flag');
  // No queued second ready event: a second status read stays clear.
  assert.equal(pia.read(1) & 0x80, 0, 'the lost strobe did not queue ready');
  const second = pia.read(0);
  assert.equal(second, 0x22, 'no hidden second key was stored');
});
