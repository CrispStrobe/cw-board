// SPICE-RESCUE-BUDGET: ordered rescue metadata, Gear-2/BDF2 + ringing guard,
// explainable auto-tmax, state-preserving live edits, pre-run budgets and
// decimated min/max envelopes for non-probed nets.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BoardImpl,
  solveMNA,
  normalizeIntegrationMethod,
  simulateSpice,
  estimateAutoTmax,
  estimateTransientTmax,
  RESCUE_RUNG_ORDER,
  parseSpiceNetlist,
  compileSpiceToBoard,
} from '../src/index.js';

const t = (part, terminal) => ({ part, terminal });
const net = (id, ...terms) => ({ id, terminals: terms.map(([p, q]) => t(p, q)) });

function rcParts(R = 1000, C = 1e-6, vcc = 5) {
  const parts = [
    { id: 'G', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'V', kind: 'vsource', params: { volts: vcc }, terminals: ['pos', 'neg'] },
    { id: 'R', kind: 'resistor', params: { ohms: R }, terminals: ['a', 'b'] },
    { id: 'C', kind: 'capacitor', params: { farads: C }, terminals: ['a', 'b'] },
  ];
  const nets = [
    net('gnd', ['G', 'gnd'], ['V', 'neg'], ['C', 'b']),
    net('in', ['V', 'pos'], ['R', 'a']),
    net('out', ['R', 'b'], ['C', 'a']),
  ];
  return { parts, nets };
}
function rlParts(R = 100, L = 10e-3, vcc = 5) {
  const parts = [
    { id: 'G', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'V', kind: 'vsource', params: { volts: vcc }, terminals: ['pos', 'neg'] },
    { id: 'R', kind: 'resistor', params: { ohms: R }, terminals: ['a', 'b'] },
    { id: 'L', kind: 'inductor', params: { henrys: L }, terminals: ['a', 'b'] },
  ];
  const nets = [
    net('gnd', ['G', 'gnd'], ['V', 'neg'], ['L', 'b']),
    net('in', ['V', 'pos'], ['R', 'a']),
    net('out', ['R', 'b'], ['L', 'a']),
  ];
  return { parts, nets };
}
function rcBoard(R, C, vcc = 5) {
  const { parts, nets } = rcParts(R, C, vcc);
  const b = new BoardImpl(vcc);
  b.setNetlist(parts, nets);
  return b;
}
function rlBoard(R, L, vcc = 5) {
  const { parts, nets } = rlParts(R, L, vcc);
  const b = new BoardImpl(vcc);
  b.setNetlist(parts, nets);
  return b;
}

test('ordered rescue metadata is reported by solveMNA, boards and SPICE', async () => {
  assert.equal(normalizeIntegrationMethod('gear'), 'gear2');
  assert.equal(normalizeIntegrationMethod('gear-2'), 'gear2');
  assert.equal(normalizeIntegrationMethod('bdf2'), 'gear2');
  assert.equal(normalizeIntegrationMethod('gear2'), 'gear2');
  assert.deepEqual([...RESCUE_RUNG_ORDER], [
    'voltage-limiting', 'gmin-stepping', 'source-stepping',
    'pseudo-transient', 'gear-2', 'step-reduction',
  ]);

  const { parts, nets } = rcParts();
  const res = solveMNA(parts, nets, new Map(), new Map(), 5, {
    transient: { dtSec: 1e-5, method: 'trap', capVoltages: new Map([['C', 0]]),
      capCurrents: new Map(), inductorCurrents: new Map() },
  });
  assert.equal(res.converged, true);
  assert.ok(res.rescue);
  assert.equal(res.rescue.succeeded, true);
  assert.equal(res.rescue.rung, 'voltage-limiting');
  assert.equal(res.rescueRung, 'voltage-limiting');
  assert.equal(res.rescueLadder, res.rescue);
  assert.deepEqual(res.rescue.order, [...RESCUE_RUNG_ORDER]);
  assert.deepEqual(res.rescue.attempted, ['voltage-limiting']);
  assert.equal(res.rescue.fallbackUsed, false);

  const board = rcBoard();
  board.advanceTo(100_000n);
  const status = board.transientAnalysisStatus();
  assert.equal(status.rescue.order.includes('gear-2'), true);
  assert.equal(status.rescue.order.indexOf('gear-2') > status.rescue.order.indexOf('source-stepping'), true);
  assert.equal(status.rescue.order.indexOf('step-reduction') > status.rescue.order.indexOf('gear-2'), true);
  assert.ok(RESCUE_RUNG_ORDER.includes(status.rescueRung));
  assert.equal(status.rescueRung, status.rescue.rung);
  assert.ok(Array.isArray(status.rescue.events));
  assert.equal(board.rescueReport().rung, status.rescue.rung);
  assert.equal(board.lastRescue().rung, status.rescue.rung);

  const deck = `* gear deck
.options method=gear maxord=2
V1 in 0 1
R1 in out 1k
C1 out 0 1u
.tran 20u 200u
.end`;
  const sim = await simulateSpice(deck);
  assert.ok(sim.tran.times.length > 3);
  assert.equal(sim.tran.rescue.order.includes('gear-2'), true);
  assert.ok(sim.tran.rescueRung);
  assert.equal(sim.rescue, sim.tran.rescue);
  assert.ok(sim.tran.rescue.counts['voltage-limiting'] > 0);
});

