// LAB-30: real PLC scan bench built from BoardImpl switches, relays, LEDs and
// coil drives: sampled inputs, rung execution and physical output update.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import {
  createLab30PlcBench,
  REAL_LAB_BENCHES,
} from '../src/index.js';

test('LAB-30: physical switches, relays and LEDs latch START until STOP', () => {
  assert.equal(REAL_LAB_BENCHES['LAB-30'].factory, 'createLab30PlcBench');
  const bench = createLab30PlcBench();
  assert.ok(bench.board instanceof BoardImpl);
  const parts = bench.circuit.parts;
  assert.equal(parts.filter((p) => p.kind === 'switch').length, 2);
  assert.equal(parts.filter((p) => p.kind === 'relay').length, 2);
  assert.equal(parts.filter((p) => p.kind === 'led').length, 3);

  const idle = bench.read();
  assert.equal(idle.outputs.relays.run, false);
  assert.equal(idle.outputs.leds.idle, true, 'de-energised relay NC contact lights IDLE');
  assert.equal(idle.outputs.leds.run, false);
  assert.equal(idle.outputs.leds.alarm, false);

  bench.setInput('start', true);
  let out = bench.scan();
  assert.deepEqual(out.inputs, { start: true, stop: false });
  assert.equal(out.latched.run, true);
  assert.equal(out.outputs.relays.run, true, 'real RUN relay energised');
  assert.equal(out.outputs.leds.run, true, 'real RUN LED lit through NO contact');
  assert.equal(out.outputs.leds.idle, false, 'NC contact opened');
  assert.ok(out.outputs.coils.runVolts > 4.5);

  bench.setInput('start', false);
  out = bench.scan();
  assert.equal(out.inputs.start, false);
  assert.equal(out.latched.run, true, 'seal-in latch holds after START releases');
  assert.equal(out.outputs.leds.run, true);

  bench.setInput('stop', true);
  out = bench.scan();
  assert.equal(out.latched.run, false, 'STOP breaks the latch');
  assert.equal(out.outputs.relays.run, false);
  assert.equal(out.outputs.leds.run, false);
  assert.equal(out.outputs.leds.idle, true);

  bench.setInput('stop', false);
  out = bench.scan();
  assert.equal(out.latched.run, false, 'releasing STOP does not restart');
  assert.equal(out.outputs.leds.idle, true);
});

test('LAB-30: STOP has priority on a simultaneous START/STOP conflict and ALARM lights', () => {
  const bench = createLab30PlcBench();
  bench.setInput('start', true);
  bench.scan();
  bench.setInput('start', false);
  bench.scan();
  assert.equal(bench.read().latched.run, true);

  bench.setInput('start', true);
  bench.setInput('stop', true);
  let out = bench.scan();
  assert.deepEqual(out.inputs, { start: true, stop: true });
  assert.equal(out.latched.run, false, 'stop wins the simultaneous conflict');
  assert.equal(out.latched.alarm, true, 'conflict rung asserts ALARM');
  assert.equal(out.outputs.relays.run, false);
  assert.equal(out.outputs.relays.alarm, true);
  assert.equal(out.outputs.leds.alarm, true, 'ALARM LED lit by the second relay');
  assert.equal(out.outputs.leds.idle, true);

  bench.setInput('start', false);
  bench.setInput('stop', false);
  out = bench.scan();
  assert.equal(out.latched.alarm, false);
  assert.equal(out.outputs.leds.alarm, false);
  assert.equal(out.latched.run, false);
});

test('LAB-30: scan phases freeze the input image, update physical outputs and refuse out-of-order calls', () => {
  const bench = createLab30PlcBench();
  assert.throws(() => bench.executeProgram(), /sampleInputs\(\) first/);
  assert.throws(() => bench.updateOutputs(), /executeProgram\(\) first/);

  bench.setInput('start', true);
  const image = bench.sampleInputs();
  assert.deepEqual(image, { start: true, stop: false });
  assert.throws(() => bench.updateOutputs(), /executeProgram\(\) first/);

  // Change the physical switch after sampling: the rung must still see the
  // sampled image (start=true) until the next scan samples again.
  bench.setInput('start', false);
  const command = bench.executeProgram();
  assert.deepEqual(command, { run: true, alarm: false });
  const out = bench.updateOutputs();
  assert.equal(out.phase, 'updated');
  assert.equal(out.inputs.start, false, 'live input is now false');
  assert.equal(out.latched.run, true, 'execution used the frozen input image');
  assert.equal(out.outputs.relays.run, true);
  assert.equal(out.outputs.leds.run, true);
  assert.throws(() => bench.updateOutputs(), /executeProgram\(\) first/);

  const reset = bench.reset();
  assert.equal(reset.phase, 'idle');
  assert.equal(reset.latched.run, false);
  assert.equal(reset.outputs.relays.run, false);
  assert.equal(reset.outputs.leds.idle, true);
  assert.throws(() => bench.setInput('pause', true), /input name/);
  assert.throws(() => bench.setInput('start', 1), /boolean/);
});
