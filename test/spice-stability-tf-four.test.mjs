// SPICE-NOISE-PZ-STAB continuation: .tf / .sens DC small-signal, .four/THD+N
// harmonic distortion, and non-invasive Tian/Middlebrook loop stability.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { SpiceCircuit, SpiceParseError, parseSpiceNetlist } from '../src/spice-parser.js';
import { simulateSpice, analyzeLoopGain, analyzeStability } from '../src/spice-sim.js';
import {
  analyzeHarmonicDistortion, computeStabilityMargins, solveSpiceTf,
} from '../src/stability.js';

const NGSPICE = process.env.NGSPICE || 'ngspice';
const HAS_NGSPICE = spawnSync(NGSPICE, ['--version'], { encoding: 'utf8' }).status === 0;

function relativeClose(actual, expected, tol, label) {
  const scale = Math.max(Math.abs(expected), 1e-12);
  assert.ok(Number.isFinite(actual), `${label}: actual is not finite (${actual})`);
  assert.ok(Math.abs(actual - expected) / scale <= tol,
    `${label}: ${actual} vs ${expected} (rel ${Math.abs(actual - expected) / scale})`);
}

function parseNgspiceTf(stdout) {
  const out = {};
  for (const raw of stdout.split(/\r?\n/)) {
    const m = raw.trim().match(/^([A-Za-z0-9_#()]+)\s*=\s*([-+0-9.eE]+)$/);
    if (m) out[m[1]] = Number(m[2]);
  }
  return out;
}

function parseNgspiceFour(stdout, label) {
  const lines = stdout.split(/\r?\n/);
  const start = lines.findIndex((l) => l.includes(`Fourier analysis for ${label}:`));
  assert.ok(start >= 0, `ngspice Fourier section for ${label} present`);
  let thd = null;
  let harmonicCount = null;
  let gridSize = null;
  const harmonics = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (i > start + 3 && /^Fourier analysis for/.test(line)) break;
    const head = line.match(/^No\. Harmonics:\s*(\d+),\s*THD:\s*([-+0-9.eE]+)\s*%/);
    if (head) {
      harmonicCount = Number(head[1]);
      thd = Number(head[2]);
      const gs = line.match(/Gridsize:\s*(\d+)/);
      if (gs) gridSize = Number(gs[1]);
      continue;
    }
    const row = line.match(/^(\d+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)$/);
    if (row) {
      harmonics.push({
        harmonic: Number(row[1]),
        frequency: Number(row[2]),
        magnitude: Number(row[3]),
        phaseDeg: Number(row[4]),
        normalizedMagnitude: Number(row[5]),
        normalizedPhaseDeg: Number(row[6]),
      });
    }
  }
  return { thd, harmonicCount, gridSize, harmonics };
}

test('.tf/.sens/.four/.stb parse through netlist text and SpiceCircuit builder', () => {
  const deck = new SpiceCircuit('analysis syntax')
    .vsource('V1', 'in', '0', { dc: 10, ac: 1 })
    .resistor('R1', 'in', 'out', '1k')
    .resistor('R2', 'out', '0', '2k')
    .tf('v(out)', 'V1')
    .sens('v(out)', 'dc')
    .four(1000, 'v(out)', 'i(V1)')
    .stability({ element: 'R1', terminal: 'b', method: 'middlebrook', sweepType: 'oct', points: 5, fstart: 10, fstop: 1e4 })
    .tran('10u', '5m')
    .toNetlist();
  const parsed = parseSpiceNetlist(deck);
  assert.equal(parsed.analyses.length, 5);
  assert.deepEqual(parsed.analyses[0], {
    type: 'tf',
    output: { kind: 'v', pos: 'out', neg: '0', label: 'v(out)' },
    outputLabel: 'v(out)',
    source: 'V1',
    line: 5,
  });
  assert.equal(parsed.analyses[1].type, 'sens');
  assert.equal(parsed.analyses[1].mode, 'dc');
  assert.equal(parsed.analyses[1].output.kind, 'v');
  assert.equal(parsed.analyses[2].type, 'four');
  assert.equal(parsed.analyses[2].frequency, 1000);
  assert.deepEqual(parsed.analyses[2].outputs.map((o) => o.label), ['v(out)', 'i(V1)']);
  assert.deepEqual(parsed.analyses[3], {
    type: 'stability', directive: 'stb', element: 'R1', terminal: 'b',
    method: 'middlebrook', sweepType: 'oct', points: 5, fstart: 10, fstop: 10000,
    line: 8,
  });
  assert.equal(parsed.analyses[4].type, 'tran');

  // Defaults and alternative directive spellings.
  const parsed2 = parseSpiceNetlist(`alt directives
V1 in 0 DC 1
R1 in out 1k
R2 out 0 1k
.sens v(out)
.four 1k v(out)
.loopgain dec 10 1 1Meg
.stability R2 method=tian dec 4 1 1k
.end`);
  assert.equal(parsed2.analyses[0].mode, 'dc');
  assert.equal(parsed2.analyses[1].frequency, 1000);
  assert.equal(parsed2.analyses[2].type, 'stability');
  assert.equal(parsed2.analyses[2].directive, 'loopgain');
  assert.equal(parsed2.analyses[2].points, 10);
  assert.equal(parsed2.analyses[3].element, 'R2');
  assert.equal(parsed2.analyses[3].points, 4);

  assert.throws(() => parseSpiceNetlist('bad\n.tf v(out)\n.end'),
    (err) => err instanceof SpiceParseError && /\.tf requires/.test(err.message));
  assert.throws(() => parseSpiceNetlist('bad\n.tf bogus V1\n.end'),
    (err) => err instanceof SpiceParseError && /Unsupported \.tf output/.test(err.message));
  assert.throws(() => parseSpiceNetlist('bad\n.sens v(out) ac\n.end'),
    (err) => err instanceof SpiceParseError && /AC sensitivity is not supported/.test(err.message));
  assert.throws(() => parseSpiceNetlist('bad\n.four 1k\n.end'),
    (err) => err instanceof SpiceParseError && /\.four requires/.test(err.message));
  assert.throws(() => parseSpiceNetlist('bad\n.stb method=bogus dec 10 1 1k\n.end'),
    (err) => err instanceof SpiceParseError && /Unsupported stability method/.test(err.message));
});

test('.tf: voltage/current outputs, current input, differential output and impedances', async () => {
  const rc = `tf rc
.options temp=25 tnom=25
V1 in 0 DC 10
R1 in out 1k
R2 out 0 2k
.tf v(out) V1
.end`;
  const a = (await simulateSpice(rc)).tf;
  relativeClose(a.transferFunction, 2 / 3, 1e-6, 'RC transfer function');
  relativeClose(a.outputImpedance, 2000 / 3, 1e-5, 'RC output impedance');
  relativeClose(a.inputImpedance, 3000, 1e-5, 'RC input impedance');
  assert.equal(a.outputLabel, 'v(out)');
  assert.equal(a.inputSource, 'V1');
  relativeClose(a['output_impedance_at_v(out)'], 2000 / 3, 1e-5, 'named output impedance');
  relativeClose(a['v1#input_impedance'], 3000, 1e-5, 'named input impedance');

  const current = (await simulateSpice(`tf current
V1 in 0 DC 10
R1 in out 1k
R2 out 0 2k
.tf i(V1) V1
.end`)).tf;
  relativeClose(current.transferFunction, -1 / 3000, 1e-5, 'current output transfer');
  assert.equal(current.outputLabel, 'i(V1)');
  relativeClose(current.inputImpedance, 3000, 1e-5, 'current output circuit input impedance');
  relativeClose(current.outputImpedance, 3000, 1e-5, 'current output port impedance');

  const isrc = (await simulateSpice(`tf isrc
I1 0 in DC 1m
R1 in out 1k
R2 out 0 2k
.tf v(out) I1
.end`)).tf;
  relativeClose(isrc.transferFunction, 2000, 1e-5, 'current-source input transfer');
  relativeClose(isrc.inputImpedance, 3000, 1e-5, 'current-source input impedance');
  relativeClose(isrc.outputImpedance, 2000, 1e-5, 'current-source output impedance');

  const diff = (await simulateSpice(`tf diff
V1 in 0 DC 10
R1 in out 1k
R2 out 0 2k
.tf v(out,in) V1
.end`)).tf;
  relativeClose(diff.transferFunction, -1 / 3, 1e-6, 'differential transfer');
  relativeClose(diff.outputImpedance, 2000 / 3, 1e-5, 'differential output impedance');

  const vcvs = (await simulateSpice(`tf vcvs
V1 in 0 DC 1
R1 in out 1k
R2 out 0 1k
E1 out2 0 out 0 2
R3 out2 0 1k
.tf v(out2) V1
.end`)).tf;
  relativeClose(vcvs.transferFunction, 1, 1e-6, 'VCVS transfer');
  relativeClose(vcvs.outputImpedance, 0, 1e-5, 'ideal VCVS output impedance');
  relativeClose(vcvs.inputImpedance, 2000, 1e-5, 'VCVS input impedance');

  await assert.rejects(() => simulateSpice(`bad tf source
V1 in 0 DC 1
R1 in out 1k
R2 out 0 1k
.tf v(out) V9
.end`), /input source "V9" not found/);
  await assert.rejects(() => simulateSpice(`bad tf node
V1 in 0 DC 1
R1 in out 1k
R2 out 0 1k
.tf v(missing) V1
.end`), /node "missing" does not exist/);
});

test('.sens: RC, current output, controlled-source and op-amp DC sensitivities', async () => {
  const rc = (await simulateSpice(`sens rc
.options temp=25 tnom=25
V1 in 0 DC 10
R1 in out 1k
R2 out 0 2k
.sens v(out) dc
.end`)).sens;
  relativeClose(rc.nominal, 20 / 3, 1e-9, 'RC sens nominal');
  relativeClose(rc.sensitivities.V1, 2 / 3, 1e-4, 'dVout/dV1');
  relativeClose(rc.sensitivities.R1, -20 / 9000, 1e-4, 'dVout/dR1');
  relativeClose(rc.sensitivities.R2, 10 * 1000 / (3000 * 3000), 1e-4, 'dVout/dR2');
  relativeClose(rc.named.r1, rc.sensitivities.R1, 1e-12, 'ngspice-named r1');
  assert.equal(rc.elements.R1.parameter, 'ohms');
  relativeClose(rc.elements.R1.normalizedSensitivity, -1 / 3, 1e-4, 'normalized R1 sensitivity');

  const cur = (await simulateSpice(`sens cur
V1 in 0 DC 10
R1 in out 1k
R2 out 0 2k
.sens i(V1) dc
.end`)).sens;
  relativeClose(cur.nominal, -10 / 3000, 1e-9, 'i(V1) nominal');
  relativeClose(cur.sensitivities.V1, -1 / 3000, 1e-4, 'dI/dV1');
  relativeClose(cur.sensitivities.R1, 10 / (3000 * 3000), 1e-4, 'dI/dR1');
  relativeClose(cur.sensitivities.R2, 10 / (3000 * 3000), 1e-4, 'dI/dR2');

  const oa = (await simulateSpice(`sens opamp
V1 in 0 DC 1
R1 in inv 1k
Rf inv out 10k
E1 out 0 0 inv 1e5
.sens v(out) dc
.end`)).sens;
  const closed = -10 * 1e5 / (1e5 + 11);
  relativeClose(oa.nominal, closed, 1e-6, 'op-amp nominal');
  relativeClose(oa.sensitivities.V1, closed, 1e-4, 'op-amp dVout/dV1');
  relativeClose(oa.named.r1, 0.0099979, 1e-4, 'op-amp dVout/dR1');
  relativeClose(oa.named.rf, -0.00099979, 1e-4, 'op-amp dVout/dRf');
  assert.ok(Math.abs(oa.named.e1_gain) > 0 && Math.abs(oa.named.e1_gain) < 1e-7);

  // Current output must reference a voltage source.
  await assert.rejects(() => simulateSpice(`bad sens
V1 in 0 DC 1
R1 in out 1k
R2 out 0 1k
.sens i(R1) dc
.end`), /must reference a voltage source/);
});

test('analyzeHarmonicDistortion: sine reference phase, THD vs THD+N, raw samples', () => {
  const N = 200;
  const f = 10;
  const fs = N * f; // coherent one-period samples
  const times = Array.from({ length: N }, (_, i) => i / fs);
  const pure = times.map((t) => Math.sin(2 * Math.PI * f * t));
  const pureResult = analyzeHarmonicDistortion({ times, values: pure, frequencyHz: f, harmonics: 9, gridSize: N });
  relativeClose(pureResult.fundamentalMagnitude, 1, 1e-9, 'pure sine fundamental magnitude');
  assert.ok(Math.abs(pureResult.fundamentalPhaseDeg) < 1e-6, `pure sine phase ${pureResult.fundamentalPhaseDeg}`);
  assert.ok(pureResult.thd < 1e-9, `pure sine THD ${pureResult.thd}`);
  assert.ok(pureResult.thdPlusNoise < 1e-9, `pure sine THD+N ${pureResult.thdPlusNoise}`);
  assert.equal(pureResult.harmonics.length, 10);
  assert.equal(pureResult.harmonicCount, 10);

  // cos(t) is sin(t + 90°), so the sine-referenced phase is +90°.
  const cosResult = analyzeHarmonicDistortion({
    times,
    values: times.map((t) => Math.cos(2 * Math.PI * f * t)),
    frequencyHz: f,
    harmonics: 9,
  });
  relativeClose(cosResult.fundamentalPhaseDeg, 90, 1e-8, 'cosine phase');

  const distorted = times.map((t) => 0.5 + Math.sin(2 * Math.PI * f * t)
    + 0.1 * Math.sin(2 * Math.PI * 3 * f * t));
  // Include the raw-sample array entrypoint, including a one-period buffer.
  const raw = distorted.slice(0, N);
  const d = analyzeHarmonicDistortion(raw, { sampleRateHz: fs, frequencyHz: f, harmonics: 9, gridSize: N });
  relativeClose(d.fundamentalMagnitude, 1, 1e-6, 'distorted fundamental');
  relativeClose(d.harmonics[3].magnitude, 0.1, 1e-6, '3rd harmonic magnitude');
  assert.ok(Math.abs(d.harmonics[3].phaseDeg) < 1e-6, `3rd harmonic phase ${d.harmonics[3].phaseDeg}`);
  relativeClose(d.thd, 10, 1e-6, 'THD percent');
  relativeClose(d.thdFraction, 0.1, 1e-6, 'THD fraction');
  assert.ok(d.thdPlusNoise >= d.thd - 1e-9, 'THD+N includes THD');
  relativeClose(d.dc, 0.5, 1e-6, 'DC component');

  // Energy above the requested harmonic range (a 50th harmonic, still within
  // Nyquist of the 200-sample grid) is excluded from THD but included in
  // THD+N, which measures all non-fundamental AC energy.
  const withTone = times.map((t) => Math.sin(2 * Math.PI * f * t)
    + 0.05 * Math.sin(2 * Math.PI * 50 * f * t));
  const mixed = analyzeHarmonicDistortion({ times, values: withTone, frequencyHz: f, harmonics: 9, gridSize: 200 });
  assert.ok(mixed.thd < 0.1, `out-of-range tone should not enter THD (${mixed.thd})`);
  assert.ok(mixed.thdPlusNoise > 4.5 && mixed.thdPlusNoise < 5.5,
    `out-of-range tone THD+N expected ~5%, got ${mixed.thdPlusNoise}`);

  // Typed array input is accepted too.
  const typed = analyzeHarmonicDistortion(Float64Array.from(raw), {
    sampleRateHz: fs, frequencyHz: f, harmonics: 9, gridSize: N,
  });
  relativeClose(typed.thd, 10, 1e-6, 'typed-array THD');
});

test('.four: deferred transient ordering, multiple outputs, THD+N and errors', async () => {
  // `.four` appears before `.tran` intentionally.
  const deck = `four rc
.options temp=25 tnom=25
V1 in 0 DC 0 SIN(0 1 1k)
R1 in out 1k
C1 out 0 100n
.four 1k v(out) v(in) i(V1)
.tran 10u 5m
.end`;
  const res = await simulateSpice(deck);
  const four = res.four;
  assert.ok(four, '.four result present');
  assert.equal(four.frequencyHz, 1000);
  assert.deepEqual(four.outputLabels, ['v(out)', 'v(in)', 'i(V1)']);
  assert.equal(four.harmonicCount, 10);
  assert.equal(four.harmonics.length, 10);
  assert.equal(four.maxHarmonic, 9);
  const out = four.outputs['v(out)'];
  const input = four.outputs['v(in)'];
  const source = four.outputs['i(V1)'];
  assert.ok(out && input && source);
  const expectedMag = 1 / Math.sqrt(1 + (2 * Math.PI * 1000 * 1000 * 100e-9) ** 2);
  relativeClose(out.fundamentalMagnitude, expectedMag, 0.01, '.four RC fundamental');
  relativeClose(out.fundamentalPhaseDeg, -Math.atan(2 * Math.PI * 1000 * 1000 * 100e-9) * 180 / Math.PI, 0.02, '.four RC phase');
  relativeClose(input.fundamentalMagnitude, 1, 0.01, '.four input fundamental');
  assert.ok(Math.abs(input.fundamentalPhaseDeg) < 1, 'input sine phase near zero');
  assert.ok(source.fundamentalMagnitude > 0, 'source current fundamental recorded');
  assert.ok(out.thdPlusNoise >= out.thd - 1e-9, 'THD+N includes THD');
  relativeClose(four.thd, out.thd, 1e-12, 'top-level single-output THD alias');
  relativeClose(four.fundamentalMagnitude, out.fundamentalMagnitude, 1e-12, 'top-level fundamental alias');

  await assert.rejects(() => simulateSpice(`four no tran
V1 in 0 DC 0 SIN(0 1 1k)
R1 in out 1k
R2 out 0 1k
.four 1k v(out)
.end`), /\.four requires a \.tran/);
  await assert.rejects(() => simulateSpice(`four too short
V1 in 0 DC 0 SIN(0 1 100)
R1 in out 1k
R2 out 0 1k
.tran 10u 5m
.four 100 v(out)
.end`), /shorter than one fundamental period/);
});

test('loop gain: Tian/Middlebrook VCVS loop matches analytic A*beta and is non-invasive', async () => {
  const A = 1e5;
  const deck = `* vcvs loop
V1 in 0 DC 0
Rin in inv 1k
Rf inv out 10k
E1 out 0 0 inv ${A}
.op
.stb dec 5 100 1Meg
.end`;
  const res = await simulateSpice(deck);
  const st = res.stability;
  assert.ok(st && res.loopGain === st, 'stability and loopGain aliases present');
  assert.equal(st.injection.element, 'Rf');
  assert.equal(st.injection.nonInvasive, true);
  assert.equal(st.injection.dcLoopClosed, true);
  const expected = A * (1 / 11) * -1 * -1; // negative-feedback return ratio = A*Rin/(Rin+Rf)
  relativeClose(st.dcGain, expected, 1e-5, 'VCVS loop DC gain');
  for (let i = 0; i < st.frequencies.length; i++) {
    relativeClose(st.tian[i].magnitude, expected, 1e-6, `Tian magnitude @ ${st.frequencies[i]}`);
    relativeClose(st.middlebrook[i].magnitude, expected, 1e-6, `Middlebrook magnitude @ ${st.frequencies[i]}`);
    assert.ok(Math.abs(st.tian[i].phaseDeg) < 1e-6);
    assert.ok(Math.abs(st.middlebrook[i].phaseDeg) < 1e-6);
  }
  // `.op` remains the unbroken DC operating point; probes only touch AC.
  assert.ok(res.op && res.op.converged);
  relativeClose(res.op.nodeVoltages.out, 0, 1e-12, 'DC output unbroken');
  const direct = analyzeLoopGain(deck, { points: 5, fstart: 100, fstop: 1e6 });
  relativeClose(direct.dcGain, expected, 1e-5, 'analyzeLoopGain DC gain');
  assert.equal(analyzeStability, analyzeLoopGain);
});

test('loop gain: single-pole phase margin and multi-pole gain margin match analytic fixture', () => {
  const A = 1e5;
  const Rf = 10e3;
  const Rg = 1e3;
  const C = 100e-9;
  const beta0 = Rg / (Rf + Rg);
  const poleHz = 1 / (2 * Math.PI * (Rg * Rf / (Rg + Rf)) * C);
  const crossover = A * beta0 * poleHz;
  const deck = `* single pole loop
V1 inp 0 DC 0
E1 out 0 inp inv ${A}
Rf out inv ${Rf}
Rg inv 0 ${Rg}
Cg inv 0 ${C}
.end`;
  const r = analyzeLoopGain(deck, {
    element: 'Rf', terminal: 'b', points: 30, fstart: 1, fstop: 1e8,
  });
  assert.equal(r.injection.element, 'Rf');
  // Analytic T(s) = A*beta0/(1+j f/poleHz)
  let maxErr = 0;
  for (let i = 0; i < r.frequencies.length; i++) {
    const f = r.frequencies[i];
    const mag = A * beta0 / Math.hypot(1, f / poleHz);
    const phase = -Math.atan(f / poleHz) * 180 / Math.PI;
    const ter = r.tian[i];
    const mer = r.middlebrook[i];
    assert.ok(Math.abs(ter.magnitude - mag) / mag < 1e-6, `Tian mag @ ${f}`);
    assert.ok(Math.abs(mer.magnitude - mag) / mag < 1e-6, `MB mag @ ${f}`);
    assert.ok(Math.abs(ter.phaseDeg - phase) < 1e-4, `Tian phase @ ${f}`);
    assert.ok(Math.abs(mer.phaseDeg - phase) < 1e-4, `MB phase @ ${f}`);
    maxErr = Math.max(maxErr,
      Math.hypot(ter.re - mer.re, ter.im - mer.im) / Math.max(ter.magnitude, 1e-30));
  }
  assert.ok(maxErr < 1e-6, `Tian/Middlebrook agree (${maxErr})`);
  relativeClose(r.unityGainFrequencyHz, crossover, 0.01, 'unity-gain crossover');
  assert.ok(r.phaseMarginDeg > 89 && r.phaseMarginDeg < 91, `PM ~90°, got ${r.phaseMarginDeg}`);
  assert.equal(r.gainMarginDb, null, 'single-pole has no -180° phase crossover');
  assert.equal(r.gainMargin, null);
  assert.equal(r.stable, true);
  assert.equal(r.margins.phaseMarginDeg, r.phaseMarginDeg);

  // Three-pole ladder: lower gain is stable with positive gain margin; higher
  // gain crosses -180° while |T| > 1 and reports negative margins.
  const ladder = (gain) => `* three pole ladder
V1 inp 0 DC 0
E1 out 0 inp inv ${gain}
R1 out m1 10k
C1 m1 0 10n
R2 m1 m2 10k
C2 m2 0 10n
R3 m2 inv 10k
C3 inv 0 10n
R4 inv 0 1k
.end`;
  const stable = analyzeLoopGain(ladder(100), {
    element: 'R3', terminal: 'b', points: 100, fstart: 1, fstop: 1e8,
  });
  assert.equal(stable.stable, true);
  assert.ok(stable.phaseMarginDeg > 60 && stable.phaseMarginDeg < 70, `stable PM ${stable.phaseMarginDeg}`);
  assert.ok(stable.gainMarginDb > 15 && stable.gainMarginDb < 17, `stable GM ${stable.gainMarginDb}`);
  assert.ok(stable.gainMarginFrequencyHz > 9e3 && stable.gainMarginFrequencyHz < 12e3);
  assert.ok(stable.unityGainFrequencyHz > 3e3 && stable.unityGainFrequencyHz < 4e3);

  const unstable = analyzeLoopGain(ladder(1e5), {
    element: 'R3', terminal: 'b', points: 100, fstart: 1, fstop: 1e8,
  });
  assert.equal(unstable.stable, false);
  assert.ok(unstable.phaseMarginDeg < 0, `negative PM ${unstable.phaseMarginDeg}`);
  assert.ok(unstable.gainMarginDb < 0, `negative GM ${unstable.gainMarginDb}`);
  // Both injection methods stay consistent on the multi-pole loop.
  for (let i = 0; i < unstable.frequencies.length; i++) {
    const t = unstable.tian[i], m = unstable.middlebrook[i];
    assert.ok(Math.hypot(t.re - m.re, t.im - m.im) / Math.max(t.magnitude, 1e-30) < 1e-5,
      `multi-pole Tian/MB mismatch @ ${unstable.frequencies[i]}`);
  }
});

test('computeStabilityMargins and loop-gain errors', async () => {
  const f = [1, 10, 100, 1000];
  // Magnitude crosses unity at 100 Hz; phase there is -120 deg => PM = 60.
  // Phase crosses -180 at 1000 Hz; magnitude 0.5 => GM = +6.02 dB.
  const rows = [
    { magnitude: 10, phaseDeg: 0 },
    { magnitude: 5, phaseDeg: -60 },
    { magnitude: 1, phaseDeg: -120 },
    { magnitude: 0.5, phaseDeg: -180 },
  ];
  const m = computeStabilityMargins(f, rows);
  assert.equal(m.unityGainFrequencyHz, 100);
  assert.equal(m.phaseMarginDeg, 60);
  assert.ok(Math.abs(m.gainMarginDb - 20 * Math.log10(2)) < 1e-9);
  assert.equal(m.gainMarginFrequencyHz, 1000);
  assert.equal(m.stable, true);

  const rd = `* no element
V1 in 0 DC 0
R1 in out 1k
R2 out 0 1k`;
  assert.throws(() => analyzeLoopGain(`${rd}\n.end`, { element: 'NOPE' }), /not found/);
  await assert.rejects(() => simulateSpice(`${rd}\n.stb element=NOPE dec 10 1 1k\n.end`),
    /not found/);
});

test('ngspice oracle: .tf and .sens agree on RC, VCVS and BJT fixtures within 1%', {
  skip: HAS_NGSPICE ? false : 'ngspice is not installed',
}, async () => {
  const fixtures = [
    ['RC divider', `V1 in 0 DC 10
R1 in out 1k
R2 out 0 2k
.tf v(out) V1
.end`],
    ['RC current output', `V1 in 0 DC 10
R1 in out 1k
R2 out 0 2k
.tf i(V1) V1
.end`],
    ['VCVS amplifier', `V1 in 0 DC 1
R1 in inv 1k
Rf inv out 10k
E1 out 0 0 inv 1e5
.tf v(out) V1
.end`],
    ['BJT stage', `VCC vcc 0 DC 10
VIN in 0 DC 0.65
Rin in b 10k
Rf c b 100k
Rc vcc c 2k
Re 0 e 100
Q1 c b e QMOD
.model QMOD NPN(IS=1e-14 BF=100 NF=1 VAF=100 RB=10 RC=5)
.tf v(c) VIN
.end`],
  ];
  for (const [label, body] of fixtures) {
    const ng = spawnSync(NGSPICE, ['-n', '-b'], { input: `${label} oracle\n${body}\n`, encoding: 'utf8' });
    assert.equal(ng.status, 0, `${label}: ${ng.stderr || ng.stdout}`);
    const ref = parseNgspiceTf(ng.stdout);
    const ours = (await simulateSpice(`${label}\n${body}`)).tf;
    relativeClose(ours.transferFunction, ref.transfer_function, 0.01, `${label} transfer_function`);
    for (const [key, value] of Object.entries(ref)) {
      if (key === 'transfer_function') continue;
      if (key.startsWith('output_impedance_at_')) {
        relativeClose(ours.outputImpedance, value, 0.01, `${label} ${key}`);
      } else if (key.endsWith('#input_impedance')) {
        relativeClose(ours.inputImpedance, value, 0.01, `${label} ${key}`);
      } else if (key.endsWith('#output_impedance')) {
        relativeClose(ours.outputImpedance, value, 0.01, `${label} ${key}`);
      }
    }
  }

  // .sens oracle via ngspice control mode (batch .sens needs the control card).
  const sensRc = `sens rc
.options temp=25 tnom=25
V1 in 0 DC 10
R1 in out 1k
R2 out 0 2k`;
  const ngSens = spawnSync(NGSPICE, ['-n', '-b'], {
    input: `${sensRc}\n.control\nop\nsens v(out) dc\nprint all\n.endc\n.end\n`,
    encoding: 'utf8',
  });
  assert.equal(ngSens.status, 0, ngSens.stderr || ngSens.stdout);
  const refSens = {};
  for (const raw of ngSens.stdout.split(/\r?\n/)) {
    const m = raw.trim().match(/^([a-z][a-z0-9_]*)\s*=\s*([-+0-9.eE]+)$/i);
    if (m && ['r1', 'r2', 'v1'].includes(m[1].toLowerCase())) refSens[m[1].toLowerCase()] = Number(m[2]);
  }
  assert.equal(Object.keys(refSens).length, 3, 'ngspice returned RC sensitivities');
  const oursSens = (await simulateSpice(`${sensRc}\n.sens v(out) dc\n.end`)).sens;
  for (const [k, v] of Object.entries(refSens)) {
    relativeClose(oursSens.named[k], v, 0.01, `sens ${k}`);
  }
});

test('ngspice oracle: .four harmonics and THD agree on RC and diode-clipper fixtures within 1%', {
  skip: HAS_NGSPICE ? false : 'ngspice is not installed',
}, async () => {
  const rc = `four rc
.options temp=25 tnom=25
V1 in 0 DC 0 SIN(0 1 1k)
R1 in out 1k
C1 out 0 100n
.tran 10u 5m
.four 1k v(out)
.end`;
  const ngRc = spawnSync(NGSPICE, ['-n', '-b'], { input: rc, encoding: 'utf8' });
  assert.equal(ngRc.status, 0, ngRc.stderr || ngRc.stdout);
  const refRc = parseNgspiceFour(ngRc.stdout, 'v(out)');
  assert.equal(refRc.harmonics.length, 10);
  assert.equal(refRc.gridSize, 200);
  const oursRc = (await simulateSpice(rc)).four;
  assert.equal(oursRc.harmonics.length, refRc.harmonics.length);
  const refFund = refRc.harmonics[1];
  relativeClose(oursRc.fundamentalMagnitude, refFund.magnitude, 0.01, 'RC .four fundamental magnitude');
  assert.ok(Math.abs(oursRc.fundamentalPhaseDeg - refFund.phaseDeg) < 0.5,
    `RC .four phase ${oursRc.fundamentalPhaseDeg} vs ${refFund.phaseDeg}`);
  assert.ok(oursRc.thdPlusNoise >= oursRc.thd - 1e-9);

  // Nonlinear diode clipper: nonzero harmonics and THD.
  const diode = `four diode
V1 in 0 DC 0 SIN(0 1 1k)
R1 in out 1k
D1 out 0 DMOD
.model DMOD D(IS=1e-14 N=1)
.tran 10u 5m
.four 1k v(out)
.end`;
  const ngDiode = spawnSync(NGSPICE, ['-n', '-b'], { input: diode, encoding: 'utf8' });
  assert.equal(ngDiode.status, 0, ngDiode.stderr || ngDiode.stdout);
  const refDiode = parseNgspiceFour(ngDiode.stdout, 'v(out)');
  const oursDiode = (await simulateSpice(diode)).four;
  relativeClose(oursDiode.thd, refDiode.thd, 0.01, 'diode .four THD');
  relativeClose(oursDiode.fundamentalMagnitude, refDiode.harmonics[1].magnitude, 0.01, 'diode fundamental');
  for (const h of [2, 3]) {
    relativeClose(oursDiode.harmonics[h].magnitude, refDiode.harmonics[h].magnitude, 0.01,
      `diode harmonic ${h} magnitude`);
  }
  // The 4th harmonic is ~2% of the fundamental and is more sensitive to the
  // board's discrete Shockley junction law vs ngspice's expanded diode model.
  relativeClose(oursDiode.harmonics[4].magnitude, refDiode.harmonics[4].magnitude, 0.02,
    'diode harmonic 4 magnitude');
  relativeClose(oursDiode.harmonics[2].normalizedMagnitude,
    refDiode.harmonics[2].normalizedMagnitude, 0.01, 'diode normalized 2nd harmonic');
  assert.ok(oursDiode.thdPlusNoise >= oursDiode.thd - 1e-9);
});
