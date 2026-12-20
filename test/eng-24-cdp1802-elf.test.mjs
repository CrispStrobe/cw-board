// ENG-24 · CDP1802 COSMAC ELF.
//
// Front-panel LOAD deposits advance R0 once per accepted byte; RUN executes
// the deposited program and its Q output blinks; EF1 selects one of two
// paths; DMA input stores bytes at R0 only while the DMA bus is not stalled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Cdp1802Machine } from '../src/cdp1802.js';

const BLINK = [0x7b, 0x7a, 0x30, 0xfc]; // SEQ; REQ; BR -4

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
  // 0000: BN1 +2  (skip to 0004 when EF1=0)
  // 0002: SEQ    (EF1 high path -> Q=1)
  // 0003: IDL
  // 0004: REQ    (EF1 low path -> Q=0)
  // 0005: IDL
  const program = [0x3c, 0x02, 0x7b, 0x00, 0x7a, 0x00];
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
