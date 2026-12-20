// ENG-26 · MC6809 trainer: ROM at F000-FFFF, SRAM at 0000-7FFF, MC6850 ACIA
// at A000/A001, and the 6809 reset/IRQ/FIRQ vectors. Independent tests cover
// indexed addressing, system-stack push/pull, IRQ/FIRQ entry/RTI, monitor echo
// through the ACIA, and a broken reset vector preventing startup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { M6809Trainer } from '../src/m6809-trainer.js';

function romImage({ code = [], codeAt = 0xf000, extras = [], vectors = {} } = {}) {
  const rom = new Uint8Array(0x1000);
  const put = (addr, bytes) => rom.set(bytes, addr - 0xf000);
  if (code.length) put(codeAt, code);
  for (const [addr, bytes] of extras) put(addr, bytes);
  // Default reset vector points at F000 unless the test supplies one.
  const vec = { 0xfffe: 0xf000, ...vectors };
  for (const [v, target] of Object.entries(vec)) {
    const at = Number(v) - 0xf000;
    rom[at] = (target >> 8) & 0xff;
    rom[at + 1] = target & 0xff;
  }
  return rom;
}

const MONITOR = [
  0x10, 0xce, 0x7f, 0xff,   // LDS #$7FFF
  0x86, 0x03,               // LDA #$03
  0xb7, 0xa0, 0x00,         // STA $A000 (ACIA master reset)
  0x86, 0x15,               // LDA #$15
  0xb7, 0xa0, 0x00,         // STA $A000 (8N1 control)
  // LOOP at F00E:
  0xb6, 0xa0, 0x00,         // LDA $A000 (status)
  0x84, 0x01,               // ANDA #$01 (RDRF)
  0x27, 0xf9,               // BEQ LOOP
  0xb6, 0xa0, 0x01,         // LDA $A001 (RX data)
  0xb7, 0xa0, 0x01,         // STA $A001 (echo TX)
  0x20, 0xf1,               // BRA LOOP
];

test('indexed addressing: X/Y/U/S modes write distinct effective addresses', () => {
  const code = [
    0x8e, 0x10, 0x00,         // LDX #$1000
    0x86, 0x11, 0xa7, 0x80,   // LDA #$11; STA ,X+
    0x10, 0x8e, 0x10, 0x10,   // LDY #$1010
    0x86, 0x22, 0xa7, 0x23,   // LDA #$22; STA 3,Y
    0xce, 0x10, 0x20,         // LDU #$1020
    0x86, 0x33, 0xa7, 0xc1,   // LDA #$33; STA ,U++
    0x10, 0xce, 0x10, 0x30,   // LDS #$1030
    0x86, 0x44, 0xa7, 0xe2,   // LDA #$44; STA ,-S
    0x8e, 0x10, 0x40,         // LDX #$1040
    0xc6, 0x55, 0x86, 0x02,   // LDB #$55; LDA #$02
    0xe7, 0x86,               // STB A,X -> $1042
    0x8e, 0x10, 0x60,         // LDX #$1060
    0xa6, 0x03,               // LDA 3,X -> $1063
    0xb7, 0x10, 0x90,         // STA $1090
    0x20, 0xfe,               // BRA *
  ];
  const m = new M6809Trainer({ rom: romImage({ code }) });
  m.mem[0x1063] = 0x77;
  m.runFor(300);
  assert.equal(m.fault, null);
  assert.equal(m.mem[0x1000], 0x11, ',X+ stored at X and incremented');
  assert.equal(m.mem[0x1013], 0x22, '5-bit offset from Y');
  assert.equal(m.mem[0x1020], 0x33, ',U++ stored at U and advanced by 2');
  assert.equal(m.mem[0x102f], 0x44, ',-S predecremented before storing');
  assert.equal(m.mem[0x1042], 0x55, 'accumulator A indexed offset from X');
  assert.equal(m.mem[0x1090], 0x77, '5-bit offset load from X');
  assert.equal(m.registers().s, 0x102f, 'S shows the predecrement');
});

