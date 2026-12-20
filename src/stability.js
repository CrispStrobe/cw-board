// SPDX-License-Identifier: MPL-2.0
/**
 * SPICE-NOISE-PZ-STAB — harmonic distortion (`.four` / THD+N) and
 * non-invasive Middlebrook/Tian loop-gain stability analysis.
 *
 * Browser-safe zero-dependency module: no `node:` imports.
 */

import { acSweep } from './ac.js';

// ─── Small dense complex arithmetic / solver ────────────────────────────────

const C = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1]],
  mul: (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]],
  div: (a, b) => {
    const d = b[0] * b[0] + b[1] * b[1];
    if (d === 0) return [NaN, NaN];
    return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
  },
  abs: (a) => Math.hypot(a[0], a[1]),
  neg: (a) => [-a[0], -a[1]],
};

/**
 * Solve a dense complex system `(re + j·im) x = rhsRe + j·rhsIm`
 * by Gaussian elimination with partial pivoting. Arrays are row-major N×N.
 */
export function solveComplexDense(re, im, N, rhsRe, rhsIm = null) {
  const ar = Float64Array.from(re);
  const ai = im ? Float64Array.from(im) : new Float64Array(N * N);
  const br = Float64Array.from(rhsRe);
  const bi = rhsIm ? Float64Array.from(rhsIm) : new Float64Array(N);
  let scale = 0;
  for (let i = 0; i < N * N; i++) scale = Math.max(scale, Math.abs(ar[i]), Math.abs(ai[i]));
  const tol = Math.max(scale, 1) * 1e-28;
  for (let col = 0; col < N; col++) {
    let piv = col;
    let best = 0;
    for (let r = col; r < N; r++) {
      const rr = ar[r * N + col], ii = ai[r * N + col];
      const mag = rr * rr + ii * ii;
      if (mag > best) { best = mag; piv = r; }
    }
    if (!(best > tol * tol)) throw new Error('singular complex matrix in small-signal solve');
    if (piv !== col) {
      for (let c = 0; c < N; c++) {
        const i1 = piv * N + c, i2 = col * N + c;
        let t = ar[i1]; ar[i1] = ar[i2]; ar[i2] = t;
        t = ai[i1]; ai[i1] = ai[i2]; ai[i2] = t;
      }
      let t = br[piv]; br[piv] = br[col]; br[col] = t;
      t = bi[piv]; bi[piv] = bi[col]; bi[col] = t;
    }
    const pr = ar[col * N + col], pi = ai[col * N + col];
    const pm = pr * pr + pi * pi;
    const nr = pr / pm, ni = -pi / pm;
    for (let c = col; c < N; c++) {
      const idx = col * N + c;
      const rr = ar[idx] * nr - ai[idx] * ni;
      const ii = ar[idx] * ni + ai[idx] * nr;
      ar[idx] = rr; ai[idx] = ii;
    }
    {
      const rr = br[col] * nr - bi[col] * ni;
      const ii = br[col] * ni + bi[col] * nr;
      br[col] = rr; bi[col] = ii;
    }
    for (let r = 0; r < N; r++) {
      if (r === col) continue;
      const fr = ar[r * N + col], fi = ai[r * N + col];
      if (fr === 0 && fi === 0) continue;
      for (let c = col; c < N; c++) {
        const i1 = r * N + c, i2 = col * N + c;
        const rr = ar[i1] - (fr * ar[i2] - fi * ai[i2]);
        const ii = ai[i1] - (fr * ai[i2] + fi * ar[i2]);
        ar[i1] = rr; ai[i1] = ii;
      }
      const rr = br[r] - (fr * br[col] - fi * bi[col]);
      const ii = bi[r] - (fr * bi[col] + fi * br[col]);
      br[r] = rr; bi[r] = ii;
    }
  }
  return { re: br, im: bi };
}

// ─── Harmonic distortion / THD+N ────────────────────────────────────────────

function interpolateLinear(times, values, t) {
  const n = times.length;
  if (n === 0) return 0;
  if (t <= times[0]) return values[0];
  if (t >= times[n - 1]) return values[n - 1];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid; else hi = mid;
  }
  const dt = times[hi] - times[lo];
  if (!(dt > 0)) return values[lo];
  const f = (t - times[lo]) / dt;
  return values[lo] + f * (values[hi] - values[lo]);
}

/**
 * Compute Fourier harmonics, THD and THD+N from a waveform.
 *
 * Accepts either:
 *   `{ times, values, frequencyHz, harmonics=10, gridSize=2048 }`
 * or `(values, { sampleRateHz, frequencyHz, ... })` for uniform samples.
 *
 * THD and THD+N are reported in percent (matching ngspice `.four`) plus
 * fractional aliases. THD sums harmonics 2..`harmonics`; THD+N includes all
 * non-fundamental, non-DC energy (interpolation residual, noise and harmonics).
 */
