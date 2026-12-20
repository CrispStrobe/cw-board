// BASE-06 / ENG-05: accelerated execution paths match explicit reference
// stepping on a stack, a raster and a large-computer workload. Ordered writes,
// waits/wakes, outputs and faults must agree exactly; only the verified subset
// is offered as acceleration.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PARITY_BOUNDS, runParityWorkload, runAllParityWorkloads, compareOrdered,
} from '../scripts/lib/breadboard-execution-parity.mjs';
import { createHarrisMemoryBoard } from '../src/experimental/harris-80c286-memory-board.js';
import { registerBusMemory } from '../src/devices/bus-memory.js';
import { DigitalCircuit } from '../src/experimental/digital-circuit.js';
import { CompiledDigitalCircuit } from '../src/experimental/compiled-digital-circuit.js';

test('BASE-06: stack, raster and large-computer workloads match reference stepping exactly', () => {
  const results = runAllParityWorkloads();
  assert.deepEqual(results.map(r => r.kind), ['stack', 'raster', 'large-computer']);
  for (const result of results) {
    assert.equal(result.parity.events.equal, true, `${result.kind}: ordered events differ`);
    assert.equal(result.parity.state.equal, true, `${result.kind}: final output state differs`);
    if (result.parity.faults) assert.equal(result.parity.faults.equal, true, `${result.kind}: fault parity`);
    assert.equal(result.bounds.eventOrder, 'exact-ordered');
    assert.ok(result.verifiedSubset.length > 0);
    for (const run of [result.reference, result.accelerated]) {
      assert.ok(run.metrics.stepCalls > 0 || run.metrics.clocks > 0);
      assert.ok(run.metrics.memoryBytes > 0);
      assert.ok(Number.isFinite(run.metrics.wallMS) && run.metrics.wallMS >= 0);
      assert.ok(Number.isFinite(run.metrics.stopLatencyMS) && run.metrics.stopLatencyMS >= 0);
      assert.equal(run.metrics.measurement.accepted, true);
      assert.equal(run.metrics.measurement.elapsedTicks,
        run.metrics.cycles ?? run.metrics.clocks);
    }
    assert.equal(result.reference.metrics.measurement.activeTicksPerSecond > 0, true);
    assert.equal(result.accelerated.metrics.measurement.activeTicksPerSecond > 0, true);
  }

  const [stack, raster, large] = results;
  // Stack: the same nested JSR/PHA/PLA writes and wakes on both paths.
  assert.equal(stack.reference.metrics.cycles, stack.accelerated.metrics.cycles);
  const stackWakes = stack.reference.events.filter(e => e.kind === 'wake');
  assert.equal(stackWakes.length, 5, 'five WAI wakes');
  assert.deepEqual(stack.accelerated.events.filter(e => e.kind === 'wake'), stackWakes);
  assert.equal(stack.reference.metrics.waitCycles, stack.accelerated.metrics.waitCycles);
  assert.ok(stack.reference.metrics.waits > stack.accelerated.metrics.waits,
    'reference crawls the parked cycles while acceleration jumps to each horizon');
  assert.ok(stack.reference.metrics.stepCalls > stack.accelerated.metrics.stepCalls * 10,
    'WAI fast-forward removes parked step calls');
  const stackWrites = stack.reference.events.filter(e => e.kind === 'write'
    && e.addr >= 0x0100 && e.addr <= 0x01ff);
  assert.ok(stackWrites.length >= 8, 'nested calls push/pop the real stack page');
  assert.deepEqual(stack.reference.state.pc, stack.accelerated.state.pc);
  assert.equal(stack.reference.state.sp, stack.accelerated.state.sp);

  // Raster: same VDP control/data writes, wake cycles and exact frame digest.
  assert.equal(raster.reference.metrics.cycles, raster.accelerated.metrics.cycles);
  const rasterWakes = raster.reference.events.filter(e => e.kind === 'wake');
  assert.equal(rasterWakes.length, 5, 'five VBLANK wakes');
  assert.deepEqual(raster.accelerated.events.filter(e => e.kind === 'wake'), rasterWakes);
  assert.equal(raster.reference.metrics.waitCycles, raster.accelerated.metrics.waitCycles);
  assert.ok(raster.reference.metrics.stepCalls > raster.accelerated.metrics.stepCalls * 10);
  assert.equal(raster.reference.state.frame.mode, 'text');
  assert.equal(raster.reference.state.frame.frame, 5);
  assert.equal(raster.reference.state.frame.indicesDigest, raster.accelerated.state.frame.indicesDigest);
  assert.ok(raster.reference.state.frame.nonzeroPixels > 0);
  const vdpWrites = raster.reference.events.filter(e => e.kind === 'write'
    && (e.addr === 0x9000 || e.addr === 0x9001));
  assert.ok(vdpWrites.length > 20, 'raster writes hit the VDP ports');

  // Large computer: same ordered bus completions, clocks, CPU/device/memory
  // state, and the same named FLOATING fault when READY is cut.
  assert.equal(large.reference.metrics.clocks, large.accelerated.metrics.clocks);
  assert.equal(large.reference.metrics.retired, large.accelerated.metrics.retired);
  assert.ok(large.reference.events.length > 50, 'interrupt workload has observable bus completions');
  assert.equal(large.parity.faults.equal, true);
  assert.equal(large.parity.faults.code, 'FLOATING');
  assert.equal(large.faultParity.reference.clock, large.faultParity.accelerated.clock,
    'fault occurs on the same clock in both backends');

  // Only the verified subset is offered: an opaque advancing chip vetoes WAI
  // fast-forward (horizon 1 = reference crawl), and scheduling requires the
  // compiled backend explicitly.
  assert.equal(stack.veto.refused, true);
  assert.equal(stack.veto.horizon, 1);
  assert.equal(raster.veto.refused, true);
  assert.throws(() => createHarrisMemoryBoard({ enabled: true, memoryScheduling: true }), /compiled/);
  assert.throws(() => runParityWorkload('unsupported-workload'), /unknown parity workload/);
});