test('Gear-2 companion dampens a stiff RC mode where trapezoidal rings', () => {
  const { parts, nets } = rcParts(1000, 1e-6, 1);
  const h = 1e-2; // 10 time constants: trapezoidal rule oscillates around 1 V
  const run = (method) => {
    let cv = new Map([['C', 0]]), cvPrev = null, cc = new Map([['C', 0]]), dtPrev = null;
    const out = [];
    for (let k = 0; k < 8; k++) {
      const m = k === 0 ? 'be' : method;
      const r = solveMNA(parts, nets, new Map(), new Map(), 5, {
        tSeconds: (k + 1) * h,
        transient: {
          dtSec: h, method: m, capVoltages: cv, capVoltagesPrev: cvPrev,
          capCurrents: cc, inductorCurrents: new Map(), dtPrevSec: dtPrev,
        },
      });
      assert.equal(r.converged, true);
      assert.equal(r.rescue.order.includes('gear-2'), true);
      out.push(r.capVoltagesNext.get('C'));
      cvPrev = cv; cv = r.capVoltagesNext; cc = r.capCurrentsNext; dtPrev = h;
    }
    return out;
  };
  const trap = run('trap');
  const gear = run('gear2');
  // Trapezoidal alternates above/below the 1 V steady state; Gear-2 settles.
  assert.ok(trap.some((v, i) => i > 0 && (v - 1) * (trap[i - 1] - 1) < 0),
    `trapezoidal should ring: ${trap}`);
  assert.ok(Math.abs(trap.at(-1) - 1) > 3e-3, `trapezoidal late ringing: ${trap.at(-1)}`);
  assert.ok(Math.abs(gear.at(-1) - 1) < 1e-4, `Gear-2 settled value ${gear.at(-1)}`);
  assert.ok(Math.abs(gear.at(-1) - 1) < Math.abs(trap.at(-1) - 1) / 100,
    `Gear-2 should damp far faster: gear ${gear.at(-1)} trap ${trap.at(-1)}`);
  assert.ok(Math.abs(gear[1] - 1) < Math.abs(trap[1] - 1));
});

