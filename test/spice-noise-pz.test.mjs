// SPICE-NOISE-PZ-STAB initial slice: .noise spectral density/contributions/RMS
// and .pz s-plane poles/zeros on the real small-signal engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { SpiceCircuit, SpiceParseError, parseSpiceNetlist } from '../src/spice-parser.js';
import { simulateSpice, generateAcFrequencies } from '../src/spice-sim.js';

const NGSPICE = process.env.NGSPICE || 'ngspice';
const HAS_NGSPICE = spawnSync(NGSPICE, ['--version'], { encoding: 'utf8' }).status === 0;
const KB = 1.380649e-23;
const QE = 1.602176634e-19;
const TEMP_K = 298.15;

function relativeClose(actual, expected, tol, label) {
  const scale = Math.max(Math.abs(expected), 1e-30);
  assert.ok(Math.abs(actual - expected) / scale <= tol,
    `${label}: ${actual} vs ${expected} (rel ${Math.abs(actual - expected) / scale})`);
}

function parseNgspiceNoise(stdout) {
  const spectrum = [];
  const totals = [];
  let section = null;
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (/Noise Spectral Density Curves/.test(line)) { section = 'spec'; continue; }
    if (/Integrated Noise/.test(line)) { section = 'total'; continue; }
    if (!line || /^Index\b/.test(line) || /^-+$/.test(line)) continue;
    const cols = line.split(/\s+/).map(Number);
    if (cols.length === 4 && cols.every(Number.isFinite) && section === 'spec') {
      spectrum.push({ frequency: cols[1], onoise: cols[2], inoise: cols[3] });
    } else if (cols.length === 3 && cols.every(Number.isFinite) && section === 'total') {
      totals.push({ onoiseTotal: cols[1], inoiseTotal: cols[2] });
    }
  }
  return { spectrum, totals };
}

function parseNgspicePz(stdout) {
  const poles = [];
  const zeros = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const m = raw.trim().match(/^(pole|zero)\(\d+\)\s*=\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)/i);
    if (m) {
      const root = { re: Number(m[2]), im: Number(m[3]) };
      (m[1].toLowerCase() === 'pole' ? poles : zeros).push(root);
    }
  }
  return { poles, zeros };
}

function compareRootSets(actual, expected, label) {
  assert.equal(actual.length, expected.length, `${label} root count: ${JSON.stringify(actual)}`);
  const used = new Set();
  for (const exp of expected) {
    let best = -1;
    let bestErr = Infinity;
    for (let i = 0; i < actual.length; i++) {
      if (used.has(i)) continue;
      const act = actual[i];
      const scale = Math.max(1, Math.hypot(exp.re, exp.im));
      const err = Math.hypot(act.re - exp.re, act.im - exp.im) / scale;
      if (err < bestErr) { bestErr = err; best = i; }
    }
    assert.ok(best >= 0 && bestErr < 0.01, `${label} root ${JSON.stringify(exp)} missing (best ${bestErr})`);
    used.add(best);
  }
}

test('.noise and .pz parse and work through SpiceCircuit and parseSpiceNetlist', () => {
  const deck = new SpiceCircuit('analysis syntax')
    .vsource('V1', 'in', '0', { dc: 0, ac: 1 })
    .resistor('R1', 'in', 'out', '1k')
    .capacitor('C1', 'out', '0', '1u')
    .noise('V(out)', 'V1', 'dec', 10, 10, '10k')
    .pz('in', '0', 'out', '0', 'vol', 'pz')
    .toNetlist();
  const parsed = parseSpiceNetlist(deck);
  assert.equal(parsed.analyses.length, 2);
  assert.deepEqual(parsed.analyses[0], {
    type: 'noise', output: 'out', reference: '0', source: 'V1',
    sweepType: 'dec', points: 10, fstart: 10, fstop: 10000,
    ptsPerSummary: null, line: 5,
  });
  assert.deepEqual(parsed.analyses[1], {
    type: 'pz', inputPos: 'in', inputNeg: '0', outputPos: 'out', outputNeg: '0',
    outputMode: 'vol', mode: 'pz', line: 6,
  });
  assert.throws(() => parseSpiceNetlist('bad\n.noise v(out) V1 dec 10 10\n.end'),
    (err) => err instanceof SpiceParseError && /\.noise requires/.test(err.message));
  assert.throws(() => parseSpiceNetlist('bad\n.pz in 0 out 0 vol bogus\n.end'),
    (err) => err instanceof SpiceParseError && /Unsupported \.pz analysis type/.test(err.message));
});

