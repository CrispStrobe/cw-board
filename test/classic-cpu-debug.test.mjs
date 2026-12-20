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