test('Gear-2 works for inductive dynamics and transformer stamps', () => {
  const { parts, nets } = rlParts(100, 10e-3, 5);
  const h = 1e-5;
  let il = new Map([['L', 0]]), ilPrev = null, lv = new Map(), dtPrev = null;
  const out = [];
  for (let k = 0; k < 6; k++) {
    const method = k === 0 ? 'be' : 'gear2';
    const r = solveMNA(parts, nets, new Map(), new Map(), 5, {
      transient: {
        dtSec: h, method, capVoltages: new Map(), capCurrents: new Map(),
        inductorCurrents: il, inductorCurrentsPrev: ilPrev,
        inductorVoltages: lv, dtPrevSec: dtPrev,
      },
    });
    assert.equal(r.converged, true);
    const current = r.inductorCurrentsNext.get('L');
    const exact = 0.05 * (1 - Math.exp(-(k + 1) * h / 1e-4));
    assert.ok(Math.abs(current - exact) < 2e-3, `RL gear2 i=${current} exact=${exact}`);
    out.push(current);
    ilPrev = il; il = r.inductorCurrentsNext; lv = r.inductorVoltagesNext; dtPrev = h;
  }
  assert.ok(out.every((v, i) => i === 0 || v > out[i - 1]));

  // Direct transformer companion with Gear-2 history stays finite.
  const trParts = [
    { id: 'G', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'V', kind: 'vsource', params: { volts: 5 }, terminals: ['pos', 'neg'] },
    { id: 'RP', kind: 'resistor', params: { ohms: 10 }, terminals: ['a', 'b'] },
    { id: 'T', kind: 'transformer', params: { l1: 10e-3, l2: 40e-3, k: 0.9 },
      terminals: ['p1', 'p2', 's1', 's2'] },
    { id: 'RL', kind: 'resistor', params: { ohms: 100 }, terminals: ['a', 'b'] },
  ];
  const trNets = [
    net('gnd', ['G', 'gnd'], ['V', 'neg'], ['T', 'p2'], ['T', 's2'], ['RL', 'b']),
    net('in', ['V', 'pos'], ['RP', 'a']),
    net('p1', ['RP', 'b'], ['T', 'p1']),
    net('s1', ['T', 's1'], ['RL', 'a']),
  ];
  let trIl = new Map([['T:p', 0], ['T:s', 0]]);
  let trIlPrev = null;
  let trLv = new Map();
  let trDtPrev = null;
  for (let k = 0; k < 4; k++) {
    const r = solveMNA(trParts, trNets, new Map(), new Map(), 5, {
      transient: {
        dtSec: 2e-6, method: k === 0 ? 'be' : 'gear2',
        capVoltages: new Map(), capCurrents: new Map(),
        inductorCurrents: trIl, inductorCurrentsPrev: trIlPrev,
        inductorVoltages: trLv, dtPrevSec: trDtPrev,
      },
    });
    assert.equal(r.converged, true);
    assert.ok(r.inductorCurrentsNext.has('T:p') && r.inductorCurrentsNext.has('T:s'));
    assert.ok([...r.nodeVoltages.values()].every(Number.isFinite));
    trIlPrev = trIl; trIl = r.inductorCurrentsNext; trLv = r.inductorVoltagesNext; trDtPrev = 2e-6;
  }
});

test('auto-tmax estimator is explainable and wires into SPICE simulations', async () => {
  const board = rcBoard(1000, 1e-6);
  const est = board.estimateAutoTmax();
  assert.ok(Math.abs(est.tmaxSec - 1e-3 / 16) < 1e-12);
  assert.ok(est.basis.includes('rc-time-constant'));
  assert.ok(est.basis.includes('profile-ceiling'));
  const rc = est.contributors.find((c) => c.kind === 'rc-time-constant');
  assert.equal(rc.partId, 'C');
  assert.ok(Math.abs(rc.tauSec - 1e-3) < 1e-12);
  assert.equal(rc.divisor, 16);
  assert.ok(Math.abs(rc.tmaxSec - rc.tauSec / 16) < 1e-15);
  assert.match(est.explanation, /rc-time-constant/);
  assert.equal(est.limiting.kind, 'rc-time-constant');
  assert.equal(board.suggestMaxStep(), est.tmaxSec);
  assert.equal(board.autoTmaxEstimate().tmaxSec, est.tmaxSec);
  assert.equal(board.transientAnalysisStatus().autoTmaxSec, est.tmaxSec);

  const rl = rlBoard(100, 10e-3);
  const rlEst = rl.estimateAutoTmax();
  const rlC = rlEst.contributors.find((c) => c.kind === 'rl-time-constant');
  assert.ok(rlC);
  assert.ok(Math.abs(rlC.tauSec - 10e-3 / 100) < 1e-12);
  assert.equal(rlEst.limiting.kind, 'rl-time-constant');

  const deck = `* RC auto
V1 in 0 1
R1 in out 1k
C1 out 0 1u
.tran 100u 1m
.end`;
  const exported = estimateAutoTmax(deck);
  assert.ok(Math.abs(exported.tmaxSec - 1e-3 / 16) < 1e-12);
  assert.match(exported.explanation, /C1/);
  const parsed = parseSpiceNetlist(deck);
  const compiled = compileSpiceToBoard(parsed, { tstep: 100e-6, tstop: 1e-3 });
  assert.equal(estimateTransientTmax(compiled.parts, compiled.nets).tmaxSec, exported.tmaxSec);

  const sim = await simulateSpice(deck, { autoTmax: true });
  assert.ok(sim.tran.autoTmax);
  assert.equal(sim.tran.autoTmax.tmaxSec, exported.tmaxSec);
  assert.equal(sim.tran.autoTmax.limiting.kind, 'rc-time-constant');
  assert.ok(sim.tran.times.length > 5);
});

