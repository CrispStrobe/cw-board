// LAB-32: real LM393 + 74HC32 + H-bridge + DC motor line follower.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import {
  createLab32LineFollowerBench,
  REAL_LAB_BENCHES,
} from '../src/index.js';

test('LAB-32: comparator bits and OR-gated bridge inputs span all eight sensor states', () => {
  assert.equal(REAL_LAB_BENCHES['LAB-32'].factory, 'createLab32LineFollowerBench');
  const bench = createLab32LineFollowerBench();
  assert.ok(bench.board instanceof BoardImpl);
  const parts = bench.circuit.parts;
  assert.equal(parts.filter((p) => p.kind === 'lm393').length, 2, 'dual comparators cover L/C/R');
  assert.ok(parts.some((p) => p.kind === '74hc32'), 'real OR gate chip');
  assert.ok(parts.some((p) => p.kind === 'h_bridge'), 'real H-bridge');
  assert.equal(parts.filter((p) => p.kind === 'dc_motor').length, 2);

  for (const key of ['000', '001', '010', '011', '100', '101', '110', '111']) {
    const L = key[0] === '1';
    const C = key[1] === '1';
    const R = key[2] === '1';
    const s = bench.setSensors({
      left: L ? 5 : 0,
      center: C ? 5 : 0,
      right: R ? 5 : 0,
    });
    assert.deepEqual(s.comparatorBits, { left: L, center: C, right: R }, key);
    assert.equal(s.bridges.left.forward, C || R, `left bridge for ${key}`);
    assert.equal(s.bridges.right.forward, C || L, `right bridge for ${key}`);
    assert.equal(s.bridges.left.mode, C || R ? 'forward' : 'brake');
    assert.equal(s.bridges.right.mode, C || L ? 'forward' : 'brake');
  }
});

test('LAB-32: centre, left and right stimuli give corresponding wheel motion', () => {
  const centre = createLab32LineFollowerBench();
  let s = centre.setSensors({ left: 0, center: 5, right: 0 });
  assert.deepEqual(s.comparatorBits, { left: false, center: true, right: false });
  s = centre.advance(4);
  assert.equal(s.motors.left.direction, 'forward');
  assert.equal(s.motors.right.direction, 'forward');
  assert.ok(s.motors.left.velocity > 1 && s.motors.right.velocity > 1);
  assert.ok(Math.abs(s.motors.left.velocity - s.motors.right.velocity) < 0.01,
    'both wheels run together on centre');

  const left = createLab32LineFollowerBench();
  s = left.setSensors({ left: 5, center: 0, right: 0 });
  assert.equal(s.mode, 'left');
  assert.equal(s.bridges.left.mode, 'brake');
  assert.equal(s.bridges.right.mode, 'forward');
  s = left.advance(4);
  assert.ok(s.motors.right.velocity > 2, `outer right wheel turns: ${s.motors.right.velocity}`);
  assert.ok(s.motors.left.velocity < 0.01, `inner left wheel is braked: ${s.motors.left.velocity}`);
  assert.ok(s.motors.right.velocity > s.motors.left.velocity + 2);

  const right = createLab32LineFollowerBench();
  s = right.setSensors({ left: 0, center: 0, right: 5 });
  assert.equal(s.mode, 'right');
  assert.equal(s.bridges.left.mode, 'forward');
  assert.equal(s.bridges.right.mode, 'brake');
  s = right.advance(4);
  assert.ok(s.motors.left.velocity > 2, `outer left wheel turns: ${s.motors.left.velocity}`);
  assert.ok(s.motors.right.velocity < 0.01, `inner right wheel is braked: ${s.motors.right.velocity}`);
  assert.ok(s.motors.left.velocity > s.motors.right.velocity + 2);
});

test('LAB-32: lost line brakes both wheels to rest and recovers when the line returns', () => {
  const bench = createLab32LineFollowerBench();
  bench.setSensors({ left: 0, center: 5, right: 0 });
  let s = bench.advance(4);
  assert.ok(s.motors.left.velocity > 1 && s.motors.right.velocity > 1);

  s = bench.setSensors({ left: 0, center: 0, right: 0 });
  assert.equal(s.mode, 'lost-line');
  assert.deepEqual(s.comparatorBits, { left: false, center: false, right: false });
  assert.equal(s.bridges.left.mode, 'brake');
  assert.equal(s.bridges.right.mode, 'brake');
  s = bench.advance(20);
  assert.ok(Math.abs(s.motors.left.velocity) < 0.05, `left stopped: ${s.motors.left.velocity}`);
  assert.ok(Math.abs(s.motors.right.velocity) < 0.05, `right stopped: ${s.motors.right.velocity}`);
  assert.equal(s.motors.left.direction, 'stopped');
  assert.equal(s.motors.right.direction, 'stopped');

  s = bench.setSensors({ left: 0, center: 5, right: 0 });
  s = bench.advance(4);
  assert.equal(s.mode, 'straight');
  assert.equal(s.motors.left.direction, 'forward');
  assert.equal(s.motors.right.direction, 'forward');
  assert.ok(s.motors.left.velocity > 1 && s.motors.right.velocity > 1);
  assert.throws(() => bench.setSensors({ left: 6, center: 0, right: 0 }), /0\.\.5/);
});
