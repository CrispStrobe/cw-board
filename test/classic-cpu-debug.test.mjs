// Shared boundary-A/B coverage for the new processor families: 8085,
// CDP1802 and MC6809 must be selectable through createDebugTarget and expose
// the same run/step/breakpoint/memory contract as the established targets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDebugTarget, getTargetKinds } from '../src/debug-target-factory.js';
import { describeMedia, applyMedia } from '../src/machine-media.js';
import { createDebugSession } from '../src/debug-session.js';

const tick = (session, times = 20) => {
  for (let i = 0; i < times; i++) session.pump();
};

test('the target picker lists the 8085, CDP1802 and MC6809 machines', () => {
  const kinds = getTargetKinds().map((k) => k.kind);
  for (const kind of ['i8085', 'cdp1802', 'm6809']) assert.ok(kinds.includes(kind), kind);
});

test('8085 debug target runs a program, halts on HLT, and exposes 64K memory', async () => {
  // 0000: MVI A,11h; STA 2000h; HLT
  const rom = Uint8Array.of(0x3e, 0x11, 0x32, 0x00, 0x20, 0x76);
  const { target, adapter } = await createDebugTarget('i8085', { rom });
  assert.equal(target.kind, 'i8085');
  assert.ok(adapter.clockHz > 0);
  const session = createDebugSession(target);
  session.start();
  tick(session, 30);
  assert.equal(target.state(), 'halted');
  assert.equal(target.regs().a, 0x11);
  assert.equal(target.readMem('code', 0x2000, 1)[0], 0x11);
  target.writeMem('code', 0x2800, Uint8Array.of(0x42));
  assert.equal(target.readMem('code', 0x2800, 1)[0], 0x42);
  target.destroy();
});

test('CDP1802 debug target starts at its program and stops on IDL', async () => {
  // SEQ; REQ; IDL (00)
  const rom = Uint8Array.of(0x7b, 0x7a, 0x00);
  const { target, adapter } = await createDebugTarget('cdp1802', { rom });
  assert.equal(target.kind, 'cdp1802');
  const session = createDebugSession(target);
  session.start();
  tick(session, 10);
  assert.equal(target.state(), 'halted');
  assert.equal(target.regs().q, 0, 'REQ left Q low before IDL');
  assert.ok(adapter.timeNs() > 0n);
  assert.equal(describeMedia('cdp1802')[0].id, 'rom');
  target.destroy();
});

test('MC6809 debug target steps, breaks and echoes through the configured ACIA', async () => {
  // F000: LDA #$03; STA $A000 (master reset); LDA #$15; STA $A000;
  // loop: LDA $A000; ANDA #$01; BEQ loop; LDA $A001; STA $A001; BRA loop
  const rom = new Uint8Array(0x1000);
  rom.set([
    0x86, 0x03, 0xb7, 0xa0, 0x00,
    0x86, 0x15, 0xb7, 0xa0, 0x00,
    0xb6, 0xa0, 0x00, 0x84, 0x01, 0x27, 0xf9, 0xb6, 0xa0, 0x01, 0xb7, 0xa0, 0x01, 0x20, 0xf3,
  ]);
  rom[0xffe] = 0xf0; rom[0xfff] = 0x00;
  const { target, adapter } = await createDebugTarget('m6809', { rom });
  assert.equal(target.kind, 'm6809');
  const serial = [];
  adapter.onSerial((byte) => serial.push(byte));
  const session = createDebugSession(target);
  session.step('insn', 4);
  tick(session, 10);
  assert.equal(target.regs().pc, 0xf00a, 'stepped to the polling loop');
  assert.equal(adapter.sendSerial(0x41), true);
  session.resume();
  tick(session, 40);
  assert.deepEqual(serial, [0x41]);
  assert.equal(describeMedia('m6809')[0].id, 'rom');
  target.destroy();
});

test('machine media loads an 8085 ROM through the adapter contract', async () => {
  const { target, adapter } = await createDebugTarget('i8085', { rom: Uint8Array.of(0x76) });
  const result = applyMedia(target, { rom: Uint8Array.of(0x00, 0x76) }, {});
  assert.deepEqual(result.errors, []);
  assert.equal(adapter.machine.mem[0], 0x00);
  target.destroy();
});

