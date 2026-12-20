// SPICE-MC-FMEA: deterministic seeded Monte Carlo, worst-case tolerance,
// temperature x supply corners, single-fault open/short FMEA and derating.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSpiceNetlist,
  simulateSpice,
} from '../src/index.js';
import {
  createSeededRng,
  runMonteCarlo,
  runWorstCase,
  runTemperatureSupplyCorners,
  runFmea,
  runDerating,
  runSpiceMcFmea,
} from '../src/spice-mc-fmea.js';

const DIVIDER = `* tolerant divider
V1 in 0 DC 10 AC 1
R1 in out 1k
R2 out 0 2k
C1 out 0 1u
.op
.measure op vout FIND v(out) AT=0
.end`;

const DIODE = `* diode temperature / datasheet-parameter fixture
V1 in 0 DC 5
R1 in out 1k
D1 out 0 DMOD
.model DMOD D (IS=1e-14 N=1.5)
.measure op vout FIND v(out) AT=0
.end`;

test('seeded PRNG and Monte Carlo are bit-identical across runs', async () => {
  const a = createSeededRng(1234);
  const b = createSeededRng(1234);
  const seqA = Array.from({ length: 12 }, () => a.next());
  const seqB = Array.from({ length: 12 }, () => b.next());
  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, Array.from({ length: 12 }, () => createSeededRng(99).next()));
  const normalA = createSeededRng('seed-a');
  const normalB = createSeededRng('seed-a');
  assert.deepEqual(
    Array.from({ length: 6 }, () => normalA.normal()),
    Array.from({ length: 6 }, () => normalB.normal()),
  );

  const options = {
    seed: 20261219,
    runs: 18,
    tolerances: {
      R1: { relative: 0.05 },
      R2: { relative: 0.05, distribution: 'uniform' },
    },
    limits: { vout: { min: 6.45, max: 6.9 } },
  };
  const first = await runMonteCarlo(DIVIDER, options);
  const second = await runMonteCarlo(DIVIDER, options);

  assert.deepEqual(first, second, 'same seed and options reproduce bit-identically');
  assert.equal(first.count, 18);
  assert.equal(first.runs.length, 18);
  assert.equal(first.samples, first.runs);
  assert.equal(first.metricNames.includes('vout'), true);
  assert.equal(first.baseline.metrics.vout, 10 * 2000 / 3000);
  assert.ok(first.yield >= 0 && first.yield <= 1);
  assert.equal(first.yieldFraction, first.yield);
  assert.equal(first.passed + first.failed, first.count);
  assert.ok(first.statistics.vout.mean > 6.4 && first.statistics.vout.mean < 6.9);
  assert.ok(first.statistics.vout.stddev > 0);
  // Increasing R1 lowers vout = 10*R2/(R1+R2); increasing R2 raises it.
  assert.ok(first.sensitivity.vout.R1 < 0);
  assert.ok(first.sensitivity.vout.R2 > 0);
  assert.ok(first.sensitivityDetail.vout.R1.slope < 0);
  // Nominal baseline passes a +-5% limit window around 6.667 V.
  assert.equal(first.baseline.passed, true);

  const differentSeed = await runMonteCarlo(DIVIDER, { ...options, seed: 7 });
  assert.notDeepEqual(
    first.runs.map((r) => r.parameters),
    differentSeed.runs.map((r) => r.parameters),
  );
});

test('Monte Carlo tolerances cover datasheet/model parameters and normal tails', async () => {
  const result = await runMonteCarlo(DIODE, {
    seed: 'model-run',
    runs: 12,
    tolerances: { 'DMOD.IS': { relative: 0.25, distribution: 'normal', sigma: 1e-15 } },
    limits: { vout: { min: 0.75, max: 1.15 } },
  });
  assert.deepEqual(result.variations.map((v) => v.key), ['DMOD.IS']);
  assert.equal(result.variations[0].kind, 'model');
  assert.equal(result.variations[0].nominal, 1e-14);
  for (const run of result.runs) {
    assert.equal(typeof run.parameters['DMOD.IS'], 'number');
    assert.ok(Number.isFinite(run.metrics.vout));
  }
  assert.ok(result.statistics.vout.mean > 0.8 && result.statistics.vout.mean < 1.2);
  assert.ok(result.yield > 0);
});