export function analyzeHarmonicDistortion(input, maybeOptions = {}) {
  let times;
  let values;
  let opts;
  let implicitTimes = false;
  const isArrayLike = (v) => Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));
  if (isArrayLike(input)) {
    values = Array.from(input, Number);
    opts = maybeOptions ?? {};
    const rate = Number(opts.sampleRateHz ?? opts.sampleRate);
    if (!(rate > 0)) throw new RangeError('harmonic distortion requires sampleRateHz for raw samples');
    times = values.map((_, i) => i / rate);
    implicitTimes = true;
  } else if (input && typeof input === 'object' && isArrayLike(input.values)) {
    opts = { ...input, ...maybeOptions };
    values = Array.from(input.values, Number);
    if (isArrayLike(input.times)) times = Array.from(input.times, Number);
    else {
      const rate = Number(opts.sampleRateHz ?? opts.sampleRate);
      if (!(rate > 0)) throw new RangeError('harmonic distortion requires times or sampleRateHz');
      times = values.map((_, i) => i / rate);
      implicitTimes = true;
    }
  } else {
    throw new TypeError('analyzeHarmonicDistortion requires times/values or raw samples');
  }
  if (values.length < 2 || times.length !== values.length) {
    throw new RangeError('harmonic distortion requires matching times and values (>= 2 samples)');
  }
  const frequencyHz = Number(opts.frequencyHz ?? opts.frequency ?? opts.fundamentalHz ?? opts.f0);
  if (!(frequencyHz > 0)) throw new RangeError('harmonic distortion requires a positive fundamental frequency');
  const harmonics = Number.isFinite(Number(opts.harmonics))
    ? Math.max(1, Math.trunc(Number(opts.harmonics))) : 10;
  const gridSize = Number.isFinite(Number(opts.gridSize))
    ? Math.max(8, Math.trunc(Number(opts.gridSize))) : 200;
  const period = 1 / frequencyHz;
  const dtImplicit = implicitTimes ? 1 / Number(opts.sampleRateHz ?? opts.sampleRate) : 0;
  const tEnd = times[times.length - 1];
  const tStart = tEnd - period;
  let periodic = false;
  if (tStart < times[0] - 1e-12 * period) {
    // Uniform samples covering one period often stop at the last sample
    // before the period endpoint (t = 0 .. (N-1)/fs). Include that periodic
    // endpoint rather than rejecting a valid one-period buffer.
    const dtEst = implicitTimes ? dtImplicit : (tEnd - times[0]) / (times.length - 1);
    const uniform = implicitTimes || (() => {
      const tol = Math.max(Math.abs(dtEst), 1e-30) * 1e-6 * Math.max(1, times.length);
      for (let i = 1; i < times.length; i++) {
        if (Math.abs((times[i] - times[i - 1]) - dtEst) > tol) return false;
      }
      return true;
    })();
    const coversPeriod = uniform
      && dtEst > 0
      && tStart >= times[0] - dtEst * (1 + 1e-9)
      && (tEnd - times[0]) >= period - dtEst * (1 + 1e-9);
    if (coversPeriod) periodic = true;
    else throw new RangeError(`transient is shorter than one fundamental period (${period} s) for .four`);
  }
  const samplePeriodic = (t) => {
    const t0 = times[0];
    const tLast = times[times.length - 1];
    let tt = t;
    while (tt < t0) tt += period;
    while (tt >= t0 + period) tt -= period;
    if (tt <= tLast) return interpolateLinear(times, values, tt);
    // Wrap linearly across the missing endpoint from the last sample to the
    // first sample at t0 + period.
    const span = t0 + period - tLast;
    if (!(span > 0)) return values[values.length - 1];
    const f = (tt - tLast) / span;
    return values[values.length - 1] + f * (values[0] - values[values.length - 1]);
  };
  const gridStart = periodic ? times[0] : tStart;
  const x = new Float64Array(gridSize);
  for (let i = 0; i < gridSize; i++) {
    const t = gridStart + (period * i) / gridSize;
    x[i] = periodic ? samplePeriodic(t) : interpolateLinear(times, values, t);
  }
  let mean = 0;
  for (let i = 0; i < gridSize; i++) mean += x[i];
  mean /= gridSize;
  let totalSq = 0;
  for (let i = 0; i < gridSize; i++) {
    const d = x[i] - mean;
    totalSq += d * d;
  }
  totalSq /= gridSize;

  const harmonicRows = [];
  let fundMag = 0;
  let fundPhase = 0;
  const mags = new Array(harmonics + 1).fill(0);
  for (let k = 0; k <= harmonics; k++) {
    let a = 0, b = 0;
    if (k > 0) {
      for (let i = 0; i < gridSize; i++) {
        const theta = (2 * Math.PI * k * i) / gridSize;
        a += x[i] * Math.cos(theta);
        b += x[i] * Math.sin(theta);
      }
      a *= 2 / gridSize;
      b *= 2 / gridSize;
    }
    const mag = k === 0 ? mean : Math.hypot(a, b);
    // x = a cos(theta) + b sin(theta) = mag sin(theta + phi) with
    // phi = atan2(a, b). ngspice `.four` reports this sine-referenced phase
    // (SIN(0 1 f) has harmonic-1 phase 0), so use atan2(a, b).
    const phaseDeg = k === 0 ? 0 : Math.atan2(a, b) * 180 / Math.PI;
    mags[k] = mag;
    if (k === 1) { fundMag = mag; fundPhase = phaseDeg; }
    harmonicRows.push({
      harmonic: k,
      frequencyHz: k * frequencyHz,
      magnitude: mag,
      phaseDeg,
      normalizedMagnitude: 0,
      normalizedPhaseDeg: 0,
      normMag: 0,
      normPhase: 0,
    });
  }
  if (fundMag > 0) {
    for (const row of harmonicRows) {
      if (row.harmonic === 0) continue;
      row.normalizedMagnitude = row.magnitude / fundMag;
      row.normMag = row.normalizedMagnitude;
      let phase = row.phaseDeg - fundPhase;
      while (phase > 180) phase -= 360;
      while (phase <= -180) phase += 360;
      row.normalizedPhaseDeg = phase;
      row.normPhase = phase;
    }
  }
  let harmonicSq = 0;
  for (let k = 2; k <= harmonics; k++) harmonicSq += 0.5 * mags[k] * mags[k];
  const fundRmsSq = 0.5 * fundMag * fundMag;
  const thdFraction = fundMag > 0 ? Math.sqrt(Math.max(0, harmonicSq) / fundRmsSq) : null;
  const nonFundSq = Math.max(0, totalSq - fundRmsSq);
  const thdNPlusFraction = fundMag > 0 ? Math.sqrt(nonFundSq / fundRmsSq) : null;
  const thd = thdFraction === null ? null : thdFraction * 100;
  const thdPlusNoise = thdNPlusFraction === null ? null : thdNPlusFraction * 100;
  return {
    frequencyHz,
    fundamentalHz: frequencyHz,
    periodSec: period,
    harmonics: harmonicRows,
    harmonicRows,
    harmonicsList: harmonicRows,
    harmonicCount: harmonicRows.length,
    maxHarmonic: harmonics,
    requestedHarmonics: harmonics,
    gridSize,
    rms: Math.sqrt(Math.max(0, totalSq + mean * mean)),
    acRms: Math.sqrt(Math.max(0, totalSq)),
    dc: mean,
    mean,
    fundamental: harmonicRows[1] ?? null,
    fundamentalMagnitude: fundMag,
    fundamentalMag: fundMag,
    fundamentalPhaseDeg: fundPhase,
    fundamentalPhase: fundPhase,
    thd,
    thdPercent: thd,
    thdFraction,
    thdRatio: thdFraction,
    thdPlusNoise,
    thdN: thdPlusNoise,
    thdPlusNoisePercent: thdPlusNoise,
    thdPlusNoiseFraction: thdNPlusFraction,
    thdNFraction: thdNPlusFraction,
    totalHarmonicDistortion: thd,
    totalHarmonicDistortionPlusNoise: thdPlusNoise,
  };
}

