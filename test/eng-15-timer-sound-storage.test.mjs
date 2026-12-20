// ENG-15 · Timer, sound and storage cards on the Z80 port bus.
//
// A Z8430 CTC timer channel raises IM 2 interrupts; the ISR writes alternating
// tone periods to a standalone AY-3-8912 select/data port card. The AY state
// is saved into a CompactFlash sector, and after reset a fresh machine reads
// that sector through the 8-bit CF task-file ports and restores the same tone.
// Removing each card breaks its own observation.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Z80Machine } from '../src/z80-machine.js';

const CTC_PORT = 0x10;
const AY_PORT = 0x40;
const CF_PORT = 0x50;
const SEQ_ADDR = 0x7000;

function ldA(bytes, value) { bytes.push(0x3e, value & 0xff); }
function out(bytes, port) { bytes.push(0xd3, port & 0xff); }
function inA(bytes, port) { bytes.push(0xdb, port & 0xff); }

function timerSoundProgram() {
  const prog = [];
  prog.push(0x31, 0x00, 0x80);      // LD SP,$8000
  ldA(prog, 0x20); prog.push(0xed, 0x47); // LD I,$20
  prog.push(0xed, 0x5e);            // IM 2
  ldA(prog, 0x00); out(prog, CTC_PORT); // CTC vector base 0
  ldA(prog, 0x85); out(prog, CTC_PORT); // IE | prescale 16 | TC follows | timer
  ldA(prog, 50); out(prog, CTC_PORT);   // 50 * 16 = 800 cycles / interrupt
  // AY tone A at period 100, volume 15.
  ldA(prog, 0); out(prog, AY_PORT); ldA(prog, 100); out(prog, AY_PORT + 1);
  ldA(prog, 1); out(prog, AY_PORT); ldA(prog, 0); out(prog, AY_PORT + 1);
  ldA(prog, 7); out(prog, AY_PORT); ldA(prog, 0x3e); out(prog, AY_PORT + 1);
  ldA(prog, 8); out(prog, AY_PORT); ldA(prog, 15); out(prog, AY_PORT + 1);
  prog.push(0xfb, 0x76, 0x18, 0xfc); // EI; HALT; JR back to EI
  return Uint8Array.from(prog);
}

function timerIsr() {
  // Increment $7000; choose period 100 on even counts and 150 on odd,
  // write AY R0/R1, re-enable and return.
  return Uint8Array.from([
    0x3a, 0x00, 0x70,             // LD A,($7000)
    0x3c,                         // INC A
    0x32, 0x00, 0x70,             // LD ($7000),A
    0xe6, 0x01,                   // AND 1
    0x28, 0x04,                   // JR Z, even (to offset 15)
    0x3e, 150,                    // LD A,150
    0x18, 0x02,                   // JR have (to offset 17)
    0x3e, 100,                    // even: LD A,100
    0x47,                         // have: LD B,A
    0x3e, 0, 0xd3, AY_PORT,       // LD A,0; OUT (select),A
    0x78, 0xd3, AY_PORT + 1,      // LD A,B; OUT (data),A
    0x3e, 1, 0xd3, AY_PORT,       // LD A,1; OUT (select),A
    0xaf, 0xd3, AY_PORT + 1,      // XOR A; OUT (data),A
    0xfb,                         // EI
    0xed, 0x4d,                   // RETI
  ]);
}

function restoreProgram() {
  const prog = [];
  prog.push(0xaf);                    // XOR A
  out(prog, CF_PORT + 3);             // LBA0 = 0
  out(prog, CF_PORT + 4);             // LBA1 = 0
  out(prog, CF_PORT + 5);             // LBA2 = 0
  ldA(prog, 0x20); out(prog, CF_PORT + 7); // READ SECTORS
  inA(prog, CF_PORT + 0); prog.push(0x47); // LD B,A (R0 low)
  inA(prog, CF_PORT + 0); prog.push(0x4f); // LD C,A (R1 high nibble)
  inA(prog, CF_PORT + 0); prog.push(0x57); // LD D,A (R7 mixer)
  inA(prog, CF_PORT + 0); prog.push(0x5f); // LD E,A (R8 volume)
  ldA(prog, 0); out(prog, AY_PORT); prog.push(0x78); out(prog, AY_PORT + 1);
  ldA(prog, 1); out(prog, AY_PORT); prog.push(0x79); out(prog, AY_PORT + 1);
  ldA(prog, 7); out(prog, AY_PORT); prog.push(0x7a); out(prog, AY_PORT + 1);
  ldA(prog, 8); out(prog, AY_PORT); prog.push(0x7b); out(prog, AY_PORT + 1);
  prog.push(0x76);                    // HALT
  return Uint8Array.from(prog);
}

