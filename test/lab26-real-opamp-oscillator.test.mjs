// LAB-26: three-op-amp + R + C MNA harmonic oscillator on BoardImpl.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import {
  createLab26HarmonicOscillatorBench,
  REAL_LAB_BENCHES,
} from '../src/index.js';

test('LAB-26: coupled op-amp integrators match period and phase for four cycles', () => {
  assert.equal(REAL_LAB_BENCHES['LAB-26'].factory, 'createLab26HarmonicOscillatorBench');
  const bench = createLab26HarmonicOscillatorBench({
    frequencyHz: 400,
    initialPositionVolts: 1.0,
    damping: 0,
  });
  assert.ok(bench.board instanceof BoardImpl);
  const kinds = bench.circuit.parts.map((p) => p.kind);
  assert.equal(kinds.filter((k) => k === 'opamp').length, 3, 'two integrators + one inverter');
  assert.ok(kinds.includes('capacitor') && kinds.includes('resistor'));
  assert.ok(Math.abs(bench.periodSec - 1 / 400) < 1e-12);

  let maxError = 0;
  const samplesPerCycle = 16;
  for (let cycle = 0; cycle < 4; cycle++) {
    for (let k = 1; k <= samplesPerCycle; k++) {
      const s = bench.advance(bench.periodSec / samplesPerCycle);
      const a = bench.analyticAt(s.timeSec);
      maxError = Math.max(
        maxError,
        Math.abs(s.positionVolts - a.positionVolts),
        Math.abs(s.velocityVolts - a.velocityVolts),
      );
      // Phase probes: quarters land at 0, -1, 0, +1 on position.
      if (k === samplesPerCycle / 4) {
        assert.ok(Math.abs(s.positionVolts) < 0.02, `quarter position ${s.positionVolts}`);
        assert.ok(Math.abs(s.velocityVolts + 1) < 0.02, `quarter velocity ${s.velocityVolts}`);
      }
    }
  }
  const end = bench.read();
  assert.ok(Math.abs(end.positionVolts - 1) < 0.02, `returns after four cycles: ${end.positionVolts}`);
  assert.ok(maxError < 0.01, `max position/velocity error ${maxError}`);
});

test('LAB-26: initial velocity shifts the phase and damping decays the envelope', () => {
  const shifted = createLab26HarmonicOscillatorBench({
    frequencyHz: 400,
    initialPositionVolts: 0,
    initialVelocityVolts: 1.0,
  });
  const a = shifted.advance(shifted.periodSec / 4);
  assert.ok(Math.abs(a.positionVolts - 1.0) < 0.01,
    `v0 phase gives x(T/4)=1: ${a.positionVolts}`);
  assert.ok(Math.abs(a.velocityVolts) < 0.01);

  // Start undamped, advance to the zero crossing at T/4, then add damping
  // feedback by changing the actual RD resistor on the board.
  const undamped = createLab26HarmonicOscillatorBench({ frequencyHz: 400, initialPositionVolts: 1 });
  const damped = createLab26HarmonicOscillatorBench({ frequencyHz: 400, initialPositionVolts: 1 });
  undamped.advance(undamped.periodSec / 4);
  damped.advance(damped.periodSec / 4);
  damped.setDamping(0.25);
  const u = undamped.advance(undamped.periodSec / 4);
  const d = damped.advance(damped.periodSec / 4);
  assert.ok(Math.abs(u.positionVolts + 1) < 0.02, `undamped peak ${u.positionVolts}`);
  assert.ok(Math.abs(d.positionVolts) < Math.abs(u.positionVolts) * 0.85,
    `damped peak ${d.positionVolts} is smaller than undamped ${u.positionVolts}`);
  assert.ok(Math.abs(d.positionVolts) > 0.55 && Math.abs(d.positionVolts) < 0.8,
    `damped quarter-cycle peak near exp(-0.25*pi/2) ~ 0.68, got ${d.positionVolts}`);

  const analyticDamped = createLab26HarmonicOscillatorBench({
    frequencyHz: 400, initialPositionVolts: 1, damping: 0.1,
  });
  let maxError = 0;
  for (let k = 1; k <= 32; k++) {
    const s = analyticDamped.advance(analyticDamped.periodSec / 16);
    const exact = analyticDamped.analyticAt(s.timeSec);
    maxError = Math.max(maxError, Math.abs(s.positionVolts - exact.positionVolts));
  }
  assert.ok(maxError < 0.01, `damped analytic error ${maxError}`);
  assert.ok(analyticDamped.read().positionVolts < 1, 'damped amplitude falls');
});