test('.noise: RC thermal noise spectrum, input-referred density, contributions and RMS', async () => {
  const R = 1000;
  const C = 1e-6;
  const f0 = 1 / (2 * Math.PI * R * C);
  const deck = `RC noise analytic
.options temp=25 tnom=25
V1 in 0 DC 0 AC 1
R1 in out ${R}
C1 out 0 ${C}
.noise v(out) V1 dec 10 10 10k
.end`;
  const res = await simulateSpice(deck);
  const n = res.noise;
  assert.ok(n, 'noise result present');
  assert.equal(n.inputSource, 'V1');
  assert.equal(n.output, 'out');
  assert.equal(n.frequencies.length, 31);
  assert.deepEqual(n.frequencies, generateAcFrequencies('dec', 10, 10, 10000));
  const white = Math.sqrt(4 * KB * TEMP_K * R);
  for (let i = 0; i < n.frequencies.length; i++) {
    const freq = n.frequencies[i];
    const expectedOutput = white / Math.hypot(1, freq / f0);
    relativeClose(n.onoiseSpectrum[i], expectedOutput, 5e-3, `onoise at ${freq} Hz`);
    relativeClose(n.inoiseSpectrum[i], white, 5e-3, `inoise at ${freq} Hz`);
    assert.ok(n.contributions.R1);
    relativeClose(n.contributions.R1.onoiseSpectrum[i], expectedOutput, 5e-3,
      `R1 contribution at ${freq} Hz`);
  }
  // Integrated output RMS over the requested band (analytic vs dense grid).
  const exactOutput = Math.sqrt(4 * KB * TEMP_K * R * f0 *
    (Math.atan(10000 / f0) - Math.atan(10 / f0)));
  relativeClose(n.onoiseTotal, exactOutput, 5e-3, 'integrated output noise');
  const exactInput = white * Math.sqrt(10000 - 10);
  relativeClose(n.inoiseTotal, exactInput, 5e-3, 'integrated input noise');
  relativeClose(n.contributions.R1.onoiseTotal, exactOutput, 5e-3, 'R1 integrated contribution');
});

test('.noise: two resistors contribute independently and sum in power', async () => {
  const deck = `RC noise two resistors
.options temp=25 tnom=25
V1 in 0 DC 0 AC 1
R1 in out 1k
R2 out 0 2k
C1 out 0 1u
.noise v(out) V1 dec 10 10 10k
.end`;
  const res = await simulateSpice(deck);
  const n = res.noise;
  assert.deepEqual(Object.keys(n.contributions).sort(), ['R1', 'R2']);
  for (let i = 0; i < n.frequencies.length; i++) {
    const p1 = n.contributions.R1.onoiseSpectrum[i] ** 2;
    const p2 = n.contributions.R2.onoiseSpectrum[i] ** 2;
    relativeClose(Math.sqrt(p1 + p2), n.onoiseSpectrum[i], 1e-9, `power sum at ${n.frequencies[i]} Hz`);
  }
  assert.ok(n.contributions.R1.onoiseTotal > 0 && n.contributions.R2.onoiseTotal > 0);
});

test('.pz: RC lowpass, RC highpass, RLC resonance and active VCVS filter poles/zeros', async () => {
  const lowpass = await simulateSpice(`RC lowpass pz
V1 in 0 DC 0 AC 1
R1 in out 1k
C1 out 0 1u
.pz in 0 out 0 vol pz
.end`);
  assert.equal(lowpass.pz.poles.length, 1);
  relativeClose(lowpass.pz.poles[0].re, -1000, 1e-4, 'RC pole real part');
  assert.ok(Math.abs(lowpass.pz.poles[0].im) < 1e-3);
  relativeClose(lowpass.pz.poles[0].frequencyHz, 1000 / (2 * Math.PI), 1e-4, 'RC pole f0');
  assert.equal(lowpass.pz.zeros.length, 0);

  const highpass = await simulateSpice(`RC highpass pz
V1 in 0 DC 0 AC 1
C1 in out 1u
R1 out 0 1k
.pz in 0 out 0 vol pz
.end`);
  assert.equal(highpass.pz.poles.length, 1);
  relativeClose(highpass.pz.poles[0].re, -1000, 1e-4, 'HP pole');
  assert.equal(highpass.pz.zeros.length, 1);
  assert.ok(Math.abs(highpass.pz.zeros[0].re) < 1e-3 && Math.abs(highpass.pz.zeros[0].im) < 1e-3,
    'high-pass zero at the origin');

  const rlc = await simulateSpice(`RLC pz
V1 in 0 DC 0 AC 1
R1 in n1 100
L1 n1 out 10m
C1 out 0 100n
R2 out 0 1000
.pz in 0 out 0 vol pz
.end`);
  assert.equal(rlc.pz.poles.length, 2);
  assert.equal(rlc.pz.zeros.length, 0);
  compareRootSets(rlc.pz.poles, [
    { re: -10000, im: 31622.776601683792 },
    { re: -10000, im: -31622.776601683792 },
  ], 'RLC poles');
  for (const pole of rlc.pz.poles) {
    relativeClose(pole.frequencyHz, Math.hypot(10000, 31622.776601683792) / (2 * Math.PI), 1e-3,
      'RLC f0');
    relativeClose(pole.q, Math.hypot(10000, 31622.776601683792) / 20000, 1e-3, 'RLC Q');
  }

  const sallenKey = await simulateSpice(`Sallen-Key lowpass pz
V1 in 0 DC 0 AC 1
R1 in n1 1k
R2 n1 n2 1k
C1 n1 out 100n
C2 n2 0 100n
E1 out 0 n2 0 1
.pz in 0 out 0 vol pz
.end`);
  assert.equal(sallenKey.pz.poles.length, 2, 'double pole keeps multiplicity');
  compareRootSets(sallenKey.pz.poles, [
    { re: -10000, im: 0 }, { re: -10000, im: 0 },
  ], 'Sallen-Key double pole');
  assert.equal(sallenKey.pz.zeros.length, 0);
});

