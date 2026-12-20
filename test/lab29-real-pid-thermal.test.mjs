// LAB-29: PID + ThermalPlant closed loop through a real BoardImpl TMP36 sensor
// and a controlled heater resistor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { ThermalPlant } from '../src/devices/thermal-plant.js';
import { PidController } from '../src/pid-controller.js';
import {
  createLab29PidThermalBench,
  REAL_LAB_BENCHES,
} from '../src/index.js';

test('LAB-29: board heater/TMP36 plant settles at the setpoint and recovers from saturation', () => {
  assert.equal(REAL_LAB_BENCHES['LAB-29'].factory, 'createLab29PidThermalBench');
  const bench = createLab29PidThermalBench({
    gains: { kp: 0.05, ki: 0.05, kd: 0 },
    setpointC: 55,
    dtSec: 0.05,
  });
  assert.ok(bench.board instanceof BoardImpl);
  assert.ok(bench.plant instanceof ThermalPlant);
  assert.ok(bench.controller instanceof PidController);
  const kinds = bench.circuit.parts.map((p) => p.kind);
  assert.ok(kinds.includes('tmp36'), 'real TMP36 sensor part');
  assert.ok(kinds.includes('vsource') && kinds.includes('resistor'), 'controlled heater circuit');
  const initial = bench.readSensor();
  assert.ok(Math.abs(initial.volts - 0.75) < 0.01, `25 C TMP36 output ${initial.volts}`);
  assert.ok(Math.abs(initial.celsius - 25) < 1);

  const result = bench.run(6, { dt: 0.05 });
  assert.ok(result.samples.length === 120);
  assert.ok(result.saturationCount > 0, 'actuator starts saturated at full power');
  assert.equal(result.firstSaturationSec, 0.05);
  assert.ok(result.lastSaturationSec < result.settlingTimeSec,
    `leaves saturation (${result.lastSaturationSec}) before settling (${result.settlingTimeSec})`);
  assert.ok(result.settlingTimeSec > 0 && result.settlingTimeSec < 3,
    `settling time ${result.settlingTimeSec}`);
  assert.ok(result.overshoot < 0.01, `overshoot ${result.overshoot}`);
  assert.ok(result.steadyStateErrorC < 0.06, `steady-state error ${result.steadyStateErrorC}`);
  assert.ok(Math.abs(result.final.plantC - 55) < 0.15, `plant at ${result.final.plantC} C`);
  assert.ok(Math.abs(result.final.heaterCurrentA) > 0.005, 'real heater current flows');
  assert.ok(result.final.heaterDuty > 0.2 && result.final.heaterDuty < 0.4,
    `heater duty ${result.final.heaterDuty}`);
  assert.equal(result.final.saturated, false, 'controller is out of saturation at the end');
  for (const s of result.samples) {
    const measuredFromBoard = (s.sensorVolts - 0.5) / 0.01;
    assert.ok(Math.abs(measuredFromBoard - s.plantC) < 0.2,
      `board TMP36 tracks plant: ${measuredFromBoard} vs ${s.plantC}`);
    assert.ok(Number.isFinite(s.heaterPowerW) && s.heaterPowerW >= 0);
  }
});

test('LAB-29: two gain sets record different settling while both stay stable', () => {
  const conservative = createLab29PidThermalBench({
    gains: { kp: 0.05, ki: 0.05, kd: 0 },
  });
  const aggressive = createLab29PidThermalBench({
    gains: { kp: 0.15, ki: 0.15, kd: 0 },
  });
  const slow = conservative.run(6, { dt: 0.05 });
  const fast = aggressive.run(6, { dt: 0.05 });
  assert.ok(slow.saturationCount > 0 && fast.saturationCount > 0);
  assert.ok(slow.lastSaturationSec < slow.settlingTimeSec);
  assert.ok(fast.lastSaturationSec < fast.settlingTimeSec);
  assert.ok(fast.settlingTimeSec < slow.settlingTimeSec,
    `faster gain settles sooner: ${fast.settlingTimeSec} vs ${slow.settlingTimeSec}`);
  for (const run of [slow, fast]) {
    assert.ok(run.steadyStateErrorC < 0.06, `steady error ${run.steadyStateErrorC}`);
    assert.equal(run.final.saturated, false);
    assert.ok(run.final.command > 0 && run.final.command < 1);
    assert.ok(Math.abs(run.final.measuredC - 55) < 0.2);
  }

  const invalid = createLab29PidThermalBench();
  assert.throws(() => invalid.run(0), /positive/);
  assert.throws(() => createLab29PidThermalBench({ outputMin: 0, outputMax: 1.5 }), /within 0\.\.1/);
});
