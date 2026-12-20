// LAB-31: real bipolar steppers driven through H-bridges with physical limit
// switches on a BoardImpl.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import {
  createLab31CncStepperBench,
  REAL_LAB_BENCHES,
} from '../src/index.js';

test('LAB-31: two-axis line moves the real steppers and matches requested endpoint', () => {
  assert.equal(REAL_LAB_BENCHES['LAB-31'].factory, 'createLab31CncStepperBench');
  const bench = createLab31CncStepperBench();
  assert.ok(bench.board instanceof BoardImpl);
  const parts = bench.circuit.parts;
  assert.equal(parts.filter((p) => p.kind === 'stepper').length, 2);
  assert.equal(parts.filter((p) => p.kind === 'h_bridge').length, 2);
  assert.equal(parts.filter((p) => p.kind === 'switch').length, 4);
  assert.equal(bench.readPosition().x, 0);
  assert.equal(bench.readPosition().y, 0);

  const move = bench.moveTo({ x: 7, y: 3 });
  assert.equal(move.done, true);
  assert.equal(move.halted, false);
  assert.equal(move.steps, 10);
  assert.deepEqual(move.planned, { x: 7, y: 3, total: 10 });
  assert.deepEqual(move.position, { x: 7, y: 3 });
  assert.equal(bench.board.getDeviceState('MX').stepCount, 7, 'stepper X hardware count');
  assert.equal(bench.board.getDeviceState('MY').stepCount, 3, 'stepper Y hardware count');
  assert.ok(Math.abs(bench.board.getDeviceState('MX').angle - 7 * 1.8) < 1e-6);
  assert.ok(Math.abs(bench.board.getDeviceState('MY').angle - 3 * 1.8) < 1e-6);

  const reverse = bench.moveTo({ x: 2, y: -1 });
  assert.equal(reverse.done, true);
  assert.deepEqual(reverse.position, { x: 2, y: -1 });
  assert.equal(reverse.steps, Math.abs(2 - 7) + Math.abs(-1 - 3));
  assert.equal(bench.board.getDeviceState('MX').stepCount, 2);
  assert.equal(bench.board.getDeviceState('MY').stepCount, -1);
});

test('LAB-31: active limit switches stop motion toward the limit and allow retreat', () => {
  const bench = createLab31CncStepperBench();
  bench.moveTo({ x: 2, y: 0 });
  const limits = bench.setLimit('xMax', true);
  assert.equal(limits.xMax, true);
  assert.equal(limits.xMin, false);

  const blocked = bench.pulse('x', 1);
  assert.equal(blocked.moved, false);
  assert.equal(blocked.halted, true);
  assert.equal(blocked.reason, 'limit:xMax');
  assert.deepEqual(blocked.position, { x: 2, y: 0 });
  assert.equal(bench.board.getDeviceState('MX').stepCount, 2, 'phase is not advanced at the limit');

  const retreat = bench.pulse('x', -1);
  assert.equal(retreat.moved, true);
  assert.deepEqual(retreat.position, { x: 1, y: 0 });

  // The other axis is still allowed while X max is held.
  const yMove = bench.pulse('y', 1);
  assert.equal(yMove.moved, true);
  assert.deepEqual(yMove.position, { x: 1, y: 1 });

  bench.setLimit('xMax', false);
  const allowed = bench.pulse('x', 1);
  assert.equal(allowed.moved, true);
  assert.deepEqual(allowed.position, { x: 2, y: 1 });

  bench.setLimit('yMax', true);
  const move = bench.moveTo({ x: 2, y: 5 });
  assert.equal(move.halted, true);
  assert.equal(move.haltReason, 'limit:yMax');
  assert.deepEqual(move.position, { x: 2, y: 1 });
  assert.match(move.events.at(-1).reason, /limit:yMax/);

  assert.throws(() => bench.setLimit('zMax', true), /unknown limit/);
  assert.throws(() => bench.setLimit('xMax', 1), /must be boolean/);
  assert.throws(() => bench.pulse('z', 1), /axis/);
  assert.throws(() => bench.moveTo({ x: 1.5, y: 0 }), /safe integer/);
});