test('ngspice oracle: .noise and .pz agree on RC and RLC fixtures within 1%', {
  skip: HAS_NGSPICE ? false : 'ngspice is not installed',
}, async () => {
  // Noise fixture: spectra + output RMS agree with ngspice.
  const noiseDeck = `RC noise oracle
.options temp=25 tnom=25
V1 in 0 DC 0 AC 1
R1 in out 1k
R2 out 0 2k
C1 out 0 1u
.print noise onoise_spectrum inoise_spectrum
.print noise onoise_total inoise_total
.noise v(out) V1 dec 10 10 10k
.end
`;
  const ngNoise = spawnSync(NGSPICE, ['-n', '-b'], { input: noiseDeck, encoding: 'utf8' });
  assert.equal(ngNoise.status, 0, ngNoise.stderr || ngNoise.stdout);
  const parsedNoise = parseNgspiceNoise(ngNoise.stdout);
  assert.equal(parsedNoise.spectrum.length, 31, 'ngspice returned all spectrum rows');
  assert.equal(parsedNoise.totals.length, 1, 'ngspice returned integrated row');
  const oursNoise = (await simulateSpice(noiseDeck)).noise;
  for (let i = 0; i < parsedNoise.spectrum.length; i++) {
    const ref = parsedNoise.spectrum[i];
    relativeClose(oursNoise.onoiseSpectrum[i], ref.onoise, 0.01, `noise spectrum ${ref.frequency}`);
    relativeClose(oursNoise.inoiseSpectrum[i], ref.inoise, 0.01, `inoise spectrum ${ref.frequency}`);
  }
  relativeClose(oursNoise.onoiseTotal, parsedNoise.totals[0].onoiseTotal, 0.01, 'noise total');

  // Pole/zero fixtures: RC high-pass (pole + zero) and active Sallen-Key.
  for (const [label, body, expectedPoles, expectedZeros] of [
    ['RC highpass', 'V1 in 0 DC 0 AC 1\nC1 in out 1u\nR1 out 0 1k\n.pz in 0 out 0 vol pz\n.end\n',
      undefined, undefined],
    ['Sallen-Key', 'V1 in 0 DC 0 AC 1\nR1 in n1 1k\nR2 n1 n2 1k\nC1 n1 out 100n\nC2 n2 0 100n\nE1 out 0 n2 0 1\n.pz in 0 out 0 vol pz\n.end\n',
      undefined, undefined],
  ]) {
    const deck = `${label} oracle\n${body}`;
    const control = `${label} oracle\n${body.replace(/\.pz[^\n]*\n\.end\n$/, '.control\nset numdgt=15\npz in 0 out 0 vol pz\nprint all\n.endc\n.end\n')}`;
    const ng = spawnSync(NGSPICE, ['-n', '-b'], { input: control, encoding: 'utf8' });
    assert.equal(ng.status, 0, ng.stderr || ng.stdout);
    const ref = parseNgspicePz(ng.stdout);
    const ours = (await simulateSpice(deck)).pz;
    compareRootSets(ours.poles, ref.poles, `${label} poles vs ngspice`);
    compareRootSets(ours.zeros, ref.zeros, `${label} zeros vs ngspice`);
    if (expectedPoles) compareRootSets(ours.poles, expectedPoles, `${label} poles`);
    if (expectedZeros) compareRootSets(ours.zeros, expectedZeros, `${label} zeros`);
  }
});