export const computeThdPlusNoise = analyzeHarmonicDistortion;
export const computeTHD = analyzeHarmonicDistortion;
export const thdPlusNoise = analyzeHarmonicDistortion;

// ─── DC transfer function (`.tf`) ───────────────────────────────────────────

function spiceNodeIndex(dense, compiled, name) {
  if (name === '0') return undefined;
  const exists = dense.nodeIndex.has(name)
    || compiled.nets.some((net) => net.id === name);
  if (!exists) throw new RangeError(`node "${name}" does not exist in the circuit`);
  return dense.idxOf(name);
}

/**
 * Solve a DC `.tf` transfer-function analysis on the linearized operating
 * point. Returns transfer function, input impedance and output impedance with
 * ngspice-compatible signs and naming.
 */
export function solveSpiceTf(compiled, small, analysis) {
  const dense = acSweep({
    ...small.acArgs,
    nodeRegularizationSiemens: analysis.nodeRegularizationSiemens ?? 1e-12,
    dense: true,
  });
  const N = dense.N;
  const M = dense.matrix(0);
  for (let i = 0; i < N * N; i++) {
    if (!Number.isFinite(M.re[i]) || !Number.isFinite(M.im[i])) {
      throw new RangeError('.tf requires a DC-linear circuit (unsupported frequency-dependent/singular element at DC)');
    }
  }
  const netOf = new Map();
  for (const net of compiled.nets) {
    for (const t of net.terminals ?? []) netOf.set(`${t.part}\0${t.terminal}`, net.id);
  }
  const sourceMeta = compiled.sourceMeta.get(analysis.source.toLowerCase());
  if (!sourceMeta) {
    throw new RangeError(`.tf input source "${analysis.source}" not found`);
  }
  if (sourceMeta.kind !== 'vsource' && sourceMeta.kind !== 'isource') {
    throw new RangeError(`.tf input source "${analysis.source}" must be an independent V or I source`);
  }
  const inputPart = compiled.parts.find((p) => p.id === sourceMeta.partId);
  const inputPosNet = netOf.get(`${inputPart.id}\0pos`);
  const inputNegNet = netOf.get(`${inputPart.id}\0neg`);
  const inputPosIdx = dense.idxOf(inputPosNet);
  const inputNegIdx = dense.idxOf(inputNegNet);

  const out = analysis.output;
  let outKind = out.kind;
  let outPosIdx;
  let outNegIdx;
  let outSourceRow;
  let outSourcePart = null;
  if (outKind === 'v') {
    outPosIdx = spiceNodeIndex(dense, compiled, out.pos);
    outNegIdx = spiceNodeIndex(dense, compiled, out.neg);
  } else {
    const outMeta = compiled.sourceMeta.get(String(out.source).toLowerCase());
    if (!outMeta || outMeta.kind !== 'vsource') {
      throw new RangeError(`.tf current output "${out.source}" must reference a voltage source`);
    }
    outSourcePart = compiled.parts.find((p) => p.id === outMeta.partId);
    const rowIdx = dense.rowIndex.get(outMeta.partId);
    if (rowIdx === undefined) {
      throw new RangeError(`.tf current output source "${out.source}" has no branch current row`);
    }
    outSourceRow = dense.nodeCount + rowIdx;
  }

  // Unit excitation at the input source: +1 V for a voltage source or +1 A
  // into the SPICE positive-to-negative current source convention.
  const rhsRe = new Float64Array(N);
  const rhsIm = new Float64Array(N);
  let inputRow = null;
  if (sourceMeta.kind === 'vsource') {
    const rowIdx = dense.rowIndex.get(sourceMeta.partId);
    if (rowIdx === undefined) {
      throw new RangeError(`.tf input source "${analysis.source}" has no branch current row`);
    }
    inputRow = dense.nodeCount + rowIdx;
    rhsRe[inputRow] = 1;
  } else {
    // Board `isource` pos is SPICE n- and injects current into pos.
    if (inputPosIdx !== undefined) rhsRe[inputPosIdx] += 1;
    if (inputNegIdx !== undefined) rhsRe[inputNegIdx] -= 1;
  }
  const x = solveComplexDense(M.re, M.im, N, rhsRe, rhsIm);

  let transferComplex;
  if (outKind === 'v') {
    const p = outPosIdx !== undefined ? x.re[outPosIdx] : 0;
    const n = outNegIdx !== undefined ? x.re[outNegIdx] : 0;
    transferComplex = [p - n, 0];
  } else {
    transferComplex = [x.re[outSourceRow], x.im[outSourceRow]];
  }

  // Output impedance: drive the output port with 1 A while all independent
  // sources are zeroed (voltage sources shorted by their 0-V MNA rows).
  let outputImpedance = null;
  if (outKind === 'v') {
    const zRhsRe = new Float64Array(N);
    const zRhsIm = new Float64Array(N);
    if (outPosIdx !== undefined) zRhsRe[outPosIdx] += 1;
    if (outNegIdx !== undefined) zRhsRe[outNegIdx] -= 1;
    const zx = solveComplexDense(M.re, M.im, N, zRhsRe, zRhsIm);
    const vp = outPosIdx !== undefined ? zx.re[outPosIdx] : 0;
    const vn = outNegIdx !== undefined ? zx.re[outNegIdx] : 0;
    outputImpedance = vp - vn;
  } else {
    // For i(Vout), the output port is the source branch itself: replace that
    // ideal voltage source with an open circuit and inject 1 A across its
    // terminals, i.e. delete the branch row/column from the MNA matrix.
    const N2 = N - 1;
    const r = outSourceRow;
    if (!(N2 >= 1)) throw new RangeError('.tf output source has no external terminals');
    const M2re = new Float64Array(N2 * N2);
    const M2im = new Float64Array(N2 * N2);
    for (let i = 0; i < N; i++) {
      if (i === r) continue;
      const ii = i < r ? i : i - 1;
      for (let j = 0; j < N; j++) {
        if (j === r) continue;
        const jj = j < r ? j : j - 1;
        M2re[ii * N2 + jj] = M.re[i * N + j];
        M2im[ii * N2 + jj] = M.im[i * N + j];
      }
    }
    const zRhsRe = new Float64Array(N2);
    const zRhsIm = new Float64Array(N2);
    const pNet = netOf.get(`${outSourcePart.id}\0pos`);
    const nNet = netOf.get(`${outSourcePart.id}\0neg`);
    const pIdx = dense.idxOf(pNet);
    const nIdx = dense.idxOf(nNet);
    if (pIdx !== undefined) zRhsRe[pIdx] += 1;
    if (nIdx !== undefined) zRhsRe[nIdx] -= 1;
    const zx = solveComplexDense(M2re, M2im, N2, zRhsRe, zRhsIm);
    const vp = pIdx !== undefined ? zx.re[pIdx] : 0;
    const vn = nIdx !== undefined ? zx.re[nIdx] : 0;
    outputImpedance = vp - vn;
  }

  // Input impedance: for a voltage source -Vsource / I_branch (branch current
  // flows into the source at + terminal); for a current source Vsource / 1 A.
  let inputImpedance;
  if (sourceMeta.kind === 'vsource') {
    const vp = inputPosIdx !== undefined ? x.re[inputPosIdx] : 0;
    const vn = inputNegIdx !== undefined ? x.re[inputNegIdx] : 0;
    const v = vp - vn;
    const iBranch = x.re[inputRow];
    inputImpedance = iBranch !== 0 ? -v / iBranch : Infinity;
  } else {
    const vp = inputPosIdx !== undefined ? x.re[inputPosIdx] : 0;
    const vn = inputNegIdx !== undefined ? x.re[inputNegIdx] : 0;
    inputImpedance = vp - vn;
  }

  const label = out.label;
  const inputLabel = sourceMeta.partId.toLowerCase();
  const outputImpedanceLabel = outKind === 'v'
    ? `output_impedance_at_${label}`
    : `${label.replace(/^i\(|\)$/gi, '').toLowerCase()}#output_impedance`;
  const inputImpedanceLabel = `${inputLabel}#input_impedance`;
  const values = {
    transfer_function: transferComplex[0],
    [outputImpedanceLabel]: outputImpedance,
    [inputImpedanceLabel]: inputImpedance,
  };
  return {
    output: out,
    outputLabel: label,
    inputSource: sourceMeta.partId,
    inputSourceKind: sourceMeta.kind,
    transferFunction: transferComplex[0],
    transfer_function: transferComplex[0],
    outputImpedance,
    output_impedance: outputImpedance,
    outputImpedanceAt: outputImpedanceLabel,
    inputImpedance,
    input_impedance: inputImpedance,
    values,
    [outputImpedanceLabel]: outputImpedance,
    [inputImpedanceLabel]: inputImpedance,
  };
}