test('worst-case sweeps passives and datasheet params to true extreme corners', async () => {
  const passive = await runWorstCase(DIVIDER, {
    tolerances: {
      R1: { relative: 0.05 },
      R2: { relative: 0.05 },
    },
    limits: { vout: { min: 6.4, max: 6.95 } },
  });
  const vout = passive.metrics.vout;
  // vout = 10*R2/(R1+R2): max at R1 low, R2 high; min at R1 high, R2 low.
  assert.equal(vout.max.parameters.R1, 950);
  assert.equal(vout.max.parameters.R2, 2100);
  assert.ok(Math.abs(vout.max.value - 10 * 2100 / 3050) < 1e-9);
  assert.equal(vout.min.parameters.R1, 1050);
  assert.equal(vout.min.parameters.R2, 1900);
  assert.ok(Math.abs(vout.min.value - 10 * 1900 / 2950) < 1e-9);
  assert.equal(vout.max.passed, true);
  assert.equal(vout.min.passed, true);

  const model = await runWorstCase(DIODE, {
    tolerances: { 'DMOD.IS': { relative: 0.25 } },
  });
  const diodem = model.metrics.vout;
  assert.ok(diodem.max.value > model.baseline.metrics.vout);
  assert.ok(diodem.min.value < model.baseline.metrics.vout);
  // Raising IS raises diode current, lowering the forward drop.
  assert.equal(diodem.max.parameters['DMOD.IS'], 7.5e-15);
  assert.equal(diodem.min.parameters['DMOD.IS'], 1.25e-14);
  assert.equal(model.corners.length, 2);
});

test('temperature x supply corners form a real measured matrix', async () => {
  const temperatures = [0, 50, 100];
  const supplies = [
    { source: 'V1', value: 4 },
    { source: 'V1', value: 5 },
    { source: 'V1', value: 6 },
  ];
  const result = await runTemperatureSupplyCorners(DIODE, {
    temperatures,
    supplies,
    limits: { vout: { min: 0.8, max: 1.09 } },
  });
  assert.equal(result.corners.length, 9);
  assert.equal(result.rows, 3);
  assert.equal(result.columns, 3);
  assert.equal(result.total, 9);
  assert.equal(result.passed + result.failed, 9);
  assert.equal(result.corners[0].temperatureC, 0);
  assert.equal(result.corners[0].supplyVoltage, 4);
  // Diode forward drop falls with temperature (negative tempco) and rises
  // modestly with supply current.
  const at4 = result.corners.filter((c) => c.supplyVoltage === 4).map((c) => [c.temperatureC, c.metrics.vout]);
  assert.ok(at4[0][1] > at4[1][1] && at4[1][1] > at4[2][1]);
  assert.ok(result.failed > 0, 'extreme cold corner exceeds the 1.09 V window');
  // The same temperature option reaches direct simulateSpice() calls.
  const exact = await simulateSpice(DIODE.replace('.measure op', '.options temp=100\n.measure op'));
  const corner100 = result.corners.find((c) => c.temperatureC === 100 && c.supplyVoltage === 5);
  assert.ok(Math.abs(exact.measures.vout.value - corner100.metrics.vout) < 1e-12);
});

test('single-fault FMEA opens and shorts every eligible element', async () => {
  const result = await runFmea(DIVIDER, {
    limits: { vout: { min: 6.45, max: 6.9 } },
  });
  // V1, R1, R2, C1 each get open and short.
  assert.equal(result.faults.length, 8);
  assert.equal(result.summary.total, 8);
  assert.equal(result.summary.error, 0);
  assert.equal(result.summary.fail + result.summary.pass, 8);
  assert.equal(result.failures.length, result.summary.failed);
  assert.ok(result.failures.length >= 4);

  const find = (element, fault) => result.faults.find((f) => f.element === element && f.fault === fault);
  assert.equal(find('R1', 'open').failed, true);
  assert.equal(find('R1', 'open').status, 'fail');
  assert.equal(find('R1', 'open').metrics.vout < 1e-3, true);
  assert.equal(find('R1', 'short').metrics.vout > 9.9, true);
  assert.equal(find('R2', 'short').metrics.vout < 1e-3, true);
  // An open DC-blocking capacitor has no DC effect: fault passes.
  assert.equal(find('C1', 'open').status, 'pass');
  assert.equal(find('C1', 'open').failed, false);
  assert.equal(find('C1', 'short').failed, true);
  assert.ok(find('C1', 'short').changedMetrics.includes('vout'));
  assert.ok(find('C1', 'short').deltaMetrics.vout < 0);
  assert.ok(find('R1', 'short').severity === 'critical');
  assert.ok(find('C1', 'open').severity === 'none');
  assert.equal(find('V1', 'open').metrics.vout < 1e-3, true);
  assert.equal(find('V1', 'short').metrics.vout < 1e-3, true);

  // Explicit element filter restricts the sweep.
  const filtered = await runFmea(DIVIDER, { elements: ['R2'], faultTypes: ['short'], limits: { vout: { min: 6, max: 7 } } });
  assert.equal(filtered.faults.length, 1);
  assert.equal(filtered.faults[0].element, 'R2');
});

