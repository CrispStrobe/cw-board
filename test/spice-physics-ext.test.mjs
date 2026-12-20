// SPDX-License-Identifier: MPL-2.0
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_OPEN_BYPASS_OHMS,
  DEFAULT_SHORT_BYPASS_OHMS,
  DEFAULT_MLCC_DC_BIAS_CURVE,
  DEFAULT_INDUCTOR_SAT_CURVE,
  DEFAULT_BATTERY_SOC_CURVE,
  evalPwlCurve,
  evalCapDCBias,
  evalInductorSaturation,
  evalBatterySocVoltage,
  stepJunctionThermal,
  createI2tFuse,
  createPptcBreaker,
  applyPartBypass,
  restorePartBypass,
  applyPartBypassToNetlist,
  parseRailVoltage,
  synthesizeRailSources,
  namespaceLibrarySubckts,
  namespaceLibrarySubcktsWithMap,
  computeGappedTransformer,
} from '../src/spice-physics-ext.js';
import { BoardImpl } from '../src/board.js';
import { parseSpiceNetlist } from '../src/spice-parser.js';
import { compileSpiceToBoard, simulateSpice } from '../src/spice-sim.js';

describe('SPICE-PHYSICS-EXT: 1. Piecewise-linear datasheet curves', () => {
  it('evalPwlCurve interpolates, sorts unsorted points, and clamps endpoints', () => {
    const curve = [[10, 50], [0, 100], [5, 80]];
    assert.equal(evalPwlCurve(0, curve), 100);
    assert.equal(evalPwlCurve(2.5, curve), 90);
    assert.equal(evalPwlCurve(5, curve), 80);
    assert.equal(evalPwlCurve(7.5, curve), 65);
    assert.equal(evalPwlCurve(10, curve), 50);
    // Clamping outside bounds
    assert.equal(evalPwlCurve(-5, curve), 100);
    assert.equal(evalPwlCurve(25, curve), 50);
    // Original array is not mutated
    assert.deepEqual(curve[0], [10, 50]);
  });

  it('evalPwlCurve supports object points and linear extrapolation when clamp=false', () => {
    const curve = [{ x: 0, y: 0 }, { x: 10, y: 20 }];
    assert.equal(evalPwlCurve(15, curve, { clamp: false }), 30);
    assert.equal(evalPwlCurve(-2, curve, { clamp: false }), -4);
  });

  it('evalCapDCBias models symmetric MLCC C(V_DC) rolloff with monotonic clamping', () => {
    const c0 = 10e-6; // 10 uF
    const curve = [[0, 1.0], [5, 0.8], [10, 0.5], [16, 0.3]];
    assert.ok(Math.abs(evalCapDCBias(c0, 0, curve) - 10e-6) < 1e-12);
    assert.ok(Math.abs(evalCapDCBias(c0, 2.5, curve) - 9e-6) < 1e-12);
    // Polarity symmetric
    assert.equal(evalCapDCBias(c0, -5, curve), evalCapDCBias(c0, 5, curve));
    // Clamped above max voltage
    assert.ok(Math.abs(evalCapDCBias(c0, 50, curve) - 3e-6) < 1e-12);

    // Non-monotonic bump in noisy table is flattened monotonically
    const noisy = [[0, 1.0], [5, 0.7], [8, 0.75], [12, 0.4]];
    const at5 = evalCapDCBias(c0, 5, noisy);
    const at8 = evalCapDCBias(c0, 8, noisy);
    assert.ok(at8 <= at5 + 1e-15, `expected monotonic non-increasing, got ${at8} > ${at5}`);
    assert.ok(Math.abs(at8 - 7e-6) < 1e-12);

    // Default reference curve is strictly decreasing across bias range
    const cLow = evalCapDCBias(c0, 1, DEFAULT_MLCC_DC_BIAS_CURVE);
    const cHigh = evalCapDCBias(c0, 12, DEFAULT_MLCC_DC_BIAS_CURVE);
    assert.ok(cHigh < cLow);
  });

  it('evalInductorSaturation models symmetric L(I) saturation rolloff', () => {
    const l0 = 100e-6; // 100 uH
    const curve = [[0, 1.0], [2, 0.9], [4, 0.5], [6, 0.2]];
    assert.ok(Math.abs(evalInductorSaturation(l0, 0, curve) - 100e-6) < 1e-12);
    assert.ok(Math.abs(evalInductorSaturation(l0, 3, curve) - 70e-6) < 1e-12);
    assert.equal(evalInductorSaturation(l0, -3, curve), evalInductorSaturation(l0, 3, curve));
    assert.ok(Math.abs(evalInductorSaturation(l0, 10, curve) - 20e-6) < 1e-12);
    assert.ok(evalInductorSaturation(l0, 5, DEFAULT_INDUCTOR_SAT_CURVE) < l0 * 0.5);
  });

  it('evalBatterySocVoltage models V(SoC) discharge curve with clamping', () => {
    assert.ok(Math.abs(evalBatterySocVoltage(0, DEFAULT_BATTERY_SOC_CURVE) - 3.0) < 1e-9);
    assert.ok(Math.abs(evalBatterySocVoltage(1, DEFAULT_BATTERY_SOC_CURVE) - 4.2) < 1e-9);
    assert.ok(Math.abs(evalBatterySocVoltage(-0.2, DEFAULT_BATTERY_SOC_CURVE) - 3.0) < 1e-9);
    assert.ok(Math.abs(evalBatterySocVoltage(1.5, DEFAULT_BATTERY_SOC_CURVE) - 4.2) < 1e-9);

    const v20 = evalBatterySocVoltage(0.2, DEFAULT_BATTERY_SOC_CURVE);
    const v50 = evalBatterySocVoltage(0.5, DEFAULT_BATTERY_SOC_CURVE);
    const v80 = evalBatterySocVoltage(0.8, DEFAULT_BATTERY_SOC_CURVE);
    assert.ok(v20 < v50 && v50 < v80);

    // Percent-domain custom curve
    const pctCurve = [[0, 3.0], [50, 3.7], [100, 4.2]];
    assert.ok(Math.abs(evalBatterySocVoltage(25, pctCurve) - 3.35) < 1e-9);
  });
});

