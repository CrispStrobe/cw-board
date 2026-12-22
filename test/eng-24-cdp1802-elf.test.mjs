// ENG-24 · CDP1802 COSMAC ELF.
//
// Front-panel LOAD deposits advance R0 once per accepted byte; RUN executes
// the deposited program and its Q output blinks; EF1 selects one of two
// paths; DMA input stores bytes at R0 only while the DMA bus is not stalled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cdp1802Machine } from '../src/cdp1802.js';

const BLINK = [0x7b, 0x7a, 0x30, 0x00]; // SEQ; REQ; BR $00

test('front-panel deposits advance R0 once per accepted byte, and reject in RUN', () => {
  const m = new Cdp1802Machine();
  assert.equal(m.mode, 'load');
  assert.equal(m.r[0], 0);
  for (let i = 0; i < BLINK.length; i++) {
    assert.equal(m.deposit(BLINK[i]), true, `deposit ${i} accepted`);
    assert.equal(m.r[0], i + 1, 'R0 advances exactly once per accepted byte');
    assert.equal(m.mem[i], BLINK[i]);
  }
  assert.deepEqual(Array.from(m.mem.slice(0, 4)), BLINK);
  // CLEAR/rejection: a deposit in RUN mode is refused without touching R0/memory.
  m.start(0);
  assert.equal(m.deposit(0xaa), false);
  assert.equal(m.r[0], 0, 'rejected deposit did not move R0');
  assert.equal(m.mem[0], BLINK[0], 'rejected deposit did not write memory');
});

test('a deposited program runs and blinks Q through SEQ/REQ', () => {
  const qHook = [];
  const m = new Cdp1802Machine({ onQChange: (level, cycles) => qHook.push([level, cycles]) });
  for (const b of BLINK) m.deposit(b);
  m.start(0);
  m.runFor(64);
  const levels = m.qEvents.map((e) => e.level);
  assert.ok(levels.length >= 6, `Q toggled ${levels.length} times`);
  assert.deepEqual(levels.slice(0, 6), [1, 0, 1, 0, 1, 0], 'Q blinks high/low in order');
  assert.deepEqual(qHook.map((e) => e[0]).slice(0, 6), [1, 0, 1, 0, 1, 0],
    'the Q output hook sees the same edges');
  assert.ok(m.qEvents[1].cycles > m.qEvents[0].cycles, 'Q edges are time-stamped');
});

test('EF switches steer a branch: EF1 low takes BN1, EF1 high takes B1', () => {
  // 0000: BN1 $04  (skip to 0004 when EF1=0)
  // 0002: SEQ    (EF1 high path -> Q=1)
  // 0003: IDL
  // 0004: REQ    (EF1 low path -> Q=0)
  // 0005: IDL
  const program = [0x3c, 0x04, 0x7b, 0x00, 0x7a, 0x00];
  const low = new Cdp1802Machine({ ef: [0, 0, 0, 0] });
  for (const b of program) low.deposit(b);
  low.start(0);
  low.runFor(32);
  assert.equal(low.waiting, true, 'EF1=0 path reached IDL');
  assert.equal(low.q, 0, 'BN1 skipped SEQ and ran REQ');

  const high = new Cdp1802Machine({ ef: [1, 0, 0, 0] });
  for (const b of program) high.deposit(b);
  high.start(0);
  high.runFor(32);
  assert.equal(high.waiting, true, 'EF1=1 path reached IDL');
  assert.equal(high.q, 1, 'EF1=1 fell through to SEQ');

  assert.equal(high.setSwitch(1, 0), 0, 'the EF switch is readable/writable');
});

test('DMA input writes at R0 while ready, and stalled DMA cannot alter memory', () => {
  const m = new Cdp1802Machine();
  m.r[0] = 0x20;
  m.mem.fill(0xee);
  const before = Uint8Array.from(m.mem);
  m.setDmaStalled(true);
  assert.equal(m.dmaInBytes([0x11, 0x22, 0x33]), 0, 'stalled DMA accepts nothing');
  assert.equal(m.r[0], 0x20, 'stalled DMA does not advance R0');
  assert.deepEqual(Array.from(m.mem), Array.from(before), 'stalled DMA did not alter memory');

  m.setDmaStalled(false);
  assert.equal(m.dmaInBytes([0x11, 0x22, 0x33]), 3);
  assert.equal(m.r[0], 0x23, 'accepted DMA bytes advance R0 once each');
  assert.deepEqual([m.mem[0x20], m.mem[0x21], m.mem[0x22]], [0x11, 0x22, 0x33]);
  assert.equal(m.mem[0x23], 0xee, 'byte after the transfer is untouched');
});