test('BASE-06: ordered comparison names the first differing event', () => {
  assert.deepEqual(compareOrdered([{ a: 1 }, { b: 2 }], [{ a: 1 }, { b: 2 }]),
    { equal: true, index: -1, reference: null, accelerated: null });
  const diff = compareOrdered([{ a: 1 }, { b: 2 }], [{ a: 1 }, { b: 3 }]);
  assert.equal(diff.equal, false);
  assert.equal(diff.index, 1);
  assert.deepEqual(diff.reference, { b: 2 });
  assert.deepEqual(diff.accelerated, { b: 3 });
  assert.equal(PARITY_BOUNDS.writes, 'exact address, value and machine-cycle stamp');
});

test('BASE-06: fault parity requires the same code for a missing READY wire', () => {
  registerBusMemory();
  for (const netBackend of ['reference', 'compiled']) {
    const board = createHarrisMemoryBoard({ enabled: true, netBackend,
      memoryScheduling: netBackend === 'compiled',
      editWires: w => w.filter(x => !(x.to === 'cpu' && x.toTerminal === 'ready_n')) });
    board.initialize();
    board.submit({ kind: 'memory-read', address: 0x500, width: 1 });
    assert.throws(() => { for (let i = 0; i < 20; i++) board.clock(); },
      err => err.code === 'FLOATING', `${netBackend} must refuse floating READY`);
  }
});

test('BASE-06: reference and compiled nets both refuse a conflicting drive by name', () => {
  const wire = (from, to) => ({ from, fromTerminal: 'p', to, toTerminal: 'p' });
  for (const Circuit of [DigitalCircuit, CompiledDigitalCircuit]) {
    const circuit = new Circuit({ enabled: true,
      parts: ['a', 'b', 'sink'].map(id => ({ id, pins: ['p'], outputs: id === 'sink' ? [] : ['p'] })),
      wires: [wire('a', 'sink'), wire('b', 'sink')] });
    circuit.drive('a', { p: 0 });
    circuit.drive('b', { p: 1 });
    circuit.settle();
    assert.throws(() => circuit.require('sink', 'p'),
      { code: 'CONTENTION' }, `${Circuit.name} must name contention, not pick a driver`);
  }
});
