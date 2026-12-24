// ENG-27 · 8085 with a multiplexed address/data bus.
//
// Every bus cycle puts the low address byte on AD0-AD7 with ALE; the external
// 74HC373 latch supplies A0-A7 to memory and I/O, while A8-A15 ride their own
// pins. The fixture runs a small 8085 program that writes two distinct memory
// locations and a port, shows a cut ALE leaves the latch stale and disrupts
// addressing, and delivers a selected RST 7.5 interrupt to vector 003Ch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { I8085Machine, Latch373 } from '../src/i8085.js';

const PROGRAM = [
  // 0000: JMP 0100h
  [0x0000, [0xc3, 0x00, 0x01]],
  // 0024: TRAP handler (if used) -> mark and halt
  [0x0024, [0x3e, 0x77, 0x32, 0x03, 0x20, 0x76]],
  // 003C: RST 7.5 handler -> mark 2002h = 5Ah and halt
  [0x003c, [0x3e, 0x5a, 0x32, 0x02, 0x20, 0x76]],
  // 0100: MVI A,11h / STA 2000h / MVI A,22h / STA 2001h / MVI A,33h /
  //       OUT 42h / EI / JMP 010Fh
  [0x0100, [
    0x3e, 0x11,
    0x32, 0x00, 0x20,
    0x3e, 0x22,
    0x32, 0x01, 0x20,
    0x3e, 0x33,
    0xd3, 0x42,
    0xfb,
    0xc3, 0x0f, 0x01,
  ]],
];

function makeMachine(opts = {}) {
  const m = new I8085Machine(opts);
  for (const [at, bytes] of PROGRAM) m.mem.set(bytes, at);
  m.reset();
  return m;
}

function runUntilPc(m, target, limit = 200) {
  let n = 0;
  while (m.pc !== target && n++ < limit && !m.halted) m.step();
  assert.equal(m.pc, target, `reached PC ${target.toString(16)}h`);
  return n;
}

test('the 74HC373 latch is transparent while LE is high and holds its last byte low', () => {
  const latch = new Latch373();
  latch.setD(0x40);
  latch.setLE(true);
  assert.equal(latch.q, 0x40, 'transparent while LE high');
  latch.setD(0x55);
  assert.equal(latch.q, 0x55);
  latch.setLE(false);
  latch.setD(0x96);
  assert.equal(latch.q, 0x55, 'falling LE latches and the output then holds');
});

test('the program writes distinct memory locations and qualifies the I/O strobe', () => {
  const m = makeMachine();
  runUntilPc(m, 0x010f);
  assert.equal(m.mem[0x2000], 0x11, 'first location');
  assert.equal(m.mem[0x2001], 0x22, 'second distinct location');
  assert.equal(m.mem[0x2002], 0x00, 'interrupt handler has not run yet');
  assert.deepEqual(m.ioWrites.map((w) => [w.port, w.value]), [[0x42, 0x33]],
    'OUT 42h writes the port on an I/O strobe');
  assert.deepEqual(m.memWrites.map((w) => [w.address, w.value]),
    [[0x2000, 0x11], [0x2001, 0x22]]);

  const writes = m.busTrace.filter((c) => c.kind === 'mem' && c.rw === 'w');
  assert.deepEqual(writes.map((c) => c.address), [0x2000, 0x2001]);
  assert.ok(writes.every((c) => c.ale === false && c.latchedLow === c.ad),
    'each write latched its low byte on the ALE pulse');
  assert.ok(m.busTrace.some((c) => c.kind === 'io' && c.rw === 'w' && c.intended === 0x42),
    'the port write is tagged as an I/O cycle');
});

