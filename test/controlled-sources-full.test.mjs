/**
 * All four linear SPICE controlled sources — VCVS (E), VCCS (G), CCVS (H),
 * and CCCS (F) — verified across DC operating point, transient response,
 * and small-signal AC transfer functions against analytic formulas.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';

const GND = { id: 'G1', kind: 'gnd', params: {}, terminals: ['gnd'] };
const R = (id, ohms) => ({ id, kind: 'resistor', params: { ohms }, terminals: ['a', 'b'] });
const C = (id, farads) => ({ id, kind: 'capacitor', params: { farads }, terminals: ['a', 'b'] });

describe('VCVS (E): inverting amplifier and non-inverting follower (DC, transient, AC)', () => {
  it('inverting op-amp built from high-gain VCVS matches DC, transient RC, and AC formulas', () => {
    const rIn = 1000;
    const rF = 10000;
    const cF = 100e-9; // f_p = 1/(2π·10k·100n) = 159.155 Hz
    const gain = 1e6;
    const vIn = 0.5;
    const parts = [
      GND,
      { id: 'VIN', kind: 'vsource', params: { volts: vIn }, terminals: ['pos', 'neg'] },
      R('RIN', rIn),
      R('RF', rF),
      C('CF', cF),
      { id: 'E1', kind: 'vcvs', params: { gain }, terminals: ['outp', 'outn', 'inp', 'inn'] },
      R('RL', 1000),
    ];
    const nets = [
      { id: 'in', terminals: [{ part: 'VIN', terminal: 'pos' }, { part: 'RIN', terminal: 'a' }] },
      { id: 'sum', terminals: [{ part: 'RIN', terminal: 'b' }, { part: 'RF', terminal: 'a' }, { part: 'CF', terminal: 'a' }, { part: 'E1', terminal: 'inn' }] },
      { id: 'out', terminals: [{ part: 'E1', terminal: 'outp' }, { part: 'RF', terminal: 'b' }, { part: 'CF', terminal: 'b' }, { part: 'RL', terminal: 'a' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'VIN', terminal: 'neg' }, { part: 'E1', terminal: 'inp' }, { part: 'E1', terminal: 'outn' }, { part: 'RL', terminal: 'b' }] },
    ];
    const board = new BoardImpl(5);
    board.setNetlist(parts, nets);

    // DC operating point: V_out = -(Rf/Rin) * V_in = -5.0 V (within 1/gain)
    const op = board.operatingPoint();
    const expectedDc = -(rF / rIn) * vIn;
    assert.ok(Math.abs(op.nodeVoltages.get('out') - expectedDc) < 1e-4,
      `DC V_out=${op.nodeVoltages.get('out')} vs ${expectedDc}`);

    // AC small-signal: H(jω) = -(Rf/Rin) / (1 + jω·Rf·Cf)
    const fPole = 1 / (2 * Math.PI * rF * cF);
    const rows = board.runAc({
      sourceId: 'VIN', frequencies: [1, fPole, fPole * 10], probes: ['out'],
      analysisProfile: 'source-analysis-v1', nodeRegularizationSiemens: 0,
    });
    for (const row of rows) {
      const wRC = 2 * Math.PI * row.hz * rF * cF;
      const expMag = (rF / rIn) / Math.hypot(1, wRC);
      let expPhase = -180 - Math.atan(wRC) * 180 / Math.PI;
      if (expPhase <= -180) expPhase += 360;
      const { mag, phaseDeg } = row.results.get('out');
      assert.ok(Math.abs(mag - expMag) / expMag < 1e-4, `f=${row.hz}: |H|=${mag} vs ${expMag}`);
      const pErr = Math.min(Math.abs(phaseDeg - expPhase), Math.abs(Math.abs(phaseDeg - expPhase) - 360));
      assert.ok(pErr < 0.05, `f=${row.hz}: phase=${phaseDeg}° vs ${expPhase}°`);
    }

    // Transient step from 0 V (cap initially discharged -> V_out(t) = V_dc*(1 - exp(-t/(Rf*Cf))))
    const tau = rF * cF; // 1 ms
    for (let k = 1; k <= 50; k++) {
      board.advanceTo(BigInt(k) * 20_000n); // 20 µs steps to 1 ms (= 1*tau)
    }
    const vAtTau = board.nodeVoltage('out');
    const expAtTau = expectedDc * (1 - Math.exp(-1));
    assert.ok(Math.abs(vAtTau - expAtTau) / Math.abs(expAtTau) < 0.02,
      `transient V(tau)=${vAtTau} vs ${expAtTau}`);
  });

  it('non-inverting follower and grounded-outp VCVS work in both DC and AC', () => {
    const parts = [
      GND,
      { id: 'VIN', kind: 'vsource', params: { volts: 1.5 }, terminals: ['pos', 'neg'] },
      { id: 'E1', kind: 'vcvs', params: { gain: 1e6 }, terminals: ['outp', 'outn', 'inp', 'inn'] },
      { id: 'E2', kind: 'vcvs', params: { gain: 3 }, terminals: ['outp', 'outn', 'inp', 'inn'] },
      R('RL1', 1000),
      R('RL2', 1000),
    ];
    const nets = [
      { id: 'in', terminals: [{ part: 'VIN', terminal: 'pos' }, { part: 'E1', terminal: 'inp' }, { part: 'E2', terminal: 'inp' }] },
      { id: 'foll', terminals: [{ part: 'E1', terminal: 'outp' }, { part: 'E1', terminal: 'inn' }, { part: 'RL1', terminal: 'a' }] },
      // E2 has outp grounded and outn live -> V(neg_out) = -3 * V(in)
      { id: 'neg_out', terminals: [{ part: 'E2', terminal: 'outn' }, { part: 'RL2', terminal: 'a' }] },
      { id: 'gnd', terminals: [
        { part: 'G1', terminal: 'gnd' }, { part: 'VIN', terminal: 'neg' },
        { part: 'E1', terminal: 'outn' }, { part: 'RL1', terminal: 'b' },
        { part: 'E2', terminal: 'outp' }, { part: 'E2', terminal: 'inn' }, { part: 'RL2', terminal: 'b' },
      ] },
    ];
    const board = new BoardImpl(5);
    board.setNetlist(parts, nets);
    const op = board.operatingPoint();
    assert.ok(Math.abs(op.nodeVoltages.get('foll') - 1.5) < 1e-5);
    assert.ok(Math.abs(op.nodeVoltages.get('neg_out') - (-4.5)) < 1e-5);

    const rows = board.runAc({
      sourceId: 'VIN', frequencies: [100, 10000], probes: ['foll', 'neg_out'],
      analysisProfile: 'source-analysis-v1', nodeRegularizationSiemens: 0,
    });
    for (const row of rows) {
      assert.ok(Math.abs(row.results.get('foll').mag - 1) < 1e-5);
      assert.ok(Math.abs(row.results.get('foll').phaseDeg) < 1e-3);
      assert.ok(Math.abs(row.results.get('neg_out').mag - 3) < 1e-5);
      assert.ok(Math.abs(Math.abs(row.results.get('neg_out').phaseDeg) - 180) < 1e-3);
    }
  });
});

describe('VCCS (G): transconductance amplifier (DC, transient, AC)', () => {
  it('matches analytic DC, RC transient step, and AC transfer function', () => {
    const gm = 2e-3;
    const rL = 1000;
    const cL = 1e-6; // tau = 1 ms
    const vIn = 1.25;
    const parts = [
      GND,
      { id: 'VIN', kind: 'vsource', params: { volts: vIn }, terminals: ['pos', 'neg'] },
      { id: 'G_AMP', kind: 'vccs', params: { gm }, terminals: ['outp', 'outn', 'inp', 'inn'] },
      R('RL', rL),
      C('CL', cL),
    ];
    const nets = [
      { id: 'in', terminals: [{ part: 'VIN', terminal: 'pos' }, { part: 'G_AMP', terminal: 'inp' }] },
      { id: 'out', terminals: [{ part: 'G_AMP', terminal: 'outp' }, { part: 'RL', terminal: 'a' }, { part: 'CL', terminal: 'a' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'VIN', terminal: 'neg' }, { part: 'G_AMP', terminal: 'inn' }, { part: 'G_AMP', terminal: 'outn' }, { part: 'RL', terminal: 'b' }, { part: 'CL', terminal: 'b' }] },
    ];
    const board = new BoardImpl(5);
    board.setNetlist(parts, nets);

    // DC: V_out = gm * V_in * R_L = 2.5 V
    const op = board.operatingPoint();
    const expectedDc = gm * vIn * rL;
    assert.ok(Math.abs(op.nodeVoltages.get('out') - expectedDc) < 1e-9);

    // AC: H(jω) = gm * R_L / (1 + jω·R_L·C_L)
    const f0 = 1 / (2 * Math.PI * rL * cL);
    const rows = board.runAc({
      sourceId: 'VIN', frequencies: [1, f0, f0 * 10], probes: ['out'],
      analysisProfile: 'source-analysis-v1', nodeRegularizationSiemens: 0,
    });
    for (const row of rows) {
      const wRC = 2 * Math.PI * row.hz * rL * cL;
      const expMag = (gm * rL) / Math.hypot(1, wRC);
      const expPhase = -Math.atan(wRC) * 180 / Math.PI;
      const { mag, phaseDeg } = row.results.get('out');
      assert.ok(Math.abs(mag - expMag) / expMag < 1e-6);
      assert.ok(Math.abs(phaseDeg - expPhase) < 1e-3);
    }

    // Transient: V(tau) = expectedDc * (1 - e^-1)
    for (let k = 1; k <= 50; k++) board.advanceTo(BigInt(k) * 20_000n);
    const vAtTau = board.nodeVoltage('out');
    const expAtTau = expectedDc * (1 - Math.exp(-1));
    assert.ok(Math.abs(vAtTau - expAtTau) / expAtTau < 0.02,
      `VCCS transient V(tau)=${vAtTau} vs ${expAtTau}`);
  });
});

describe('CCVS (H): transimpedance amplifier (DC, transient, AC)', () => {
  it('senses 0V branch current and drives V(outp, outn) = rm * I(inp → inn) in DC, transient, and AC', () => {
    const rIn = 1000;
    const cIn = 1e-6; // tau = 1 ms
    const rm = 5000;
    const rL = 1000;
    const vIn = 2.0;

    // DC + AC bench with series R_in (and C_in in parallel with R_in for AC/transient)
    const parts = [
      GND,
      { id: 'VIN', kind: 'vsource', params: { volts: vIn }, terminals: ['pos', 'neg'] },
      R('RIN', rIn),
      C('CIN', cIn),
      { id: 'H1', kind: 'ccvs', params: { rm }, terminals: ['outp', 'outn', 'inp', 'inn'] },
      R('RL', rL),
    ];
    const nets = [
      { id: 'in', terminals: [{ part: 'VIN', terminal: 'pos' }, { part: 'RIN', terminal: 'a' }, { part: 'CIN', terminal: 'a' }] },
      { id: 'sense', terminals: [{ part: 'RIN', terminal: 'b' }, { part: 'CIN', terminal: 'b' }, { part: 'H1', terminal: 'inp' }] },
      { id: 'out', terminals: [{ part: 'H1', terminal: 'outp' }, { part: 'RL', terminal: 'a' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'VIN', terminal: 'neg' }, { part: 'H1', terminal: 'inn' }, { part: 'H1', terminal: 'outn' }, { part: 'RL', terminal: 'b' }] },
    ];
    const board = new BoardImpl(5);
    board.setNetlist(parts, nets);

    // DC operating point: C_in open -> I_sense = V_in / R_in = 2 mA -> V_out = 5000 * 2 mA = 10 V
    const op = board.operatingPoint();
    assert.ok(Math.abs(op.nodeVoltages.get('sense')) < 1e-12, '0V sensing branch holds sense node at 0 V');
    assert.ok(Math.abs(op.nodeVoltages.get('out') - 10.0) < 1e-9, `V_out=${op.nodeVoltages.get('out')} vs 10 V`);
    // Signed terminal currents (into part in OP): inp = +2 mA, inn = -2 mA, outp = -10 mA, outn = +10 mA
    const hCur = op.branchCurrents.get('H1');
    assert.ok(Math.abs(hCur.get('inp') - 2e-3) < 1e-9);
    assert.ok(Math.abs(hCur.get('inn') - (-2e-3)) < 1e-9);
    assert.ok(Math.abs(hCur.get('outp') - (-10e-3)) < 1e-9);
    assert.ok(Math.abs(hCur.get('outn') - 10e-3) < 1e-9);

    // AC small-signal: I_sense = V_in * (1/R_in + jω·C_in) => H(jω) = rm * (1/R_in + jω·C_in)
    const fZero = 1 / (2 * Math.PI * rIn * cIn);
    const rows = board.runAc({
      sourceId: 'VIN', frequencies: [1, fZero, fZero * 10], probes: ['out', 'sense'],
      analysisProfile: 'source-analysis-v1', nodeRegularizationSiemens: 0,
    });
    for (const row of rows) {
      const wRC = 2 * Math.PI * row.hz * rIn * cIn;
      const expMag = (rm / rIn) * Math.hypot(1, wRC);
      const expPhase = Math.atan(wRC) * 180 / Math.PI;
      const { mag, phaseDeg } = row.results.get('out');
      assert.ok(row.results.get('sense').mag < 1e-12, 'AC sense node stays at virtual ground');
      assert.ok(Math.abs(mag - expMag) / expMag < 1e-6, `f=${row.hz}: |H|=${mag} vs ${expMag}`);
      assert.ok(Math.abs(phaseDeg - expPhase) < 1e-3, `f=${row.hz}: phase=${phaseDeg}° vs ${expPhase}°`);
    }

    // Transient: series RC into CCVS sense branch -> I_sense(t) = (V_in / R_in) * exp(-t / tau)
    const tranParts = [
      GND,
      { id: 'VIN', kind: 'vsource', params: { volts: vIn }, terminals: ['pos', 'neg'] },
      R('RIN', rIn),
      C('CIN', cIn),
      { id: 'H1', kind: 'ccvs', params: { rm }, terminals: ['outp', 'outn', 'inp', 'inn'] },
      R('RL', rL),
    ];
    const tranNets = [
      { id: 'in', terminals: [{ part: 'VIN', terminal: 'pos' }, { part: 'RIN', terminal: 'a' }] },
      { id: 'mid', terminals: [{ part: 'RIN', terminal: 'b' }, { part: 'CIN', terminal: 'a' }] },
      { id: 'sense', terminals: [{ part: 'CIN', terminal: 'b' }, { part: 'H1', terminal: 'inp' }] },
      { id: 'out', terminals: [{ part: 'H1', terminal: 'outp' }, { part: 'RL', terminal: 'a' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'VIN', terminal: 'neg' }, { part: 'H1', terminal: 'inn' }, { part: 'H1', terminal: 'outn' }, { part: 'RL', terminal: 'b' }] },
    ];
    const tBoard = new BoardImpl(5);
    tBoard.setNetlist(tranParts, tranNets);
    for (let k = 1; k <= 50; k++) tBoard.advanceTo(BigInt(k) * 20_000n); // 1 ms = 1*tau
    const vTran = tBoard.nodeVoltage('out');
    const expTran = (rm * vIn / rIn) * Math.exp(-1);
    assert.ok(Math.abs(vTran - expTran) / expTran < 0.02,
      `CCVS transient V(tau)=${vTran} vs ${expTran}`);
  });

  it('supports grounded outp (live outn) in DC and AC', () => {
    const parts = [
      GND,
      { id: 'VIN', kind: 'vsource', params: { volts: 1 }, terminals: ['pos', 'neg'] },
      R('RIN', 1000),
      { id: 'H1', kind: 'ccvs', params: { rm: 2000 }, terminals: ['outp', 'outn', 'inp', 'inn'] },
      R('RL', 1000),
    ];
    const nets = [
      { id: 'in', terminals: [{ part: 'VIN', terminal: 'pos' }, { part: 'RIN', terminal: 'a' }] },
      { id: 'sense', terminals: [{ part: 'RIN', terminal: 'b' }, { part: 'H1', terminal: 'inp' }] },
      { id: 'outn_net', terminals: [{ part: 'H1', terminal: 'outn' }, { part: 'RL', terminal: 'a' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'VIN', terminal: 'neg' }, { part: 'H1', terminal: 'inn' }, { part: 'H1', terminal: 'outp' }, { part: 'RL', terminal: 'b' }] },
    ];
    const board = new BoardImpl(5);
    board.setNetlist(parts, nets);
    assert.ok(Math.abs(board.nodeVoltage('outn_net') - (-2.0)) < 1e-9);
    const rows = board.runAc({
      sourceId: 'VIN', frequencies: [1000], probes: ['outn_net'],
      analysisProfile: 'source-analysis-v1', nodeRegularizationSiemens: 0,
    });
    assert.ok(Math.abs(rows[0].results.get('outn_net').mag - 2.0) < 1e-6);
    assert.ok(Math.abs(Math.abs(rows[0].results.get('outn_net').phaseDeg) - 180) < 1e-3);
  });
});

describe('CCCS (F): current mirror / current amplifier (DC, transient, AC)', () => {
  it('mirrors I(outp) = beta * I(inp → inn) accurately in DC, transient, and AC', () => {
    const rIn = 1000;
    const beta = 3.5;
    const rL = 1000;
    const cL = 1e-6; // tau = 1 ms
    const vIn = 1.0;

    const parts = [
      GND,
      { id: 'VIN', kind: 'vsource', params: { volts: vIn }, terminals: ['pos', 'neg'] },
      R('RIN', rIn),
      { id: 'F1', kind: 'cccs', params: { beta }, terminals: ['outp', 'outn', 'inp', 'inn'] },
      R('RL', rL),
      C('CL', cL),
    ];
    const nets = [
      { id: 'in', terminals: [{ part: 'VIN', terminal: 'pos' }, { part: 'RIN', terminal: 'a' }] },
      { id: 'sense', terminals: [{ part: 'RIN', terminal: 'b' }, { part: 'F1', terminal: 'inp' }] },
      { id: 'out', terminals: [{ part: 'F1', terminal: 'outp' }, { part: 'RL', terminal: 'a' }, { part: 'CL', terminal: 'a' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'VIN', terminal: 'neg' }, { part: 'F1', terminal: 'inn' }, { part: 'F1', terminal: 'outn' }, { part: 'RL', terminal: 'b' }, { part: 'CL', terminal: 'b' }] },
    ];
    const board = new BoardImpl(5);
    board.setNetlist(parts, nets);

    // DC: I_in = 1 mA -> I_out = 3.5 mA -> V_out = 3.5 V
    const op = board.operatingPoint();
    const expectedDc = beta * (vIn / rIn) * rL;
    assert.ok(Math.abs(op.nodeVoltages.get('sense')) < 1e-12);
    assert.ok(Math.abs(op.nodeVoltages.get('out') - expectedDc) < 1e-9);
    // OP currents (into part): inp = +1 mA, inn = -1 mA, outp = -3.5 mA, outn = +3.5 mA
    const fCur = op.branchCurrents.get('F1');
    assert.ok(Math.abs(fCur.get('inp') - 1e-3) < 1e-9);
    assert.ok(Math.abs(fCur.get('inn') - (-1e-3)) < 1e-9);
    assert.ok(Math.abs(fCur.get('outp') - (-3.5e-3)) < 1e-9);
    assert.ok(Math.abs(fCur.get('outn') - 3.5e-3) < 1e-9);

    // AC: H(jω) = (beta * R_L / R_in) / (1 + jω·R_L·C_L)
    const f0 = 1 / (2 * Math.PI * rL * cL);
    const rows = board.runAc({
      sourceId: 'VIN', frequencies: [1, f0, f0 * 10], probes: ['out'],
      analysisProfile: 'source-analysis-v1', nodeRegularizationSiemens: 0,
    });
    for (const row of rows) {
      const wRC = 2 * Math.PI * row.hz * rL * cL;
      const expMag = (beta * rL / rIn) / Math.hypot(1, wRC);
      const expPhase = -Math.atan(wRC) * 180 / Math.PI;
      const { mag, phaseDeg } = row.results.get('out');
      assert.ok(Math.abs(mag - expMag) / expMag < 1e-6);
      assert.ok(Math.abs(phaseDeg - expPhase) < 1e-3);
    }

    // Transient: V(tau) = expectedDc * (1 - e^-1)
    for (let k = 1; k <= 50; k++) board.advanceTo(BigInt(k) * 20_000n);
    const vAtTau = board.nodeVoltage('out');
    const expAtTau = expectedDc * (1 - Math.exp(-1));
    assert.ok(Math.abs(vAtTau - expAtTau) / expAtTau < 0.02,
      `CCCS transient V(tau)=${vAtTau} vs ${expAtTau}`);
  });

  it('refuses invalid CCVS/CCCS declarations in operatingPoint()', () => {
    const makeBoard = (part) => {
      const b = new BoardImpl(5);
      b.setNetlist(
        [
          GND,
          { id: 'V1', kind: 'vsource', params: { volts: 1 }, terminals: ['pos', 'neg'] },
          R('R1', 1000),
          R('RL', 1000),
          part,
        ],
        [
          { id: 'in', terminals: [{ part: 'V1', terminal: 'pos' }, { part: 'R1', terminal: 'a' }] },
          { id: 's', terminals: [{ part: 'R1', terminal: 'b' }, { part: part.id, terminal: 'inp' }] },
          { id: 'out', terminals: [{ part: part.id, terminal: 'outp' }, { part: 'RL', terminal: 'a' }] },
          { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'V1', terminal: 'neg' }, { part: part.id, terminal: 'inn' }, { part: part.id, terminal: 'outn' }, { part: 'RL', terminal: 'b' }] },
        ],
      );
      return b;
    };

    assert.throws(
      () => makeBoard({ id: 'H1', kind: 'ccvs', params: {}, terminals: ['outp', 'outn', 'inp', 'inn'] }).operatingPoint(),
      /rm must be an explicit finite number/);
    assert.throws(
      () => makeBoard({ id: 'F1', kind: 'cccs', params: {}, terminals: ['outp', 'outn', 'inp', 'inn'] }).operatingPoint(),
      /beta must be an explicit finite number/);

    // Same-net sense branch refusal
    const shortSense = new BoardImpl(5);
    shortSense.setNetlist(
      [GND, R('RL', 1000), { id: 'F1', kind: 'cccs', params: { beta: 2 }, terminals: ['outp', 'outn', 'inp', 'inn'] }],
      [
        { id: 'out', terminals: [{ part: 'F1', terminal: 'outp' }, { part: 'RL', terminal: 'a' }] },
        { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'F1', terminal: 'inp' }, { part: 'F1', terminal: 'inn' }, { part: 'F1', terminal: 'outn' }, { part: 'RL', terminal: 'b' }] },
      ],
    );
    assert.throws(() => shortSense.operatingPoint(), /same-net ideal CCCS sense branch/);
  });
});