describe('SPICE-PHYSICS-EXT: 2. Coupled electro-thermal junction model', () => {
  it('matches analytic RC exponential step response and steady state', () => {
    const taC = 25;
    const powerW = 2.0;
    const rTh = 40; // °C/W -> steady-state rise = 80 °C -> Tj_inf = 105 °C
    const cTh = 0.05; // J/°C -> tau = 2.0 s
    const tau = rTh * cTh;

    const s1 = stepJunctionThermal({ tjC: taC, taC, powerW, rTh, cTh, dt: tau });
    const expected1 = taC + powerW * rTh * (1 - Math.exp(-1));
    assert.ok(Math.abs(s1.tjC - expected1) < 1e-9, `expected ${expected1}, got ${s1.tjC}`);
    assert.equal(s1.overTemp, false);
    assert.equal(s1.thermalRunaway, false);

    // Multi-step chained updates match exact single-step exponential
    let state = { tjC: taC, taC, rTh, cTh, tjMaxC: 150 };
    for (let k = 0; k < 20; k++) {
      state = stepJunctionThermal(state, { powerW, dt: 0.1 });
    }
    assert.ok(Math.abs(state.tjC - expected1) < 1e-9);
    assert.ok(Math.abs(state.timeS - 2.0) < 1e-9);

    // Trapezoidal method closely tracks analytic curve for small dt
    let trap = { tjC: taC, taC, rTh, cTh, method: 'trapezoidal' };
    for (let k = 0; k < 40; k++) {
      trap = stepJunctionThermal(trap, { powerW, dt: 0.05 });
    }
    assert.ok(Math.abs(trap.tjC - expected1) < 0.02);
  });

  it('detects over-temperature without false runaway on constant power', () => {
    const s = stepJunctionThermal({
      tjC: 25,
      taC: 25,
      powerW: 4.0,
      rTh: 40, // steady-state = 185 °C > 150 °C
      cTh: 0.01,
      dt: 5.0,
      tjMaxC: 150,
    });
    assert.ok(s.tjC > 150);
    assert.equal(s.overTemp, true);
    assert.equal(s.thermalRunaway, false);
  });

  it('detects electro-thermal runaway when positive thermal feedback exceeds dissipation', () => {
    // Coupled loop: P(Tj) = P0 * exp(alpha * (Tj - Ta)) with Rth * dP/dT > 1
    const taC = 25;
    const rTh = 50;
    const cTh = 0.02;
    let state = { tjC: taC, taC, rTh, cTh, tjMaxC: 150 };
    let sawRunaway = false;
    for (let k = 0; k < 25; k++) {
      const powerW = 1.0 * Math.exp(0.025 * (state.tjC - taC));
      state = stepJunctionThermal(state, { powerW, dt: 0.1 });
      if (state.thermalRunaway) sawRunaway = true;
      if (sawRunaway && state.overTemp) break;
    }
    assert.equal(sawRunaway, true, 'expected thermal runaway to be flagged');
    assert.ok(state.loopGain >= 1, `expected loopGain >= 1, got ${state.loopGain}`);
    assert.equal(state.overTemp, true);
  });
});

