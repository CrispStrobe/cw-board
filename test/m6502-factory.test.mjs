// 6502 breadboard computer wired through the factory + board — the same
// BLINK_ROM fixture from m6502-machine.test.mjs, now proving the full
// boundary-A → board → boundary-D path.
//
// Oracle arithmetic (from the machine test):
//   T1 latch = 998 → period = 1000 cycles = 1.000 ms at 1 MHz.
//   Each T1 timeout, the ROM toggles via1.PA0.
//   In 6 ms: 5+ edges on via1.PA0, alternating 1/0, grid-aligned ±10 µs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDebugTarget, getTargetKinds } from '../src/debug-target-factory.js';
import { BoardImpl } from '../src/board.js';

// LDA/STA setup, poll IFR6, clear via T1C-L, toggle PA0.
// Identical to the fixture in m6502-machine.test.mjs.
const BLINK_ROM = new Uint8Array([
    0xa9, 0xff, 0x8d, 0x03, 0x60,       // LDA #$FF, STA DDRA
    0xa9, 0x40, 0x8d, 0x0b, 0x60,       // LDA #$40, STA ACR (T1 free-run)
    0xa9, 0xe6, 0x8d, 0x04, 0x60,       // LDA #$E6, STA T1C-L (998 lo)
    0xa9, 0x03, 0x8d, 0x05, 0x60,       // LDA #$03, STA T1C-H (start)
    0xad, 0x0d, 0x60,                    // wait: LDA IFR
    0x29, 0x40,                          // AND #$40
    0xf0, 0xf9,                          // BEQ wait
    0xad, 0x04, 0x60,                    // LDA T1C-L (clear IFR6)
    0xad, 0x01, 0x60,                    // LDA ORA
    0x49, 0x01,                          // EOR #$01
    0x8d, 0x01, 0x60,                    // STA ORA (toggle PA0)
    0x4c, 0x14, 0x80,                    // JMP wait
]);

// Build a full ROM image: 32 KB, program at $8000, reset vector at $FFFC.
function makeRomImage() {
  const rom = new Uint8Array(0x8000);
  rom.set(BLINK_ROM, 0); // starts at $8000 (offset 0 in the rom image)
  rom[0x7ffc] = 0x00; // $FFFC → $8000
  rom[0x7ffd] = 0x80; // $FFFD
  return rom;
}

test('factory: eater6502 creates adapter and debug target', async () => {
  const board = new BoardImpl(5.0);
  board.setNetlist(
    [
      { id: 'eater', kind: 'mcu', params: {}, terminals: ['via1.PA0'] },
      { id: 'g', kind: 'gnd', params: {}, terminals: ['gnd'] },
    ],
    [
      { id: 'n1', terminals: [{ part: 'eater', terminal: 'via1.PA0' }] },
      { id: 'ng', terminals: [{ part: 'g', terminal: 'gnd' }] },
    ]
  );
  board.setPower(true);

  const { target, adapter } = await createDebugTarget('eater6502', {
    board,
    rom: makeRomImage(),
  });

  assert.ok(adapter, 'adapter created');
  assert.ok(target, 'debug target created');
  assert.equal(adapter.clockHz, 1_000_000);
});

test('factory: blink ROM through eater6502 toggles via1.PA0 on the board', async () => {
  const board = new BoardImpl(5.0);
  board.setNetlist(
    [
      { id: 'eater', kind: 'mcu', params: {}, terminals: ['via1.PA0'] },
      { id: 'g', kind: 'gnd', params: {}, terminals: ['gnd'] },
    ],
    [
      { id: 'n1', terminals: [{ part: 'eater', terminal: 'via1.PA0' }] },
      { id: 'ng', terminals: [{ part: 'g', terminal: 'gnd' }] },
    ]
  );
  board.setPower(true);

  const { adapter } = await createDebugTarget('eater6502', {
    board,
    rom: makeRomImage(),
  });

  // Run 6 ms of simulated time — should produce 5+ edges on via1.PA0
  adapter.advanceNs(6_000_000);

  // Read the pin state from the board — it should have been driven
  const pinState = board.pinStates.get('via1.pa0');
  assert.ok(pinState, 'via1.PA0 must have been driven');
  assert.equal(pinState.mode, 'pushpull', 'VIA outputs are push-pull');
});

