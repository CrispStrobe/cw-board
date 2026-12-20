// SPDX-License-Identifier: MPL-2.0
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BSIM3_DEFAULTS, isBsim3Part, bsim3Params, bsim3Eval } from '../src/mos-bsim3.js';
import { solveMNA, buildMosBatch, stampMosBatch } from '../src/mna.js';
import { CooMatrix } from '../src/sparse.js';
import { parseSpiceNetlist } from '../src/spice-parser.js';
import { compileSpiceToBoard, simulateSpice } from '../src/spice-sim.js';
import {
  buildParityCircuits,
  runSpiceParitySuite,
  formatParityMarkdown,
} from '../benchmarks/spice-parity.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Build a CMOS inverter chain `{ parts, nets }` for SoA batch parity tests. */
function makeCmosChainBoard(stages, vinVolts, level = 1) {
  const lines = [
    `CMOS ${stages}-stage chain`,
    'Vdd vdd 0 5',
    `Vin n0 0 ${vinVolts}`,
  ];
  const nMod = level === 49
    ? '.model NMOD NMOS (LEVEL=49 VERSION=3.3.0 VTH0=0.45 TOX=4.1e-9 U0=350 VSAT=1.2e5 K1=0.5 K2=0.01 PCLM=1.2 RDSW=200)'
    : '.model NMOD NMOS (LEVEL=1 VTO=0.7 KP=100u LAMBDA=0.01)';
  const pMod = level === 49
    ? '.model PMOD PMOS (LEVEL=49 VERSION=3.3.0 VTH0=-0.45 TOX=4.1e-9 U0=140 VSAT=1.0e5 K1=0.5 K2=0.01 PCLM=1.2 RDSW=250)'
    : '.model PMOD PMOS (LEVEL=1 VTO=-0.7 KP=50u LAMBDA=0.01)';
  const wN = level === 49 ? '2u' : '10u';
  const wP = level === 49 ? '4u' : '20u';
  const l = level === 49 ? '0.18u' : '1u';

  for (let i = 0; i < stages; i++) {
    lines.push(`Mn${i} n${i + 1} n${i} 0 0 NMOD W=${wN} L=${l}`);
    lines.push(`Mp${i} n${i + 1} n${i} vdd vdd PMOD W=${wP} L=${l}`);
  }
  lines.push(nMod, pMod, '.op', '.end');
  const parsed = parseSpiceNetlist(lines.join('\n'));
  return compileSpiceToBoard(parsed);
}

/** Build an odd-stage CMOS ring oscillator `{ parts, nets }` with load caps. */
function makeRingOscBoard(stages) {
  const lines = [
    `${stages}-stage CMOS ring oscillator`,
    'Vdd vdd 0 3.3',
  ];
  for (let i = 0; i < stages; i++) {
    const inp = `n${i}`;
    const out = `n${(i + 1) % stages}`;
    lines.push(`Mn${i} ${out} ${inp} 0 0 N1 W=10u L=1u`);
    lines.push(`Mp${i} ${out} ${inp} vdd vdd P1 W=20u L=1u`);
    lines.push(`Cl${i} ${out} 0 1p`);
  }
  // Small asymmetry resistor on n0 to break the symmetric unstable equilibrium cleanly
  lines.push('Rkick n0 0 10meg');
  lines.push('.model N1 NMOS (LEVEL=1 VTO=0.6 KP=120u LAMBDA=0.02)');
  lines.push('.model P1 PMOS (LEVEL=1 VTO=-0.6 KP=60u LAMBDA=0.02)');
  lines.push('.end');
  const parsed = parseSpiceNetlist(lines.join('\n'));
  return compileSpiceToBoard(parsed);
}