// ─── Loop-gain probe helpers ────────────────────────────────────────────────

function frequencyGrid(sweepType, points, fstart, fstop) {
  const freqs = [];
  if (!(fstart > 0) || !(fstop >= fstart) || !(points >= 1)) {
    throw new RangeError('loop-gain sweep needs 0 < fstart <= fstop and points >= 1');
  }
  if (sweepType === 'lin') {
    if (points === 1 || fstart === fstop) return [fstart];
    for (let k = 0; k < points; k++) freqs.push(fstart + ((fstop - fstart) * k) / (points - 1));
    return freqs;
  }
  const base = sweepType === 'oct' ? 2 : 10;
  let k = 0;
  while (true) {
    const f = fstart * Math.pow(base, k / points);
    if (f > fstop * (1 + 1e-12)) break;
    freqs.push(Math.min(f, fstop));
    if (f >= fstop * (1 - 1e-12)) break;
    k++;
    if (k > 200000) break;
  }
  if (!freqs.length) freqs.push(fstart);
  return freqs;
}

function terminalNetsOf(nets) {
  const map = new Map();
  for (const net of nets) {
    for (const t of net.terminals ?? []) map.set(`${t.part}\0${t.terminal}`, net.id);
  }
  return map;
}

function passiveConnectivity(parts, terminals, fromNet, maxHops = 3) {
  const reachable = new Set([fromNet]);
  let frontier = [fromNet];
  for (let hop = 0; hop < maxHops; hop++) {
    const next = [];
    for (const part of parts) {
      if (!['resistor', 'capacitor', 'inductor', 'potentiometer', 'transformer'].includes(part.kind)) continue;
      const tlist = part.terminals ?? [];
      const nets = tlist.map((t) => terminals.get(`${part.id}\0${t}`)).filter(Boolean);
      if (!nets.some((nid) => frontier.includes(nid))) continue;
      for (const nid of nets) {
        if (nid !== '0' && !reachable.has(nid)) { reachable.add(nid); next.push(nid); }
      }
    }
    if (!next.length) break;
    frontier = next;
  }
  return reachable;
}