describe('SPICE-PHYSICS-EXT: 3. Protective devices (I^2*t fuse & PPTC breaker)', () => {
  it('createI2tFuse accumulates I^2*dt, blows at threshold, latches, and replaces cleanly', () => {
    const fuse = createI2tFuse({ i2tRating: 4.0, rClosed: 0.05, rOpen: 1e12 });
    assert.equal(fuse.getState().state, 'intact');
    assert.equal(fuse.getResistance(), 0.05);

    // 2 A for 0.5 s -> I^2*t = 2.0 A^2*s (50%)
    let st = fuse.step(2.0, 0.5);
    assert.equal(st.state, 'intact');
    assert.ok(Math.abs(st.accumulatedI2t - 2.0) < 1e-12);
    assert.ok(Math.abs(st.i2tRatio - 0.5) < 1e-12);

    // Another 2 A for 0.5 s -> I^2*t = 4.0 -> blows!
    st = fuse.step(2.0, 0.5);
    assert.equal(st.state, 'blown');
    assert.equal(st.blown, true);
    assert.equal(st.resistance, 1e12);
    assert.ok(Math.abs(st.blownAtS - 1.0) < 1e-12);

    // Latches blown even at 0 A
    st = fuse.step(0, 10.0);
    assert.equal(st.state, 'blown');
    assert.equal(st.resistance, 1e12);

    // Replace restores intact state
    st = fuse.replace();
    assert.equal(st.state, 'intact');
    assert.equal(st.blown, false);
    assert.equal(st.accumulatedI2t, 0);
    assert.equal(st.resistance, 0.05);
    assert.equal(st.replaceCount, 1);
  });

  it('createPptcBreaker holds steady holdCurrent, bleeds heat, trips on fault, and resets', () => {
    const pptc = createPptcBreaker({
      i2tTrip: 2.0,
      holdCurrentA: 1.0,
      rClosed: 0.1,
      rTripped: 1e12,
    });

    // Steady hold current for a long time must NOT trip
    let st;
    for (let k = 0; k < 50; k++) {
      st = pptc.step(1.0, 1.0);
    }
    assert.equal(st.state, 'intact');
    assert.ok(st.accumulatedI2t < 2.0);

    // Cooling bleed when current drops to 0
    const beforeCool = st.accumulatedI2t;
    st = pptc.step(0, st.coolTauS);
    assert.ok(Math.abs(st.accumulatedI2t - beforeCool * Math.exp(-1)) < 1e-9);

    // Fault current (4 A) trips rapidly
    st = pptc.step(4.0, 0.5);
    assert.equal(st.state, 'tripped');
    assert.equal(st.tripped, true);
    assert.equal(st.resistance, 1e12);

    // Manual reset restores intact state
    st = pptc.reset();
    assert.equal(st.state, 'intact');
    assert.equal(st.accumulatedI2t, 0);
    assert.equal(st.resistance, 0.1);
    assert.equal(st.resetCount, 1);
  });

  it('createPptcBreaker supports autoReset after cooling', () => {
    const pptc = createPptcBreaker({
      i2tTrip: 1.0,
      coolTauS: 0.5,
      autoReset: true,
      resetFraction: 0.2,
    });
    let st = pptc.step(5.0, 0.2);
    assert.equal(st.state, 'tripped');
    // Cool at 0 A for 5 time constants -> energy < 0.01 * trip -> auto-resets
    st = pptc.step(0, 2.5);
    assert.equal(st.state, 'intact');
    assert.equal(st.resetCount, 1);
  });
});