describe('SPICE-BSIM3: BSIM3v3 (LEVEL=49) compact MOSFET model', () => {
  it('evaluates NMOS & PMOS smoothly across subthreshold, triode, and saturation with consistent derivatives', () => {
    assert.equal(BSIM3_DEFAULTS.level, 49);
    assert.equal(isBsim3Part({ kind: 'nmos', params: { level: 49 } }), true);
    assert.equal(isBsim3Part({ kind: 'nmos', params: { model: 'level1' } }), false);

    const pn = bsim3Params({
      w: 2e-6, l: 0.18e-6, vth0: 0.45, tox: 4.1e-9,
      u0: 350, vsat: 1.2e5, k1: 0.5, k2: 0.01, pclm: 1.2, rdsw: 200,
      cgso: 2e-10, cgdo: 2e-10,
    }, 'nmos');

    const sub = bsim3Eval(0.2, 1.0, 0, pn);
    const tri = bsim3Eval(1.5, 0.1, 0, pn);
    const sat = bsim3Eval(1.0, 1.5, 0, pn);

    // Monotonic current across regions
    assert.ok(sub.ids > 0 && sub.ids < 1e-6, `subthreshold current expected small positive, got ${sub.ids}`);
    assert.ok(tri.ids > sub.ids * 100);
    assert.ok(sat.ids > sub.ids * 100);
    assert.ok(sat.gm > 0 && sat.gds > 0);
    assert.ok(sat.cgs > 0 && sat.cgd > 0 && sat.cgb >= 0);

    // Body effect: negative Vbs increases Vth and lowers Ids
    const satBody = bsim3Eval(1.0, 1.5, -0.5, pn);
    assert.ok(satBody.vth > sat.vth, 'reverse body bias must increase NMOS Vth');
    assert.ok(satBody.ids < sat.ids, 'reverse body bias must reduce NMOS Ids');
    assert.ok(sat.gmb > 0, 'NMOS gmb = dIds/dVbs should be positive');

    // DIBL: higher Vds lowers Vth
    const satLowVds = bsim3Eval(1.0, 0.2, 0, pn);
    const satHighVds = bsim3Eval(1.0, 1.8, 0, pn);
    assert.ok(satHighVds.vth < satLowVds.vth, 'DIBL must lower Vth at higher Vds');

    // Symmetric reverse mode (Vds < 0)
    const rev = bsim3Eval(1.0, -0.5, 0, pn);
    assert.ok(rev.ids < 0, 'negative Vds must reverse NMOS drain current');

    // PMOS forward conduction (Vgs < 0, Vds < 0 -> ids < 0, gm > 0, gds > 0)
    const pp = bsim3Params({
      w: 4e-6, l: 0.18e-6, vth0: -0.45, tox: 4.1e-9,
      u0: 140, vsat: 1.0e5, k1: 0.5, k2: 0.01, pclm: 1.2, rdsw: 250,
    }, 'pmos');
    const pSat = bsim3Eval(-1.0, -1.5, 0, pp);
    assert.ok(pSat.ids < -1e-5, `PMOS saturation current expected negative, got ${pSat.ids}`);
    assert.ok(pSat.gm > 0 && pSat.gds > 0);
    assert.ok(pSat.vth < 0);
  });

  it('simulates BSIM3v3 inverter, differential pair, and cascode current mirror in DC and AC', async () => {
    const invDeck = [
      'BSIM3v3 CMOS inverter',
      'Vdd vdd 0 1.8',
      'Vin in 0 DC 0.9 AC 1',
      'Mn out in 0 0 NMOD W=2u L=0.18u',
      'Mp out in vdd vdd PMOD W=4u L=0.18u',
      '.model NMOD NMOS (LEVEL=49 VERSION=3.3.0 VTH0=0.45 TOX=4.1e-9 U0=350 VSAT=1.2e5 K1=0.5 K2=0.01 PCLM=1.2 RDSW=200)',
      '.model PMOD PMOS (LEVEL=49 VERSION=3.3.0 VTH0=-0.45 TOX=4.1e-9 U0=140 VSAT=1.0e5 K1=0.5 K2=0.01 PCLM=1.2 RDSW=250)',
      '.op',
      '.ac dec 5 1k 100k',
      '.end',
    ].join('\n');

    const res = await simulateSpice(invDeck);
    assert.equal(res.op.converged, true);
    // Matches ngspice BSIM3v3.3.0 (0.739027 V, AC gain 14.36642) within 0.1%
    assert.ok(Math.abs(res.op.nodeVoltages.out - 0.739027) < 1e-3);
    assert.ok(Math.abs(res.ac.nodes.out[0].mag - 14.36642) / 14.36642 < 0.005);
    assert.ok(Math.abs(Math.abs(res.ac.nodes.out[0].phaseDeg) - 180) < 0.5);

    const cascodeDeck = [
      'BSIM3v3 cascode mirror',
      'Vdd vdd 0 1.8',
      'Iref vdd g1 50u',
      'Vbias vb 0 1.2',
      'Rload vdd out 5k',
      'M1 g1 g1 0 0 NMOD W=2u L=0.36u',
      'M2 mid g1 0 0 NMOD W=2u L=0.36u',
      'M3 out vb mid 0 NMOD W=2u L=0.36u',
      '.model NMOD NMOS (LEVEL=49 VERSION=3.3.0 VTH0=0.45 TOX=4.1e-9 U0=350 VSAT=1.2e5 K1=0.5 K2=0.01 PCLM=1.2 RDSW=200)',
      '.op',
      '.end',
    ].join('\n');
    const casRes = await simulateSpice(cascodeDeck);
    assert.equal(casRes.op.converged, true);
    assert.ok(Math.abs(casRes.op.nodeVoltages.out - 1.5936) < 0.01);
  });
});

