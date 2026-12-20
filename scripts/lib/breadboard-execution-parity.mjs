/**
 * BASE-06 / ENG-05 execution parity pilot.
 *
 * Compares the accelerated execution paths the engine actually offers against
 * explicit reference stepping on three declared workloads:
 *   - stack: W65C02 nested JSR/RTS/PHA/PLA plus a VIA T1 1 ms wake, comparing
 *     WAI horizon fast-forward with one-cycle reference stepping.
 *   - raster: W65C02 + TMS9918A text mode changing a cell each VBLANK,
 *     comparing WAI-to-VBLANK fast-forward with one-cycle reference stepping.
 *   - large computer: the Harris 80C286 memory board `interrupt` workload,
 *     comparing the compiled/scheduled/packed/drive-layout backend with the
 *     reference ideal-net backend.
 *
 * Every comparison records exact ordered writes, waits/wakes and outputs; a
 * missing/wrong input (fault case) must refuse identically. The runners return
 * measured wall/active throughput, memory delta and stop latency so callers
 * can publish a parity receipt. Only the verified subsets below are offered as
 * accelerations: an advancing chip with no nextWake horizon vetoes the WAI
 * jump (returns 1) instead of guessing.
 */
import { createHash } from 'node:crypto';
import { assembleW65C02 } from '../../src/m6502-assemble.js';
import { M6502Machine } from '../../src/m6502-machine.js';
import { W65C02 } from '../../src/w65c02.js';
import { W65C22 } from '../../src/w65c22.js';
import { TMS9918 } from '../../src/tms9918.js';
import { createOwnedWorkload } from './harris-owned-workloads.mjs';
import { createHarrisMemoryBoard } from '../../src/experimental/harris-80c286-memory-board.js';
import { createHarrisBootROM } from '../../src/experimental/harris-boot-rom.js';
import { registerBusMemory } from '../../src/devices/bus-memory.js';
import { measureExecutionSlice } from '../../src/execution-measurement.js';

export const PARITY_BOUNDS = Object.freeze({
  eventOrder: 'exact-ordered',
  writes: 'exact address, value and machine-cycle stamp',
  waits: 'exact wake cycle and count',
  outputs: 'exact final state / frame digest',
  faults: 'exact fault code and affected transaction',
  electrical: 'not claimed for ideal digital acceleration',
});

const STACK_SOURCE = `lda #$e6
sta $6004
lda #$40
sta $600b
lda #$03
sta $6005
lda #$c0
sta $600e
loop:
inc $10
lda $6004
jsr sub1
wai
jmp loop
sub1:
pha
lda #$55
pha
jsr sub2
pla
pla
rts
sub2:
tsx
lda $0101,x
sta $12
rts
`;

const RASTER_SOURCE = `lda #$70
sta $9001
lda #$81
sta $9001
lda #$f4
sta $9001
lda #$87
sta $9001
lda #$01
sta $9001
lda #$84
sta $9001
lda #$08
sta $9001
lda #$48
sta $9001
lda #$fc
sta $9000
lda #$00
ldx #7
zloop:
sta $9000
dex
bne zloop
loop:
lda #$00
sta $9001
lda #$40
sta $9001
lda $10
sta $9000
inc $10
wai
lda $9001
jmp loop
`;

const RASTER_CONFIG = {
  regions: [
    { kind: 'ram', start: 0x0000, end: 0x3fff },
    { kind: 'rom', start: 0xc000, end: 0xffff },
  ],
  chips: [{ kind: 'vdp', name: 'vdp1', at: 0x9000 }],
};

const STACK_CONFIG = {
  regions: [
    { kind: 'ram', start: 0x0000, end: 0x3fff },
    { kind: 'rom', start: 0x8000, end: 0xffff },
  ],
  chips: [{ kind: 'via', name: 'via1', at: 0x6000 }],
};

const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function'
  ? performance.now() : Date.now());

function heapBytes() {
  if (typeof process === 'undefined' || typeof process.memoryUsage !== 'function') return null;
  return process.memoryUsage().heapUsed;
}

function digestBytes(bytes) {
  return createHash('sha256').update(Buffer.from(bytes)).digest('hex');
}

function createW65C02Bench({ config, source, origin }) {
  const assembled = assembleW65C02(source, { origin });
  const machine = new M6502Machine({ clockHz: 1_000_000, ...config }, {});
  machine.loadRom(assembled.bytes);
  machine.mem[0xfffc] = assembled.entry & 0xff;
  machine.mem[0xfffd] = (assembled.entry >> 8) & 0xff;
  machine.reset();
  return { machine, assembled };
}

