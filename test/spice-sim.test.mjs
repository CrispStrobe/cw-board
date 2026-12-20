// SPDX-License-Identifier: MPL-2.0
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SpiceCircuit,
  SpiceCycleError,
  SpiceParseError,
  parseSpiceNetlistAsync,
} from '../src/spice-parser.js';
import {
  validateSpiceNetlist,
  simulateSpice,
  simulateSpiceStream,
} from '../src/spice-sim.js';

describe('SPICE .op, .tran, .ac, and .dc analyses against analytic formulas', () => {
  it('RC voltage divider .op matches exact analytic node voltage and current', async () => {
    const deck = `
Voltage divider OP
V1 in 0 10
R1 in out 2k
R2 out 0 3k
C1 out 0 10u
.op
.end
`.trim();
    const res = await simulateSpice(deck);
    assert.equal(res.op.converged, true);
    assert.ok(Math.abs(res.op.nodeVoltages.in - 10) < 1e-9);
    assert.ok(Math.abs(res.op.nodeVoltages.out - 6.0) < 1e-9);
    // Current into V1.pos is -10V / 5kΩ = -2 mA
    assert.ok(Math.abs(res.op.branchCurrents.V1 - (-2e-3)) < 1e-9);
  });

  it('RC step .tran matches analytic exponential charging V0*(1 - exp(-t/RC))', async () => {
    const R = 1000;
    const C = 1e-6; // tau = 1 ms
    const V0 = 5;
    const deck = `
RC step transient
V1 in 0 PULSE(0 ${V0} 0 1n 1n 10m 20m)
R1 in out ${R}
C1 out 0 ${C}
.tran 20u 5m
.end
`.trim();
    const res = await simulateSpice(deck);
    const { times, waveforms } = res.tran;
    assert.ok(times.length >= 200);
    // Check at t = 1 ms (1*tau) and t = 2 ms (2*tau)
    const idx1 = times.findIndex((t) => Math.abs(t - 1e-3) < 1e-6);
    const idx2 = times.findIndex((t) => Math.abs(t - 2e-3) < 1e-6);
    assert.ok(idx1 > 0 && idx2 > 0);
    const exp1 = V0 * (1 - Math.exp(-1));
    const exp2 = V0 * (1 - Math.exp(-2));
    assert.ok(Math.abs(waveforms.out[idx1] - exp1) / exp1 < 0.02,
      `V(1tau)=${waveforms.out[idx1]} vs ${exp1}`);
    assert.ok(Math.abs(waveforms.out[idx2] - exp2) / exp2 < 0.02,
      `V(2tau)=${waveforms.out[idx2]} vs ${exp2}`);
  });

  it('RC lowpass and series RLC Bode .ac (dec/oct/lin) match analytic |H(jw)| and phase', async () => {
    const R = 1000;
    const C = 100e-9; // fc = 1/(2*pi*1k*100n) = 1591.55 Hz
    const rcDeck = `
RC lowpass Bode
V1 in 0 DC 0 AC 1
R1 in out ${R}
C1 out 0 ${C}
.ac dec 10 10 100k
.end
`.trim();
    const rcRes = await simulateSpice(rcDeck);
    assert.ok(rcRes.ac.frequencies.length >= 40);
    for (const pt of rcRes.ac.nodes.out) {
      const wRC = 2 * Math.PI * pt.hz * R * C;
      const expMag = 1 / Math.hypot(1, wRC);
      const expPhase = -Math.atan(wRC) * (180 / Math.PI);
      assert.ok(Math.abs(pt.mag - expMag) / expMag < 1e-3, `f=${pt.hz}: mag=${pt.mag} vs ${expMag}`);
      assert.ok(Math.abs(pt.phaseDeg - expPhase) < 0.1, `f=${pt.hz}: phase=${pt.phaseDeg} vs ${expPhase}`);
    }

    // Series RLC resonant bandpass (output across R):
    // H(jw) = R / (R + j*(wL - 1/(wC))), peaks at f0 = 1/(2*pi*sqrt(LC))
    const rVal = 100;
    const lVal = 10e-3;
    const cVal = 100e-9; // f0 = 5032.92 Hz
    const f0 = 1 / (2 * Math.PI * Math.sqrt(lVal * cVal));
    const rlcDeck = `
RLC bandpass
V1 in 0 DC 0 AC 1
L1 in n1 ${lVal}
C1 n1 out ${cVal}
R1 out 0 ${rVal}
.ac lin 11 ${f0 * 0.5} ${f0 * 1.5}
.end
`.trim();
    const rlcRes = await simulateSpice(rlcDeck);
    assert.equal(rlcRes.ac.frequencies.length, 11);
    // Middle point (index 5) is exactly f0 -> |H| = 1, phase = 0 deg
    const peak = rlcRes.ac.nodes.out[5];
    assert.ok(Math.abs(peak.mag - 1.0) < 1e-4, `RLC peak mag=${peak.mag}`);
    assert.ok(Math.abs(peak.phaseDeg) < 0.05, `RLC peak phase=${peak.phaseDeg}`);
  });

  it('.dc sweep of resistor and Shockley diode matches analytic I-V curve', async () => {
    const deck = `
Diode DC sweep
.model D1N4148 D(IS=2.52e-9 N=1.752 RS=0.568)
V1 in 0 0
R1 in out 1k
D1 out 0 D1N4148
.dc V1 0 2 0.2
.end
`.trim();
    const res = await simulateSpice(deck);
    assert.equal(res.dc.sweepValues.length, 11);
    assert.ok(Math.abs(res.dc.points[0].nodeVoltages.out) < 1e-6);
    // At Vin = 2V, diode conducts around ~0.5-0.65V and current = (2 - Vd) / 1k
    const last = res.dc.points[res.dc.points.length - 1];
    assert.ok(last.nodeVoltages.out > 0.3 && last.nodeVoltages.out < 0.85,
      `Vd at 2V = ${last.nodeVoltages.out}`);
    const iDiode = (2.0 - last.nodeVoltages.out) / 1000;
    const iSrc = -last.branchCurrents.V1;
    assert.ok(Math.abs(iDiode - iSrc) < 1e-6);
  });
});