function timerMachine(withCtc = true, withAy = true) {
  const ports = [];
  if (withCtc) ports.push({ kind: 'ctc', name: 'ctc1', at: CTC_PORT });
  if (withAy) ports.push({ kind: 'psg8912', name: 'ay1', at: AY_PORT });
  const m = new Z80Machine({ clockHz: 1_000_000, regions: [], ports });
  m.load(timerSoundProgram(), 0);
  m.load(timerIsr(), 0x0140);
  m.load([0x40, 0x01], 0x2000);
  m.cpu.pc = 0;
  return m;
}

function runTimer(m, ms = 6) {
  const tones = new Set();
  for (let i = 0; i < ms * 2; i++) {
    m.advanceToMs(m.tMs + 0.5);
    const tone = m.audioTone()[0];
    if (tone?.on) tones.add(tone.hz);
  }
  return tones;
}

function restoreMachine({ image, withCf = true, withAy = true }) {
  const ports = [];
  if (withAy) ports.push({ kind: 'psg8912', name: 'ay1', at: AY_PORT });
  if (withCf) ports.push({ kind: 'cf8', name: 'cf1', at: CF_PORT, image });
  const m = new Z80Machine({ clockHz: 1_000_000, regions: [], ports });
  m.load(restoreProgram(), 0);
  m.cpu.pc = 0;
  return m;
}

describe('ENG-15 — timer, sound and storage cards', () => {
  it('CTC timer interrupts change the AY sound sequence', () => {
    const m = timerMachine();
    assert.equal(m.canRenderAudio(), true);
    const tones = runTimer(m);
    assert.ok(m.mem[SEQ_ADDR] >= 3, `timer interrupts should tick several times, got ${m.mem[SEQ_ADDR]}`);
    assert.equal(m.chips.ctc1.vector, 0, 'CTC vector base written by the program');
    assert.ok(tones.has(313) && tones.has(208),
      `alternating periods 100/150 should produce 313/208 Hz, got ${[...tones]}`);
  });

  it('reads the saved AY sequence from a CF sector after reset', () => {
    const source = timerMachine();
    runTimer(source, 4);
    const ay = source.chips.ay1.ay;
    const saved = [ay.regs[0], ay.regs[1], ay.regs[7], ay.regs[8]];
    const savedTone = source.audioTone()[0];
    const image = new Uint8Array(1024);
    image.set(saved, 0);

    const restored = restoreMachine({ image });
    restored.advanceToMs(2);
    const tone = restored.audioTone()[0];
    assert.equal(restored.chips.cf1.card.present, true);
    assert.deepEqual(tone, savedTone, 'CF read restores the saved tone state after reset');
    assert.equal(restored.chips.ay1.ay.regs[0], saved[0]);
    assert.equal(restored.chips.ay1.ay.regs[1], saved[1]);
    assert.equal(restored.chips.ay1.ay.regs[7], saved[2]);
    assert.equal(restored.chips.ay1.ay.regs[8], saved[3]);
  });

  it('removing each card breaks its own observation', () => {
    // No CTC: the timer never interrupts, so the sound sequence never changes.
    const noCtc = timerMachine(false, true);
    const noCtcTones = runTimer(noCtc);
    assert.equal(noCtc.mem[SEQ_ADDR], 0, 'no timer interrupt without the CTC card');
    assert.deepEqual([...noCtcTones], [313], 'AY stays at its initial period');

    // No AY: timer interrupts still count, but there is no sound to observe.
    const noAy = timerMachine(true, false);
    const noAyTones = runTimer(noAy);
    assert.ok(noAy.mem[SEQ_ADDR] >= 3, 'CTC still ticks without the sound card');
    assert.equal(noAy.canRenderAudio(), false);
    assert.equal(noAyTones.size, 0);

    // No CF: the restore program reads open bus ($FF), not the saved state.
    const image = new Uint8Array(1024);
    image.set([100, 0, 0x3e, 15], 0);
    const noCf = restoreMachine({ image, withCf: false });
    noCf.advanceToMs(2);
    assert.equal(noCf.chips.cf1, undefined);
    assert.equal(noCf.chips.ay1.ay.regs[0], 0xff, 'open-bus read at the CF data port');
    const saved = restoreMachine({ image, withCf: true });
    saved.advanceToMs(2);
    assert.notEqual(noCf.audioTone()[0].hz, saved.audioTone()[0].hz,
      'without the CF card the saved tone is not restored');
  });
});