test('stack: PSHS pushes X/B/A in order and PULS restores them and S', () => {
  const code = [
    0x10, 0xce, 0x7f, 0xff,   // LDS #$7FFF
    0x86, 0x12,               // LDA #$12
    0xc6, 0x34,               // LDB #$34
    0x8e, 0x56, 0x78,         // LDX #$5678
    0x34, 0x16,               // PSHS A,B,X (bits A=02 B=04 X=10)
    0x4f, 0x5f,               // CLRA; CLRB
    0x8e, 0x00, 0x00,         // LDX #$0000
    0x35, 0x16,               // PULS A,B,X
    0x20, 0xfe,               // BRA *
  ];
  const m = new M6809Trainer({ rom: romImage({ code }) });
  m.runFor(300);
  const r = m.registers();
  assert.deepEqual([r.a, r.b, r.x, r.s], [0x12, 0x34, 0x5678, 0x7fff],
    'PULS restored A, B, X and the stack pointer');
  // The saved frame remains visible below S: X high/low were pushed before B/A.
  assert.deepEqual([m.mem[0x7ffd], m.mem[0x7ffe]], [0x34, 0x12],
    'A and B were pushed after X, at lower addresses');
  assert.deepEqual([m.mem[0x7ffc], m.mem[0x7ffb]], [0x56, 0x78],
    'X was pushed high byte then low byte');
});

test('IRQ and FIRQ vectors run handlers, stack different frames and RTI restores state', () => {
  const reset = [
    0x10, 0xce, 0x7f, 0xff,   // LDS #$7FFF
    0x1c, 0xaf,               // ANDCC #$AF (clear I and F)
    0x20, 0xfe,               // BRA *
  ];
  const irq = [0x86, 0x11, 0xb7, 0x01, 0x00, 0x3b]; // LDA #$11; STA $0100; RTI
  const firq = [0x86, 0x22, 0xb7, 0x01, 0x01, 0x3b]; // LDA #$22; STA $0101; RTI
  const m = new M6809Trainer({
    rom: romImage({
      code: reset,
      extras: [[0xf100, irq], [0xf140, firq]],
      vectors: { 0xfff8: 0xf100, 0xfff6: 0xf140 },
    }),
  });
  m.runFor(100);
  assert.equal(m.cc & 0x50, 0, 'ANDCC cleared the I and F masks');

  m.raiseIRQ();
  m.step();
  assert.equal(m.pc, 0xf100, 'IRQ vector fetched');
  assert.equal(m.interruptLog.at(-1).vector, 0xfff8);
  assert.equal(m.interruptLog.at(-1).target, 0xf100);
  assert.equal(m.interruptLog.at(-1).frameBytes, 12, 'IRQ stacks the full register frame');
  m.runFor(200);
  assert.equal(m.mem[0x0100], 0x11, 'IRQ handler marker written');
  assert.equal(m.s, 0x7fff, 'RTI pulled the full frame and restored S');
  assert.equal(m.pc, 0xf006, 'RTI returned to the interrupted loop branch');
  assert.equal(m.cc & 0x50, 0, 'RTI restored CC');

  m.raiseFIRQ();
  m.step();
  assert.equal(m.pc, 0xf140, 'FIRQ vector fetched');
  assert.equal(m.interruptLog.at(-1).vector, 0xfff6);
  assert.equal(m.interruptLog.at(-1).target, 0xf140);
  assert.equal(m.interruptLog.at(-1).frameBytes, 3, 'FIRQ stacks only CC and PC');
  m.runFor(200);
  assert.equal(m.mem[0x0101], 0x22, 'FIRQ handler marker written');
  assert.equal(m.s, 0x7fff, 'RTI pulled the partial frame and restored S');
  assert.equal(m.pc, 0xf006, 'RTI returned after FIRQ');
});

test('the monitor calls through the real ACIA and echoes sent bytes', () => {
  const out = [];
  const m = new M6809Trainer({
    rom: romImage({ code: MONITOR }),
    onSerial: (b) => out.push(b),
  });
  m.runFor(100);              // let the monitor reset/configure the ACIA
  m.sendSerial(0x41);
  m.sendSerial(0x00);
  m.sendSerial(0xff);
  m.runFor(2000);
  assert.equal(m.fault, null);
  assert.deepEqual(out, [0x41, 0x00, 0xff], 'onSerial saw each echoed byte');
  assert.deepEqual(m.serialOut, [0x41, 0x00, 0xff], 'the ACIA TX log matches');
  assert.equal(m.s, 0x7fff, 'monitor initialised the hardware stack');
});

test('a broken reset vector prevents startup and produces no echo', () => {
  const m = new M6809Trainer({
    rom: romImage({ code: MONITOR, vectors: { 0xfffe: 0x8000 } }),
  });
  m.sendSerial(0x5a);
  m.runFor(200);
  assert.ok(m.fault, 'startup faulted');
  assert.match(m.fault, /unmapped instruction fetch at \$8000/);
  assert.equal(m.halted, true);
  assert.deepEqual(m.serialOut, [], 'no monitor byte was echoed');
});
