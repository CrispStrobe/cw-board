/**
 * Native complex sparse LU (ComplexCooMatrix, toComplexCSC, ComplexSparseLU)
 * and small-signal AC Bode verification against analytic transfer functions
 * and a dense complex reference solver.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ComplexCooMatrix, ComplexSparseLU, toComplexCSC,
  CooMatrix, SparseLU, toCSC,
} from '../src/sparse.js';
import { BoardImpl } from '../src/board.js';

/** Deterministic LCG for reproducible complex test matrices. */
function lcg(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** Dense complex Gaussian elimination with partial pivoting (independent reference). */
function denseComplexSolve(A, bRe, bIm) {
  const n = A.n;
  const mr = Array.from({ length: n }, () => new Float64Array(n));
  const mi = Array.from({ length: n }, () => new Float64Array(n));
  for (let s = 0; s < A.vr.length; s++) {
    mr[A.ri[s]][A.ci[s]] += A.vr[s];
    mi[A.ri[s]][A.ci[s]] += A.vi[s];
  }
  const xr = new Float64Array(bRe);
  const xi = bIm ? new Float64Array(bIm) : new Float64Array(n);

  for (let c = 0; c < n; c++) {
    let p = c;
    let pAbs = Math.hypot(mr[c][c], mi[c][c]);
    for (let r = c + 1; r < n; r++) {
      const a = Math.hypot(mr[r][c], mi[r][c]);
      if (a > pAbs) { pAbs = a; p = r; }
    }
    if (pAbs < 1e-15) throw new Error(`Singular matrix at column ${c}`);
    if (p !== c) {
      [mr[c], mr[p]] = [mr[p], mr[c]];
      [mi[c], mi[p]] = [mi[p], mi[c]];
      const tr = xr[c]; xr[c] = xr[p]; xr[p] = tr;
      const ti = xi[c]; xi[c] = xi[p]; xi[p] = ti;
    }
    const pr = mr[c][c];
    const pi = mi[c][c];
    const den = pr * pr + pi * pi;
    for (let r = c + 1; r < n; r++) {
      const ar = mr[r][c];
      const ai = mi[r][c];
      if (ar === 0 && ai === 0) continue;
      const fr = (ar * pr + ai * pi) / den;
      const fi = (ai * pr - ar * pi) / den;
      for (let j = c; j < n; j++) {
        const vr = mr[c][j];
        const vi = mi[c][j];
        mr[r][j] -= fr * vr - fi * vi;
        mi[r][j] -= fr * vi + fi * vr;
      }
      xr[r] -= fr * xr[c] - fi * xi[c];
      xi[r] -= fr * xi[c] + fi * xr[c];
    }
  }
  for (let c = n - 1; c >= 0; c--) {
    let sr = xr[c];
    let si = xi[c];
    for (let j = c + 1; j < n; j++) {
      sr -= mr[c][j] * xr[j] - mi[c][j] * xi[j];
      si -= mr[c][j] * xi[j] + mi[c][j] * xr[j];
    }
    const dr = mr[c][c];
    const di = mi[c][c];
    const den = dr * dr + di * di;
    xr[c] = (sr * dr + si * di) / den;
    xi[c] = (si * dr - sr * di) / den;
  }
  return { re: xr, im: xi };
}

/** Random MNA-shaped complex system: symmetric G + jB core + source rows. */
function randomComplexSystem(n, nSources, rnd, omega = 1000) {
  const A = new ComplexCooMatrix(n);
  const bRe = new Float64Array(n);
  const bIm = new Float64Array(n);
  const core = n - nSources;
  for (let i = 0; i < core; i++) A.add(i, i, 1e-9, 0);
  const nEdges = core * 3;
  for (let e = 0; e < nEdges; e++) {
    const i = Math.floor(rnd() * core);
    const j = Math.floor(rnd() * core);
    if (i === j) continue;
    const g = 1 / (50 + rnd() * 5000);
    const b = omega * (1e-9 + rnd() * 1e-6);
    A.add(i, i, g, b); A.add(j, j, g, b);
    A.add(i, j, -g, -b); A.add(j, i, -g, -b);
  }
  for (let s = 0; s < nSources; s++) {
    const row = core + s;
    const node = s % core;
    A.set(row, node, 1, 0);
    A.set(node, row, 1, 0);
    bRe[row] = 1 + rnd() * 4;
    bIm[row] = (rnd() - 0.5) * 2;
  }
  for (let i = 0; i < core; i++) {
    bRe[i] += (rnd() - 0.5) * 1e-3;
    bIm[i] += (rnd() - 0.5) * 1e-3;
  }
  return { A, bRe, bIm };
}

describe('ComplexCooMatrix and toComplexCSC', () => {
  it('preserves first-touch slots across the directIndex threshold (n=64 and n=65)', () => {
    for (const size of [64, 65]) {
      const A = new ComplexCooMatrix(size);
      A.set(size - 1, size - 1, 3, -2);
      A.add(0, 0, 1, 4);
      A.add(size - 1, size - 1, 2, 5);
      assert.deepEqual(A.get(size - 1, size - 1), { re: 5, im: 3 });
      assert.deepEqual(A.get(1, 1), { re: 0, im: 0 });
      A.reset();
      assert.deepEqual(A.get(size - 1, size - 1), { re: 0, im: 0 });
      assert.equal(A.nnz, 2);
      assert.deepEqual(A.ri, [size - 1, 0]);
      assert.deepEqual(A.ci, [size - 1, 0]);
    }
  });

  it('reuses CSC buffers while layout matches and rebuilds when insertion order changes', () => {
    const ws = {};
    const A = new ComplexCooMatrix(3);
    A.set(1, 0, 2, 3);
    A.set(0, 0, 4, -1);
    const c1 = toComplexCSC(A, ws);
    assert.deepEqual([...c1.rowIdx], [1, 0]);

    A.reset();
    A.set(0, 0, 7, 8);
    const c2 = toComplexCSC(A, ws);
    assert.equal(c2.colPtr, c1.colPtr);
    assert.equal(c2.rowIdx, c1.rowIdx);
    assert.deepEqual([...c2.valuesRe], [0, 7]);
    assert.deepEqual([...c2.valuesIm], [0, 8]);

    const B = new ComplexCooMatrix(3);
    B.set(0, 0, 5, 6);
    B.set(1, 0, 9, -2);
    const c3 = toComplexCSC(B, ws);
    assert.deepEqual([...c3.rowIdx], [0, 1]);
    assert.deepEqual([...c3.valuesRe], [5, 9]);
    assert.deepEqual([...c3.valuesIm], [6, -2]);
  });
});

describe('ComplexSparseLU kernel', () => {
  it('agrees with dense complex Gaussian elimination on 20 random MNA-shaped systems', () => {
    const rnd = lcg(0xAC10);
    for (let trial = 0; trial < 20; trial++) {
      const n = 5 + Math.floor(rnd() * 45);
      const { A, bRe, bIm } = randomComplexSystem(n, 1 + Math.floor(rnd() * 3), rnd, 100 * (trial + 1));
      const ref = denseComplexSolve(A, bRe, bIm);
      const lu = new ComplexSparseLU();
      lu.factor(toComplexCSC(A));
      const sol = lu.solve(bRe, bIm);
      for (let i = 0; i < n; i++) {
        const scale = Math.max(1, Math.hypot(ref.re[i], ref.im[i]));
        const err = Math.hypot(sol.re[i] - ref.re[i], sol.im[i] - ref.im[i]) / scale;
        assert.ok(err < 1e-10, `trial ${trial} n=${n} row ${i}: rel err ${err}`);
      }
    }
  });

  it('reuses numeric refactor across swept frequencies and falls back on obsolete pivots', () => {
    const buildAtOmega = (omega) => {
      const A = new ComplexCooMatrix(4);
      const R = 1000;
      const C = 1e-6;
      const L = 1e-3;
      // Node 0 driven by unit vsource (row 3), R to node 1, L+C to ground via node 2
      A.add(0, 0, 1 / R, 0); A.add(1, 1, 1 / R, 0);
      A.add(0, 1, -1 / R, 0); A.add(1, 0, -1 / R, 0);
      // Branch row 2 for inductor between node 1 and node 2 -> use node 1 to cap at gnd
      A.add(1, 1, 0, omega * C);
      A.add(1, 2, 1, 0); A.add(2, 1, 1, 0);
      A.add(2, 2, 0, -omega * L);
      A.add(0, 3, 1, 0); A.add(3, 0, 1, 0);
      return A;
    };
    const bRe = Float64Array.of(0, 0, 0, 1);
    const lu = new ComplexSparseLU();
    const ws = {};
    let refactors = 0;

    const omegas = [10, 100, 1e3, 1e4, 1e5, 1e6];
    for (let idx = 0; idx < omegas.length; idx++) {
      const A = buildAtOmega(omegas[idx]);
      const csc = toComplexCSC(A, ws);
      if (idx > 0 && lu.samePattern(csc) && lu.refactor(csc)) {
        refactors++;
      } else {
        lu.factor(csc);
      }
      const sol = lu.solve(bRe);
      const ref = denseComplexSolve(A, bRe, null);
      for (let i = 0; i < 4; i++) {
        const scale = Math.max(1, Math.hypot(ref.re[i], ref.im[i]));
        const err = Math.hypot(sol.re[i] - ref.re[i], sol.im[i] - ref.im[i]) / scale;
        assert.ok(err < 1e-12, `omega=${omegas[idx]} row ${i}: err=${err}`);
      }
    }
    assert.ok(refactors >= 2, `expected numeric refactor reuse across swept ω, got ${refactors}`);

    // Explicit obsolete-pivot rejection check
    const m = (aRe, aIm, cRe, cIm) => {
      const M = new ComplexCooMatrix(2);
      M.set(0, 0, aRe, aIm); M.set(0, 1, 1, 0);
      M.set(1, 0, cRe, cIm); M.set(1, 1, 1, 0);
      return M;
    };
    const lu2 = new ComplexSparseLU();
    lu2.factor(toComplexCSC(m(1, 0, 0, 0)));
    assert.equal(lu2.refactor(toComplexCSC(m(0, 1e-10, 0, 1))), false,
      'obsolete complex pivot must reject refactor');
    lu2.factor(toComplexCSC(m(0, 1e-10, 0, 1)));
    const x = lu2.solve(Float64Array.of(1, 1), Float64Array.of(1e-10, 1));
    assert.ok(Math.hypot(x.re[0] - 1, x.im[0]) < 1e-13);
    assert.ok(Math.hypot(x.re[1] - 1, x.im[1]) < 1e-13);
  });

  it('detects singular complex matrices and stays reusable afterward', () => {
    const S = new ComplexCooMatrix(3);
    S.set(0, 0, 1, 2);
    // Column 1 is structurally empty -> singular at column 1
    S.set(2, 2, 3, -1);
    const lu = new ComplexSparseLU();
    assert.throws(() => lu.factor(toComplexCSC(S)), /Singular matrix at column 1/);

    // Reusable on a valid system right after throwing
    const G = new ComplexCooMatrix(2);
    G.set(0, 0, 0, 2); G.set(0, 1, 1, 0);
    G.set(1, 0, 1, 0); G.set(1, 1, 0, -2);
    lu.factor(toComplexCSC(G));
    const sol = lu.solve(Float64Array.of(1, 1), Float64Array.of(2, -2));
    assert.ok(Math.hypot(sol.re[0] - 1, sol.im[0]) < 1e-13);
    assert.ok(Math.hypot(sol.re[1] - 1, sol.im[1]) < 1e-13);
  });

  it('handles large pivot scales without overflow (Smith division)', () => {
    for (const scale of [1e160, 1e80]) {
      const A = new ComplexCooMatrix(2);
      A.set(0, 0, scale, scale);
      A.set(0, 1, 0, 0);
      A.set(1, 0, scale, -scale);
      A.set(1, 1, scale, 0);
      const lu = new ComplexSparseLU();
      lu.factor(toComplexCSC(A));
      // True solution: x = [1 + j0, 0 + j1]
      // Row 0: (s + js)*1 = s + js
      // Row 1: (s - js)*1 + s*(j) = s - js + js = s
      const sol = lu.solve(Float64Array.of(scale, scale), Float64Array.of(scale, 0));
      assert.ok(Math.hypot(sol.re[0] - 1, sol.im[0]) < 1e-12, `scale=${scale} x0`);
      assert.ok(Math.hypot(sol.re[1], sol.im[1] - 1) < 1e-12, `scale=${scale} x1`);
    }
  });

  it('matches bordered 2n×2n SparseLU bit-tightly on a 50-stage RC ladder', () => {
    const N = 50;
    const R = 100;
    const C = 1e-8;
    const omega = 2 * Math.PI * 10000;
    const dim = N + 1; // N nodes + 1 vsource row

    const Ac = new ComplexCooMatrix(dim);
    const Ar = new CooMatrix(2 * dim);
    const addBoth = (r, c, g, b) => {
      Ac.add(r, c, g, b);
      if (g !== 0) { Ar.add(r, c, g); Ar.add(r + dim, c + dim, g); }
      if (b !== 0) { Ar.add(r, c + dim, -b); Ar.add(r + dim, c, b); }
    };
    const g = 1 / R;
    const susc = omega * C;
    for (let k = 0; k < N; k++) {
      addBoth(k, k, g, 0);
      if (k + 1 < N) {
        addBoth(k + 1, k + 1, g, 0);
        addBoth(k, k + 1, -g, 0);
        addBoth(k + 1, k, -g, 0);
      }
      addBoth(k, k, 0, susc);
    }
    addBoth(0, N, 1, 0);
    addBoth(N, 0, 1, 0);

    const bC = new Float64Array(dim); bC[N] = 1;
    const bR = new Float64Array(2 * dim); bR[N] = 1;

    const luC = new ComplexSparseLU();
    luC.factor(toComplexCSC(Ac));
    const xC = luC.solve(bC);

    const luR = new SparseLU();
    luR.factor(toCSC(Ar));
    const xR = luR.solve(bR);

    for (let i = 0; i < N; i++) {
      const err = Math.hypot(xC.re[i] - xR[i], xC.im[i] - xR[i + dim]);
      assert.ok(err < 1e-13, `node ${i}: complex vs bordered diff ${err}`);
    }
  });
});

describe('AC Bode accuracy with ComplexSparseLU across RC, RLC, BJT, and MOSFET', () => {
  const GND = { id: 'G1', kind: 'gnd', params: {}, terminals: ['gnd'] };
  const R = (id, ohms) => ({ id, kind: 'resistor', params: { ohms }, terminals: ['a', 'b'] });

  it('RC low-pass matches analytic H(jω) = 1/(1 + jωRC) within 0.01% / 0.01°', () => {
    const ohms = 2200;
    const farads = 47e-9;
    const parts = [
      GND,
      { id: 'V1', kind: 'vsource', params: { volts: 0 }, terminals: ['pos', 'neg'] },
      R('R1', ohms),
      { id: 'C1', kind: 'capacitor', params: { farads }, terminals: ['a', 'b'] },
    ];
    const nets = [
      { id: 'in', terminals: [{ part: 'V1', terminal: 'pos' }, { part: 'R1', terminal: 'a' }] },
      { id: 'out', terminals: [{ part: 'R1', terminal: 'b' }, { part: 'C1', terminal: 'a' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'V1', terminal: 'neg' }, { part: 'C1', terminal: 'b' }] },
    ];
    const board = new BoardImpl(5);
    board.setNetlist(parts, nets);
    const freqs = [10, 100, 1539.2, 10000, 100000];
    const rows = board.runAc({
      sourceId: 'V1', frequencies: freqs, probes: ['out'],
      analysisProfile: 'source-analysis-v1', nodeRegularizationSiemens: 0,
    });
    for (const row of rows) {
      const wRC = 2 * Math.PI * row.hz * ohms * farads;
      const expMag = 1 / Math.hypot(1, wRC);
      const expPhase = -Math.atan(wRC) * 180 / Math.PI;
      const { mag, phaseDeg } = row.results.get('out');
      assert.ok(Math.abs(mag - expMag) / expMag < 1e-4, `f=${row.hz}: mag ${mag} vs ${expMag}`);
      assert.ok(Math.abs(phaseDeg - expPhase) < 0.01, `f=${row.hz}: phase ${phaseDeg} vs ${expPhase}`);
    }
  });

  it('RLC bandpass matches analytic H(jω) = R / (R + j(ωL − 1/ωC)) within 0.01% / 0.01°', () => {
    const ohms = 50;
    const henrys = 10e-3;
    const farads = 1e-6;
    const parts = [
      GND,
      { id: 'V1', kind: 'vsource', params: { volts: 0 }, terminals: ['pos', 'neg'] },
      { id: 'L1', kind: 'inductor', params: { henrys }, terminals: ['a', 'b'] },
      { id: 'C1', kind: 'capacitor', params: { farads }, terminals: ['a', 'b'] },
      R('R1', ohms),
    ];
    const nets = [
      { id: 'in', terminals: [{ part: 'V1', terminal: 'pos' }, { part: 'L1', terminal: 'a' }] },
      { id: 'lc', terminals: [{ part: 'L1', terminal: 'b' }, { part: 'C1', terminal: 'a' }] },
      { id: 'out', terminals: [{ part: 'C1', terminal: 'b' }, { part: 'R1', terminal: 'a' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'V1', terminal: 'neg' }, { part: 'R1', terminal: 'b' }] },
    ];
    const board = new BoardImpl(5);
    board.setNetlist(parts, nets);
    const f0 = 1 / (2 * Math.PI * Math.sqrt(henrys * farads));
    const freqs = [f0 * 0.2, f0 * 0.8, f0, f0 * 1.25, f0 * 5];
    const rows = board.runAc({
      sourceId: 'V1', frequencies: freqs, probes: ['out'],
      analysisProfile: 'source-analysis-v1', nodeRegularizationSiemens: 0,
    });
    for (const row of rows) {
      const w = 2 * Math.PI * row.hz;
      const x = w * henrys - 1 / (w * farads);
      const expMag = ohms / Math.hypot(ohms, x);
      const expPhase = -Math.atan2(x, ohms) * 180 / Math.PI;
      const { mag, phaseDeg } = row.results.get('out');
      assert.ok(Math.abs(mag - expMag) / expMag < 1e-4, `f=${row.hz}: mag ${mag} vs ${expMag}`);
      assert.ok(Math.abs(phaseDeg - expPhase) < 0.01, `f=${row.hz}: phase ${phaseDeg} vs ${expPhase}`);
    }
  });

  it('common-emitter BJT AC gain matches analytic −gm·RC and 180° inversion', () => {
    const rc = 1000;
    const parts = [
      GND,
      { id: 'VCC', kind: 'vsource', params: { volts: 5 }, terminals: ['pos', 'neg'] },
      { id: 'VIN', kind: 'vsource', params: { volts: 0.65 }, terminals: ['pos', 'neg'] },
      R('RC', rc),
      {
        id: 'Q1', kind: 'npn',
        params: { model: 'shockley', is: 1e-14, beta: 100, br: 1, n: 1 },
        terminals: ['base', 'collector', 'emitter'],
      },
    ];
    const nets = [
      { id: 'vcc', terminals: [{ part: 'VCC', terminal: 'pos' }, { part: 'RC', terminal: 'a' }] },
      { id: 'base', terminals: [{ part: 'VIN', terminal: 'pos' }, { part: 'Q1', terminal: 'base' }] },
      { id: 'coll', terminals: [{ part: 'RC', terminal: 'b' }, { part: 'Q1', terminal: 'collector' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'VCC', terminal: 'neg' }, { part: 'VIN', terminal: 'neg' }, { part: 'Q1', terminal: 'emitter' }] },
    ];
    const board = new BoardImpl(5);
    board.setNetlist(parts, nets);
    const op = board.operatingPoint();
    const ic = op.branchCurrents.get('Q1').get('collector');
    assert.ok(ic > 1e-4 && op.nodeVoltages.get('coll') > 0.5, 'Q1 must be in forward-active region');
    const vt = 0.0258519910246;
    const expectedGain = (ic / vt) * rc;
    const rows = board.runAc({
      sourceId: 'VIN', frequencies: [100, 1000, 10000], probes: ['coll'],
      analysisProfile: 'source-analysis-v1', nodeRegularizationSiemens: 0,
    });
    for (const row of rows) {
      const { mag, phaseDeg } = row.results.get('coll');
      assert.ok(Math.abs(mag - expectedGain) / expectedGain < 0.01,
        `f=${row.hz}: BJT |Av|=${mag.toFixed(2)} vs expected ${expectedGain.toFixed(2)}`);
      assert.ok(Math.abs(Math.abs(phaseDeg) - 180) < 0.1,
        `f=${row.hz}: BJT phase ${phaseDeg}° must be ±180°`);
    }
  });

  it('common-source Level-1 MOSFET AC gain and pole match analytic −gm·(RD‖ro)/(1 + jω·Req·CL)', () => {
    const rd = 1000;
    const cl = 10e-9;
    const kp = 100e-6;
    const w = 100e-6;
    const l = 1e-6;
    const vth = 1.0;
    const lambda = 0.02;
    const vgs = 2.0;
    const parts = [
      GND,
      { id: 'VDD', kind: 'vsource', params: { volts: 10 }, terminals: ['pos', 'neg'] },
      { id: 'VG', kind: 'vsource', params: { volts: vgs }, terminals: ['pos', 'neg'] },
      R('RD', rd),
      { id: 'CL', kind: 'capacitor', params: { farads: cl }, terminals: ['a', 'b'] },
      {
        id: 'M1', kind: 'nmos',
        params: { model: 'level1', vth, kp, w, l, lambda, bulkAtGround: true },
        terminals: ['drain', 'gate', 'source'],
      },
    ];
    const nets = [
      { id: 'vdd', terminals: [{ part: 'VDD', terminal: 'pos' }, { part: 'RD', terminal: 'a' }] },
      { id: 'gate', terminals: [{ part: 'VG', terminal: 'pos' }, { part: 'M1', terminal: 'gate' }] },
      { id: 'drain', terminals: [{ part: 'RD', terminal: 'b' }, { part: 'CL', terminal: 'a' }, { part: 'M1', terminal: 'drain' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'VDD', terminal: 'neg' }, { part: 'VG', terminal: 'neg' }, { part: 'CL', terminal: 'b' }, { part: 'M1', terminal: 'source' }] },
    ];
    const board = new BoardImpl(10);
    board.setNetlist(parts, nets);
    const op = board.operatingPoint();
    const vds = op.nodeVoltages.get('drain');
    assert.ok(vds > vgs - vth, 'M1 must be in saturation');
    const k = 0.5 * kp * (w / l);
    const vov = vgs - vth;
    const gm = 2 * k * vov * (1 + lambda * vds);
    const gds = k * vov * vov * lambda;
    const rEq = 1 / (1 / rd + gds);
    const av0 = gm * rEq;

    const freqs = [10, 1000, 1 / (2 * Math.PI * rEq * cl), 100000];
    const rows = board.runAc({
      sourceId: 'VG', frequencies: freqs, probes: ['drain'],
      analysisProfile: 'source-analysis-v1', nodeRegularizationSiemens: 0,
    });
    for (const row of rows) {
      const wRC = 2 * Math.PI * row.hz * rEq * cl;
      const expMag = av0 / Math.hypot(1, wRC);
      // Inverting stage: -180° - atan(wRC) wrapped to (-180°, 180°]
      let expPhase = -180 - Math.atan(wRC) * 180 / Math.PI;
      if (expPhase <= -180) expPhase += 360;
      const { mag, phaseDeg } = row.results.get('drain');
      assert.ok(Math.abs(mag - expMag) / expMag < 1e-3,
        `f=${row.hz}: MOS |Av|=${mag} vs ${expMag}`);
      const phaseErr = Math.min(
        Math.abs(phaseDeg - expPhase),
        Math.abs(Math.abs(phaseDeg - expPhase) - 360));
      assert.ok(phaseErr < 0.1,
        `f=${row.hz}: MOS phase ${phaseDeg}° vs ${expPhase}°`);
    }
  });
});