function chooseInjection(acParts, acNets, options) {
  const terminalNets = terminalNetsOf(acNets);
  const netOf = (partId, term) => terminalNets.get(`${partId}\0${term}`);
  const partMap = new Map(acParts.map((p) => [String(p.id).toLowerCase(), p]));
  const requested = options.element ?? options.injectElement ?? options.probeElement
    ?? options.probe ?? options.branch ?? options.device ?? null;
  const active = acParts.filter((p) => ['vcvs', 'ccvs', 'opamp', 'npn', 'pnp', 'nmos', 'pmos', 'vdmos', 'vccs']
    .includes(p.kind));
  const inputNets = new Set();
  const outputNets = new Set();
  for (const p of active) {
    const terms = (p.terminals ?? []).map((t) => String(t).toLowerCase());
    const add = (set, names) => {
      for (const name of names) {
        const term = p.terminals?.find((t) => String(t).toLowerCase() === name);
        if (!term) continue;
        const nid = netOf(p.id, term);
        if (nid && nid !== '0') set.add(nid);
      }
    };
    if (p.kind === 'opamp') { add(inputNets, ['inp', 'inn']); add(outputNets, ['out']); }
    else if (p.kind === 'vcvs') { add(inputNets, ['inp', 'inn']); add(outputNets, ['outp', 'outn']); }
    else if (p.kind === 'ccvs') { add(inputNets, ['inp', 'inn']); add(outputNets, ['outp', 'outn']); }
    else if (p.kind === 'vccs') { add(inputNets, ['inp', 'inn']); add(outputNets, ['outp', 'outn']); }
    else if (p.kind === 'npn' || p.kind === 'pnp') { add(inputNets, ['base']); add(outputNets, ['collector']); }
    else if (p.kind === 'nmos' || p.kind === 'pmos' || p.kind === 'vdmos') {
      add(inputNets, ['gate']); add(outputNets, ['drain']);
    }
  }

  let part = null;
  if (requested) {
    part = partMap.get(String(requested).toLowerCase());
    if (!part) throw new RangeError(`loop-gain injection element "${requested}" not found`);
    if ((part.terminals?.length ?? 0) !== 2) {
      throw new RangeError(`loop-gain injection element "${part.id}" must be a two-terminal element`);
    }
  } else {
    const candidates = [];
    for (const p of acParts) {
      if (!['resistor', 'capacitor', 'inductor'].includes(p.kind)) continue;
      const terms = p.terminals ?? [];
      if (terms.length !== 2) continue;
      const n0 = netOf(p.id, terms[0]);
      const n1 = netOf(p.id, terms[1]);
      if (!n0 || !n1 || n0 === n1 || n0 === '0' || n1 === '0') continue;
      let score = 0;
      if (outputNets.size === 0 || inputNets.size === 0) {
        score = p.kind === 'resistor' ? 1 : 0;
      } else {
        const n0Out = outputNets.has(n0), n1Out = outputNets.has(n1);
        const n0In = inputNets.has(n0), n1In = inputNets.has(n1);
        if ((n0Out && n1In) || (n1Out && n0In)) score = 200;
        else if (n0Out || n1Out) {
          score = 80;
          const other = n0Out ? n1 : n0;
          const reach = passiveConnectivity(acParts, terminalNets, other, 3);
          if ([...inputNets].some((nid) => reach.has(nid))) score += 60;
        } else {
          const reach0 = passiveConnectivity(acParts, terminalNets, n0, 2);
          const reach1 = passiveConnectivity(acParts, terminalNets, n1, 2);
          if ([...inputNets].some((nid) => reach0.has(nid))
              && [...outputNets].some((nid) => reach1.has(nid))) score = 70;
          else if ([...inputNets].some((nid) => reach1.has(nid))
              && [...outputNets].some((nid) => reach0.has(nid))) score = 70;
          else score = 0;
        }
      }
      if (p.kind === 'resistor' && score > 0) score += 10;
      if (score > 0) candidates.push({ part: p, score });
    }
    candidates.sort((a, b) => b.score - a.score);
    if (!candidates.length) {
      throw new RangeError('loop-gain analysis could not identify a feedback element; specify element/probeElement explicitly');
    }
    part = candidates[0].part;
  }
  let terminal = options.terminal ?? options.probeTerminal ?? null;
  if (terminal !== null) {
    terminal = part.terminals.find((t) => String(t).toLowerCase() === String(terminal).toLowerCase());
    if (!terminal) throw new RangeError(`loop-gain terminal "${options.terminal}" is not on ${part.id}`);
  } else {
    // Prefer cutting the terminal on the input/high-impedance side (Middlebrook
    // and Tian both stay well-conditioned there).
    const t0 = part.terminals[0], t1 = part.terminals[1];
    const n0 = netOf(part.id, t0), n1 = netOf(part.id, t1);
    if (n0 && n1) {
      if (inputNets.has(n0) && !inputNets.has(n1)) terminal = t0;
      else if (inputNets.has(n1) && !inputNets.has(n0)) terminal = t1;
      else if (outputNets.has(n0) && !outputNets.has(n1)) terminal = t1;
      else if (outputNets.has(n1) && !outputNets.has(n0)) terminal = t0;
      else terminal = n0 === '0' ? t1 : (n1 === '0' ? t0 : t0);
    } else terminal = t0;
  }
  const originalNet = netOf(part.id, terminal);
  if (!originalNet) throw new RangeError(`loop-gain injection element ${part.id} has an unconnected terminal`);
  return { part, terminal, originalNet, inputNets, outputNets };
}