describe('Controlled sources E/G/H/F in SPICE deck syntax', () => {
  it('simulates VCVS (E), VCCS (G), CCVS (H), and CCCS (F) accurately in DC and AC', async () => {
    const deck = `
Controlled sources verification
V1 in 0 DC 2 AC 1
* VCVS: V(e_out) = 3 * V(in) = 6 V
E1 e_out 0 in 0 3
Re e_out 0 1k

* VCCS: I(0 -> g_out) = -gm * V(in), so V(g_out) = -gm * V(in) * Rg = -4 V
G1 g_out 0 in 0 2m
Rg g_out 0 1k

* 0V sense branch: I(Vsense) = V(in) / 1k = 2 mA
Rsense in s1 1k
Vsense s1 0 0

* CCVS: V(h_out) = 5k * I(Vsense) = 10 V
H1 h_out 0 Vsense 5k
Rh h_out 0 1k

* CCCS: I(f_out -> 0) = 3.5 * I(Vsense) = 7 mA -> V(f_out) = -7 V
F1 f_out 0 Vsense 3.5
Rf f_out 0 1k

.op
.ac lin 3 100 1k
.end
`.trim();
    const res = await simulateSpice(deck);
    assert.ok(Math.abs(res.op.nodeVoltages.e_out - 6.0) < 1e-6);
    assert.ok(Math.abs(res.op.nodeVoltages.g_out - (-4.0)) < 1e-6);
    assert.ok(Math.abs(res.op.nodeVoltages.h_out - 10.0) < 1e-6);
    assert.ok(Math.abs(res.op.nodeVoltages.f_out - (-7.0)) < 1e-6);

    // AC magnitudes for unit input phasor (AC 1):
    assert.ok(Math.abs(res.ac.nodes.e_out[0].mag - 3.0) < 1e-4);
    assert.ok(Math.abs(res.ac.nodes.g_out[0].mag - 2.0) < 1e-4);
    assert.ok(Math.abs(res.ac.nodes.h_out[0].mag - 5.0) < 1e-4);
    assert.ok(Math.abs(res.ac.nodes.f_out[0].mag - 3.5) < 1e-4);
  });
});

