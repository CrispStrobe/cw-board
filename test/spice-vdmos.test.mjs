// SPDX-License-Identifier: MPL-2.0
/**
 * Unit and analytic verification tests for `SPICE-VDMOS`:
 *   - `.model M1 VDMOS(nchan ...)` and `.model M2 VDMOS(pchan ...)` parsing
 *   - Forward DC I-V transfer curve (cutoff, triode, saturation, rd/rs)
 *   - Intrinsic anti-parallel body diode reverse conduction (nchan & pchan)
 *   - Small-signal AC linearization (`gm`, `gds`, body diode `gd`, `cgs`/`cgd`/`cds`)
 *   - Inductive / buck switching transient behavior with body-diode freewheeling
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { solveMNA, vdmosParams, vdmosChannelEval } from '../src/mna.js';
import { parseSpiceNetlist } from '../src/spice-parser.js';
import { simulateSpice } from '../src/spice-sim.js';

describe('SPICE-VDMOS: parser & model flags', () => {
  it('parses .model VDMOS(nchan/pchan) with 3-terminal and 4-terminal M instances', () => {
    const deck = `
VDMOS parser test
.model MN VDMOS(nchan vto=2.0 kp=4.0 lambda=0.01 rd=0.05 rs=0.02 rg=2 is=1e-12 n=1.1 rb=0.1 cgs=500p cgd=100p cds=200p)
.model MP VDMOS(pchan vto=-2.5 kp=2.0 lambda=0.02 rd=0.1 rs=0.05)
V1 dd 0 12
M1 dd g 0 MN
M2 dd g 0 0 MP
Rg g 0 10k
.op
.end
`.trim();
    const parsed = parseSpiceNetlist(deck);
    const mn = parsed.models.get('mn');
    const mp = parsed.models.get('mp');
    assert.equal(mn.type, 'VDMOS');
    assert.equal(mn.params.channel, 'nchan');
    assert.equal(mn.params.vto, 2.0);
    assert.equal(mn.params.kp, 4.0);
    assert.equal(mp.type, 'VDMOS');
    assert.equal(mp.params.channel, 'pchan');
    assert.equal(mp.params.vto, -2.5);

    const m1 = parsed.elements.find((e) => e.name === 'M1');
    const m2 = parsed.elements.find((e) => e.name === 'M2');
    assert.deepEqual(m1.nodes, ['dd', 'g', '0']);
    assert.deepEqual(m2.nodes, ['dd', 'g', '0', '0']);
  });
});

describe('SPICE-VDMOS: forward DC I-V transfer (nchan & pchan)', () => {
  it('matches analytic cutoff, saturation, and triode currents for nchan VDMOS', async () => {
    const vto = 2.0;
    const kp = 2.0; // k = kp/2 = 1.0 A/V^2
    const lambda = 0.02;
    const rd = 0.1;
    const rs = 0.05;

    const deck = `
N-channel VDMOS DC transfer
.model M1 VDMOS(nchan vto=${vto} kp=${kp} lambda=${lambda} rd=${rd} rs=${rs})
Vd d 0 10
Vg g 0 0
M1 d g 0 M1
.dc Vg 0 6 0.5
.end
`.trim();

    const res = await simulateSpice(deck);
    const pts = res.dc.points;

    // Cutoff at Vgs = 0V and Vgs = 1.0V: |I(Vd)| < 1 mA
    const ptOff = pts.find((p) => Math.abs(p.value - 1.0) < 1e-6);
    assert.ok(Math.abs(ptOff.branchCurrents.Vd) < 1e-3,
      `cutoff current=${ptOff.branchCurrents.Vd} A`);

    // Saturation at Vgs = 4.0V: solve self-consistently with rs=0.05, rd=0.1
    const ptSat = pts.find((p) => Math.abs(p.value - 4.0) < 1e-6);
    const idMeas = -ptSat.branchCurrents.Vd; // current out of Vd into drain
    // Analytic fixed point: vgs_int = 4 - id*rs, vds_int = 10 - id*(rd+rs)
    const vgsInt = 4.0 - idMeas * rs;
    const vdsInt = 10.0 - idMeas * (rd + rs);
    const idAnalytic = 0.5 * kp * (vgsInt - vto) ** 2 * (1 + lambda * vdsInt);
    assert.ok(Math.abs(idMeas - idAnalytic) / idAnalytic < 0.005,
      `saturation Id=${idMeas.toFixed(4)} A vs analytic=${idAnalytic.toFixed(4)} A`);

    // Triode test: low Vds = 0.5V, Vgs = 5.0V (Vov = 3.0V > Vds)
    const triDeck = `
N-channel VDMOS triode
.model M1 VDMOS(nchan vto=2.0 kp=2.0 lambda=0)
Vd d 0 0.5
Vg g 0 5.0
M1 d g 0 M1
.op
.end
`.trim();
    const triRes = await simulateSpice(triDeck);
    const idTriMeas = -triRes.op.branchCurrents.Vd;
    // Id = (kp/2)*(2*Vov*Vds - Vds^2) = 1.0 * (2*3*0.5 - 0.25) = 2.75 A
    assert.ok(Math.abs(idTriMeas - 2.75) / 2.75 < 0.005,
      `triode Id=${idTriMeas.toFixed(4)} A vs analytic=2.75 A`);
  });

  it('conducts in saturation for pchan VDMOS with Vsg > |Vto|', async () => {
    const deck = `
P-channel VDMOS saturation
.model MP VDMOS(pchan vto=-2.0 kp=2.0 lambda=0.01)
Vs s 0 12
Vg g 0 8
Vd d 0 2
M1 d g s MP
.op
.end
`.trim();
    const res = await simulateSpice(deck);
    // Vsg = 12 - 8 = 4V, Vov = 2V, Vsd = 10V -> Id = 0.5 * 2 * 2^2 * (1 + 0.01*10) = 4.4 A
    // Current flows S -> D into Vd (so Vd sinks 4.4 A -> branchCurrents.Vd = +4.4 A)
    const idMeas = res.op.branchCurrents.Vd;
    assert.ok(Math.abs(idMeas - 4.4) / 4.4 < 0.005,
      `pchan Id=${idMeas.toFixed(4)} A vs analytic=4.4 A`);
  });
});

describe('SPICE-VDMOS: intrinsic anti-parallel body diode', () => {
  it('conducts in reverse polarity (Vsd > 0 for nchan) while gate is OFF', async () => {
    const deck = `
N-channel VDMOS body diode reverse conduction
.model M1 VDMOS(nchan vto=3.0 kp=5.0 is=1e-12 n=1.0 rb=0.2)
Vrev 0 d 2.0
Rlim d d_mos 10
Vg g 0 0
M1 d_mos g 0 M1
.op
.end
`.trim();
    const res = await simulateSpice(deck);
    // Drain is pulled negative by Vrev = -2V through 10 Ohm; body diode clamps d_mos near -0.6..-0.8 V
    const vDrain = res.op.nodeVoltages.d_mos;
    assert.ok(vDrain < -0.5 && vDrain > -0.95,
      `expected body diode clamp in [-0.95, -0.5] V, got ${vDrain.toFixed(4)} V`);
    const iBody = (-vDrain - (-2.0)) / 10; // wait: current from 0 -> S -> D_mos -> Rlim -> d(-2V)
    const iCheck = (vDrain - (-2.0)) / 10;
    assert.ok(iCheck > 0.1 && iCheck < 0.15,
      `expected ~0.13 A reverse body-diode current, got ${iCheck.toFixed(4)} A`);
  });

  it('conducts in reverse polarity (Vds > 0 for pchan) while gate is OFF', async () => {
    const deck = `
P-channel VDMOS body diode reverse conduction
.model MP VDMOS(pchan vto=-3.0 kp=5.0 is=1e-12 n=1.0 rb=0.2)
Vrev d 0 2.0
Rlim d d_mos 10
Vg g 0 0
M1 d_mos g 0 MP
.op
.end
`.trim();
    const res = await simulateSpice(deck);
    // For pchan with S=0, G=0, D pulled positive (+2V through 10 Ohm): body diode anode=D, cathode=S -> clamps near +0.6..+0.8V
    const vDrain = res.op.nodeVoltages.d_mos;
    assert.ok(vDrain > 0.5 && vDrain < 0.95,
      `expected pchan body diode clamp in [0.5, 0.95] V, got ${vDrain.toFixed(4)} V`);
  });
});

describe('SPICE-VDMOS: small-signal AC linearization', () => {
  it('common-source VDMOS amplifier matches analytic midband gain and Miller rolloff', async () => {
    const kp = 0.5;     // k = 0.25 A/V^2
    const vto = 2.0;
    const lambda = 0.02;
    const rdLoad = 100;
    const vgsBias = 3.0; // Vov = 1.0V -> Id0 = 0.25 A? Let's choose smaller kp so Vd stays in saturation!
    // With kp = 0.02, k = 0.01, Vov = 1.0V -> Id0 = 10 mA, Rd = 500 -> Vd = 12 - 5 = 7V (well in saturation!)
    const deck = `
VDMOS common-source AC amplifier
.model M1 VDMOS(nchan vto=2.0 kp=0.02 lambda=0.01 cgs=100p cgd=20p cds=50p)
Vdd vdd 0 12
Rd vdd out 500
Vg g 0 DC 3.0 AC 1
M1 out g 0 M1
.op
.ac dec 10 100 100Meg
.end
`.trim();

    const res = await simulateSpice(deck);
    const vOutOp = res.op.nodeVoltages.out;
    assert.ok(vOutOp > 5 && vOutOp < 8, `expected saturation V(out) ~ 6.6V, got ${vOutOp}`);

    const vp = vdmosParams({ params: { channel: 'nchan', vto: 2.0, kp: 0.02, lambda: 0.01 } });
    const ch = vdmosChannelEval(3.0, vOutOp, vp);
    const expectedMidbandGain = ch.gm / (1 / 500 + ch.gds);

    const lowFreq = res.ac.nodes.out[0]; // 100 Hz
    const highFreq = res.ac.nodes.out[res.ac.nodes.out.length - 1]; // 100 MHz
    assert.ok(Math.abs(lowFreq.mag - expectedMidbandGain) / expectedMidbandGain < 0.005,
      `AC midband |Av|=${lowFreq.mag.toFixed(4)} vs analytic=${expectedMidbandGain.toFixed(4)}`);
    // Inverting amplifier: phase ~ -180 deg (or +180 deg) at low frequency
    assert.ok(Math.abs(Math.abs(lowFreq.phaseDeg) - 180) < 1.0,
      `expected ~180 deg phase inversion, got ${lowFreq.phaseDeg} deg`);
    // High frequency capacitance rolls off gain
    assert.ok(highFreq.mag < lowFreq.mag * 0.5,
      `expected HF rolloff from cgd/cds: low=${lowFreq.mag}, high=${highFreq.mag}`);
  });
});

describe('SPICE-VDMOS: inductive / buck switching transient', () => {
  it('switches an inductive buck stage with body-diode freewheeling cleanly', async () => {
    // Synchronous/buck-like inductive switching test:
    // High-side switch VDMOS M_hi drives switch node `sw` into L1 + Rload + Cout;
    // Low-side VDMOS M_lo has gate tied to 0V so its intrinsic anti-parallel body diode
    // freewheels the inductor current whenever M_hi turns OFF!
    const deck = `
VDMOS buck stage with low-side body-diode freewheeling
.options method=trap
.model M_PWR VDMOS(nchan vto=2.0 kp=5.0 rd=0.05 rs=0.02 is=1e-11 n=1.1 rb=0.1 cgs=200p cgd=50p cds=100p)
Vin vin 0 12
Vg_hi g_hi sw PULSE(0 10 1u 100n 100n 10u 20u)
M_hi vin g_hi sw M_PWR
M_lo sw 0 0 M_PWR
L1 sw out 100u dcr=0.1
C1 out 0 10u esr=0.05
Rload out 0 10
.tran 0.5u 60u uic
.end
`.trim();

    const res = await simulateSpice(deck);
    const { times, waveforms } = res.tran;
    assert.ok(times.length > 50);

    // During ON phase (t ~ 5u..10u), switch node `sw` should rise near Vin (~11-12V)
    const onSw = waveforms.sw.filter((_, i) => times[i] > 3e-6 && times[i] < 10e-6);
    assert.ok(Math.max(...onSw) > 10.0, `expected sw > 10V when M_hi ON, got max=${Math.max(...onSw)}`);

    // During OFF phase (t ~ 12u..19u), inductor current freewheels through M_lo's body diode,
    // clamping `sw` to a negative diode drop (~ -0.5V to -1.2V) instead of blowing up to -1000V!
    const offSw = waveforms.sw.filter((_, i) => times[i] > 12e-6 && times[i] < 19e-6);
    const minOffSw = Math.min(...offSw);
    assert.ok(minOffSw < -0.2 && minOffSw > -2.0,
      `expected body-diode freewheeling clamp on sw in [-2.0, -0.2]V, got ${minOffSw.toFixed(3)}V`);

    // Output capacitor charges positively toward ~50% duty (~5-6V)
    const finalOut = waveforms.out[waveforms.out.length - 1];
    assert.ok(finalOut > 1.5 && finalOut < 8.0,
      `expected positive buck output voltage, got ${finalOut.toFixed(3)}V`);
  });
});