test('live parameter edits preserve V_C and I_L without reset spikes', () => {
  // RC capacitor state survives a resistor change.
  const rc = rcBoard(1000, 1e-6);
  rc.advanceTo(1_000_000n);
  const vcBefore = rc.getCapVoltage('C');
  const energyBefore = 0.5 * 1e-6 * vcBefore ** 2;
  rc.setPartParam('R', 'ohms', 2000);
  assert.equal(rc.getCapVoltage('C'), vcBefore, 'V_C retained exactly');
  assert.equal(rc.inductorCurrents.size, 0);
  // No reset-to-zero spike: immediate node voltage still holds the cap voltage.
  assert.ok(Math.abs(rc.nodeVoltage('out') - vcBefore) < 1e-4,
    `immediate voltage ${rc.nodeVoltage('out')} vs ${vcBefore}`);
  rc.advanceTo(1_100_000n);
  const energyAfterEdit = 0.5 * 1e-6 * rc.getCapVoltage('C') ** 2;
  assert.ok(energyAfterEdit > energyBefore, 'new, higher-resistance divider charges toward 5 V');
  assert.ok(Math.abs(rc.nodeVoltage('out') - rc.getCapVoltage('C')) < 1e-9,
    'node voltage follows the retained capacitor state after advance');
  assert.equal(rc.transientAnalysisStatus().failure, null);

  // RL inductor current survives a resistance slider change; the immediate
  // inductor voltage follows KVL instead of collapsing to the DC-short 0 V.
  const rl = rlBoard(100, 10e-3);
  rl.advanceTo(500_000n);
  const ilBefore = rl.inductorCurrents.get('L');
  assert.ok(ilBefore > 1e-4);
  const energyBeforeL = 0.5 * 10e-3 * ilBefore ** 2;
  rl.setPartParam('R', 'ohms', 200);
  assert.equal(rl.inductorCurrents.get('L'), ilBefore, 'I_L retained exactly');
  assert.ok(Math.abs(rl.inductorCurrents.get('L') - ilBefore) < 1e-15);
  const instantV = rl.nodeVoltage('out');
  assert.ok(Math.abs(instantV - (5 - ilBefore * 200)) < 1e-3,
    `instant inductor voltage should follow KVL: ${instantV}`);
  rl.advanceTo(510_000n);
  const ilAfter = rl.inductorCurrents.get('L');
  assert.ok(Number.isFinite(ilAfter) && ilAfter > 0 && ilAfter < ilBefore,
    `winding current should decay through the new resistance, got ${ilAfter}`);
  assert.ok(0.5 * 10e-3 * ilAfter ** 2 < energyBeforeL && 0.5 * 10e-3 * ilAfter ** 2 > 0.5 * energyBeforeL,
    'energy changes smoothly from the preserved state, not from a reset');
  assert.equal(rl.transientAnalysisStatus().failure, null);

  // Analog slider control edits (potentiometer) preserve V_C too.
  const pot = new BoardImpl(5);
  pot.setNetlist([
    { id: 'G', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'V', kind: 'vsource', params: { volts: 5 }, terminals: ['pos', 'neg'] },
    { id: 'POT', kind: 'potentiometer', params: { ohms: 1000 }, terminals: ['a', 'b', 'wiper'] },
    { id: 'C', kind: 'capacitor', params: { farads: 1e-6 }, terminals: ['a', 'b'] },
  ], [
    net('gnd', ['G', 'gnd'], ['V', 'neg'], ['POT', 'b'], ['C', 'b']),
    net('in', ['V', 'pos'], ['POT', 'a']),
    net('out', ['POT', 'wiper'], ['C', 'a']),
  ]);
  pot.setControl('POT', 0.25);
  pot.advanceTo(2_000_000n);
  const vcPot = pot.getCapVoltage('C');
  pot.setControl('POT', 0.75);
  assert.equal(pot.getCapVoltage('C'), vcPot, 'potentiometer live edit keeps V_C');
  assert.ok(pot.nodeVoltage('out') > vcPot - 1e-3, 'immediate wiper state does not reset to zero');
  pot.advanceTo(2_100_000n);
  assert.equal(pot.transientAnalysisStatus().failure, null);

  // Changing the capacitor value also keeps the stored voltage.
  rc.setPartParam('C', 'farads', 2e-6);
  assert.ok(rc.getCapVoltage('C') > 0);
  rc.advanceTo(1_200_000n);
  assert.equal(rc.transientAnalysisStatus().failure, null);
});