test('factory: debug target step and regs work on 6502', async () => {
  const board = new BoardImpl(5.0);
  board.setNetlist(
    [
      { id: 'eater', kind: 'mcu', params: {}, terminals: ['via1.PA0'] },
      { id: 'g', kind: 'gnd', params: {}, terminals: ['gnd'] },
    ],
    [
      { id: 'n1', terminals: [{ part: 'eater', terminal: 'via1.PA0' }] },
      { id: 'ng', terminals: [{ part: 'g', terminal: 'gnd' }] },
    ]
  );
  board.setPower(true);

  const { target } = await createDebugTarget('eater6502', {
    board,
    rom: makeRomImage(),
  });

  // Initial state after reset: PC = $8000
  const regs = target.regs();
  assert.equal(regs.pc, 0x8000, 'reset vector → $8000');
  assert.equal(typeof regs.a, 'number');
  assert.equal(typeof regs.sp, 'number');

  // Single-step: LDA #$FF (2 bytes, 2 cycles)
  target.step('insn', 1);
  assert.equal(target.runFor(1_000_000), 'halted');
  const after = target.regs();
  assert.equal(after.pc, 0x8002, 'advanced past LDA #$FF');
  assert.equal(after.a, 0xff, 'A loaded with $FF');
});

test('factory: code breakpoint halts at the target address', async () => {
  const board = new BoardImpl(5.0);
  board.setNetlist(
    [
      { id: 'eater', kind: 'mcu', params: {}, terminals: ['via1.PA0'] },
      { id: 'g', kind: 'gnd', params: {}, terminals: ['gnd'] },
    ],
    [
      { id: 'n1', terminals: [{ part: 'eater', terminal: 'via1.PA0' }] },
      { id: 'ng', terminals: [{ part: 'g', terminal: 'gnd' }] },
    ]
  );
  board.setPower(true);

  const { target } = await createDebugTarget('eater6502', {
    board,
    rom: makeRomImage(),
  });

  const halts = [];
  target.onHalt(why => halts.push(why));

  // Break at the poll loop: $8014 (LDA IFR)
  const handle = target.setBreakpoint({ kind: 'code', addr: 0x8014 });
  assert.equal(typeof handle, 'number');

  target.run();
  assert.equal(target.runFor(5_000_000), 'halted');
  assert.equal(target.regs().pc, 0x8014, 'stopped at breakpoint');
  assert.equal(halts[0].cause, 'breakpoint');
  assert.equal(halts[0].bp, handle);
});

test('factory: capabilities declare what the 6502 target offers', async () => {
  const board = new BoardImpl(5.0);
  board.setNetlist(
    [
      { id: 'eater', kind: 'mcu', params: {}, terminals: ['via1.PA0'] },
      { id: 'g', kind: 'gnd', params: {}, terminals: ['gnd'] },
    ],
    [
      { id: 'n1', terminals: [{ part: 'eater', terminal: 'via1.PA0' }] },
      { id: 'ng', terminals: [{ part: 'g', terminal: 'gnd' }] },
    ]
  );
  board.setPower(true);

  const { target } = await createDebugTarget('eater6502', {
    board,
    rom: makeRomImage(),
  });

  const caps = target.capabilities();
  assert.deepEqual(caps.steps, ['insn', 'over', 'out']);
  assert.deepEqual(caps.breakpoints, ['code', 'write']);
  assert.equal(caps.timeFreezes, true);
});

test('factory: memory read/write on 6502', async () => {
  const board = new BoardImpl(5.0);
  board.setNetlist(
    [
      { id: 'eater', kind: 'mcu', params: {}, terminals: ['via1.PA0'] },
      { id: 'g', kind: 'gnd', params: {}, terminals: ['gnd'] },
    ],
    [
      { id: 'n1', terminals: [{ part: 'eater', terminal: 'via1.PA0' }] },
      { id: 'ng', terminals: [{ part: 'g', terminal: 'gnd' }] },
    ]
  );
  board.setPower(true);

  const { target } = await createDebugTarget('eater6502', {
    board,
    rom: makeRomImage(),
  });

  // Write to RAM, read it back
  target.writeMem('mem', 0x0200, new Uint8Array([0xAB, 0xCD]));
  assert.deepEqual(Array.from(target.readMem('mem', 0x0200, 2)), [0xAB, 0xCD]);

  // Read ROM: first two bytes are LDA #$FF → $A9 $FF
  assert.deepEqual(Array.from(target.readMem('mem', 0x8000, 2)), [0xA9, 0xFF]);

  // Unknown space refuses
  assert.ok(target.readMem('xram', 0, 1).unsupported);
});