test('derating table measures per-part V/I/P and flags overstress accurately', async () => {
  const deck = `* derating overstress fixture
V1 in 0 DC 100
R1 in out 100
R2 out 0 100
C1 out 0 1u
D1 0 out DMOD
.model DMOD D (IS=1e-14 N=1)
.measure op vout FIND v(out) AT=0
.end`;
  const result = await runDerating(deck, {
    ratings: {
      R1: { maxPower: 0.5, maxVoltage: 50, deratingFactor: 0.8 },
      C1: { maxVoltage: 45 },
    },
  });
  const row = (id) => result.rows.find((r) => r.partId === id);
  const r1 = row('R1');
  assert.ok(Math.abs(r1.voltage - 50) < 0.2);
  assert.ok(Math.abs(r1.current - 0.5) < 0.01);
  assert.ok(Math.abs(r1.power - 25) < 0.5);
  assert.equal(r1.overStress, true);
  assert.equal(r1.status, 'overstress');
  assert.ok(r1.flags.some((f) => f.metric === 'power' && f.kind === 'overstress' && f.actual > f.rating));
  assert.ok(r1.flags.some((f) => f.metric === 'voltage' && f.kind === 'overstress'));

  const c1 = row('C1');
  assert.ok(Math.abs(c1.voltage - 50) < 0.2);
  assert.equal(c1.overStress, true);
  assert.ok(c1.flags.some((f) => f.metric === 'voltage'));

  const d1 = row('D1');
  assert.equal(typeof d1.current, 'number');
  assert.equal(typeof d1.power, 'number');
  assert.ok(d1.voltage > 0 && d1.voltage <= 50);

  assert.ok(result.violations.length >= 2);
  assert.ok(result.overstressed.some((r) => r.partId === 'R1'));
  assert.ok(result.overstressed.some((r) => r.partId === 'C1'));
  assert.equal(result.summary.overstress, result.overstressed.length);
  assert.equal(result.table, result.rows);

  // A mild part inside the derated envelope is reported as derated, not overstressed.
  const mild = await runDerating(`* mild
V1 in 0 DC 10
R1 in 0 100
.end`, { ratings: { R1: { maxPower: 1.2, deratingFactor: 0.8 } } });
  const m = mild.rows.find((r) => r.partId === 'R1');
  assert.ok(Math.abs(m.power - 1) < 1e-9);
  assert.equal(m.overStress, false);
  assert.equal(m.deratingViolation, true);
  assert.equal(m.status, 'derated');
});

test('runSpiceMcFmea orchestrates selected analyses without mutating input', async () => {
  const parsed = parseSpiceNetlist(DIVIDER);
  const before = JSON.stringify([parsed.elements, [...parsed.models], parsed.options]);
  const out = await runSpiceMcFmea(parsed, {
    seed: 11,
    runs: 4,
    tolerances: { R1: 0.02 },
    limits: { vout: { min: 6.3, max: 7.0 } },
    worstCase: true,
    temperatures: [25, 85],
    supplies: [10],
    supplySource: 'V1',
    fmea: true,
    elements: ['R1'],
    faultTypes: ['short'],
    ratings: { R1: { maxPower: 1 } },
  });
  const after = JSON.stringify([parsed.elements, [...parsed.models], parsed.options]);
  assert.equal(after, before);
  assert.equal(out.monteCarlo.count, 4);
  assert.ok(out.worstCase.metrics.vout);
  assert.equal(out.corners.corners.length, 2);
  assert.equal(out.fmea.faults.length, 1);
  assert.equal(out.derating.rows.some((r) => r.partId === 'R1'), true);
});