test('pre-run RAM and timeout guards refuse before work and are configurable', async () => {
  const board = rcBoard(1000, 1e-6);
  const estimate = board.estimateTransientBudget(1_000_000_000_000n, { maxPoints: 1000 });
  assert.equal(estimate.ok, false);
  assert.equal(estimate.violations[0].kind, 'points');
  assert.throws(
    () => board.checkTransientBudget(1_000_000_000_000n, { maxPoints: 1000 }),
    (error) => error.code === 'TRANSIENT_BUDGET_EXCEEDED'
      && error.reason === 'points' && /budget guard refused/.test(error.message),
  );
  assert.throws(
    () => board.preflightTransientRun(1_000_000_000_000n, { maxMemoryBytes: 4096 }),
    (error) => error.code === 'TRANSIENT_BUDGET_EXCEEDED' && error.reason === 'memory',
  );
  assert.throws(
    () => board.preflightTransient(1_000_000_000_000n, { timeoutMs: 1 }),
    (error) => error.code === 'TRANSIENT_BUDGET_EXCEEDED' && error.reason === 'timeout',
  );
  assert.equal(board.getTime(), 0n, 'refusal happens before time advances');

  // Optional second argument and persistent setTransientBudget both refuse.
  assert.throws(
    () => board.advanceTo(1_000_000_000_000n, { maxPoints: 100 }),
    (error) => error.code === 'TRANSIENT_BUDGET_EXCEEDED',
  );
  assert.equal(board.getTime(), 0n);
  board.setTransientBudget({ maxPoints: 50 });
  assert.throws(
    () => board.advanceTo(1_000_000_000_000n),
    (error) => error.code === 'TRANSIENT_BUDGET_EXCEEDED',
  );
  assert.equal(board.getTime(), 0n);
  board.setTransientBudget(null);
  board.advanceTo(20_000n);
  assert.equal(board.getTime(), 20_000n);

  const deck = `* RC deck
V1 in 0 1
R1 in out 1k
C1 out 0 1u
.tran 20u 5m
.end`;
  const parsed = parseSpiceNetlist(deck);
  const before = parsed.elements.length;
  await assert.rejects(
    () => simulateSpice(deck, { maxPoints: 20 }),
    (error) => error.code === 'SPICE_BUDGET_EXCEEDED' && error.reason === 'points',
  );
  await assert.rejects(
    () => simulateSpice(deck, { maxMemoryBytes: 1024 }),
    (error) => error.code === 'SPICE_BUDGET_EXCEEDED' && error.reason === 'memory',
  );
  await assert.rejects(
    () => simulateSpice(deck, { timeoutMs: 1 }),
    (error) => error.code === 'SPICE_BUDGET_EXCEEDED' && error.reason === 'timeout',
  );
  assert.equal(parsed.elements.length, before);
  const ok = await simulateSpice(deck, { maxPoints: 1000, maxMemoryBytes: 1_000_000, timeoutMs: 5000 });
  assert.ok(ok.tran.times.length > 20);
  assert.equal(ok.budget.ok, true);
});