describe('Subcircuits + .lib process corners simulated end-to-end', () => {
  it('simulates parameterized .subckt with FF vs SS corners via includeResolver', async () => {
    const vfs = {
      'corners.lib': `
.lib FF
.param RTOP=1k
.param RBOT=3k
.endl FF
.lib SS
.param RTOP=3k
.param RBOT=1k
.endl SS
`,
      'div.inc': `
.subckt divider in out gnd params: Rt=1k Rb=1k
R1 in out {Rt}
R2 out gnd {Rb}
.ends divider
`,
    };
    const resolver = async (p) => vfs[p];
    const build = (corner) => `
Corner divider ${corner}
.lib "corners.lib" ${corner}
.include "div.inc"
V1 in 0 8
X1 in out 0 divider Rt={RTOP} Rb={RBOT}
.op
.end
`.trim();

    const parsedFF = await parseSpiceNetlistAsync(build('FF'), { includeResolver: resolver });
    const parsedSS = await parseSpiceNetlistAsync(build('SS'), { includeResolver: resolver });
    const resFF = await simulateSpice(parsedFF);
    const resSS = await simulateSpice(parsedSS);
    assert.ok(Math.abs(resFF.op.nodeVoltages.out - 6.0) < 1e-6);
    assert.ok(Math.abs(resSS.op.nodeVoltages.out - 2.0) < 1e-6);
  });
});

describe('Structured diagnostics via validateSpiceNetlist()', () => {
  it('detects FLOATING_NODE with exact nodeId and elementId', () => {
    const deck = `
Floating node
V1 in 0 5
R1 in float_node 1k
.end
`.trim();
    const res = validateSpiceNetlist(deck);
    assert.equal(res.valid, false);
    const d = res.diagnostics.find((x) => x.code === 'FLOATING_NODE');
    assert.ok(d, 'Expected FLOATING_NODE diagnostic');
    assert.ok(d.nodeIds.includes('float_node'));
    assert.ok(d.elementIds.includes('R1'));
  });

  it('detects NO_DC_PATH_TO_GROUND for capacitor-isolated island', () => {
    const deck = `
Cap island
V1 in 0 5
C1 in iso 1u
C2 iso 0 1u
.end
`.trim();
    const res = validateSpiceNetlist(deck);
    assert.equal(res.valid, false);
    const d = res.diagnostics.find((x) => x.code === 'NO_DC_PATH_TO_GROUND');
    assert.ok(d, 'Expected NO_DC_PATH_TO_GROUND diagnostic');
    assert.ok(d.nodeIds.includes('iso'));
  });

  it('detects VOLTAGE_SOURCE_LOOP with involved source IDs', () => {
    const deck = `
Vsource loop
V1 a 0 5
V2 a 0 3
R1 a 0 1k
.end
`.trim();
    const res = validateSpiceNetlist(deck);
    assert.equal(res.valid, false);
    const d = res.diagnostics.find((x) => x.code === 'VOLTAGE_SOURCE_LOOP');
    assert.ok(d, 'Expected VOLTAGE_SOURCE_LOOP diagnostic');
    assert.ok(d.elementIds.includes('V1') && d.elementIds.includes('V2'));
  });

  it('detects UNKNOWN_SUBCKT, UNKNOWN_MODEL, CYCLE_ERROR, and PARSE_ERROR without crashing', () => {
    const unkSub = validateSpiceNetlist('T\nV1 in 0 5\nX1 in 0 NO_SUCH_SUB\n.end');
    assert.ok(unkSub.diagnostics.some((d) => d.code === 'UNKNOWN_SUBCKT' && d.elementIds.includes('X1')));

    const unkMod = validateSpiceNetlist('T\nV1 in 0 5\nR1 in a 1k\nD1 a 0 NO_MODEL\n.end');
    assert.ok(unkMod.diagnostics.some((d) => d.code === 'UNKNOWN_MODEL' && d.elementIds.includes('D1')));

    const cyc = validateSpiceNetlist('T\n.param a={b}\n.param b={a}\nV1 in 0 5\nR1 in 0 {a}\n.end');
    assert.ok(cyc.diagnostics.some((d) => d.code === 'CYCLE_ERROR'));

    const parseErr = validateSpiceNetlist('T\nR1 only_one_node\n.end');
    assert.ok(parseErr.diagnostics.some((d) => d.code === 'PARSE_ERROR' && d.line === 2));
  });
});