describe('SPICE-PHYSICS-EXT: 4. Non-destructive Open/Short part bypass', () => {
  it('replaces bypassed parts with open/short resistors without mutating or losing metadata', () => {
    const originalParts = [
      {
        id: 'R1',
        kind: 'resistor',
        params: { ohms: 1000 },
        terminals: ['a', 'b'],
        meta: { footprint: '0603', tolerance: 0.01 },
      },
      {
        id: 'C1',
        kind: 'capacitor',
        params: { farads: 10e-6, esr: 0.05 },
        terminals: ['a', 'b'],
        label: 'Decoupling',
      },
    ];
    const snapshotBefore = JSON.stringify(originalParts);

    const bypassed = applyPartBypass(originalParts, { R1: 'open', C1: 'short' });
    // Pure transform: input untouched
    assert.equal(JSON.stringify(originalParts), snapshotBefore);

    const r1 = bypassed.find((p) => p.id === 'R1');
    const c1 = bypassed.find((p) => p.id === 'C1');
    assert.equal(r1.kind, 'resistor');
    assert.equal(r1.params.ohms, DEFAULT_OPEN_BYPASS_OHMS);
    assert.deepEqual(r1.meta, { footprint: '0603', tolerance: 0.01 });
    assert.equal(r1.bypass.mode, 'open');
    assert.equal(r1.bypass.originalKind, 'resistor');
    assert.deepEqual(r1.bypass.originalParams, { ohms: 1000 });

    assert.equal(c1.kind, 'resistor');
    assert.equal(c1.params.ohms, DEFAULT_SHORT_BYPASS_OHMS);
    assert.equal(c1.label, 'Decoupling');
    assert.equal(c1.bypass.mode, 'short');
    assert.equal(c1.bypass.originalKind, 'capacitor');
    assert.deepEqual(c1.bypass.originalParams, { farads: 10e-6, esr: 0.05 });

    // Round-trip restore recovers exact original parts
    const restored = restorePartBypass(bypassed);
    assert.deepEqual(restored, originalParts);
  });

  it('simulates open and short bypasses accurately on BoardImpl', () => {
    const parsed = parseSpiceNetlist(`* Voltage Divider
      V1 in 0 10
      R1 in out 1k
      R2 out 0 1k
      .op
      .end
    `);

    const openCompiled = compileSpiceToBoard(parsed, { bypass: { R1: 'open' } });
    const bOpen = new BoardImpl(5);
    bOpen.setNetlist(openCompiled.parts, openCompiled.nets);
    assert.ok(Math.abs(bOpen.nodeVoltage('out') - 0) < 1e-6);

    const shortCompiled = compileSpiceToBoard(parsed, { bypass: { R1: 'short' } });
    const bShort = new BoardImpl(5);
    bShort.setNetlist(shortCompiled.parts, shortCompiled.nets);
    assert.ok(Math.abs(bShort.nodeVoltage('out') - 10) < 1e-3);

    // Also verify non-a/b terminal remapping (e.g. diode anode/cathode -> a/b)
    const diodeParts = [
      { id: '__GND__', kind: 'gnd', params: {}, terminals: ['gnd'] },
      { id: 'V1', kind: 'vsource', params: { volts: 5 }, terminals: ['pos', 'neg'] },
      { id: 'D1', kind: 'diode', params: { model: 'shockley' }, terminals: ['anode', 'cathode'] },
      { id: 'R1', kind: 'resistor', params: { ohms: 1000 }, terminals: ['a', 'b'] },
    ];
    const diodeNets = [
      { id: '0', terminals: [{ part: '__GND__', terminal: 'gnd' }, { part: 'V1', terminal: 'neg' }, { part: 'R1', terminal: 'b' }] },
      { id: 'vin', terminals: [{ part: 'V1', terminal: 'pos' }, { part: 'D1', terminal: 'anode' }] },
      { id: 'vout', terminals: [{ part: 'D1', terminal: 'cathode' }, { part: 'R1', terminal: 'a' }] },
    ];
    const { parts: bpParts, nets: bpNets } = applyPartBypassToNetlist(diodeParts, diodeNets, { D1: 'short' });
    const bDiode = new BoardImpl(5);
    bDiode.setNetlist(bpParts, bpNets);
    assert.ok(Math.abs(bDiode.nodeVoltage('vout') - 5) < 1e-3);
  });
});