test('decimated min/max envelopes capture non-probed nets on board and SPICE', async () => {
  const board = rcBoard(1000, 1e-6, 5);
  const scope = board.addScopeChannel({
    type: 'voltage', netId: 'out', referenceNetId: 'gnd',
    capture: 'sample', sampleRateHz: 100_000, depth: 32,
  });
  const cfg = board.enableNetEnvelopeCapture({ sampleRateHz: 100_000, depth: 16, skipProbed: false });
  assert.equal(cfg.depth, 16);
  assert.ok(cfg.netIds.includes('out'));
  // 'in' is a non-probed net; it must be captured too.
  assert.ok(cfg.netIds.includes('in'));
  board.advanceTo(3_000_000n);
  const inEnv = board.getNetEnvelope('in');
  const outEnv = board.getTransientEnvelope('out');
  assert.equal(inEnv.decimated, true);
  assert.equal(inEnv.capture, 'envelope');
  assert.equal(inEnv.depth, 16);
  assert.ok(inEnv.stored <= 16, 'ring buffer is bounded by depth');
  assert.ok(inEnv.count >= inEnv.stored && inEnv.count > 16);
  assert.ok(inEnv.min.length === inEnv.max.length && inEnv.min.length <= 16);
  assert.ok(inEnv.min.every((v, i) => v <= inEnv.max[i]));
  assert.ok(Math.abs(inEnv.min.at(-1) - 5) < 1e-9 && Math.abs(inEnv.max.at(-1) - 5) < 1e-9,
    'input net envelope tracks the 5 V rail');
  assert.ok(outEnv.min[0] <= outEnv.max[0]);
  assert.ok(outEnv.max.at(-1) > 3.9 && outEnv.max.at(-1) <= 5.0001);
  assert.ok(board.getTransientEnvelopes().in);
  assert.ok(board.getNetEnvelopes().out);
  // skipProbed drops explicitly scope-probed nets.
  board.enableNetEnvelopeCapture({ sampleRateHz: 100_000, depth: 8, skipProbed: true });
  assert.equal(board.getNetEnvelope('out'), null);
  assert.ok(board.getNetEnvelope('in'));

  const deck = `* divider envelope
V1 in 0 10
R1 in mid 1k
R2 mid out 1k
R3 out 0 1k
.op
.measure op vout FIND v(out) AT=0
.tran 20u 200u
.end`;
  // Transient-only deck for envelope measurement.
  const tranDeck = deck.replace('.op\n', '').replace('.measure op vout FIND v(out) AT=0\n', '');
  const sim = await simulateSpice(tranDeck, { envelopeDepth: 32 });
  assert.ok(sim.tran.envelopes);
  assert.ok(sim.tran.envelopes.mid, 'non-probed mid node gets an envelope');
  assert.ok(sim.tran.envelopes.out);
  const mid = sim.tran.envelopes.mid;
  assert.equal(mid.decimated, true);
  assert.ok(mid.depth === 32 && mid.min.length <= 32 && mid.min.length > 0);
  const maxMid = Math.max(...mid.max);
  const minMid = Math.min(...mid.min);
  assert.ok(Math.abs(maxMid - 10 * 2 / 3) < 0.05 && Math.abs(minMid - 10 * 2 / 3) < 0.05,
    `mid envelope ${minMid}..${maxMid}`);
  const measured = await simulateSpice(deck, { envelopeDepth: 16 });
  assert.ok(measured.measures.vout.ok);
  assert.ok(measured.tran.envelopes.in && measured.tran.envelopes.mid);
  assert.ok(measured.tran.envelopes.in.min.every((v) => Math.abs(v - 10) < 1e-9));
});