describe('simulateSpiceStream() progressive chunks, cancellation & .measure queries', () => {
  it('yields progressive tran chunks and evaluates TRIG/TARG, MIN/MAX/AVG/RMS/PP, FIND/WHEN, and AC -3dB', async () => {
    const R = 1000;
    const C = 1e-6; // tau = 1 ms, fc = 159.155 Hz
    const deck = new SpiceCircuit('RC Measure & Stream')
      .vsource('V1', 'in', '0', { dc: 0, ac: 1, pulse: { v1: 0, v2: 5, td: 0, tr: '1n', tf: '1n', pw: '10m', per: '20m' } })
      .resistor('R1', 'in', 'out', R)
      .capacitor('C1', 'out', '0', C)
      .tran('20u', '5m')
      .ac('dec', 40, 10, '10k')
      .measure('tran trise TRIG V(out) VAL=0.5 RISE=1 TARG V(out) VAL=4.5 RISE=1')
      .measure('tran vmax MAX V(out)')
      .measure('tran vmin MIN V(out)')
      .measure('tran vpp PP V(out)')
      .measure('tran vavg AVG V(out) FROM=4m TO=5m')
      .measure('tran vrms RMS V(out) FROM=4m TO=5m')
      .measure('tran v_at_1tau FIND V(out) AT=1m')
      .measure('tran v_when_half FIND V(out) WHEN V(out)=2.5 RISE=1')
      .measure('ac f3db WHEN VDB(out)=-3.0103 FALL=1')
      .measure("tran ratio PARAM='vmax / 5'")
      .toNetlist();

    const chunks = [];
    const tranChunks = [];
    const measures = {};
    for await (const chunk of simulateSpiceStream(deck, { chunkSize: 50 })) {
      chunks.push(chunk);
      if (chunk.kind === 'tran') tranChunks.push(chunk);
      if (chunk.kind === 'measure') measures[chunk.name] = chunk;
    }

    // Multiple progressive tran chunks yielded with monotonic progress ending at 1
    assert.ok(tranChunks.length >= 4, `Expected >=4 tran chunks, got ${tranChunks.length}`);
    assert.equal(tranChunks[tranChunks.length - 1].done, true);
    assert.equal(tranChunks[tranChunks.length - 1].progress, 1);

    // Analytic RC 10%-90% rise time = ln(9) * RC ≈ 2.1972 ms
    const expTrise = Math.log(9) * R * C;
    assert.equal(measures.trise.ok, true);
    assert.ok(Math.abs(measures.trise.value - expTrise) / expTrise < 0.02,
      `trise=${measures.trise.value} vs ${expTrise}`);

    assert.ok(measures.vmax.value > 4.95 && measures.vmax.value <= 5.01);
    assert.ok(Math.abs(measures.vmin.value) < 1e-3);
    assert.ok(Math.abs(measures.vpp.value - (measures.vmax.value - measures.vmin.value)) < 1e-9);
    assert.ok(measures.vavg.value > 4.9 && measures.vrms.value > 4.9);
    assert.ok(Math.abs(measures.v_at_1tau.value - 5 * (1 - Math.exp(-1))) < 0.1);
    assert.ok(Math.abs(measures.v_when_half.value - 2.5) < 1e-3);
    assert.ok(Math.abs(measures.ratio.value - measures.vmax.value / 5) < 1e-9);

    // Analytic -3 dB cutoff frequency = 1 / (2*pi*R*C) = 159.155 Hz
    const expFc = 1 / (2 * Math.PI * R * C);
    assert.equal(measures.f3db.ok, true);
    assert.ok(Math.abs(measures.f3db.value - expFc) / expFc < 0.01,
      `f3db=${measures.f3db.value} vs ${expFc}`);
  });

  it('supports AbortSignal cancellation mid-stream', async () => {
    const deck = `
Long tran
V1 in 0 PULSE(0 5 0 1n 1n 10m 20m)
R1 in out 1k
C1 out 0 1u
.tran 10u 5m
.end
`.trim();
    const ac = new AbortController();
    let count = 0;
    await assert.rejects(async () => {
      for await (const chunk of simulateSpiceStream(deck, { chunkSize: 20, signal: ac.signal })) {
        count++;
        if (count === 2) ac.abort();
      }
    }, (err) => err.code === 'ABORTED');
    assert.equal(count, 2);
  });
});