describe('SPICE-PHYSICS-EXT: 5a. Voltage-annotated power-rail flags', () => {
  it('parseRailVoltage parses standard and IEC rail annotations', () => {
    assert.equal(parseRailVoltage('+5V'), 5);
    assert.equal(parseRailVoltage('+3V3'), 3.3);
    assert.equal(parseRailVoltage('3V3'), 3.3);
    assert.equal(parseRailVoltage('-12V'), -12);
    assert.equal(parseRailVoltage('+1V8'), 1.8);
    assert.equal(parseRailVoltage('-3.3V'), -3.3);
    assert.equal(parseRailVoltage('+500mV'), 0.5);
    assert.equal(parseRailVoltage('VCC_3V3'), 3.3);
    assert.equal(parseRailVoltage('+5V_DIG'), 5);
    assert.equal(parseRailVoltage('GND'), 0);
    assert.equal(parseRailVoltage('OUT'), null);
    assert.equal(parseRailVoltage('CLK'), null);
  });

  it('synthesizeRailSources creates shared DC sources and simulates exact rail voltages', () => {
    const parts = [
      { id: 'R1', kind: 'resistor', params: { ohms: 1000 }, terminals: ['a', 'b'] },
      { id: 'R2', kind: 'resistor', params: { ohms: 1000 }, terminals: ['a', 'b'] },
      { id: 'R3', kind: 'resistor', params: { ohms: 1000 }, terminals: ['a', 'b'] },
    ];
    const nets = [
      { id: 'rail_5v', terminals: [{ part: 'R1', terminal: 'a' }] },
      { id: 'rail_3v3', terminals: [{ part: 'R2', terminal: 'a' }] },
      { id: 'rail_m12', terminals: [{ part: 'R3', terminal: 'a' }] },
      { id: '0', terminals: [{ part: 'R1', terminal: 'b' }, { part: 'R2', terminal: 'b' }, { part: 'R3', terminal: 'b' }] },
    ];

    const res = synthesizeRailSources(parts, nets, [
      { net: 'rail_5v', label: '+5V' },
      { net: 'rail_5v', label: '+5V' }, // duplicate identical flag -> shared single source
      { net: 'rail_3v3', label: '+3V3' },
      { net: 'rail_m12', label: '-12V' },
    ]);

    assert.equal(res.ok, true);
    assert.equal(res.conflicts.length, 0);
    assert.equal(res.sources.length, 3);

    const board = new BoardImpl(5);
    board.setNetlist(res.parts, res.nets);
    assert.ok(Math.abs(board.nodeVoltage('rail_5v') - 5.0) < 1e-6);
    assert.ok(Math.abs(board.nodeVoltage('rail_3v3') - 3.3) < 1e-6);
    assert.ok(Math.abs(board.nodeVoltage('rail_m12') - (-12.0)) < 1e-6);
  });

  it('synthesizeRailSources detects conflicting voltages on the same rail net', () => {
    const parts = [
      { id: 'R1', kind: 'resistor', params: { ohms: 1000 }, terminals: ['a', 'b'] },
    ];
    const nets = [
      { id: 'rail_shared', terminals: [{ part: 'R1', terminal: 'a' }] },
      { id: '0', terminals: [{ part: 'R1', terminal: 'b' }] },
    ];

    const res = synthesizeRailSources(parts, nets, [
      { net: 'rail_shared', label: '+5V' },
      { net: 'rail_shared', label: '+3V3' },
    ]);

    assert.equal(res.ok, false);
    assert.equal(res.conflicts.length, 1);
    assert.equal(res.conflicts[0].code, 'RAIL_VOLTAGE_CONFLICT');
    assert.equal(res.conflicts[0].net, 'rail_shared');
    assert.deepEqual(res.conflicts[0].voltages.sort((a, b) => a - b), [3.3, 5]);
    assert.equal(res.sources.length, 0);
  });
});