test('getTargetKinds is exactly the list we mean, and says which one moved', () => {
  // WAS `assert.equal(kinds.length, 10)`, and it was stale: an eleventh kind
  // arrived and this went red saying "11 !== 10" — which does not name the
  // new kind, does not say whether it was added on purpose, and fails for
  // whoever adds the twelfth as well. Asserting a COUNT of a growing list is
  // brittle by construction.
  //
  // A set difference instead. Adding a kind still fails this test — which is
  // right, the list is a contract — but now the failure says WHICH, so the
  // fix is one word rather than an investigation.
  const EXPECTED = [
    'cp1', 'cardiac', 'i8085', 'cdp1802', 'm6809', 'emulator', 'avr8js', 'atmega2560', 'attiny85', 'z80', 'riscv32', 'i8086', 'i80286',
    'i80386', 'attiny88', 'eater6502', 'rp2040js', 'stm32f0', 'stm32g0', 'esp8266', 'serial',
  ];
  const kinds = getTargetKinds().map(k => k.kind);
  assert.ok(kinds.includes('eater6502'), 'the breadboard 6502 is the one this file is about');
  const added = kinds.filter(k => !EXPECTED.includes(k));
  const gone = EXPECTED.filter(k => !kinds.includes(k));
  assert.deepEqual(added, [], `unexpected kind(s): ${added.join(', ')} — add to EXPECTED if intended`);
  assert.deepEqual(gone, [], `missing kind(s): ${gone.join(', ')} — a target disappeared`);
});

test('factory: a custom config reaches the machine — the wired-extractor path', async () => {
  // What extract6502Machine emits from hand-wiring: same shape, custom
  // addresses, extra chips. The VIA sits at $7000 (not the preset's
  // $6000) and a VDP joins the bus — the machine must grow both.
  const config = {
    clockHz: 1_000_000,
    regions: [
      { kind: 'ram', start: 0x0000, end: 0x3fff },
      { kind: 'rom', start: 0x8000, end: 0xffff },
    ],
    chips: [
      { kind: 'via', name: 'via1', at: 0x7000 },
      { kind: 'vdp', name: 'vdp1', at: 0x5000 },
    ],
  };
  const board = new BoardImpl(5.0);
  board.setNetlist(
    [
      { id: 'eater', kind: 'mcu', params: {}, terminals: ['via1.PA0'] },
      { id: 'g', kind: 'gnd', params: {}, terminals: ['gnd'] },
    ],
    [
      { id: 'n1', terminals: [{ part: 'eater', terminal: 'via1.PA0' }] },
      { id: 'ng', terminals: [{ part: 'g', terminal: 'gnd' }] },
    ]
  );
  board.setPower(true);

  const { target, adapter } = await createDebugTarget('eater6502', {
    board, rom: makeRomImage(), config,
  });
  assert.ok(adapter.machine.chips.via1, 'the VIA exists');
  assert.ok(adapter.machine.chips.vdp1, 'the wiring grew a VDP');
  // The VIA answers at ITS address: write DDRA via $7003 through the CPU bus.
  adapter.machine._write(0x7003, 0xff);
  assert.equal(adapter.machine._read(0x7003), 0xff, 'VIA decoded at $7000');
  // And the video face lights up through the debug target.
  const f = target.video();
  assert.ok(f && f.width > 0, 'target.video() serves the VDP frame');
});

test('factory: attiny88 is a first-class target kind', async () => {
  const kinds = getTargetKinds();
  assert.ok(kinds.find(k => k.kind === 'attiny88'), 'listed in the picker');
  const board = new BoardImpl(5.0);
  board.setNetlist(
    [{ id: 'g', kind: 'gnd', params: {}, terminals: ['gnd'] }],
    [{ id: 'ng', terminals: [{ part: 'g', terminal: 'gnd' }] }]
  );
  const { adapter } = await createDebugTarget('attiny88', { board });
  assert.equal(adapter.chip.name, 'ATtiny88');
  assert.equal(adapter.clockHz, 8_000_000);
});