test('a selected RST 7.5 reaches its vector and runs the handler', () => {
  const m = makeMachine();
  runUntilPc(m, 0x010f);
  assert.equal(m.interruptsEnabled, false, 'EI has one instruction of delay');
  m.step(); // JMP $010F
  assert.equal(m.interruptsEnabled, true, 'the following instruction enabled maskable interrupts');
  m.raiseInterrupt('rst75');
  m.step();
  assert.equal(m.pc, 0x003c, 'RST 7.5 vectors to 003Ch');
  assert.deepEqual(m.interruptLog, [{ kind: 'rst75', vector: 0x003c, from: 0x010f, cycles: m.interruptLog[0].cycles }]);
  let n = 0;
  while (!m.halted && n++ < 50) m.step();
  assert.equal(m.halted, true, 'the handler reached HLT');
  assert.equal(m.mem[0x2002], 0x5a, 'handler wrote its marker');
});

test('a masked RST 7.5 waits, while TRAP is non-maskable', () => {
  const m = makeMachine();
  // Before EI: RST 7.5 must stay pending.
  m.raiseInterrupt('rst75');
  m.step();
  assert.notEqual(m.pc, 0x003c, 'maskable interrupt held while interrupts are disabled');
  assert.ok(m.pending.has('rst75'), 'pending request survived');
  // TRAP is non-maskable and vectors to 0024h immediately.
  m.raiseInterrupt('trap');
  m.step();
  assert.equal(m.pc, 0x0024, 'TRAP vectors to 0024h without EI');
  let n = 0;
  while (!m.halted && n++ < 50) m.step();
  assert.equal(m.mem[0x2003], 0x77, 'TRAP handler ran');
});

test('loss of ALE leaves the low-address latch stale and disrupts addressing', () => {
  const m = makeMachine({ aleConnected: false });
  for (let i = 0; i < 60 && !m.halted; i++) m.step();
  assert.equal(m.mem[0x2000], 0x00, 'the intended first location was never addressed');
  assert.equal(m.mem[0x2001], 0x00, 'the intended second location was never addressed');
  assert.equal(m.ioWrites.length, 0, 'the I/O port write never reached 42h');
  assert.ok(m.busTrace.length > 0);
  assert.ok(m.busTrace.every((c) => c.latchedLow === 0 && (c.address & 0xff) === 0),
    'with ALE cut the latch output stays stale at zero on every cycle');
  // With ALE connected the same image completes the writes.
  const good = makeMachine();
  runUntilPc(good, 0x010f);
  assert.equal(good.mem[0x2000], 0x11);
  assert.equal(good.mem[0x2001], 0x22);
});

test('EI lets HLT finish before a pending RST 7.5 pushes the following address', () => {
  const m = new I8085Machine();
  m.mem.set([0xfb, 0x76, 0x00]); // EI; HLT; NOP
  m.mem[0x3c] = 0xc9; // RET
  m.raiseInterrupt('rst75');
  m.step();
  assert.equal(m.canAcceptInterrupt(), false);
  m.step();
  assert.equal(m.halted, true);
  assert.equal(m.pc, 2);
  assert.equal(m.canAcceptInterrupt(), true);
  m.step();
  assert.equal(m.halted, false);
  assert.equal(m.interruptsEnabled, false);
  assert.equal(m.pc, 0x3c);
  assert.deepEqual([...m.mem.slice(0xfffc, 0xfffe)], [2, 0]);
  m.step();
  assert.equal(m.pc, 2);
});

test('DI cancels deferred enable and TRAP can still wake HLT', () => {
  const m = new I8085Machine();
  m.mem.set([0xfb, 0xf3, 0x76]); // EI; DI; HLT
  m.raiseInterrupt('rst75');
  m.step(); m.step(); m.step();
  assert.equal(m.halted, true);
  assert.equal(m.canAcceptInterrupt(), false);
  const stack = m.sp;
  m.step();
  assert.equal(m.sp, stack);
  assert.equal(m.pc, 3);
  assert.ok(m.pending.has('rst75'));
  m.raiseInterrupt('trap');
  m.step();
  assert.equal(m.pc, 0x24);
  assert.equal(m.halted, false);
  assert.ok(m.pending.has('rst75'));
});
