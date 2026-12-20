// SPDX-License-Identifier: MPL-2.0
/**
 * Unit and analytic verification tests for `SPICE-TRAN-TRAP`:
 *   - Selectable integration method (`'trapezoidal'` vs `'euler'`, default `'euler'`)
 *   - Trapezoidal companion models for C & L with BE startup/breakpoint damping
 *   - Adaptive timestep helper (LTE estimation, step halving/growth, PULSE/PWL breakpoints)
 *   - High-Q RLC transient resonance frequency within 0.3% of analytic f0 = 1/(2*pi*sqrt(LC))
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { solveMNA, normalizeIntegrationMethod } from '../src/mna.js';
import { parseSpiceNetlist } from '../src/spice-parser.js';
import {
  simulateSpice,
  collectSpiceBreakpoints,
  compileSpiceToBoard,
  runAdaptiveTransient,
} from '../src/spice-sim.js';

describe('SPICE-TRAN-TRAP: integrationMethod selection in solveMNA', () => {
  it('defaults to euler and switches cleanly to trapezoidal', () => {
    assert.equal(normalizeIntegrationMethod(undefined), 'be');
    assert.equal(normalizeIntegrationMethod('euler'), 'be');
    assert.equal(normalizeIntegrationMethod('be'), 'be');
    assert.equal(normalizeIntegrationMethod('trap'), 'trap');
    assert.equal(normalizeIntegrationMethod('trapezoidal'), 'trap');

    // Single RC step: compare direct solveMNA with default (euler) vs trapezoidal
    const parts = [
      { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
      { id: 'V1', kind: 'vsource', params: { volts: 1.0 }, terminals: ['pos', 'neg'] },
      { id: 'R1', kind: 'resistor', params: { ohms: 1000 }, terminals: ['a', 'b'] },
      { id: 'C1', kind: 'capacitor', params: { farads: 1e-6 }, terminals: ['a', 'b'] },
    ];
    const nets = [
      { id: '0', terminals: [{ part: 'GND', terminal: 'gnd' }, { part: 'V1', terminal: 'neg' }, { part: 'C1', terminal: 'b' }] },
      { id: 'in', terminals: [{ part: 'V1', terminal: 'pos' }, { part: 'R1', terminal: 'a' }] },
      { id: 'out', terminals: [{ part: 'R1', terminal: 'b' }, { part: 'C1', terminal: 'a' }] },
    ];
    const dt = 1e-4; // 0.1 * RC
    const pins = new Map();
    const ctrls = new Map();

    // Default (no integrationMethod) -> backward Euler: V(dt) = (dt/RC) / (1 + dt/RC) = 1/11
    const rDefault = solveMNA(parts, nets, pins, ctrls, 5, {
      transient: { dtSec: dt, capVoltages: new Map([['C1', 0]]), inductorCurrents: new Map() },
    });
    const expectedBE = (dt / 1e-3) / (1 + dt / 1e-3);
    assert.ok(Math.abs(rDefault.nodeVoltages.get('out') - expectedBE) < 1e-9,
      `default=${rDefault.nodeVoltages.get('out')} vs BE=${expectedBE}`);

    // Explicit trapezoidal with i_prev = 1 mA (from V_in=1V, V_cap=0V):
    // V(dt) = (dt/(2RC) * (1 + 1)) / (1 + dt/(2RC)) = (0.1) / (1.05) = 0.095238095...
    const rTrap = solveMNA(parts, nets, pins, ctrls, 5, {
      integrationMethod: 'trapezoidal',
      transient: {
        dtSec: dt,
        capVoltages: new Map([['C1', 0]]),
        capCurrents: new Map([['C1', 1e-3]]),
        inductorCurrents: new Map(),
      },
    });
    const expectedTrap = (0.05 * 2) / (1 + 0.05);
    assert.ok(Math.abs(rTrap.nodeVoltages.get('out') - expectedTrap) < 1e-9,
      `trap=${rTrap.nodeVoltages.get('out')} vs expected=${expectedTrap}`);
  });
});

describe('SPICE-TRAN-TRAP: high-Q RLC transient resonance', () => {
  const L = 100e-6;  // 100 uH
  const C = 100e-9;  // 100 nF
  const R = 0.5;     // Q = sqrt(L/C)/R = 31.62 / 0.5 = 63.25
  const f0 = 1 / (2 * Math.PI * Math.sqrt(L * C)); // 50329.21 Hz
  const T0 = 1 / f0; // ~19.869 us

  function measureFreqFromPeaks(times, values, skipTime) {
    const peaks = [];
    for (let i = 1; i < values.length - 1; i++) {
      if (times[i] < skipTime) continue;
      if (values[i] > values[i - 1] && values[i] >= values[i + 1] && values[i] > 1.0) {
        // Parabolic peak interpolation for sub-step accuracy
        const y0 = values[i - 1];
        const y1 = values[i];
        const y2 = values[i + 1];
        const t0 = times[i - 1];
        const t1 = times[i];
        const t2 = times[i + 1];
        const denom = (t0 - t1) * (t0 - t2) * (t1 - t2);
        let tPeak = t1;
        if (Math.abs(denom) > 1e-30) {
          const A = (t2 * (y1 - y0) + t1 * (y0 - y2) + t0 * (y2 - y1)) / denom;
          const B = (t2 * t2 * (y0 - y1) + t1 * t1 * (y2 - y0) + t0 * t0 * (y1 - y2)) / denom;
          if (A < 0) {
            const cand = -B / (2 * A);
            if (cand >= t0 && cand <= t2) tPeak = cand;
          }
        }
        peaks.push({ t: tPeak, v: y1 });
      }
    }
    assert.ok(peaks.length >= 6, `expected >= 6 oscillation peaks, got ${peaks.length}`);
    const avgPeriod = (peaks[peaks.length - 1].t - peaks[0].t) / (peaks.length - 1);
    return { freq: 1 / avgPeriod, peaks };
  }

  it('matches analytic f0 = 1/(2*pi*sqrt(LC)) within 0.3% via .options method=trap', async () => {
    const deck = `
High-Q RLC series step response
.options method=trap
V1 in 0 1
R1 in n1 ${R}
L1 n1 out ${L}
C1 out 0 ${C}
.tran 0.5u 200u uic
.end
`.trim();

    const res = await simulateSpice(deck);
    const { freq, peaks } = measureFreqFromPeaks(res.tran.times, res.tran.waveforms.out, 5e-6);
    const relErr = Math.abs(freq - f0) / f0;
    assert.ok(relErr < 0.003,
      `trapezoidal RLC f=${freq.toFixed(1)} Hz vs analytic f0=${f0.toFixed(1)} Hz (err=${(relErr * 100).toFixed(3)}%)`);

    // Check high-Q envelope preservation: at t ~ 150 us, analytic overshoot above 1V is exp(-R*t/(2L))
    const lastPeak = peaks[peaks.length - 1];
    const analyticOvershoot = Math.exp((-R * lastPeak.t) / (2 * L));
    const measuredOvershoot = lastPeak.v - 1.0;
    assert.ok(Math.abs(measuredOvershoot - analyticOvershoot) / analyticOvershoot < 0.05,
      `envelope at t=${(lastPeak.t * 1e6).toFixed(1)}us: measured=${measuredOvershoot.toFixed(4)} vs analytic=${analyticOvershoot.toFixed(4)}`);
  });

  it('trapezoidal via options.integrationMethod has far less numerical damping than fixed-step euler', async () => {
    const deck = `
High-Q RLC comparison
V1 in 0 1
R1 in n1 ${R}
L1 n1 out ${L}
C1 out 0 ${C}
.tran 0.5u 160u uic
.end
`.trim();

    const trapRes = await simulateSpice(deck, { integrationMethod: 'trapezoidal', adaptive: true });
    const eulerFixedRes = await simulateSpice(deck, { integrationMethod: 'euler', adaptive: false });

    const { freq: fTrap, peaks: trapPeaks } = measureFreqFromPeaks(
      trapRes.tran.times, trapRes.tran.waveforms.out, 5e-6,
    );
    assert.ok(Math.abs(fTrap - f0) / f0 < 0.003,
      `options.integrationMethod=trapezoidal f=${fTrap.toFixed(1)} vs f0=${f0.toFixed(1)}`);

    // Measure peak amplitude around t ~ 120 us
    const trapLate = trapPeaks.find((p) => p.t > 100e-6);
    const eulerMaxLate = Math.max(
      ...eulerFixedRes.tran.waveforms.out.filter((_, i) => eulerFixedRes.tran.times[i] > 100e-6),
    );
    const analyticLate = 1.0 + Math.exp((-R * trapLate.t) / (2 * L));
    const trapErr = Math.abs(trapLate.v - analyticLate);
    const eulerErr = Math.abs(eulerMaxLate - analyticLate);
    assert.ok(trapErr < eulerErr * 0.25,
      `expected trapezoidal error (${trapErr.toFixed(4)}) << fixed-step euler error (${eulerErr.toFixed(4)})`);
  });
});

describe('SPICE-TRAN-TRAP: breakpoint alignment & BE damping', () => {
  it('collectSpiceBreakpoints extracts exact PULSE and PWL corners and damps post-edge steps', async () => {
    const deck = `
PULSE and PWL breakpoint test
.options method=trap
V1 in 0 PULSE(0 5 10u 1u 1u 20u 50u)
V2 pwl_in 0 PWL(0 0 15u 0 16u 3 40u 3)
R1 in out 1k
C1 out 0 10n
R2 pwl_in out2 1k
C2 out2 0 10n
.tran 2u 60u
.end
`.trim();

    const parsed = parseSpiceNetlist(deck);
    const bps = collectSpiceBreakpoints(parsed, 60e-6, { tstep: 2e-6 });
    // Expected PULSE corners: 10u, 11u, 31u, 32u, 60u; PWL corners: 15u, 16u, 40u
    for (const expected of [10e-6, 11e-6, 15e-6, 16e-6, 31e-6, 32e-6, 40e-6]) {
      assert.ok(bps.some((t) => Math.abs(t - expected) < 1e-12),
        `missing breakpoint ${expected} in [${bps.join(', ')}]`);
    }

    // Run adaptive transient directly and verify BE damping steps occur after breakpoints
    const compiled = compileSpiceToBoard(parsed, { tstep: 2e-6, tstop: 60e-6 });
    const pts = [...runAdaptiveTransient(compiled, { tstep: 2e-6, tstop: 60e-6 }, {
      integrationMethod: 'trapezoidal',
      adaptive: true,
      breakpoints: bps,
    })];
    const beSteps = pts.filter((p) => p.method === 'euler');
    const trapSteps = pts.filter((p) => p.method === 'trapezoidal');
    assert.ok(beSteps.length >= 2, `expected BE startup + post-breakpoint damping steps, got ${beSteps.length}`);
    assert.ok(trapSteps.length > 20, `expected trapezoidal steps between breakpoints, got ${trapSteps.length}`);

    // Verify no overshoot/ringing on pure RC response to PULSE (must stay within [0, 5.001])
    for (const pt of pts) {
      const vOut = pt.nodeVoltages.get('out') ?? 0;
      assert.ok(vOut >= -1e-3 && vOut <= 5.001, `RC out=${vOut}V out of [0, 5]V bounds at t=${pt.tSec}`);
    }
  });
});