function buildProbeView(acArgs, cut) {
  const parts = acArgs.parts.map((p) => ({ ...p, params: p.params ? { ...p.params } : p.params, terminals: [...p.terminals] }));
  const nets = acArgs.nets.map((n) => ({ ...n, terminals: n.terminals.map((t) => ({ ...t })) }));
  const netA = '__loop_a';
  const netX = '__loop_x';
  const origNet = nets.find((n) => n.id === cut.originalNet);
  if (!origNet) throw new RangeError('loop-gain injection net not found');
  const part = parts.find((p) => p.id === cut.part.id);
  origNet.terminals = origNet.terminals.filter((t) => !(t.part === part.id && t.terminal === cut.terminal));
  const netAObj = { id: netA, terminals: [{ part: part.id, terminal: cut.terminal }] };
  const netXObj = { id: netX, terminals: [] };
  nets.push(netAObj, netXObj);
  // Probe: Vi between x(+) and a(-); Vbuf between b(+) and x(-), 0 V.
  const vi = '__loop_vi';
  const vbuf = '__loop_vbuf';
  parts.push({ id: vi, kind: 'vsource', params: { volts: 0 }, terminals: ['pos', 'neg'] });
  parts.push({ id: vbuf, kind: 'vsource', params: { volts: 0 }, terminals: ['pos', 'neg'] });
  netXObj.terminals.push({ part: vi, terminal: 'pos' });
  netAObj.terminals.push({ part: vi, terminal: 'neg' });
  origNet.terminals.push({ part: vbuf, terminal: 'pos' });
  netXObj.terminals.push({ part: vbuf, terminal: 'neg' });
  const opVoltages = new Map(acArgs.opVoltages);
  const origV = acArgs.opVoltages.get(cut.originalNet) ?? (cut.originalNet === '0' ? 0 : 0);
  opVoltages.set(netA, origV);
  opVoltages.set(netX, origV);
  return {
    acArgs: { ...acArgs, parts, nets, opVoltages },
    vi, vbuf, netA, netX, origNet: cut.originalNet,
  };
}

function complexNode(x, idx) {
  if (idx === undefined) return [0, 0];
  return [x.re[idx], x.im[idx]];
}

function phasor(re, im) {
  const mag = Math.hypot(re, im);
  return {
    re, im,
    magnitude: mag,
    mag,
    magDb: 20 * Math.log10(Math.max(mag, 1e-300)),
    phaseDeg: Math.atan2(im, re) * 180 / Math.PI,
  };
}

function unwrapPhaseDeg(rows) {
  const out = [];
  let offset = 0;
  let prev = null;
  for (const row of rows) {
    const raw = row.phaseDeg;
    if (prev !== null) {
      let d = raw + offset - prev;
      while (d > 180) { offset -= 360; d -= 360; }
      while (d < -180) { offset += 360; d += 360; }
    }
    const val = raw + offset;
    out.push(val);
    prev = val;
  }
  return out;
}