function runW65C02({ name, device, config, source, origin, targetWakes, frameFrom = null, reference }) {
  const heapBefore = heapBytes();
  const { machine } = createW65C02Bench({ config, source, origin });
  if (reference) machine._wakeHorizon = () => 1;
  const events = [];
  let waits = 0, waitCycles = 0, stepCalls = 0, stopRequestedAt = null, stopLatencyMS = 0;
  const origWrite = machine._write.bind(machine);
  machine._write = (addr, val) => {
    events.push({ kind: 'write', cycle: machine.cycles, addr, val: val & 0xff });
    return origWrite(addr, val);
  };
  const origStep = machine.step.bind(machine);
  machine.step = () => {
    stepCalls++;
    const wasWaiting = machine.cpu.waiting;
    const n = origStep();
    if (wasWaiting) {
      waits++;
      waitCycles += n;
      if (!machine.cpu.waiting) {
        events.push({ kind: 'wake', cycle: machine.cycles, pc: machine.cpu.pc });
        if (events.filter(e => e.kind === 'wake').length >= targetWakes && stopRequestedAt === null) {
          stopRequestedAt = nowMs();
        }
      }
    }
    return n;
  };
  const start = nowMs();
  let safety = 0;
  while (events.filter(e => e.kind === 'wake').length < targetWakes && safety++ < 1_000_000) {
    machine.step();
  }
  stopLatencyMS = stopRequestedAt === null ? 0 : Math.max(0, nowMs() - stopRequestedAt);
  const wallMS = Math.max(0, nowMs() - start);
  const wakes = events.filter(e => e.kind === 'wake').length;
  if (wakes !== targetWakes) throw new Error(`${name}: expected ${targetWakes} wakes, got ${wakes}`);
  const frame = frameFrom ? frameFrom(machine) : null;
  const state = {
    pc: machine.cpu.pc, sp: machine.cpu.s, a: machine.cpu.a, x: machine.cpu.x, y: machine.cpu.y,
    p: machine.cpu.p, cycles: machine.cycles,
    ramDigest: digestBytes(machine.mem.subarray(0, 0x4000)),
    ...(frame ? { frame } : {}),
  };
  const heapAfter = heapBytes();
  const measurement = measureExecutionSlice({
    before: { ticks: 0, domain: 'w65c02-cycles', hz: 1_000_000 },
    after: { ticks: machine.cycles, domain: 'w65c02-cycles', hz: 1_000_000 },
    activeMS: wallMS, wallMS,
  });
  return {
    workload: name, device, role: reference ? 'reference' : 'accelerated',
    events, state,
    metrics: {
      stepCalls, waits, waitCycles, cycles: machine.cycles,
      eventCount: events.length, memoryBytes: machine.mem.byteLength,
      wallMS, activeMS: wallMS, stopLatencyMS,
      heapDeltaBytes: heapBefore === null || heapAfter === null ? null : heapAfter - heapBefore,
      measurement,
    },
  };
}

function tmsFrame(machine) {
  const vdp = machine.chips.vdp1;
  const frame = vdp.renderFrame();
  return {
    width: frame.width, height: frame.height, mode: frame.mode, frame: vdp.frame,
    indicesDigest: digestBytes(frame.indices),
    nonzeroPixels: frame.indices.reduce((n, v) => n + (v ? 1 : 0), 0),
  };
}

function verifyWaiVeto(config) {
  const { machine } = createW65C02Bench({ config, source: STACK_SOURCE, origin: 0x8000 });
  machine.chips.opaque = { advance() {} };
  const horizon = machine._wakeHorizon();
  return {
    horizon,
    refused: horizon === 1,
    reason: 'an advancing chip without nextWake vetoes the WAI fast-forward (one-cycle crawl)',
  };
}

function runLargeComputer(reference) {
  const options = reference ? {} : {
    netBackend: 'compiled', memoryScheduling: true, memoryWriteJournal: true,
    deviceScheduling: true, packedBus: true, driveLayouts: true,
  };
  const heapBefore = heapBytes();
  const f = createOwnedWorkload('interrupt', options);
  const events = [];
  const faults = [];
  const origStep = f.cpu.stepClock.bind(f.cpu);
  let clocks = 0;
  let stopRequestedAt = null, stopLatencyMS = 0;
  f.cpu.initialize();
  const start = nowMs();
  try {
    while (!f.finished(clocks) && clocks < 100000) {
      const clock = f.board.bus.clock + 1;
      let transfer = null;
      try {
        transfer = origStep();
      } catch (error) {
        faults.push({ clock, code: error.code || 'ERROR', message: error.message });
        break;
      }
      clocks++;
      if (transfer) {
        events.push({ kind: 'completion', clock, ...transfer });
      }
      if (!stopRequestedAt && f.finished(clocks)) stopRequestedAt = nowMs();
    }
  } catch (error) {
    faults.push({ clock: clocks, code: error.code || 'ERROR', message: error.message });
  }
  stopLatencyMS = stopRequestedAt === null ? 0 : Math.max(0, nowMs() - stopRequestedAt);
  const wallMS = Math.max(0, nowMs() - start);
  if (!faults.length) f.verify();
  const memories = ['ram0', 'ram1'].map(id => f.board.inspectMemory(id));
  const devices = Object.fromEntries(Object.entries(f.devices).map(([id, dev]) => [id, dev.inspect()]));
  const state = {
    cpu: f.cpu.inspect(),
    memoryDigests: memories.map(m => digestBytes(m.bytes)),
    memoryWrites: memories.map(m => m.writes),
    devices,
  };
  const heapAfter = heapBytes();
  const measurement = measureExecutionSlice({
    before: { ticks: 0, domain: 'harris-system-clocks', hz: null },
    after: { ticks: clocks, domain: 'harris-system-clocks', hz: null },
    activeMS: wallMS, wallMS,
  });
  return {
    workload: 'large-computer', device: 'Harris 80C286 memory board (PIC 8259A + PIT 8254A + 640 KiB RAM + interrupt workload)',
    role: reference ? 'reference' : 'accelerated',
    events, faults, state,
    metrics: {
      clocks, retired: f.cpu.retired, eventCount: events.length,
      memoryBytes: f.board.capabilities.ramBytes + 65536,
      wallMS, activeMS: wallMS, stopLatencyMS,
      heapDeltaBytes: heapBefore === null || heapAfter === null ? null : heapAfter - heapBefore,
      measurement,
    },
  };
}