test('CDP1802 program reload and reset preserve the configured address and entry', async () => {
  const {target, adapter} = await createDebugTarget('cdp1802', {
    rom: Uint8Array.of(0x7a, 0x00), romAt: 0x20,
  });
  const image = Uint8Array.of(0x7b, 0x00); // SEQ; IDL
  target.loadProgram(image);
  assert.equal(target.regs().pc, 0x20);
  assert.equal(target.regs().mode, 'run');
  assert.deepEqual(target.readMem('mem', 0x20, 2), image);
  target.run();
  assert.equal(target.runFor(100_000), 'halted');
  assert.equal(target.regs().q, 1);

  target.writeMem('mem', 0x20, Uint8Array.of(0x7a));
  target.reset();
  assert.equal(target.regs().pc, 0x20);
  assert.deepEqual(target.readMem('mem', 0x20, 2), image);
  assert.deepEqual(target.readMem('mem', 0, 2), Uint8Array.of(0, 0));
  assert.throws(() => adapter.loadRom(image, 0xff), RangeError);
  assert.deepEqual(target.readMem('mem', 0x20, 2), image);
  assert.equal(adapter.capabilities.serial, false);
  assert.equal(adapter.sendSerial(0x41), false);
});

test('debug instruction steps advance the board and reset keeps board time monotonic', async () => {
  const board = {
    now: 25_000n,
    getTime() { return this.now; },
    advanceTo(ns) { assert.ok(ns >= this.now); this.now = ns; }
  };
  const {target, adapter} = await createDebugTarget('i8085', {
    rom: Uint8Array.of(0x00, 0x00, 0x76), board,
  });
  assert.equal(adapter.advanceTo(adapter.timeNs()), 0);
  assert.equal(target.regs().pc, 0);
  assert.equal(board.now, 25_000n);
  assert.notEqual(target.step('over')?.unsupported, undefined);
  assert.notEqual(target.step('out')?.unsupported, undefined);
  assert.notEqual(target.step('block')?.unsupported, undefined);
  assert.equal(adapter.capabilities.serial, false);

  target.step('insn');
  target.runFor(100_000);
  const elapsed = adapter.timeNs();
  assert.ok(elapsed > 0n);
  assert.equal(board.now, 25_000n + elapsed);

  target.reset();
  target.step('insn');
  target.runFor(100_000);
  assert.equal(board.now, 25_000n + 2n * elapsed);
});

test('an instruction step leaves a stopped breakpoint and a resume honors the next site', async () => {
  const {target} = await createDebugTarget('i8085', {rom: Uint8Array.of(0x00, 0x00, 0x76)});
  let reason;
  target.onHalt(event => { reason = event; });
  const first = target.setBreakpoint({kind: 'code', addr: 0});
  const second = target.setBreakpoint({kind: 'code', addr: 1});
  target.run();
  target.runFor(100_000);
  assert.equal(reason.bp, first);
  target.step('insn');
  target.runFor(100_000);
  assert.equal(reason.cause, 'step');
  assert.equal(reason.pc, 1);
  target.run();
  target.runFor(100_000);
  assert.equal(reason.bp, second);
  target.run();
  target.runFor(100_000);
  assert.equal(reason.cause, 'halt');
});

test('MC6809 binary replacement respects a relocated ROM and keeps RAM and the reset vector', async () => {
  const base = 0xe000;
  const rom = Uint8Array.of(0x86, 0x11, 0x20, 0xfc, 0xe0, 0x00);
  const {target, adapter} = await createDebugTarget('m6809', {
    rom,
    config: {
      regions: [{kind: 'ram', start: 0, end: 0x7fff}, {kind: 'rom', start: base, end: base + 5}],
      vectors: {reset: base + 4},
    },
  });
  const replacement = Uint8Array.of(0x86, 0x42, 0x20, 0xfc, 0xe0, 0x00);
  assert.deepEqual(applyMedia(target, {rom: replacement}), {applied: ['rom'], errors: []});
  target.writeMem('mem', 0x20, Uint8Array.of(0x33));
  target.writeMem('mem', base + 4, Uint8Array.of(0x00));
  target.reset();
  assert.equal(target.regs().pc, base);
  assert.equal(target.readMem('mem', 0x20, 1)[0], 0x33);
  target.step('insn');
  target.runFor(100_000);
  assert.equal(target.regs().a, 0x42);
  assert.throws(() => adapter.loadRom(replacement, base - 1), RangeError);
  assert.deepEqual(target.readMem('mem', base, replacement.length), replacement);
  assert.equal(adapter.capabilities.serial, false);
});

test('8085 debugger resumes a halted processor after a newly accepted interrupt', async () => {
  const rom = new Uint8Array(0x3e);
  rom.set([0xfb, 0x76, 0x76]); // EI; HLT; HLT
  rom[0x3c] = 0xc9; // RET
  const {target, adapter} = await createDebugTarget('i8085', {rom});
  target.run();
  assert.equal(target.runFor(100_000), 'halted');
  assert.equal(target.regs().pc, 2);
  adapter.machine.raiseInterrupt('rst75');
  target.run();
  assert.equal(target.runFor(100_000), 'halted');
  assert.equal(target.regs().pc, 3);
  assert.deepEqual([...target.readMem('mem', 0xfffc, 2)], [2, 0]);
});
