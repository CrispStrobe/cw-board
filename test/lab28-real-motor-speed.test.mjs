// LAB-28: real dc_motor_encoder + h_bridge speed bench on BoardImpl, with
// physical encoder feedback switches and a PI loop reading decoded edges.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import {
  createLab28MotorSpeedBench,
  REAL_LAB_BENCHES,
} from '../src/index.js';

test('LAB-28: open-loop duty sag under load and reverse encoder direction use real motor/bridge parts', () => {
  assert.equal(REAL_LAB_BENCHES['LAB-28'].factory, 'createLab28MotorSpeedBench');
  const bench = createLab28MotorSpeedBench();
  assert.ok(bench.board instanceof BoardImpl);
  const kinds = bench.circuit.parts.map((p) => p.kind);
  for (const kind of ['dc_motor_encoder', 'h_bridge', 'switch', 'resistor', 'mcu']) {
    assert.ok(kinds.includes(kind), `circuit contains ${kind}`);
  }
  assert.ok(bench.board.getWarnings().length === 0, JSON.stringify(bench.board.getWarnings()));

  bench.setLoadTorque(0.002);
  bench.setDrive(0.5, 'forward');
  const before = bench.advance(0.8);
  assert.ok(before.measuredOmega > 60, `light-load speed ${before.measuredOmega}`);
  assert.equal(before.motor.direction, 'forward');
  assert.ok(before.encoder.deviceCount > 0 && before.encoder.decodedCount > 0,
    'encoder and MCU-side decoder both count');
  const countsBefore = before.encoder.deviceCount;

  bench.setLoadTorque(0.01);
  const after = bench.advance(0.8);
  assert.ok(after.measuredOmega < before.measuredOmega - 15,
    `load step sags speed: ${before.measuredOmega} -> ${after.measuredOmega}`);
  assert.ok(after.encoder.deviceCount > countsBefore, 'motor still turns under load');
  assert.equal(after.motor.loadTorque, 0.01);

  const reverse = createLab28MotorSpeedBench();
  reverse.setDrive(0.5, 'reverse');
  const rev = reverse.advance(0.5);
  assert.ok(rev.measuredOmega < -60, `reverse measured speed ${rev.measuredOmega}`);
  assert.equal(rev.motor.direction, 'reverse');
  assert.ok(rev.encoder.deviceCount < 0 && rev.encoder.decodedCount < 0,
    'quadrature count runs backwards in reverse');
  assert.throws(() => reverse.setDrive(1.2), /0\.\.1/);
  assert.throws(() => reverse.setDrive(0.5, 'sideways'), /forward/);
});

test('LAB-28: closed-loop PI holds target across load, overspeeds when feedback is cut, and recovers', () => {
  const bench = createLab28MotorSpeedBench();
  bench.configureController({
    mode: 'closed', targetOmega: 50, kp: 0.01, ki: 0.15, dtSec: 0.02,
  });
  bench.setLoadTorque(0.002);
  let run = bench.runControlled(0.6);
  assert.ok(Math.abs(run.final.measuredOmega - 50) < 4,
    `light-load closed loop at ${run.final.measuredOmega}`);
  const lightDuty = run.final.drive.duty;
  const lightIntegral = run.final.controller.integral;
  assert.ok(lightDuty > 0.1 && lightDuty < 0.7);
  assert.ok(run.samples.length >= 20);

  bench.setLoadTorque(0.01);
  run = bench.runControlled(0.8);
  assert.ok(Math.abs(run.final.measuredOmega - 50) < 4,
    `loaded closed loop at ${run.final.measuredOmega}`);
  assert.ok(run.final.drive.duty > lightDuty,
    `controller raises duty under load: ${lightDuty} -> ${run.final.drive.duty}`);
  assert.ok(run.final.controller.integral > lightIntegral,
    'integral term increases to reject the load step');
  assert.equal(run.final.motor.direction, 'forward');

  // Open the physical feedback switches: the MCU-side pins fall low even
  // though the motor keeps spinning; the controller reads 0 and saturates.
  bench.disconnectFeedback();
  run = bench.runControlled(0.4);
  assert.equal(run.final.feedbackConnected, false);
  assert.equal(run.final.measuredOmega, 0);
  assert.equal(run.final.mcuPins.aVolts < 0.5, true, `ENC_A pulled low: ${run.final.mcuPins.aVolts}`);
  assert.equal(run.final.mcuPins.bVolts < 0.5, true, `ENC_B pulled low: ${run.final.mcuPins.bVolts}`);
  assert.equal(run.final.controller.output, 1, 'controller saturates at 100% duty');
  assert.equal(run.final.drive.duty, 1);
  assert.ok(run.final.motor.velocity > 100,
    `motor overspeeds on saturated drive: ${run.final.motor.velocity}`);

  bench.reconnectFeedback();
  run = bench.runControlled(0.8);
  assert.equal(run.final.feedbackConnected, true);
  assert.ok(Math.abs(run.final.measuredOmega - 50) < 4,
    `feedback reconnect recovers speed: ${run.final.measuredOmega}`);
  assert.equal(run.final.controller.saturated, false);
  assert.ok(run.final.drive.duty > 0 && run.final.drive.duty < 1);
  assert.ok(run.samples.some((s) => s.mcuPins.a || s.mcuPins.b),
    'connected encoder pins are visible on the MCU side again');
  assert.equal(run.final.motor.direction, 'forward');
});