function runFaultParity() {
  registerBusMemory();
  const run = (netBackend) => {
    const board = createHarrisMemoryBoard({
      enabled: true, netBackend,
      memoryScheduling: netBackend === 'compiled', deviceScheduling: netBackend === 'compiled',
      packedBus: netBackend === 'compiled', driveLayouts: netBackend === 'compiled',
      editWires: wires => wires.filter(w => !(w.to === 'cpu' && w.toTerminal === 'ready_n')),
    });
    board.initialize();
    board.submit({ kind: 'memory-read', address: 0x500, width: 1 });
    try {
      for (let i = 0; i < 20; i++) board.clock();
      return { code: null, clock: 0 };
    } catch (error) {
      return { code: error.code || 'ERROR', clock: board.bus.clock, message: error.message };
    }
  };
  return { reference: run('reference'), accelerated: run('compiled') };
}

export function compareOrdered(reference, accelerated) {
  const len = Math.max(reference.length, accelerated.length);
  for (let i = 0; i < len; i++) {
    const a = JSON.stringify(reference[i] ?? null);
    const b = JSON.stringify(accelerated[i] ?? null);
    if (a !== b) return { equal: false, index: i, reference: reference[i] ?? null, accelerated: accelerated[i] ?? null };
  }
  return { equal: true, index: -1, reference: null, accelerated: null };
}

export function runParityWorkload(kind) {
  if (kind === 'stack') {
    const input = { name: 'stack', device: 'W65C02 @ 1 MHz + W65C22 VIA T1 + nested JSR/PHA/PLA stack',
      config: STACK_CONFIG, source: STACK_SOURCE, origin: 0x8000, targetWakes: 5 };
    const reference = runW65C02({ ...input, reference: true });
    const accelerated = runW65C02({ ...input, reference: false });
    const parity = { events: compareOrdered(reference.events, accelerated.events),
      state: JSON.stringify(reference.state) === JSON.stringify(accelerated.state) ? { equal: true } : { equal: false, reference: reference.state, accelerated: accelerated.state } };
    return { kind, device: input.device, bounds: PARITY_BOUNDS, reference, accelerated, parity,
      verifiedSubset: 'W65C02 WAI fast-forward to the nearest time-driven nextWake horizon',
      veto: verifyWaiVeto(STACK_CONFIG) };
  }
  if (kind === 'raster') {
    const input = { name: 'raster', device: 'W65C02 @ 1 MHz + TMS9918A text 40x24 VBLANK raster',
      config: RASTER_CONFIG, source: RASTER_SOURCE, origin: 0xc000, targetWakes: 5, frameFrom: tmsFrame };
    const reference = runW65C02({ ...input, reference: true });
    const accelerated = runW65C02({ ...input, reference: false });
    const parity = { events: compareOrdered(reference.events, accelerated.events),
      state: JSON.stringify(reference.state) === JSON.stringify(accelerated.state) ? { equal: true } : { equal: false, reference: reference.state, accelerated: accelerated.state } };
    return { kind, device: input.device, bounds: PARITY_BOUNDS, reference, accelerated, parity,
      verifiedSubset: 'W65C02 WAI fast-forward to TMS9918A VBLANK when IE is enabled',
      veto: verifyWaiVeto(RASTER_CONFIG) };
  }
  if (kind === 'large-computer') {
    const reference = runLargeComputer(true);
    const accelerated = runLargeComputer(false);
    const faults = runFaultParity();
    const parity = {
      events: compareOrdered(reference.events, accelerated.events),
      faults: (faults.reference.code && faults.reference.code === faults.accelerated.code)
        ? { equal: true, code: faults.reference.code }
        : { equal: false, reference: faults.reference, accelerated: faults.accelerated },
      state: JSON.stringify(reference.state) === JSON.stringify(accelerated.state) ? { equal: true } : { equal: false, reference: reference.state, accelerated: accelerated.state },
    };
    return { kind, device: accelerated.device, bounds: PARITY_BOUNDS, reference, accelerated, parity, faultParity: faults,
      verifiedSubset: 'Harris 80C286 compiled ideal nets + memory/device scheduling + staged write journal + packed bus + drive layouts' };
  }
  throw new RangeError(`unknown parity workload: ${kind}`);
}

export function runAllParityWorkloads() {
  return ['stack', 'raster', 'large-computer'].map(runParityWorkload);
}