describe('SPICE-PHYSICS-EXT: 5b. Per-library .subckt namespacing', () => {
  const vendorALib = `
* Vendor A op-amp library
.subckt OPA_A inp inn out
X1 inp inn mid GAIN_STAGE
X2 mid out OUT_BUF params: ROUT=10
.ends OPA_A

.subckt GAIN_STAGE a b y
E1 y 0 a b 10
.ends GAIN_STAGE

.subckt OUT_BUF a y params: ROUT=10
R1 a y {ROUT}
.ends OUT_BUF
`;

  const vendorBLib = `
* Vendor B op-amp library (same helper subckt names!)
.subckt OPA_B inp inn out
X1 inp inn mid GAIN_STAGE
X2 mid out OUT_BUF params: ROUT=50
.ends OPA_B

.subckt GAIN_STAGE a b y
E1 y 0 a b 25
.ends GAIN_STAGE

.subckt OUT_BUF a y params: ROUT=50
R1 a y {ROUT}
.ends OUT_BUF
`;

  it('prevents cross-library helper .subckt collisions and simulates both vendors accurately', async () => {
    const nsA = namespaceLibrarySubcktsWithMap(vendorALib, 'vendorA');
    const nsB = namespaceLibrarySubcktsWithMap(vendorBLib, 'vendorB');

    assert.deepEqual(nsA.publicSubckts, ['OPA_A']);
    assert.deepEqual(nsA.renamed, {
      GAIN_STAGE: 'vendorA__GAIN_STAGE',
      OUT_BUF: 'vendorA__OUT_BUF',
    });
    assert.deepEqual(nsB.publicSubckts, ['OPA_B']);
    assert.deepEqual(nsB.renamed, {
      GAIN_STAGE: 'vendorB__GAIN_STAGE',
      OUT_BUF: 'vendorB__OUT_BUF',
    });

    // Idempotent when called again with the same namespace
    assert.equal(namespaceLibrarySubckts(nsA.text, 'vendorA'), nsA.text);

    const combinedDeck = `* Dual-Vendor Subckt Test
${nsA.text}
${nsB.text}
Vin in 0 0.2
XA in 0 outA OPA_A
RA outA 0 100k
XB in 0 outB OPA_B
RB outB 0 100k
.op
.end
`;
    const sim = await simulateSpice(combinedDeck);
    assert.equal(sim.op.converged, true);
    // OPA_A gain = 10 -> 0.2 * 10 = 2.0 V (with 10 ohm / 100k divider)
    // OPA_B gain = 25 -> 0.2 * 25 = 5.0 V (with 50 ohm / 100k divider)
    assert.ok(Math.abs(sim.op.nodeVoltages.outa - 2.0) < 0.01, `got outA=${sim.op.nodeVoltages.outa}`);
    assert.ok(Math.abs(sim.op.nodeVoltages.outb - 5.0) < 0.01, `got outB=${sim.op.nodeVoltages.outb}`);
  });

  it('integrates with parseSpiceNetlist({ namespaceLibraries: true }) for .lib blocks', async () => {
    const includes = {
      'vendor_a.lib': `.lib typ\n${vendorALib}\n.endl typ\n`,
      'vendor_b.lib': `.lib typ\n${vendorBLib}\n.endl typ\n`,
    };
    const deck = `* Auto-Namespaced .lib Test
.lib vendor_a.lib typ
.lib vendor_b.lib typ
Vin in 0 0.1
XA in 0 outA OPA_A
RA outA 0 100k
XB in 0 outB OPA_B
RB outB 0 100k
.op
.end
`;
    const parsed = parseSpiceNetlist(deck, { includes, namespaceLibraries: true });
    const sim = await simulateSpice(parsed);
    assert.equal(sim.op.converged, true);
    assert.ok(Math.abs(sim.op.nodeVoltages.outa - 1.0) < 0.01);
    assert.ok(Math.abs(sim.op.nodeVoltages.outb - 2.5) < 0.01);
  });
});

describe('SPICE-PHYSICS-EXT: 6. Multi-winding gapped transformer', () => {
  it('computes gapped core reluctance, inductances, mutual matrix, and saturation state', () => {
    const ungapped = computeGappedTransformer({
      turns: [20, 10, 5],
      coreAreaM2: 1e-4,
      coreLengthM: 0.05,
      muR: 2000,
      gapLengthM: 0,
      currentsA: [1.0, 0, 0],
    });
    const gapped = computeGappedTransformer({
      turns: [20, 10, 5],
      coreAreaM2: 1e-4,
      coreLengthM: 0.05,
      muR: 2000,
      gapLengthM: 0.001, // 1 mm air gap
      currentsA: [1.0, 0, 0],
    });

    assert.ok(gapped.totalReluctance > ungapped.totalReluctance);
    assert.ok(gapped.inductancesH[0] < ungapped.inductancesH[0]);
    // Turns-squared ratio L1 / L2 == (20/10)^2 == 4
    assert.ok(Math.abs(gapped.inductancesH[0] / gapped.inductancesH[1] - 4.0) < 1e-9);
    // Air gap prevents saturation at 1 A where ungapped core saturates
    assert.equal(ungapped.saturated, true);
    assert.equal(gapped.saturated, false);
  });
});
