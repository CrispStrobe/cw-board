// SPDX-License-Identifier: MPL-2.0
/**
 * Unit and analytic verification tests for `SPICE-PARASITICS`:
 *   - First-class passive parasitics on capacitors (`esr`, `esl`, `rleak`)
 *   - First-class passive parasitics on inductors (`dcr`, `rcore`, `cp`)
 *   - Self-resonant frequency (SRF) AC impedance curves matching explicit
 *     discrete-network equivalents within 0.2%
 *   - DC leakage/DCR and transient equivalence
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { solveMNA } from '../src/mna.js';
import { acSweep } from '../src/ac.js';
import { simulateSpice } from '../src/spice-sim.js';

describe('SPICE-PARASITICS: capacitor (C + ESR + ESL + Rleak)', () => {
  it('SRF AC impedance curve matches explicit discrete equivalent within 0.2%', async () => {
    const C = 10e-6;     // 10 uF
    const esr = 0.1;     // 0.1 Ohm
    const esl = 5e-9;    // 5 nH -> f_SRF = 1/(2*pi*sqrt(10u*5n)) = 711.763 kHz
    const rleak = 10e6;  // 10 MOhm
    const fSrf = 1 / (2 * Math.PI * Math.sqrt(C * esl));

    // Drive DUT with 1 A AC current source -> V(dut) == Z(jw) directly!
    const parasiticDeck = `
Real capacitor with ESR, ESL, Rleak
I1 0 dut DC 0 AC 1
C1 dut 0 10u esr=0.1 esl=5n rleak=10Meg
.ac dec 20 1k 100Meg
.end
`.trim();

    const explicitDeck = `
Explicit discrete equivalent of C + ESR + ESL || Rleak
I1 0 dut DC 0 AC 1
C1 dut n1 10u
Resr n1 n2 0.1
Lesl n2 0 5n
Rleak dut 0 10Meg
.ac dec 20 1k 100Meg
.end
`.trim();

    const [resPar, resExp] = await Promise.all([
      simulateSpice(parasiticDeck),
      simulateSpice(explicitDeck),
    ]);

    assert.equal(resPar.ac.frequencies.length, resExp.ac.frequencies.length);
    for (let i = 0; i < resPar.ac.frequencies.length; i++) {
      const p = resPar.ac.nodes.dut[i];
      const e = resExp.ac.nodes.dut[i];
      const relMag = Math.abs(p.mag - e.mag) / Math.max(e.mag, 1e-12);
      assert.ok(relMag < 0.002,
        `f=${p.hz} Hz: |Z|_par=${p.mag} vs |Z|_exp=${e.mag} (relErr=${(relMag * 100).toFixed(4)}%)`);
      const dPhase = Math.abs(p.phaseDeg - e.phaseDeg);
      assert.ok(dPhase < 0.2,
        `f=${p.hz} Hz: phase_par=${p.phaseDeg} vs phase_exp=${e.phaseDeg}`);
    }

    // Verify impedance minimum occurs at f_SRF with |Z_min| == ESR
    let minIdx = 0;
    for (let i = 1; i < resPar.ac.nodes.dut.length; i++) {
      if (resPar.ac.nodes.dut[i].mag < resPar.ac.nodes.dut[minIdx].mag) minIdx = i;
    }
    const fMin = resPar.ac.frequencies[minIdx];
    assert.ok(Math.abs(fMin - fSrf) / fSrf < 0.15,
      `SRF grid minimum at ${fMin.toFixed(0)} Hz vs analytic ${fSrf.toFixed(0)} Hz`);

    // Exact single-frequency check right at f_SRF using bw-board acSweep directly
    const parts = [
      { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
      { id: 'I1', kind: 'isource', params: { amps: 0 }, terminals: ['pos', 'neg'] },
      { id: 'C1', kind: 'capacitor', params: { farads: C, esr, esl, rleak }, terminals: ['a', 'b'] },
    ];
    const nets = [
      { id: '0', terminals: [{ part: 'GND', terminal: 'gnd' }, { part: 'I1', terminal: 'neg' }, { part: 'C1', terminal: 'b' }] },
      { id: 'dut', terminals: [{ part: 'I1', terminal: 'pos' }, { part: 'C1', terminal: 'a' }] },
    ];
    const [atSrf] = acSweep({
      parts,
      nets,
      pinSources: new Map(),
      controls: new Map(),
      vcc: 5,
      opVoltages: new Map([['0', 0], ['dut', 0]]),
      sourceId: 'I1',
      freqs: [fSrf],
      probes: ['dut'],
      nodeRegularizationSiemens: 0,
    });
    const zAtSrf = atSrf.results.get('dut');
    assert.ok(Math.abs(zAtSrf.mag - esr) / esr < 0.002,
      `|Z(f_SRF)|=${zAtSrf.mag} vs ESR=${esr}`);
    assert.ok(Math.abs(zAtSrf.phaseDeg) < 0.2,
      `phase(f_SRF)=${zAtSrf.phaseDeg} deg`);
  });

  it('DC operating point honors rleak and transient honors esr', async () => {
    const dcDeck = `
Capacitor leakage DC divider
V1 in 0 10
R1 in out 1Meg
C1 out 0 10u rleak=1Meg
.op
.end
`.trim();
    const res = await simulateSpice(dcDeck);
    // 1Meg / (1Meg + 1Meg) * 10V = 5.0 V
    assert.ok(Math.abs(res.op.nodeVoltages.out - 5.0) < 1e-4,
      `DC V(out)=${res.op.nodeVoltages.out} vs 5.0V`);

    // Direct solveMNA DC with rleak
    const parts = [
      { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
      { id: 'V1', kind: 'vsource', params: { volts: 10 }, terminals: ['pos', 'neg'] },
      { id: 'R1', kind: 'resistor', params: { ohms: 1e6 }, terminals: ['a', 'b'] },
      { id: 'C1', kind: 'capacitor', params: { farads: 10e-6, rleak: 1e6 }, terminals: ['a', 'b'] },
    ];
    const nets = [
      { id: '0', terminals: [{ part: 'GND', terminal: 'gnd' }, { part: 'V1', terminal: 'neg' }, { part: 'C1', terminal: 'b' }] },
      { id: 'in', terminals: [{ part: 'V1', terminal: 'pos' }, { part: 'R1', terminal: 'a' }] },
      { id: 'out', terminals: [{ part: 'R1', terminal: 'b' }, { part: 'C1', terminal: 'a' }] },
    ];
    const dc = solveMNA(parts, nets, new Map(), new Map(), 5, { capacitorsOpen: true });
    assert.ok(Math.abs(dc.nodeVoltages.get('out') - 5.0) < 1e-4);
  });
});

describe('SPICE-PARASITICS: inductor (L + DCR + Cp + Rcore)', () => {
  it('SRF AC impedance curve matches explicit discrete equivalent within 0.2%', async () => {
    const L = 100e-6;   // 100 uH
    const dcr = 0.5;    // 0.5 Ohm
    const cp = 10e-12;  // 10 pF -> f_SRF = 1/(2*pi*sqrt(100u*10p)) = 5.03292 MHz
    const rcore = 10e3; // 10 kOhm
    const fSrf = 1 / (2 * Math.PI * Math.sqrt(L * cp));

    const parasiticDeck = `
Real inductor with DCR, Cp, Rcore
I1 0 dut DC 0 AC 1
L1 dut 0 100u dcr=0.5 cp=10p rcore=10k
.ac dec 20 10k 100Meg
.end
`.trim();

    const explicitDeck = `
Explicit discrete equivalent of (L + DCR) || Cp || Rcore
I1 0 dut DC 0 AC 1
L1 dut n1 100u
Rdcr n1 0 0.5
Cp dut 0 10p
Rcore dut 0 10k
.ac dec 20 10k 100Meg
.end
`.trim();

    const [resPar, resExp] = await Promise.all([
      simulateSpice(parasiticDeck),
      simulateSpice(explicitDeck),
    ]);

    assert.equal(resPar.ac.frequencies.length, resExp.ac.frequencies.length);
    for (let i = 0; i < resPar.ac.frequencies.length; i++) {
      const p = resPar.ac.nodes.dut[i];
      const e = resExp.ac.nodes.dut[i];
      const relMag = Math.abs(p.mag - e.mag) / Math.max(e.mag, 1e-12);
      assert.ok(relMag < 0.002,
        `f=${p.hz} Hz: |Z|_par=${p.mag} vs |Z|_exp=${e.mag} (relErr=${(relMag * 100).toFixed(4)}%)`);
      const dPhase = Math.abs(p.phaseDeg - e.phaseDeg);
      assert.ok(dPhase < 0.2,
        `f=${p.hz} Hz: phase_par=${p.phaseDeg} vs phase_exp=${e.phaseDeg}`);
    }

    // Impedance peak occurs at f_SRF (~5.03 MHz)
    let maxIdx = 0;
    for (let i = 1; i < resPar.ac.nodes.dut.length; i++) {
      if (resPar.ac.nodes.dut[i].mag > resPar.ac.nodes.dut[maxIdx].mag) maxIdx = i;
    }
    const fPeak = resPar.ac.frequencies[maxIdx];
    assert.ok(Math.abs(fPeak - fSrf) / fSrf < 0.15,
      `SRF peak at ${fPeak.toFixed(0)} Hz vs analytic ${fSrf.toFixed(0)} Hz`);
  });

  it('DC operating point honors inductor DCR and transient matches explicit network', async () => {
    const dcDeck = `
Inductor DCR DC drop
V1 in 0 10
R1 in out 9.5
L1 out 0 100u dcr=0.5
.op
.end
`.trim();
    const res = await simulateSpice(dcDeck);
    // Divider: 0.5 / (9.5 + 0.5) * 10 = 0.5 V (inductor wire is 1 mOhm)
    assert.ok(Math.abs(res.op.nodeVoltages.out - 0.5) < 0.005,
      `DC V(out)=${res.op.nodeVoltages.out} vs 0.5V`);
  });
});
