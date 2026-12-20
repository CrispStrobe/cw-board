// LAB-25: real op-amp + R + C MNA first-order decay bench on BoardImpl.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import {
  createLab25FirstOrderBench,
  REAL_LAB_BENCHES,
} from '../src/index.js';

test('LAB-25: op-amp + R + C integrator decays against the analytic solution at two profiles', () => {
  assert.equal(REAL_LAB_BENCHES['LAB-25'].factory, 'createLab25FirstOrderBench');
  const outputs = [];
  for (const maxStepSec of [1e-4, 5e-5]) {
    const bench = createLab25FirstOrderBench({
      timeConstantSec: 0.002,
      initialVolts: 1.0,
      transientProfile: { id: 'interactive-v2', options: { maxStepSec } },
    });
    assert.ok(bench.board instanceof BoardImpl);
    const kinds = bench.circuit.parts.map((p) => p.kind);
    assert.ok(kinds.includes('opamp'), 'real op-amp part');
    assert.ok(kinds.includes('resistor'), 'R feedback/input parts');
    assert.ok(kinds.includes('capacitor'), 'C feedback part');
    assert.ok(bench.capacitanceFarads > 0);

    const atTau = bench.advance(0.002);
    assert.ok(Math.abs(atTau.timeSec - 0.002) < 1e-12);
    assert.ok(Math.abs(atTau.outputVolts - Math.exp(-1)) < 0.001,
      `one tau ${atTau.outputVolts} vs ${Math.exp(-1)}`);
    const atTwoTau = bench.advance(0.002);
    const analyticTwo = Math.exp(-2);
    assert.ok(Math.abs(atTwoTau.outputVolts - analyticTwo) < 0.001,
      `two tau ${atTwoTau.outputVolts} vs ${analyticTwo}`);
    assert.ok(Math.abs(atTwoTau.capacitorVolts - atTwoTau.outputVolts) < 0.001,
      'summing node is virtual ground, so CF stores the output voltage');
    outputs.push({
      maxStepSec,
      error: Math.abs(atTwoTau.outputVolts - bench.analyticVoltageAt(atTwoTau.timeSec)),
    });
  }
  assert.ok(outputs.every((o) => o.error < 5e-5), JSON.stringify(outputs));
  assert.ok(outputs[1].error < outputs[0].error,
    `halving max step shrinks error: ${JSON.stringify(outputs)}`);
});

test('LAB-25: input step also drives the real op-amp integrator', () => {
  const bench = createLab25FirstOrderBench({
    timeConstantSec: 0.002,
    initialVolts: 0,
    inputVolts: 1.0,
    railLow: -5,
    railHigh: 5,
  });
  assert.ok(bench.board instanceof BoardImpl);
  const oneTau = bench.advance(0.002);
  const expected = -1 + Math.exp(-1);
  assert.ok(Math.abs(oneTau.outputVolts - expected) < 0.002,
    `input step at one tau: ${oneTau.outputVolts} vs ${expected}`);
  assert.ok(Math.abs(oneTau.outputVolts - bench.analyticVoltageAt(oneTau.timeSec)) < 0.002);
});

test('LAB-25: a fresh bench rejects an initial voltage outside its rails', () => {
  assert.throws(() => createLab25FirstOrderBench({ initialVolts: 5, railLow: 0, railHigh: 3.3 }),
    /within the op-amp rails/);
  assert.throws(() => createLab25FirstOrderBench({ timeConstantSec: 0 }), /positive/);
});