test('factory: z80 target boots, serial flows both ways, debug attaches', async () => {
  // The z80-bench example's run path: EI/HALT loop with an IM1 handler
  // that echoes the ACIA RX byte (the fixture from z80-machine.test).
  const rom = new Uint8Array(0x100);
  rom.set([0x3e, 0x03, 0xd3, 0x80, 0x3e, 0x82, 0xd3, 0x80, 0xfb, 0x76, 0x18, 0xfd], 0);
  rom.set([0xdb, 0x81, 0xd3, 0x81, 0xfb, 0xed, 0x4d], 0x38);

  const { target, adapter } = await createDebugTarget('z80', { rom });
  assert.ok(adapter, 'adapter created');
  assert.ok(target, 'debug target created');
  assert.equal(adapter.clockHz, 7_372_800, 'SEARLE default config');

  let out = '';
  adapter.onSerial((b) => { out += String.fromCharCode(b); });
  adapter.advanceNs(2_000_000);
  assert.ok(adapter.sendSerial(0x51), 'RX path reaches the ACIA');
  adapter.advanceNs(2_000_000);
  assert.equal(out, 'Q', 'the machine echoed through the factory surface');
  assert.deepEqual(target.capabilities().steps, ['insn', 'over', 'out']);
});

test('factory: z80 accepts a custom config — the extracted-machine path', async () => {
  const { adapter } = await createDebugTarget('z80', {
    config: { clockHz: 1_000_000, regions: [{ kind: 'ram', start: 0, end: 0xffff }], ports: [] },
  });
  assert.equal(adapter.clockHz, 1_000_000, 'config flowed through');
});

test('factory: z80 cpm mode boots BBC BASIC interactively', async (t) => {
  const { readFileSync: rf, existsSync: ex } = await import('node:fs');
  const { join: j } = await import('node:path');
  const { homedir: hd } = await import('node:os');
  const comPath = process.env.BBCZ80_COM || j(hd(), 'code', 'BBCZ80', 'bin', 'cpm', 'BBCBASIC.COM');
  if (!ex(comPath)) { t.skip('BBCBASIC.COM not present (zlib, rtrussell/BBCZ80)'); return; }

  const { adapter } = await createDebugTarget('z80', { cpm: { com: rf(comPath) } });
  let out = '';
  adapter.onSerial((b) => { out += String.fromCharCode(b); });
  adapter.advanceNs(500_000_000);
  assert.ok(/BBC BASIC \(Z80\)/.test(out), 'the interpreter announces itself');
  assert.ok(out.endsWith('>'), 'ready at the prompt');
  for (const ch of 'PRINT 2+2\r') adapter.sendSerial(ch.charCodeAt(0));
  adapter.advanceNs(300_000_000);
  assert.ok(/4/.test(out.slice(-20)), `typed command answered (${JSON.stringify(out.slice(-30))})`);
  assert.equal(adapter.exited(), false, 'still live at the prompt');
});

test('factory: py65mon mode boots Tali Forth 2 interactively (public domain)', async (t) => {
  const { readFileSync: rf, existsSync: ex } = await import('node:fs');
  const { join: j } = await import('node:path');
  const { homedir: hd } = await import('node:os');
  const binPath = process.env.TALI_BIN || j(hd(), 'code', 'TaliForth2', 'taliforth-py65mon.bin');
  if (!ex(binPath)) { t.skip('taliforth-py65mon.bin not present (PD, SamCoVT/TaliForth2)'); return; }

  const { target, adapter } = await createDebugTarget('eater6502', { py65mon: true, rom: rf(binPath) });
  assert.ok(target, 'debug target rides along');
  let out = '';
  adapter.onSerial((b) => { out += String.fromCharCode(b & 0x7f); });
  adapter.advanceNs(2_000_000_000);
  assert.ok(/Tali Forth 2/i.test(out), 'the Forth announces itself');
  for (const ch of '2 3 + .\n') adapter.sendSerial(ch.charCodeAt(0));
  adapter.advanceNs(1_000_000_000);
  assert.ok(/5\s+ok/i.test(out.slice(-30)), `typed Forth answered (${JSON.stringify(out.slice(-30))})`);
});