function logInterp(f0, f1, v0, v1, f) {
  if (!(f0 > 0 && f1 > 0) || f0 === f1) return v0;
  const t = Math.log(f / f0) / Math.log(f1 / f0);
  return v0 + t * (v1 - v0);
}

/** Compute crossover frequencies and phase/gain margins from loop-gain rows. */
export function computeStabilityMargins(frequencies, rows) {
  const n = frequencies.length;
  const phases = unwrapPhaseDeg(rows);
  let unityGainFrequencyHz = null;
  let phaseMarginDeg = null;
  let gainCrossoverFrequencyHz = null; // 0 dB / unity gain
  let gainMarginFrequencyHz = null;    // -180 deg phase crossover
  let gainMarginDb = null;
  let phaseCrossoverFrequencyHz = null;
  for (let i = 1; i < n; i++) {
    const f0 = frequencies[i - 1], f1 = frequencies[i];
    const m0 = rows[i - 1].magnitude, m1 = rows[i].magnitude;
    if (unityGainFrequencyHz === null && m0 >= 1 && m1 < 1 && f0 !== f1) {
      const t = Math.log(1 / m0) / Math.log(m1 / m0);
      const f = f0 * Math.pow(f1 / f0, t);
      const ph = phases[i - 1] + t * (phases[i] - phases[i - 1]);
      unityGainFrequencyHz = f;
      gainCrossoverFrequencyHz = f;
      phaseMarginDeg = 180 + ph;
    }
    if (phaseCrossoverFrequencyHz === null) {
      const p0 = phases[i - 1] + 180;
      const p1 = phases[i] + 180;
      if (p0 === 0) {
        phaseCrossoverFrequencyHz = f0;
        gainMarginDb = -20 * Math.log10(Math.max(m0, 1e-300));
        gainMarginFrequencyHz = f0;
      } else if (p0 * p1 <= 0 && f0 !== f1) {
        const t = Math.abs(p0 / (p1 - p0));
        const f = f0 * Math.pow(f1 / f0, t);
        const mag = Math.exp(logInterp(f0, f1, Math.log(Math.max(m0, 1e-300)), Math.log(Math.max(m1, 1e-300)), f));
        phaseCrossoverFrequencyHz = f;
        gainMarginFrequencyHz = f;
        gainMarginDb = -20 * Math.log10(Math.max(mag, 1e-300));
      }
    }
  }
  const stable = phaseMarginDeg !== null && phaseMarginDeg >= 0
    && (gainMarginDb === null || gainMarginDb >= 0);
  return {
    unityGainFrequencyHz,
    gainCrossoverFrequencyHz,
    crossoverFrequencyHz: unityGainFrequencyHz,
    crossoverFrequency: unityGainFrequencyHz,
    unityGainFrequency: unityGainFrequencyHz,
    phaseMarginDeg,
    phaseMargin: phaseMarginDeg,
    gainMarginDb,
    gainMargin: gainMarginDb,
    gainMarginFrequencyHz,
    phaseCrossoverFrequencyHz,
    gainCrossoverFrequency: gainCrossoverFrequencyHz,
    phaseCrossoverFrequency: phaseCrossoverFrequencyHz,
    stable,
    marginsAvailable: {
      phaseMargin: phaseMarginDeg !== null,
      gainMargin: gainMarginDb !== null,
    },
  };
}

/**
 * Solve non-invasive Tian/Middlebrook loop-gain analysis using the
 * small-signal AC matrix of the operating point in `small`.
 *
 * The feedback loop is never broken for DC: a zero-voltage series probe is
 * inserted at a chosen two-terminal feedback element in the AC matrix only.
 * Two AC solves (series voltage injection and shunt current injection) give
 * the Tian exact return ratio and Middlebrook double-injection estimate.
 */