test('accepted DMA releases IDL in RUN and leaves LOAD inert', () => {
  const m = new Cdp1802Machine();
  m.mem.set([0xd3, 0x7b, 0x00], 0);
  m.r[3] = 2;
  m.start(0);
  m.step(); // SEP R3
  m.step(); // IDL at R3
  assert.equal(m.waiting, true);
  m.setDmaStalled(true);
  assert.equal(m.dmaIn(0x5a), false);
  assert.equal(m.waiting, true);
  m.setDmaStalled(false);
  assert.equal(m.dmaIn(0x5a), true);
  assert.equal(m.mem[1], 0x5a);
  assert.equal(m.r[0], 2);
  assert.equal(m.waiting, false);
  assert.equal(m.r[3], 3);
  assert.equal(m.runFor(2), 2);
  m.setLoadMode();
  assert.equal(m.dmaIn(0x7b), true);
  assert.equal(m.step(), 0);
  assert.equal(m.q, 0);
});

test('short branches target the page of the address byte', () => {
  const m = new Cdp1802Machine({ memoryBytes: 0x400 });
  for (const [address, ef, target] of [
    [0x01fe, 1, 0x0120], [0x01fe, 0, 0x0200],
    [0x01ff, 1, 0x0220], [0x01ff, 0, 0x0201],
  ]) {
    m.mem.set([0x34, 0x20], address);
    m.setEF(1, ef);
    m.start(address);
    assert.equal(m.step(), 2);
    assert.equal(m.r[0], target);
  }
});

test('long branches use high byte first and long skips only skip when taken', () => {
  const m = new Cdp1802Machine({ memoryBytes: 0x400 });
  m.mem.set([0xc0, 0x02, 0x15]);
  m.mem.set([0xc4, 0xcd, 0x7b, 0x00, 0x00], 0x0215);
  m.start(0);
  assert.equal(m.step(), 3);
  assert.equal(m.r[0], 0x0215);
  assert.equal(m.step(), 3); // NOP
  assert.equal(m.r[0], 0x0216);
  assert.equal(m.step(), 3); // LSQ with Q clear
  assert.equal(m.r[0], 0x0217);
  m.step(); // SEQ
  m.start(0x0216);
  assert.equal(m.step(), 3);
  assert.equal(m.r[0], 0x0219);
});

test('subtract D and subtract memory use opposite operand order', () => {
  const m = new Cdp1802Machine();
  m.mem[0x40] = 9;
  for (const [op, df, value, carry] of [
    [0xf5, 0, 5, 1], [0xf7, 0, 251, 0], [0xfd, 0, 5, 1], [0xff, 0, 251, 0],
    [0x75, 0, 4, 1], [0x77, 0, 250, 0], [0x7d, 0, 4, 1], [0x7f, 0, 250, 0],
    [0x75, 1, 5, 1], [0x77, 1, 251, 0],
  ]) {
    m.mem.set([op, 9]);
    m.r[1] = 0x40;
    m.x = 1;
    m.d = 4;
    m.df = df;
    m.start(0);
    m.step();
    assert.deepEqual([m.d, m.df], [value, carry], op.toString(16));
  }
});

test('I/O, MARK, SAV, RET and DIS preserve the correct register selectors', () => {
  const m = new Cdp1802Machine();
  m.mem.set([0xe3, 0x69, 0x61, 0x79, 0xe4, 0x78, 0x70]);
  m.r[2] = 0x30;
  m.r[3] = 0x40;
  m.r[4] = 0x50;
  m.inPorts[1] = 0x81;
  m.start(0);
  m.step(); // SEX R3
  m.step(); // INP 1
  assert.deepEqual([m.d, m.mem[0x40], m.r[3]], [0x81, 0x81, 0x40]);
  m.step(); // OUT 1 increments R3
  assert.equal(m.outEvents[0].value, 0x81);
  assert.equal(m.r[3], 0x41);
  m.step(); // MARK writes X:P via R2 and decrements it
  assert.deepEqual([m.t, m.mem[0x30], m.x, m.r[2]], [0x30, 0x30, 0, 0x2f]);
  m.step(); // SEX R4
  m.step(); // SAV writes T
  assert.equal(m.mem[0x50], 0x30);
  m.step(); // RET through R4 restores selectors and advances the old R4
  assert.deepEqual([m.x, m.p, m.r[4], m.ie], [3, 0, 0x51, true]);
  m.mem[7] = 0x71;
  m.mem[0x41] = 0x54;
  m.step(); // DIS through R3 restores different selectors
  assert.deepEqual([m.x, m.p, m.r[3], m.ie], [5, 4, 0x42, false]);
});