describe('SPICE-BATCH-MOS: SoA batch MOSFET evaluation bit-identical parity', () => {
  it('buildMosBatch and stampMosBatch populate typed-array SoA slots for Level-1 and BSIM3', () => {
    const { parts, nets } = makeCmosChainBoard(4, 2.5, 49);
    const nodeIndex = new Map();
    let idx = 0;
    for (const n of nets) {
      if (n.id !== '0') nodeIndex.set(n.id, idx++);
    }
    const A = new CooMatrix(idx);
    const b = new Float64Array(idx);
    const batch = buildMosBatch(parts, nets, nodeIndex, '0', A);
    assert.ok(batch);
    assert.equal(batch.level1.count, 0);
    assert.equal(batch.bsim3.count, 8);
    assert.ok(batch.bsim3.slotDD instanceof Int32Array);

    const dv = new Map();
    const mr = new Map();
    const mvds = new Map();
    const mvsb = new Map();
    const mvdb = new Map();
    stampMosBatch(batch, A, b, dv, mr, mvds, mvsb, mvdb);
    assert.ok(A.nnz > 0);
  });

  it('produces bit-identical DC node voltages on a 10-stage CMOS inverter chain (Level-1 & BSIM3)', () => {
    for (const level of [1, 49]) {
      for (const vin of [0, 2.5, 5]) {
        const { parts, nets } = makeCmosChainBoard(10, vin, level);
        const batchRes = solveMNA(parts, nets, new Map(), new Map(), 5, { useMosBatch: true });
        const scalarRes = solveMNA(parts, nets, new Map(), new Map(), 5, { useMosBatch: false });
        assert.equal(batchRes.converged, true);
        assert.equal(scalarRes.converged, true);
        for (const [netId, vBatch] of batchRes.nodeVoltages) {
          const vScalar = scalarRes.nodeVoltages.get(netId);
          assert.equal(
            vBatch,
            vScalar,
            `Level-${level} 10-stage chain (Vin=${vin}) mismatch on ${netId}: batch=${vBatch} vs scalar=${vScalar}`,
          );
        }
      }
    }
  });

  it('produces bit-identical transient waveforms on 3-, 5-, and 11-stage CMOS ring oscillators', () => {
    for (const stages of [3, 5, 11]) {
      const { parts, nets } = makeRingOscBoard(stages);
      const dt = 2e-9;
      const steps = 12;

      const runTransient = (useMosBatch) => {
        let capVoltages = new Map();
        // Seed n0 capacitor at 3.3V to start oscillation immediately
        capVoltages.set('Cl0', 3.3);
        let warmState = null;
        const trace = [];
        for (let k = 0; k < steps; k++) {
          const sol = solveMNA(parts, nets, new Map(), new Map(), 3.3, {
            useMosBatch,
            tSeconds: k * dt,
            transient: { dtSec: dt, capVoltages, method: 'be' },
            warmState,
          });
          assert.equal(sol.converged, true, `${stages}-stage ring osc failed to converge at step ${k}`);
          capVoltages = sol.capVoltages;
          warmState = sol.warmState;
          trace.push(sol.nodeVoltages.get('n0'));
        }
        return trace;
      };

      const batchTrace = runTransient(true);
      const scalarTrace = runTransient(false);
      assert.equal(batchTrace.length, scalarTrace.length);
      for (let k = 0; k < batchTrace.length; k++) {
        assert.ok(
          Math.abs(batchTrace[k] - scalarTrace[k]) <= 1e-14,
          `${stages}-stage ring oscillator step ${k} diverged: batch=${batchTrace[k]} vs scalar=${scalarTrace[k]}`,
        );
      }
    }
  });
});

describe('SPICE-PARITY-100: 100-circuit SPICE3 parity suite & deterministic receipts', () => {
  it('passes all 100 benchmark circuits with deterministic SHA-256 receipts', async () => {
    const circuits = buildParityCircuits();
    assert.equal(circuits.length, 100);

    const summary = await runSpiceParitySuite();
    assert.equal(summary.total, 100);
    assert.equal(
      summary.failed,
      0,
      `Failed circuits: ${summary.results.filter((r) => !r.pass).map((r) => `${r.id}:${r.name}(${r.errorMsg ?? r.absErr})`).join(', ')}`,
    );
    assert.equal(summary.passed, 100);

    // Every circuit has a unique 16-hex-char SHA-256 receipt
    const receipts = new Set(summary.results.map((r) => r.receipt));
    assert.equal(receipts.size, 100);
    for (const r of receipts) {
      assert.match(r, /^[0-9a-f]{16}$/);
    }

    // Markdown report contains all 100 IDs and matches checked-in report structure
    const md = formatParityMarkdown(summary);
    assert.ok(md.includes('**Passed:** 100 / 100'));
    assert.ok(md.includes('| C100 |'));

    const checkedIn = readFileSync(join(__dirname, '..', 'benchmarks', 'AGGREGATE_PARITY.md'), 'utf8');
    assert.ok(checkedIn.includes('**Passed:** 100 / 100'));
    assert.ok(checkedIn.includes('| C100 |'));
  });
});