export function solveLoopGain(compiled, small, options = {}) {
  const acArgsBase = small.acArgs;
  const frequencies = Array.isArray(options.frequencies)
    ? [...options.frequencies].map(Number).filter((f) => Number.isFinite(f) && f > 0).sort((a, b) => a - b)
    : frequencyGrid(
      String(options.sweepType ?? options.sweep ?? 'dec').toLowerCase(),
      Number(options.points ?? options.npoints ?? 100),
      Number(options.fstart ?? 1),
      Number(options.fstop ?? 1e7),
    );
  if (!frequencies.length) throw new RangeError('loop-gain analysis requires at least one positive frequency');
  const cut = chooseInjection(acArgsBase.parts, acArgsBase.nets, options);
  const probe = buildProbeView(acArgsBase, cut);
  const denseArgs = {
    ...probe.acArgs,
    pinSources: probe.acArgs.pinSources ?? new Map(),
    controls: probe.acArgs.controls ?? new Map(),
    deviceStates: probe.acArgs.deviceStates ?? new Map(),
    analysisProfile: probe.acArgs.analysisProfile ?? 'source-analysis-v1',
    nodeRegularizationSiemens: options.nodeRegularizationSiemens ?? 1e-12,
    dense: true,
  };
  const dense = acSweep(denseArgs);
  const N = dense.N;
  const ix = dense.idxOf(probe.netX);
  const ia = dense.idxOf(probe.netA);
  const ib = dense.idxOf(probe.origNet);
  const rowVi = dense.nodeCount + dense.rowIndex.get(probe.vi);
  const rowBuf = dense.nodeCount + dense.rowIndex.get(probe.vbuf);
  if (rowVi === undefined || rowBuf === undefined || ix === undefined) {
    throw new RangeError('loop-gain probe could not be inserted at the selected point');
  }
  const response = [];
  for (const hz of frequencies) {
    const omega = 2 * Math.PI * hz;
    const M = dense.matrix(omega);
    // Run 1: voltage injection Vi = 1 V, current source off.
    const rhs1Re = new Float64Array(N);
    const rhs1Im = new Float64Array(N);
    rhs1Re[rowVi] = 1;
    let x1;
    try {
      x1 = solveComplexDense(M.re, M.im, N, rhs1Re, rhs1Im);
    } catch (error) {
      throw new Error(`loop-gain voltage injection failed at ${hz} Hz: ${error.message}`);
    }
    // Run 2: Vi = 0, current injection 1 A into probe node x.
    const rhs2Re = new Float64Array(N);
    const rhs2Im = new Float64Array(N);
    rhs2Re[ix] = 1;
    let x2;
    try {
      x2 = solveComplexDense(M.re, M.im, N, rhs2Re, rhs2Im);
    } catch (error) {
      throw new Error(`loop-gain current injection failed at ${hz} Hz: ${error.message}`);
    }
    const Vx1 = complexNode(x1, ix);
    const Vx2 = complexNode(x2, ix);
    const Va1 = complexNode(x1, ia);
    const Vb1 = complexNode(x1, ib);
    const I1 = [x1.re[rowVi], x1.im[rowVi]];
    const I2 = [x2.re[rowVi], x2.im[rowVi]];
    const Ibuf2 = [x2.re[rowBuf], x2.im[rowBuf]];
    // Tian exact return ratio (Frank Wiedmann / Spectrum formula).
    const inner = C.add(C.add(C.mul([2, 0], C.sub(C.mul(I1, Vx2), C.mul(Vx1, I2))), Vx1), I2);
    const tianComplex = C.div([-1, 0], C.sub([1, 0], C.div([1, 0], inner)));
    // Middlebrook Gv/Gi from the same probe runs.
    const Gv = Vb1[0] !== 0 || Vb1[1] !== 0
      ? C.div(Va1, C.neg(Vb1)) : [NaN, NaN];
    // Middlebrook's current return ratio uses the current through the
    // injection source during the current-injection run (Vi = 0).
    const Gi = Ibuf2[0] !== 0 || Ibuf2[1] !== 0
      ? C.div(C.neg(I2), Ibuf2) : [NaN, NaN];
    const mbInner = C.add(C.add(Gv, Gi), [2, 0]);
    const mbNum = C.sub(C.mul(Gv, Gi), [1, 0]);
    const middlebrookComplex = C.div(mbNum, mbInner);
    const tian = phasor(tianComplex[0], tianComplex[1]);
    const middlebrook = phasor(middlebrookComplex[0], middlebrookComplex[1]);
    response.push({
      hz,
      frequencyHz: hz,
      tian,
      middlebrook,
      tv: phasor(Gv[0], Gv[1]),
      ti: phasor(Gi[0], Gi[1]),
      probe: { voltageInjectionNode: Vx1, currentInjectionNode: Vx2, viCurrent: I1 },
    });
  }
  const methodOpt = String(options.method ?? options.analysis ?? 'tian').toLowerCase();
  const primaryKey = methodOpt === 'middlebrook' || methodOpt === 'mb' ? 'middlebrook' : 'tian';
  const tianRows = response.map((r) => ({ hz: r.hz, frequencyHz: r.hz, ...r.tian }));
  const mbRows = response.map((r) => ({ hz: r.hz, frequencyHz: r.hz, ...r.middlebrook }));
  const primaryRows = primaryKey === 'middlebrook' ? mbRows : tianRows;
  const margins = computeStabilityMargins(frequencies, primaryRows);
  const tianMargins = computeStabilityMargins(frequencies, tianRows);
  const middlebrookMargins = computeStabilityMargins(frequencies, mbRows);
  const dcGain = primaryRows[0]?.magnitude ?? null;
  const output = {
    method: primaryKey === 'middlebrook' ? 'middlebrook' : 'tian',
    injection: {
      element: cut.part.id,
      kind: cut.part.kind,
      terminal: cut.terminal,
      node: cut.originalNet,
      probe: { movedNode: probe.netA, junctionNode: probe.netX, sourceNode: probe.origNet },
      nonInvasive: true,
      dcLoopClosed: true,
    },
    frequencies,
    response,
    tian: tianRows,
    middlebrook: mbRows,
    loopGain: primaryRows,
    magnitude: primaryRows.map((r) => r.magnitude),
    mag: primaryRows.map((r) => r.magnitude),
    magDb: primaryRows.map((r) => r.magDb),
    phaseDeg: primaryRows.map((r) => r.phaseDeg),
    complex: primaryRows.map((r) => ({ re: r.re, im: r.im })),
    tianMargins,
    middlebrookMargins,
    margins,
    dcGain,
    dcGainDb: dcGain === null ? null : 20 * Math.log10(Math.max(dcGain, 1e-300)),
    ...margins,
  };
  output.tianResult = { rows: tianRows, margins: tianMargins };
  output.middlebrookResult = { rows: mbRows, margins: middlebrookMargins };
  return output;
}

export const loopGain = solveLoopGain;
export const loopStability = solveLoopGain;
export const stabilityMargins = computeStabilityMargins;
export const generateLoopFrequencies = frequencyGrid;
