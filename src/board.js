import {applyShaftSample, publishShaftState, validateShaftSample} from './mechanical-shaft.js';
/**
 * Board implementation — boundary B, and the router between two solvers.
 *
 * A closed-form Thévenin walker covers the bare starter-kit vocabulary
 * (resistor, LED, pot, button, buzzer, RC via graph walk); everything
 * beyond it — transistors, sources, op-amps, any registered device, LED
 * fan-out, and ALWAYS the instruments — routes to the MNA solver in
 * mna.js (`_needsMNA`). A digital fast path defers analog solves for
 * pure-logic nets. Time integration: fixed-step backward-Euler transient
 * sub-stepping, device updates to a bounded fixpoint per sub-step.
 *
 * @module
 */

/** @typedef {import('./types.js').Part} Part */
/** @typedef {import('./types.js').Net} Net */
/** @typedef {import('./types.js').PinId} PinId */
/** @typedef {import('./types.js').PinMode} PinMode */
/** @typedef {import('./types.js').TheveninSource} TheveninSource */

import {createScopeAperture, advanceScopeAperture, edgeScopeAperture} from './scope-aperture.js';
import { pinThevenin } from './pin-model.js';
import { buildPinAliasTable } from './pin-aliases.js';
import { rose } from './devices/edge-detect.js';
import {
  solveMNA, ebersMollParams, parasiticCaps, expandPassiveParasitics, OPAMP_ISHORT_DEFAULT, JUNCTION_THERMAL_VOLTAGE, MOS_BULK_THERMAL_VOLTAGE, kneeFromVf,
  sourceDcValue, sourceVoltage, sourceCurrent,
} from './mna.js';
import { resolveParams, classDefaults } from './parts-library.js';
import { acSweep } from './ac.js';
import { AUDIO_PERIODS, expandTransducers, expiredAudioCrossings, transducerCard, transducerTiming } from './transducers.js';
import { expandSensingTransducers, combHumidityPct } from './sensing-transducers.js';
import { inductionLoopCard } from './magnetic-coupling.js';
import { expandDualGateMosfets } from './dual-gate-mosfet.js';
import { expandMixerIcs } from './mixer-ic.js';
import { expandFmIfIcs } from './fm-if-ic.js';
import { expandRadio, normalizeStations, DEFAULT_STATIONS } from './radio.js';
import { expandFields } from './fields.js';
import { expandOptics, pathKnobRest, LIGHT_PATH_KIND } from './optics.js';
import { validateNetlist } from './validate.js';
import { getDevice, initDeviceState, resetDeviceState } from './devices.js';
import { servoCalibration } from './devices/servo.js';
import { expandLm741LinearPoles } from './lm741-linear-pole.js';
import { junctionVf, ledVf } from './led-color.js';
import { expandGroundSensingOpAmps, isHiddenPoleCapacitor, STAGE_KIND as GROUND_SENSING_STAGE } from './ground-sensing-opamp.js';
import { expandLm386, isLm386PoleCapacitor, LM386_STAGE_KIND } from './lm386.js';
import { meterQuadraticSegment, meterQuadraticIntegral } from './meter-quadrature.js';
import { feedI2CSlave } from './devices/i2c-slave.js';
import { checkCurrentBudget } from './current-ratings.js';
import { createWorld, bindPartsToHost, lightLevel, lightControlDefault } from './world.js';
import { junctionModelOf, chooseGroundReference, ledSeriesCurrent, junctionOpts, shockleyParams } from './mna.js';
import { buildThermalEntries, stepThermal, shortestTau, surroundOf } from './thermal.js';

/** Re-solve when a thermal-model part has moved this far (K) since it last stamped. */
const THERMAL_RESOLVE_K = 0.02;
/** Thermal sub-steps per advance before the remainder is taken in one exact step. */
const THERMAL_MAX_SUBSTEPS = 400;
import {
  nextSpiceExpCorner, nextSpicePulseCorner, nextSpicePwlCorner, nextSpiceSineCorner,
  spiceSineDerivative, spiceSineIntegral,
} from './source-waveforms.js';
import { DMath } from './det-math.js';
import { motorShaftAngle } from './devices/dc-motor.js';

/**
 * Internal pin state.
 * @typedef {object} PinState
 * @property {PinMode} mode
 * @property {boolean} driveHigh
 */

/**
 * LED default parameters.
 */
const LED_VF = 2.0;       // forward voltage threshold
const LED_RD = 10;         // dynamic resistance above threshold
/**
 * Per-device wake budget for one ordinary advanceTo (see _advanceTime): a
 * burst allowance plus one wake per DEVICE_EVENT_SPACING_NS simulated. The
 * fastest shipped model ticks every 10 ns (a 2x margin); the gallery's worst
 * measured share of this budget is recorded in test/device-timing-events.
 */
const DEVICE_EVENT_BURST = 200;
const DEVICE_EVENT_SPACING_NS = 5;
const LED_I_RATED = 0.020; // 20 mA rated current (for brightness normalization)
/** Whether an LED's current moved enough to start its brightness window. */
const ledStepped = (was, now) => Math.abs(now - was) > 1e-3 * LED_I_RATED + 1e-3 * Math.abs(was);

/**
 * Part kinds the closed-form walker cannot represent. Their presence routes
 * _solve() through the full MNA path — the walker would otherwise report
 * voltages as if these parts were absent.
 */
const MNA_ONLY_KINDS = new Set([
  'npn', 'pnp', 'nmos', 'pmos', 'vdmos', 'opamp', 'zener', 'diode', 'vsource', 'isource', 'vcvs', 'vccs',
  'ccvs', 'cccs', 'transformer',
]);

/** Exact first public DC-analysis envelope. Expanding it requires a model proof. */
const OPERATING_POINT_KINDS = new Set([
  'resistor', 'capacitor', 'inductor', 'diode', 'led', 'zener', 'npn', 'nmos', 'pmos', 'vdmos', 'vsource', 'isource',
  'vcvs', 'vccs', 'ccvs', 'cccs', 'gnd', 'vcc',
]);

const DIODE_OPERATING_POINT_PARAMS = new Set(['model', 'is', 'n', 'rs']);
// An LED is the same junction: mna.js branches on `kind === 'led' || kind === 'diode'`
// everywhere and applies one limiter to both. It was refused here by KIND ALONE,
// so an LED carrying a complete explicit Shockley set — which solves, and lands a
// red LED at 1.998 V — could not be asked for its own operating point. `vf` is
// admitted alongside because it is only the Newton seed in mna.js, never a term in
// the Shockley law: present or absent, the solved voltage is bit-identical. `color`
// is a label with no electrical meaning at all.
const LED_OPERATING_POINT_PARAMS = new Set([...DIODE_OPERATING_POINT_PARAMS, 'vf', 'color']);
const ZENER_OPERATING_POINT_PARAMS = new Set(['model', 'is', 'n', 'rs', 'vz', 'ibv']);
const NPN_OPERATING_POINT_PARAMS = new Set([
  'model', 'is', 'beta', 'br', 'n', 'vaf', 'ikf', 'rb', 'rc', 'cje', 'cjc', 'tf', '_model',
]);
const NMOS_OPERATING_POINT_PARAMS = new Set([
  'model', 'vth', 'kp', 'w', 'l', 'lambda', 'gamma', 'phi',
  'bulkAtGround', 'bulkOnSource', '_model',
]);
const PMOS_OPERATING_POINT_PARAMS = new Set([
  'model', 'vth', 'kp', 'w', 'l', 'lambda', '_model',
]);
const INDUCTOR_OPERATING_POINT_PARAMS = new Set(['henrys']);

// A source-only trace needs a sampling theorem as well as the adaptive LTE
// controller: two endpoint samples can otherwise alias a whole smooth cycle.
// Sixty-four intervals per shortest declared feature is deliberately more
// conservative than a display trace while allowing a 1 Hz source to remain a
// 1 Hz source instead of inheriting the profile's unrelated 10 us ceiling.
const SOURCE_WAVEFORM_INTERVALS = 64;

const CONTROLLED_SOURCE_TERMINALS = ['outp', 'outn', 'inp', 'inn'];
const NONIDEAL_CONTROLLED_PARAMS = ['railLow', 'railHigh', 'rout', 'iShort', 'iMax'];

/**
 * Nets whose DC voltage is fixed, directly or through a resistive/voltage
 * constraint. Capacitors and current sources deliberately add NO edge: both
 * leave common-mode voltage unconstrained at DC.
 */
function dcFloatingNets(parts, nets) {
  const terminalNet = new Map();
  for (const net of nets) {
    for (const t of net.terminals) terminalNet.set(`${t.part}\0${t.terminal}`, net.id);
  }
  const graph = new Map(nets.map(n => [n.id, new Set()]));
  const anchored = new Set();
  const netFor = (part, terminal) => terminalNet.get(`${part.id}\0${terminal}`);
  const join = (a, b) => {
    if (!a || !b || a === b) return;
    graph.get(a)?.add(b);
    graph.get(b)?.add(a);
  };
  for (const part of parts) {
    if (part.kind === 'gnd') {
      const n = netFor(part, 'gnd');
      if (n) anchored.add(n);
    } else if (part.kind === 'vcc') {
      const n = netFor(part, 'vcc');
      if (n) anchored.add(n);
    } else if (part.kind === 'resistor' || part.kind === 'inductor') {
      join(netFor(part, 'a'), netFor(part, 'b'));
    } else if ((part.kind === 'diode' || part.kind === 'led')
        && part.params?.model === 'shockley') {
      // operatingPoint validates this explicit model before reachability.
      // Its actual junction stamp carries real parallel JUNCTION_GMIN current
      // and conductance even in reverse bias, so it propagates a DC reference.
      join(netFor(part, 'anode'), netFor(part, 'cathode'));
    } else if (part.kind === 'npn' && part.params?.model === 'shockley') {
      // The admitted Ebers-Moll stamp has two conducting junctions. Neither
      // is an ideal control input, and no collector-emitter shortcut is added.
      join(netFor(part, 'base'), netFor(part, 'emitter'));
      join(netFor(part, 'base'), netFor(part, 'collector'));
    } else if ((part.kind === 'nmos' || part.kind === 'pmos')
        && part.params?.model === 'level1') {
      // The admitted Level-1 stamp always carries MOS_GDS_FLOOR between
      // drain and source, including cutoff.  Preflight must therefore see
      // that structural DC path, while gate and proven-ground bulk remain
      // insulating control terminals.
      join(netFor(part, 'drain'), netFor(part, 'source'));
    } else if (part.kind === 'vsource') {
      join(netFor(part, 'pos'), netFor(part, 'neg'));
    } else if (part.kind === 'vcvs') {
      // An ideal VCVS fixes its OUTPUT differential voltage, so that pair
      // propagates a DC reference. Its ideal control pins draw no current and
      // impose no common-mode constraint. A VCCS fixes no voltage anywhere.
      join(netFor(part, 'outp'), netFor(part, 'outn'));
    } else if (part.kind === 'ccvs') {
      // A CCVS has a 0V sensing short across (inp, inn) and a controlled
      // voltage branch across (outp, outn); both pairs propagate DC reference.
      join(netFor(part, 'inp'), netFor(part, 'inn'));
      join(netFor(part, 'outp'), netFor(part, 'outn'));
    } else if (part.kind === 'cccs') {
      // A CCCS has a 0V sensing short across (inp, inn) which propagates DC
      // reference; its output is a current source and fixes no voltage.
      join(netFor(part, 'inp'), netFor(part, 'inn'));
    }
  }
  const hasGround = parts.some(p => p.kind === 'gnd' && netFor(p, 'gnd'));
  if (!hasGround) return nets.map(n => n.id);
  const reached = new Set(anchored);
  const queue = [...anchored];
  while (queue.length) {
    const here = queue.shift();
    for (const next of graph.get(here) ?? []) {
      if (reached.has(next)) continue;
      reached.add(next);
      queue.push(next);
    }
  }
  return nets.map(n => n.id).filter(id => !reached.has(id));
}

/** Raw/public currents are out of part; OP explicitly reports into terminals. */
function currentsIntoTerminals(branchCurrents) {
  const out = new Map();
  for (const [partId, terminals] of branchCurrents) {
    out.set(partId, new Map([...terminals].map(([terminal, amps]) =>
      [terminal, amps === 0 ? 0 : -amps])));
  }
  return out;
}

/**
 * Brightness integrator window.
 */
const BRIGHTNESS_WINDOW_NS = 20_000_000n; // 20 ms
/** How soon after a user action an LED's step still counts as caused by it. */
const LED_ACTION_GRACE_SEC = 10e-6;

/**
 * Carrier of a driven PWM (setPwm) when the caller names none: 500 Hz.
 *
 * Its 2 ms period divides BRIGHTNESS_WINDOW_NS exactly, so an LED's window
 * always holds whole periods and ledBrightness() reads the duty-cycle average
 * with no window-phase error (see setPwm for the bound at other carriers).
 * It is also within 2 % of the Arduino Uno's 490 Hz analogWrite carrier.
 */
/** The verbs `set motor direction` takes (the devices blocks' dirMenu). */
const MOTOR_DIRECTIONS = new Set(['forward', 'reverse', 'brake', 'coast']);
/**
 * The two-lead DC-motor models `set motor speed` / `set motor direction`
 * drive, all through the same pin and H-bridge routes and all signed
 * (src/devices/dc-motor.js stepMotorVelocity). gearmotor and
 * dc_motor_encoder joined in Lite task B14; before, both verbs were refused
 * on them as "no simulator action".
 */
const DRIVEN_MOTOR_KINDS = new Set(['dc_motor', 'gearmotor', 'dc_motor_encoder']);
/** An h_bridge's two channels: EN, the two IN pins, the outputs they drive. */
const H_BRIDGE_CHANNELS = [
  { en: 'en1', ins: ['in1', 'in2'], outs: ['out1', 'out2'] },
  { en: 'en2', ins: ['in3', 'in4'], outs: ['out3', 'out4'] },
];
const DEFAULT_PWM_HZ = 500;
/**
 * A DMM's integration window: 100 ms, five 20 ms mains cycles — the reading
 * rate of a bench meter (~10/s) and a whole number of periods of every carrier
 * this board drives by default (500 Hz PWM, 50 Hz servo and micro:bit analog).
 */
const METER_WINDOW_NS = 100_000_000n;
/** A meter watch nobody has read for this long (sim time) is dropped. */
const METER_IDLE_NS = 2_000_000_000n;

/** Above this irregularity a transducer's sound is reported as noise. */
const NOISE_IRREGULARITY = 0.25;

// Fixed policies, not arbitrary caller-supplied accuracy or work knobs.
// v2 allows the existing controller to resolve picosecond model modes;
// easy intervals still grow normally, and the attempt cap remains binding.
const TRANSIENT_ANALYSIS_PROFILES = Object.freeze({
  'interactive-v2': Object.freeze({
    id: 'interactive-v2', relativeTolerance: 1e-4,
    absoluteVoltage: 1e-6, absoluteCurrent: 1e-9,
    minStepSec: 1e-15, seedStepSec: 1e-9,
    maxStepSec: 1e-4, maxAttempts: 20000,
    // Restart the trapezoidal history once before accepting a floor step
    // whose error did not shrink with the step (see _integrateTransientMNA).
    floorHistoryRestart: true,
    // Scale the step-doubling difference to the accepted result's own error
    // by 1/(2^p - 1) (LOCAL ERROR ESTIMATE in _integrateTransientMNA). The
    // fixed v1 and precision policies keep their recorded behaviour: every
    // step held to a third of the stated tolerance.
    richardsonLte: true,
  }),
  'interactive-v1': Object.freeze({
    id: 'interactive-v1', relativeTolerance: 1e-4,
    absoluteVoltage: 1e-6, absoluteCurrent: 1e-9,
    minStepSec: 1e-8, seedStepSec: 1e-9,
    maxStepSec: 1e-4, maxAttempts: 20000,
  }),
  'precision-v1': Object.freeze({
    id: 'precision-v1', relativeTolerance: 1e-8,
    absoluteVoltage: 1e-10, absoluteCurrent: 1e-13,
    minStepSec: 1e-12, seedStepSec: 1e-12,
    maxStepSec: 1e-5, maxAttempts: 20000,
  }),
});

/** Canonical ordered convergence/fidelity rescue ladder. */
export const RESCUE_RUNG_ORDER = Object.freeze([
  'voltage-limiting',
  'gmin-stepping',
  'source-stepping',
  'pseudo-transient',
  'gear-2',
  'step-reduction',
]);

/**
 * Explainable auto-`tmax` estimator (SPICE-RESCUE-BUDGET).
 *
 * Returns the smallest of the profile ceiling, reactive-time-constant bounds,
 * LC resonance period and authored source-feature bounds, together with every
 * contributor, its formula and the rule that produced its proposed step. The
 * result is deterministic and independent of simulation history.
 *
 * @param {Array} parts
 * @param {Array} nets
 * @param {object} [options]
 */
export function estimateTransientTmax(parts = [], nets = [], options = {}) {
  const profileOption = options.profile;
  const profile = profileOption && typeof profileOption === 'object'
    ? profileOption
    : (TRANSIENT_ANALYSIS_PROFILES[profileOption] ?? TRANSIENT_ANALYSIS_PROFILES['interactive-v2']);
  const reactiveDivisor = Number.isFinite(Number(options.reactiveDivisor)) && Number(options.reactiveDivisor) > 0
    ? Number(options.reactiveDivisor) : 16;
  const waveformDivisor = Number.isFinite(Number(options.waveformDivisor)) && Number(options.waveformDivisor) > 0
    ? Number(options.waveformDivisor) : SOURCE_WAVEFORM_INTERVALS;
  const contributors = [];
  const add = (entry) => {
    if (!(Number.isFinite(entry.tmaxSec) && entry.tmaxSec > 0)) return;
    contributors.push(Object.freeze({ ...entry }));
  };

  const profileCeiling = Number.isFinite(Number(options.maxStepSec)) && Number(options.maxStepSec) > 0
    ? Number(options.maxStepSec)
    : (Number.isFinite(Number(profile.maxStepSec)) && Number(profile.maxStepSec) > 0
      ? Number(profile.maxStepSec) : 1e-4);
  if (options.includeProfileCeiling !== false) {
    add({
      kind: 'profile-ceiling',
      tmaxSec: profileCeiling,
      divisor: 1,
      reason: `profile ${profile.id ?? 'custom'} max step ${profileCeiling} s`,
    });
  }

  // ── Topology: terminal -> net, ideal-source net groups ────────────────
  const netOf = new Map();
  for (const net of nets ?? []) {
    for (const t of net.terminals ?? []) netOf.set(`${t.part}\0${t.terminal}`, net.id);
  }
  const parent = new Map();
  const ensure = (id) => { if (!parent.has(id)) parent.set(id, id); return id; };
  const find = (id) => {
    ensure(id);
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    let cur = id;
    while (parent.get(cur) !== root) { const next = parent.get(cur); parent.set(cur, root); cur = next; }
    return root;
  };
  const union = (a, b) => {
    if (a === undefined || b === undefined) return;
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const partMap = new Map();
  for (const part of parts ?? []) partMap.set(part.id, part);
  const groundNets = [];
  for (const net of nets ?? []) {
    if ((net.terminals ?? []).some((t) => partMap.get(t.part)?.kind === 'gnd')) groundNets.push(net.id);
  }
  for (const net of nets ?? []) ensure(net.id);
  const groundGroup = groundNets.length ? groundNets[0] : '__gnd__';
  ensure(groundGroup);
  for (const part of parts ?? []) {
    if (part.kind === 'vsource') {
      union(netOf.get(`${part.id}\0pos`), netOf.get(`${part.id}\0neg`));
    } else if (part.kind === 'vcc') {
      const n = netOf.get(`${part.id}\0vcc`);
      if (n !== undefined) union(n, groundGroup);
    }
  }

  const resistanceEdges = [];
  const inductorEdges = [];
  for (const part of parts ?? []) {
    if (part.kind === 'resistor') {
      const ohms = Number(part.params?.ohms ?? part.params?.resistance);
      const na = netOf.get(`${part.id}\0a`), nb = netOf.get(`${part.id}\0b`);
      if (Number.isFinite(ohms) && ohms > 0 && na !== undefined && nb !== undefined) {
        resistanceEdges.push({ a: na, b: nb, ohms, partId: part.id });
      }
    } else if (part.kind === 'inductor') {
      const na = netOf.get(`${part.id}\0a`), nb = netOf.get(`${part.id}\0b`);
      if (na !== undefined && nb !== undefined) {
        const r = Number(part.params?.dcr);
        inductorEdges.push({ a: na, b: nb, ohms: Number.isFinite(r) && r > 0 ? r : 1e-6, partId: part.id });
      }
    }
  }

  const effectiveResistance = (netA, netB, edges) => {
    if (netA === undefined || netB === undefined) return Infinity;
    const ga = find(netA), gb = find(netB);
    if (ga === gb) return 0;
    const groups = [...new Set(edges.flatMap((e) => [find(e.a), find(e.b)])
      .concat([ga, gb]))];
    const index = new Map(groups.map((g, i) => [g, i]));
    const n = groups.length;
    const G = Array.from({ length: n }, () => new Float64Array(n));
    for (const e of edges) {
      const i = index.get(find(e.a)), j = index.get(find(e.b));
      if (i === undefined || j === undefined || i === j) continue;
      const g = 1 / e.ohms;
      G[i][i] += g; G[j][j] += g;
      G[i][j] -= g; G[j][i] -= g;
    }
    const ia = index.get(ga), ib = index.get(gb);
    // Ground b (v_b = 0), inject 1 A at a and withdraw it at b.
    const rhs = new Float64Array(n);
    const reduced = [];
    for (let i = 0; i < n; i++) if (i !== ib) reduced.push(i);
    const mapR = new Map(reduced.map((row, k) => [row, k]));
    const m = reduced.length;
    if (m === 0) return 0;
    const A = Array.from({ length: m }, (_, r) => Float64Array.from({ length: m + 1 }, (_, c) => {
      if (c === m) return reduced[r] === ia ? 1 : 0;
      return G[reduced[r]][reduced[c]];
    }));
    // Gaussian elimination with partial pivoting.
    for (let col = 0; col < m; col++) {
      let pivot = col;
      for (let r = col + 1; r < m; r++) if (Math.abs(A[r][col]) > Math.abs(A[pivot][col])) pivot = r;
      if (Math.abs(A[pivot][col]) < 1e-30) return Infinity;
      if (pivot !== col) { const tmp = A[pivot]; A[pivot] = A[col]; A[col] = tmp; }
      const pv = A[col][col];
      for (let c = col; c <= m; c++) A[col][c] /= pv;
      for (let r = 0; r < m; r++) {
        if (r === col) continue;
        const factor = A[r][col];
        if (factor === 0) continue;
        for (let c = col; c <= m; c++) A[r][c] -= factor * A[col][c];
      }
    }
    const solution = new Float64Array(n);
    for (let r = 0; r < m; r++) solution[reduced[r]] = A[r][m];
    return Math.abs(solution[ia] - solution[ib]);
  };

  // ── Reactive time constants ───────────────────────────────────────────
  const inductors = [];
  for (const part of parts ?? []) {
    if (part.kind === 'capacitor') {
      const C = Number(part.params?.farads);
      const na = netOf.get(`${part.id}\0a`), nb = netOf.get(`${part.id}\0b`);
      if (!(C > 0) || na === undefined || nb === undefined) continue;
      if (find(na) === find(nb)) continue; // directly across an ideal source
      const R = effectiveResistance(na, nb, [...resistanceEdges, ...inductorEdges]);
      if (Number.isFinite(R) && R > 1e-9) {
        const tau = R * C;
        add({
          kind: 'rc-time-constant', partId: part.id, tauSec: tau,
          resistanceOhms: R, capacitanceFarads: C,
          divisor: reactiveDivisor, tmaxSec: tau / reactiveDivisor,
          reason: `${part.id}: Rth ${R.toPrecision(6)} ohm x C ${C.toPrecision(6)} F = tau ${tau.toPrecision(6)} s; /${reactiveDivisor}`,
        });
      }
    } else if (part.kind === 'inductor') {
      const L = Number(part.params?.henrys ?? part.params?.henries);
      const na = netOf.get(`${part.id}\0a`), nb = netOf.get(`${part.id}\0b`);
      if (!(L > 0) || na === undefined || nb === undefined) continue;
      inductors.push({ id: part.id, henrys: L });
      if (find(na) === find(nb)) continue;
      const R = effectiveResistance(na, nb, resistanceEdges);
      if (Number.isFinite(R) && R > 1e-9) {
        const tau = L / R;
        add({
          kind: 'rl-time-constant', partId: part.id, tauSec: tau,
          resistanceOhms: R, inductanceHenrys: L,
          divisor: reactiveDivisor, tmaxSec: tau / reactiveDivisor,
          reason: `${part.id}: L ${L.toPrecision(6)} H / Rth ${R.toPrecision(6)} ohm = tau ${tau.toPrecision(6)} s; /${reactiveDivisor}`,
        });
      }
    }
  }
  const capacitors = [];
  for (const part of parts ?? []) {
    if (part.kind === 'capacitor') {
      const C = Number(part.params?.farads);
      if (C > 0) capacitors.push({ id: part.id, farads: C });
    }
  }
  if (inductors.length && capacitors.length) {
    let best = null;
    for (const l of inductors) {
      for (const c of capacitors) {
        const period = 2 * Math.PI * Math.sqrt(l.henrys * c.farads);
        if (Number.isFinite(period) && period > 0 && (!best || period < best.period)) best = { l, c, period };
      }
    }
    if (best) {
      add({
        kind: 'lc-resonance', partIds: [best.l.id, best.c.id],
        featureSec: best.period, divisor: waveformDivisor,
        tmaxSec: best.period / waveformDivisor,
        reason: `LC(${best.l.id},${best.c.id}) period ${best.period.toPrecision(6)} s; /${waveformDivisor}`,
      });
    }
  }

  // ── Authored source waveform features ────────────────────────────────
  for (const part of parts ?? []) {
    if (part.kind !== 'vsource' && part.kind !== 'isource') continue;
    const p = part.params ?? {};
    const wave = p.wave ?? 'dc';
    if (wave === 'dc') continue;
    let feature = null;
    let label = wave;
    if (wave === 'spice-pulse') {
      feature = Number(p.per) > 0 ? Number(p.per)
        : Math.max(Number(p.pw) || 0, (Number(p.tr) || 0) + (Number(p.tf) || 0));
    } else if (wave === 'spice-pwl') {
      const pts = Array.isArray(p.points) ? p.points : [];
      for (let i = 1; i < pts.length; i++) {
        const dt = Number(pts[i]?.[0]) - Number(pts[i - 1]?.[0]);
        if (Number.isFinite(dt) && dt > 0 && (feature === null || dt < feature)) feature = dt;
      }
    } else if (wave === 'spice-exp') {
      for (const tau of [p.tau1, p.tau2]) {
        const value = Number(tau);
        if (Number.isFinite(value) && value > 0 && (feature === null || value < feature)) feature = value;
      }
    } else if (wave === 'spice-sine' || wave === 'sine' || wave === 'triangle' || wave === 'square' || wave === 'pulse') {
      const freq = Number(p.freq ?? 1000);
      if (freq > 0) feature = 1 / freq;
      if (wave === 'spice-sine' && Number(p.theta) > 0) {
        const damp = 1 / Number(p.theta);
        if (feature === null || damp < feature) feature = damp;
      }
    } else if (wave === 'pcm') {
      const rate = Number(p.rate ?? 44100);
      if (rate > 0) feature = 1 / rate;
    }
    if (Number.isFinite(feature) && feature > 0) {
      const divisor = wave === 'pcm' ? 1 : waveformDivisor;
      add({
        kind: 'source-waveform', partId: part.id, waveform: label,
        featureSec: feature, divisor, tmaxSec: feature / divisor,
        reason: `${part.id} ${label} feature ${feature.toPrecision(6)} s; /${divisor}`,
      });
    }
  }

  if (!contributors.length) {
    add({ kind: 'profile-ceiling', tmaxSec: profileCeiling, divisor: 1,
      reason: `no reactive/source feature; profile max step ${profileCeiling} s` });
  }
  let limiting = contributors[0];
  for (const c of contributors) if (c.tmaxSec < limiting.tmaxSec) limiting = c;
  const basis = [...new Set(contributors.map((c) => c.kind))];
  const tmaxSec = limiting.tmaxSec;
  const explanation = `${limiting.kind}: ${limiting.reason} => auto tmax ${tmaxSec.toPrecision(6)} s`
    + ` (min of ${contributors.length} bound(s): ${basis.join(', ')})`;
  return {
    tmaxSec,
    maxStepSec: tmaxSec,
    tmax: tmaxSec,
    basis,
    contributors,
    limiting,
    explanation,
    profile: profile.id ?? null,
  };
}

/**
 * Deep copy of a device state for event localization, or null when the state
 * is not small plain data. A class instance, a function, a typed array or a
 * state larger than `budget` values is refused: restoring such a state from a
 * structural copy could break identity the model relies on, and copying a
 * memory array on every accepted step would cost more than the event is worth.
 * @param {*} value
 * @param {{left: number}} budget
 * @returns {*} the copy, or NOT_PLAIN
 */
const NOT_PLAIN = Symbol('not-plain');
/** How far before a square/pulse jump a step ending on it evaluates the source. */
const JUMP_EDGE_LEFT_SEC = 1e-12;
function plainStateCopy(value, budget) {
  if (--budget.left < 0) return NOT_PLAIN;
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' || typeof value === 'symbol' ? NOT_PLAIN : value;
  }
  if (Array.isArray(value)) {
    const out = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      const v = plainStateCopy(value[i], budget);
      if (v === NOT_PLAIN) return NOT_PLAIN;
      out[i] = v;
    }
    return out;
  }
  if (value instanceof Set) {
    const out = new Set();
    for (const item of value) {
      const v = plainStateCopy(item, budget);
      if (v === NOT_PLAIN) return NOT_PLAIN;
      out.add(v);
    }
    return out;
  }
  if (value instanceof Map) {
    const out = new Map();
    for (const [key, item] of value) {
      const v = plainStateCopy(item, budget);
      if (v === NOT_PLAIN || typeof key === 'object') return NOT_PLAIN;
      out.set(key, v);
    }
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return NOT_PLAIN;
  const out = proto === null ? Object.create(null) : {};
  for (const key of Object.keys(value)) {
    const v = plainStateCopy(value[key], budget);
    if (v === NOT_PLAIN) return NOT_PLAIN;
    out[key] = v;
  }
  return out;
}

/** Put a plainStateCopy back INTO the live state object (identity kept). */
function restorePlainState(state, copy) {
  for (const key of Object.keys(state)) if (!(key in copy)) delete state[key];
  const fresh = plainStateCopy(copy, { left: Infinity });
  for (const key of Object.keys(fresh)) {
    // These records are also ownership capabilities held by their external
    // mechanical handles. A transient event probe may mutate their payload,
    // but replacing the record would invalidate the handle and make its later
    // identity-guarded release silently leave the port owned forever.
    const ownedPort = key === 'externalShaft' || key === 'externalServo' || key === 'externalDistance';
    if (ownedPort && state[key] && fresh[key] && typeof state[key] === 'object' && typeof fresh[key] === 'object') {
      const owner = state[key];
      for (const field of Object.keys(owner)) if (!(field in fresh[key])) delete owner[field];
      Object.assign(owner, fresh[key]);
    } else state[key] = fresh[key];
  }
}

/**
 * Whether a device update changed DISCRETE state: a boolean, a string, a
 * bigint, an integer-valued number (a flip-flop bit, a counter, a region
 * index), or the presence of a value. A change confined to non-integer
 * numbers is a continuous quantity tracking its inputs (an op-amp output
 * following its slew, a motor speed) -- not an event, and localizing it
 * would shrink every step of the integration to the event tolerance.
 * Bounded like plainStateCopy; when the budget runs out it answers true.
 */
function discreteStateChange(before, after, budget) {
  if (--budget.left < 0) return true;
  if (before === after) return false;
  const ta = typeof before, tb = typeof after;
  if (ta === 'number' && tb === 'number') {
    if (Number.isNaN(before) && Number.isNaN(after)) return false;
    return Number.isInteger(before) && Number.isInteger(after);
  }
  if (ta !== tb || before === null || after === null || ta !== 'object') return true;
  if (before instanceof Map || after instanceof Map || before instanceof Set || after instanceof Set) {
    if (!(before instanceof Map && after instanceof Map)) return before.size !== after.size;
    if (before.size !== after.size) return true;
    for (const [k, v] of before) if (!after.has(k) || discreteStateChange(v, after.get(k), budget)) return true;
    return false;
  }
  if (Array.isArray(before) !== Array.isArray(after)) return true;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const k of keys) {
    if (!(k in before) || !(k in after)) return true;
    if (discreteStateChange(before[k], after[k], budget)) return true;
  }
  return false;
}

/** Largest device state (in copied values) event localization will snapshot. */
const EVENT_STATE_BUDGET = 512;

/**
 * The next edge time of a driven PWM (BoardImpl.drivenPwm entry), or null for
 * a steady 0 % / 100 % level, which has none.
 * @param {{periodNs: bigint, highNs: bigint, riseNs: bigint, high: boolean}} e
 * @returns {bigint|null}
 */
function pwmNextEdgeNs(e) {
  if (e.highNs <= 0n || e.highNs >= e.periodNs) return null;
  return e.high ? e.riseNs + e.highNs : e.riseNs + e.periodNs;
}

/**
 * Combine multiple Thévenin sources into one via Norton equivalents.
 * @param {Array<{vTh: number, rTh: number}>} sources
 * @returns {{ vTh: number, rTh: number } | null}
 */
/**
 * Is this pin state a program actively driving the pin? Push-pull at either
 * level, or a quasi-bidirectional / open-drain pin pulled LOW. A quasi pin at
 * latch 1 (weak pull-up) and a released open-drain pin are the idle,
 * input-ready state, not a drive; the input modes never drive.
 * @param {string} mode
 * @param {boolean} driveHigh
 */
export function isActiveDrive(mode, driveHigh) {
  if (mode === 'pushpull') return true;
  return (mode === 'quasi' || mode === 'opendrain') && !driveHigh;
}

function combineThevenin(sources) {
  if (sources.length === 0) return null;
  if (sources.length === 1) return sources[0];

  let iTotal = 0;
  let gTotal = 0;
  for (const s of sources) {
    const r = Math.max(s.rTh, 0.001);
    gTotal += 1 / r;
    iTotal += s.vTh / r;
  }
  if (gTotal <= 0) return null;
  return { vTh: iTotal / gTotal, rTh: 1 / gTotal };
}

/** Lowest supply any modelled logic family is specified for (74HC: 2 V). */
const LOGIC_MIN_SUPPLY_V = 2.0;

export class BoardImpl {
  constructor(vcc = 5.0) {
    /** @type {number} */
    this.vcc = vcc;

    /** @type {boolean} */
    this.powered = true;

    /** @type {Part[]} */
    this.parts = [];

    /** @type {Net[]} */
    this.nets = [];

    /** @type {Map<string, Part>} part id → Part */
    this.partMap = new Map();

    /** @type {Map<string, Net>} net id → Net */
    this.netMap = new Map();

    /** @type {Map<string, PinState>} PinId → state */
    // Pin names join netlist terminals BY STRING, and the two sides come
    // from different worlds: adapters speak the datasheet spelling (D13,
    // GP15), sidecars and the inferred bench speak lowercase (d13, gp15).
    // The join is normalized here, once, at the map that carries it — the
    // case mismatch has now silently darkened a bench LED on two cores
    // (the AVR was "fixed" by patching a vendored copy, which the next
    // re-vendor would have silently destroyed).
    this.pinStates = new Map();

    /** @type {Map<string, number>} part id → control value (pot 0…1, button 0/1) */
    this.controls = new Map();

    /** @type {bigint} current simulation time in nanoseconds */
    this.timeNs = 0n;

    /**
     * LED brightness history: part id → array of {tNs, current} samples.
     * @type {Map<string, Array<{tNs: bigint, current: number}>>}
     */
    this.ledHistory = new Map();

    /**
     * What the meters are watching: key → {kind, a, b, part, terminal,
     * hist: [{tSec, before, v}], readNs}. `before`/`v` retain both sides of
     * discrete edges; accepted continuous solves use the same value for both.
     * a watch is created by its first meterVoltage/meterCurrent read.
     * @type {Map<string, object>}
     */
    this._meterWatches = new Map();

    /**
     * Buzzer edge history: part id → array of timestamps when the driving net toggled.
     * @type {Map<string, bigint[]>}
     */
    this.buzzerEdges = new Map();
    /** partId -> {hz, sinceNs}: a tone the MCU is DRIVING, as a hardware timer would. */
    this.drivenTones = new Map();
    /**
     * pin (lowercase) -> a PWM the program is DRIVING, as a hardware timer
     * would (setPwm). The board switches the pin itself, at real edge times,
     * inside advanceTo. A pin state, not a part state: it survives
     * setNetlist like pinStates does.
     * @type {Map<string, {as: string, mode: string, duty: number, hz: number,
     *   periodNs: bigint, highNs: bigint, riseNs: bigint, high: boolean}>}
     */
    this.drivenPwm = new Map();

    /**
     * Pins (lowercase) the program has ACTIVELY driven since the last reset:
     * push-pull at either level, or any output mode pulled low. An 8051
     * quasi-bidirectional pin at its reset level (latch 1, weak pull-up) or a
     * released open-drain pin is not driving anything — it is the idle,
     * input-ready state every port pin powers up in, and the designer arms
     * every GPIO to exactly that before a run. Counting it as "driving" made
     * the unconnected-output warning fire on every unused pin of a seated
     * 40-pin bench (37 warnings on the STC12 blink). Sticky rather than
     * read from the current level, so a blinking pin does not make the
     * warning flicker in and out. Survives setNetlist like pinStates.
     * @type {Set<string>}
     */
    this._activelyDriven = new Set();

    /**
     * Cached node voltages from last solve.
     * @type {Map<string, number>}
     */
    this.nodeVoltages = new Map();

    /**
     * Inductor currents: part id → current through the inductor.
     * @type {Map<string, number>}
     */
    this.inductorCurrents = new Map();

    /**
     * Trapezoidal companion history (spec-updates/adaptive-transient.md):
     * capacitor currents and inductor voltages at the last accepted step.
     * Valid only while `_trapValid` — any discrete event (setPin,
     * setControl, power, netlist, a device flip) is a discontinuity, and
     * the first step after one runs backward Euler to re-seed.
     * @type {Map<string, number>}
     */
    this.capCurrents = new Map();
    /** @type {Map<string, number>} */
    this.inductorVoltages = new Map();
    this._trapValid = false;
    /** Newton state of the last accepted transient point (solveMNA newtonSeed). */
    this._newtonSeed = null;
    /** Last accepted adaptive step size (seconds); seeds the next call. */
    this._transH = 1e-4;
    /**
     * Transient integration policy. The stiff-capable interactive default
     * retains v1 accuracy/work limits but can refine fast model modes.
     * The legacy and precision profiles remain explicitly selectable.
     */
    this._transientAnalysisProfile = TRANSIENT_ANALYSIS_PROFILES['interactive-v2'];
    this._transientAccuracyUnmet = null;
    this._transientAnalysisWork = { attempts: 0, solves: 0, advances: 0 };
    /** Accepted-step history for the local Gear-2 rescue/ringing guard. */
    this._capVoltagesPrev = new Map();
    this._inductorCurrentsPrev = new Map();
    this._gearPrevDtSec = null;
    /** Rescue ladder reporting (SPICE-RESCUE-BUDGET). */
    this._rescueState = { last: null, counts: {}, events: [], succeeded: null };
    /** Optional automatic decimated min/max envelope capture for every net. */
    this._netEnvelopeConfig = null;
    this._netEnvelopes = new Map();
    /** Optional pre-run resource budget configured with setTransientBudget(). */
    this._transientBudgetLimits = null;
    this._transientRunDeadlineMs = null;

    /**
     * Cached LED currents from last solve.
     * @type {Map<string, number>}
     */
    this.ledCurrents = new Map();

    /**
     * Oscilloscope probes: net id → ring buffer of {tNs, voltage} samples.
     * @type {Map<string, Array<{tNs: bigint, v: number}>>}
     */
    this._probes = new Map();

    /** Maximum samples per probe (ring buffer size). */
    this._probeMaxSamples = 10000;

    /** Digital fast path (see setPin): net → logic-level volts pending a
     *  deferred solve; the pin → qualification cache; the dirty flag every
     *  analog read surface flushes on. */
    this._digitalOverlay = new Map();
    this._solveDirty = false;
    this._fastNetCache = new Map();
    this._fastNets = new Map();

    /**
     * Scope channels: handle → channel config + ring buffer.
     * @type {Map<number, object>}
     */
    this._scopeChannels = new Map();
    /** The project's world (ambient temperature, humidity, light …):
     *  bench temperature in °C (E2.2) is its temperatureC. Shared between
     *  boards with setWorld (src/world.js, docs/WORLD.md). */
    this._world = null;
    this._worldUnsubscribe = null;
    this.setWorld(createWorld());

    /** Next scope channel handle. */
    this._nextScopeHandle = 1;

    /** Whether the last MNA solve converged. */
    this._lastSolveConverged = true;
    this._liveSolveError = null;

    /** Whether advanceTo hit the device sub-step cap. */
    this._deviceSubstepOverflow = false;
    /** Peak share of the per-device wake budget (deviceEventBudgetPeak). */
    this._deviceEventPeak = 0;

    /**
     * 74HC595 shift register states: part id → FSM state.
     * @type {Map<string, {shiftReg: number, latchReg: number, lastClock: boolean, lastLatch: boolean}>}
     */
    this._shiftRegisters = new Map();

    /**
     * Capacitor voltages: part id → current voltage across the cap.
     * @type {Map<string, number>}
     */
    this.capVoltages = new Map();

    /**
     * Registered-device states: part id → model state (incl. state.drives).
     * @type {Map<string, object>}
     */
    this._deviceStates = new Map();
    this._deviceDriveParts = [];

    /**
     * True only during the power-on settle (a new netlist solved while
     * powered, or power switched on): the device passes of that fixpoint
     * prime every edge detector with its first SETTLED input level instead
     * of acting on edges (src/devices/edge-detect.js). Ends at the first
     * pass that changes no device output, and at the latest with that solve.
     * @type {boolean}
     */
    this._primingEdges = false;

    /**
     * Board time (ns) at which the supplies were last switched on: a supply's
     * power-on rise (its `params.riseSec`, mna.js SUPPLY_RISE_SEC) runs from
     * here. `supplyRiseSec` is the rise of every supply that states none
     * (default 0: an ideal step).
     * @type {bigint|null}
     */
    this._powerOnNs = null;
    /** Trial solves Newton could not converge (diagnostic; see rejectTrial). */
    this._transientTrialFailures = 0;
    /** Part id -> its own supply voltage at its last accepted device update. */
    this._deviceSupplies = new Map();
    /** @type {number|undefined} */
    this.supplyRiseSec = undefined;

    /**
     * LED cube state: part id → { selectPins, dataPins, polarity, voxelHistory }.
     * Each voxel accumulates lit-time over the brightness window.
     * @type {Map<string, object>}
     */
    this._cubes = new Map();
  }

  // ─── Boundary B: setNetlist ──────────────────────────────────────────────

  /**
   * @param {Part[]} parts
   * @param {Net[]} nets
   */
  /**
   * Composite parts expand into the sub-LEDs their read surfaces
   * already expect (rgbLedBrightness reads `${id}_r/_g/_b`,
   * sevenSegmentBrightness `${id}_a..dp`). The declaration path
   * (infer-netlist) always built these; a DESIGNER-placed composite
   * had nothing — validated, rendered, and electrically inert, 5V
   * through with no drop (audit escalation E3). The original part
   * stays in the list for identity; the synthetic LEDs carry the
   * electrical role.
   */
  /**
   * Give each dc_motor's winding inductance to the SOLVER as a real
   * series inductor on a hidden net between the motor's 'a' terminal and
   * whatever it was wired to. The device model then owns only R + back-EMF.
   *
   * Why: a device-side inductor companion cannot be made consistent with
   * the adaptive integrator — its Norton memory is frozen across the
   * step-doubling's full/half solves (a permanent phantom error that
   * pinned the controller at err ≈ 0.73), its update cadence differs from
   * the solver's history cycle, and in series with a solver inductor the
   * shared node divides the two histories' disagreement by a vanishing
   * conductance (measured as a 1e35 V blow-up). As a first-class solver
   * inductor it gets trapezoidal companions, error control, and history
   * management like every other L — and the motor's 'a' pin now reads the
   * true series winding current as (v_a − v_b − e)/R.
   * DC is unchanged: the hidden inductor is a 1 mΩ wire there.
   */
  static _expandFunctionGenerators(parts, nets) {
    const gens = parts.filter((p) => p.kind === 'function_gen');
    if (!gens.length) return { parts, nets };
    const outParts = [...parts];
    const outNets = nets.map((n) => ({ ...n, terminals: [...n.terminals] }));
    const netOf = (id, terminal) => outNets.find((n) =>
      n.terminals.some((t) => t.part === id && t.terminal === terminal));
    for (const g of gens) {
      const p = g.params ?? {};
      const srcId = `${g.id}_src`;
      const innerNet = { id: `n_${g.id}_src`, terminals: [{ part: srcId, terminal: 'pos' }] };
      const rOut = Number(p.rOut ?? 50);
      let outNet = netOf(g.id, 'out');
      if (!outNet) { outNet = { id: `n_${g.id}_out`, terminals: [] }; outNets.push(outNet); }
      let gndNet = netOf(g.id, 'gnd');
      if (!gndNet) { gndNet = { id: `n_${g.id}_gnd`, terminals: [] }; outNets.push(gndNet); }
      gndNet.terminals.push({ part: srcId, terminal: 'neg' });
      outNets.push(innerNet);
      if (rOut > 0) {
        const rId = `${g.id}_rout`;
        innerNet.terminals.push({ part: rId, terminal: 'a' });
        outNet.terminals.push({ part: rId, terminal: 'b' });
        outParts.push({ id: rId, kind: 'resistor', params: { ohms: rOut }, terminals: ['a', 'b'] });
      } else {
        outNet.terminals.push(...innerNet.terminals);
        innerNet.terminals = [];
      }
      outParts.push({ id: srcId, kind: 'vsource', terminals: ['pos', 'neg'],
        params: BoardImpl._functionGenSourceParams(p) });
    }
    return { parts: outParts, nets: outNets.filter((n) => n.terminals.length > 0) };
  }

  /**
   * The hidden waveform vsource's params for a function generator's params.
   * One mapping for the load-time expansion AND for a live knob change
   * (setPartParam), so a generator edited after load solves exactly as one
   * loaded with the new value. `waveform` is accepted for `wave` and
   * `frequency` for `freq`.
   */
  static _functionGenSourceParams(p) {
    return {
      wave: p.wave ?? p.waveform ?? 'sine',
      volts: Number(p.volts ?? p.amplitude ?? 1),
      freq: Number(p.freq ?? p.frequency ?? 1000),
      amplitude: Number(p.amplitude ?? 1),
      offset: Number(p.offset ?? 0),
      ...(p.duty !== undefined ? { duty: Number(p.duty) } : {}),
      ...(p.phase !== undefined ? { phase: Number(p.phase) } : {}),
    };
  }

  /**
   * Carry a function generator's edited params into its solver-view parts:
   * the hidden source (`<id>_src`) and output resistor (`<id>_rout`). Before
   * this, the expansion copied the params once at setNetlist and a knob turned
   * afterwards (setPartParam 'freq') changed only the drawn part — the bench
   * kept running at the old frequency. Aliases are kept in step: setting
   * `frequency` (or `waveform`) on a part that also carries `freq` (`wave`)
   * updates both, so the value just set is the one that wins.
   */
  _syncFunctionGen(part, param, value) {
    const ALIAS = { frequency: 'freq', freq: 'frequency', waveform: 'wave', wave: 'waveform' };
    const twin = ALIAS[param];
    if (twin && part.params[twin] !== undefined) part.params[twin] = value;
    const solve = this._solveParts ?? [];
    const src = solve.find((q) => q.id === `${part.id}_src`);
    if (src) src.params = BoardImpl._functionGenSourceParams(part.params);
    if (param !== 'rOut') return;
    const rOut = Number(value);
    const r = solve.find((q) => q.id === `${part.id}_rout`);
    if (r) {
      // A generator loaded with an output resistance keeps the element; 0
      // becomes a 1 µΩ link rather than a topology change mid-run.
      r.params = { ...r.params, ohms: rOut > 0 ? rOut : 1e-6 };
    } else if (rOut > 0) {
      this._recordRefusedControl(part.id, 'rOut',
        'a generator loaded with rOut 0 has no output resistor to change; reload the netlist');
    }
  }

  /**
   * An LED that opted into a photocurrent (params.photoSensitivity > 0, amps
   * at full light) gets a hidden `led_photocurrent` element across the same
   * two nets: light x photoSensitivity, out of the anode, in parallel with the
   * LED's own junction (the LED used backwards as a light sensor). The light
   * is read off the LED itself (world.js lightLevel: setControl on the LED's
   * id, else its `light` param, else the world). Every other LED is left
   * exactly as drawn, so a circuit without the param builds nothing here.
   */
  static _expandLedPhotocurrents(parts, nets) {
    const leds = parts.filter((p) => p.kind === 'led' && Number(p.params?.photoSensitivity) > 0);
    if (!leds.length) return { parts, nets };
    const outParts = [...parts];
    const outNets = nets.map((n) => ({ ...n, terminals: [...n.terminals] }));
    for (const led of leds) {
      const a = outNets.find((n) => n.terminals.some((t) => t.part === led.id && t.terminal === 'anode'));
      const k = outNets.find((n) => n.terminals.some((t) => t.part === led.id && t.terminal === 'cathode'));
      if (!a || !k || a === k) continue;
      const id = `${led.id}_photo`;
      const hidden = { id, kind: 'led_photocurrent', terminals: ['anode', 'cathode'],
        params: { photoSensitivity: Number(led.params.photoSensitivity) } };
      // The drawn LED, for its light: not enumerable, so nothing serialises it.
      Object.defineProperty(hidden, 'lightOf', { value: led, enumerable: false });
      a.terminals.push({ part: id, terminal: 'anode' });
      k.terminals.push({ part: id, terminal: 'cathode' });
      outParts.push(hidden);
    }
    return { parts: outParts, nets: outNets };
  }

  /**
   * A piezo element is a CAPACITOR to the circuit (tens of nF), with a high
   * leakage resistance across it -- not the plain 1 MΩ it was stamped as,
   * which let a square wave across it draw no charging current at all and
   * made an RC network through it wrong by orders of magnitude. The
   * capacitance is a first-class solver capacitor on the piezo's own nets
   * (params.capacitance, default 20 nF), so the transient integrator owns its
   * history exactly as for a drawn capacitor, behind a series resistance
   * (params.esr, 100 Ω); the device model keeps the leak across the pins.
   * Solver view only, like the motor windings.
   */
  static _expandPiezoCapacitance(parts, nets) {
    const piezos = parts.filter((p) => p.kind === 'piezo');
    if (!piezos.length) return { parts, nets };
    const outParts = [...parts];
    const outNets = nets.map((n) => ({ ...n, terminals: [...n.terminals] }));
    for (const z of piezos) {
      const farads = Number(z.params?.capacitance ?? 20e-9);
      if (!(farads > 0)) continue;
      const a = outNets.find((n) => n.terminals.some((t) => t.part === z.id && t.terminal === 'a'));
      const b = outNets.find((n) => n.terminals.some((t) => t.part === z.id && t.terminal === 'b'));
      if (!a || !b || a === b) continue;
      // The capacitance sits behind the element's series resistance
      // (params.esr, default 100 Ω), never directly across the pins: an
      // instantaneous solve holds a capacitor at its stored voltage, and a
      // bare one straight across an op-amp output pinned that output and
      // drove the amplifier to a rail (lab-attenuator-gain read 0.0105 V for
      // 0.149 V). Behind 100 Ω it is the load it physically is.
      const cId = `${z.id}_cp`;
      const esr = Number(z.params?.esr ?? 100);
      if (esr > 0) {
        const rId = `${z.id}_esr`;
        const mid = { id: `n_${z.id}_cp`, terminals: [{ part: rId, terminal: 'b' }, { part: cId, terminal: 'a' }] };
        a.terminals.push({ part: rId, terminal: 'a' });
        outNets.push(mid);
        outParts.push({ id: rId, kind: 'resistor', params: { ohms: esr }, terminals: ['a', 'b'] });
      } else {
        a.terminals.push({ part: cId, terminal: 'a' });
      }
      b.terminals.push({ part: cId, terminal: 'b' });
      outParts.push({ id: cId, kind: 'capacitor', params: { farads }, terminals: ['a', 'b'] });
    }
    return { parts: outParts, nets: outNets };
  }

  static _expandMotorWindings(parts, nets) {
    const outParts = [...parts];
    const outNets = nets.map((n) => ({ ...n, terminals: [...n.terminals] }));
    for (const p of parts) {
      if (p.kind !== 'dc_motor') continue;
      const L = p.params?.windingH ?? 0.005;
      if (!(L > 0)) continue;
      const net = outNets.find((n) =>
        n.terminals.some((t) => t.part === p.id && t.terminal === 'a'));
      if (!net) continue;
      const hidId = `${p.id}_winding`;
      const hidNetId = `n_${p.id}_winding`;
      net.terminals = net.terminals.filter(
        (t) => !(t.part === p.id && t.terminal === 'a'));
      net.terminals.push({ part: hidId, terminal: 'a' });
      outNets.push({
        id: hidNetId,
        terminals: [{ part: hidId, terminal: 'b' }, { part: p.id, terminal: 'a' }],
      });
      outParts.push({
        id: hidId, kind: 'inductor', params: { henrys: L }, terminals: ['a', 'b'],
      });
    }
    return { parts: outParts, nets: outNets };
  }

  /**
   * Give each polarized_cap (electrolytic) to the SOLVER as a real capacitor:
   * a hidden `<id>_cap` capacitor part on the nets its pos/neg terminals sit
   * on (a = pos, b = neg). Like the motor windings above it lives only in the
   * solver view, so DRC, exporters and the drawn netlist keep seeing one
   * electrolytic; the registered polarized_cap device keeps only the polarity
   * check. getCapVoltage / branchCurrent / the render state answer for the
   * drawn id (see _polarizedCapId).
   */
  static _expandPolarizedCaps(parts, nets) {
    const caps = parts.filter((p) => p.kind === 'polarized_cap');
    if (!caps.length) return { parts, nets };
    const outParts = [...parts];
    const outNets = nets.map((n) => ({ ...n, terminals: [...n.terminals] }));
    for (const p of caps) {
      const pos = outNets.find((n) => n.terminals.some((t) => t.part === p.id && t.terminal === 'pos'));
      const neg = outNets.find((n) => n.terminals.some((t) => t.part === p.id && t.terminal === 'neg'));
      if (!pos || !neg || pos === neg) continue;
      const hidId = `${p.id}_cap`;
      const params = { farads: p.params?.farads ?? 0.0001 };
      for (const k of ['ic', 'initial', 'initialVoltage']) {
        if (p.params && Object.prototype.hasOwnProperty.call(p.params, k)) params[k] = p.params[k];
      }
      outParts.push({ id: hidId, kind: 'capacitor', params, terminals: ['a', 'b'] });
      pos.terminals.push({ part: hidId, terminal: 'a' });
      neg.terminals.push({ part: hidId, terminal: 'b' });
    }
    return { parts: outParts, nets: outNets };
  }

  /** The solver capacitor standing for a drawn polarized_cap (or the id itself). */
  _polarizedCapId(partId) {
    return this.partMap?.get(partId)?.kind === 'polarized_cap' ? `${partId}_cap` : partId;
  }

  /**
   * Give each h_bridge (L293D) its output clamp diodes as real SOLVER diodes:
   * per connected output, one from the output up to the bridge's VCC net and
   * one from its GND net up to the output. No new nets — the diodes sit on
   * the nets the bridge's own terminals are on — and, like the motor
   * windings above, they live only in the solver view, so DRC, exporters and
   * the drawn netlist keep seeing one L293D.
   *
   * Why: a disabled output is an open circuit, and a motor's winding current
   * cannot stop. With nowhere to go but GMIN it made the transient grind —
   * one EN-low on a spinning motor took 347 s of wall time to advance 100 ms,
   * a 500 Hz PWM on EN 66 s per 40 ms (test/h-bridge-direction.test.mjs) —
   * while the L293D the part depicts carries exactly these diodes (the CUI's
   * DRC exempts it from the flyback check for that reason). A switched
   * clamp inside the device model was tried first and rejected: it cannot
   * turn off smoothly at zero current, so the step controller reported
   * 'minimum-step-accuracy-unmet' at every release. `params.clampDiodes:
   * false` leaves a bare L298-style bridge, which needs external diodes.
   */
  static _expandBridgeClampDiodes(parts, nets) {
    const bridges = parts.filter((p) => p.kind === 'h_bridge' && p.params?.clampDiodes !== false);
    if (!bridges.length) return { parts, nets };
    const netOf = new Map();
    for (const n of nets) for (const t of n.terminals) netOf.set(`${t.part}\0${t.terminal}`, n);
    const outParts = [...parts];
    const outNets = nets.map((n) => ({ ...n, terminals: [...n.terminals] }));
    const byId = new Map(outNets.map((n) => [n.id, n]));
    for (const br of bridges) {
      const vccNet = netOf.get(`${br.id}\0vcc`);
      const gndNet = netOf.get(`${br.id}\0gnd`);
      for (const out of ['out1', 'out2', 'out3', 'out4']) {
        const outNet = netOf.get(`${br.id}\0${out}`);
        if (!outNet) continue;
        const add = (suffix, anodeNet, cathodeNet) => {
          if (!anodeNet || !cathodeNet || anodeNet === cathodeNet) return;
          const id = `${br.id}_clamp_${out}_${suffix}`;
          outParts.push({ id, kind: 'diode', params: { vf: 0.7 }, terminals: ['anode', 'cathode'] });
          byId.get(anodeNet.id).terminals.push({ part: id, terminal: 'anode' });
          byId.get(cathodeNet.id).terminals.push({ part: id, terminal: 'cathode' });
        };
        add('hi', outNet, vccNet);
        add('lo', gndNet, outNet);
      }
    }
    return { parts: outParts, nets: outNets };
  }

  /**
   * A 555's comparator and reset inputs are CLAMPED TO ITS RAILS, as on the
   * die: in the bipolar NE555 the input transistors' junctions and the
   * substrate junction conduct as soon as a pin is driven a diode drop below
   * GND or above VCC, and a CMOS 555 has ESD diodes to both rails. Per wired
   * input (trigger, threshold, reset; the control pin has its divider), one
   * solver diode from the input up to the VCC net and one from the GND net up
   * to the input -- the L293D clamp pattern above: no new nets, solver view
   * only, so DRC and the drawn netlist keep seeing one 555.
   *
   * The card is a small junction (Is 10 fA, 50 Ohm bulk): about 0.4 V at a
   * microamp and 0.65 V at half a milliamp, nothing at all inside the rails.
   * Why: the inputs drew nothing at any voltage, so an unguarded trigger lead
   * on 22 MOhm beside a mains cable swung from -8 V to +26 V on a 9 V supply
   * (r12, 2026-11-25). An input whose net holds nothing but this timer's own
   * pins gets no clamps: there is nothing to clamp, and the free-running
   * fallback reads such a pin as an island. `params.inputClamps: false`
   * leaves the bare inputs.
   */
  static _expandTimerInputClamps(parts, nets) {
    const PINS = {
      '555': [['vcc', 'gnd', ['trigger', 'threshold', 'reset']]],
      timer_555: [['vcc', 'gnd', ['trigger', 'threshold', 'reset']]],
      '556': [['vcc', 'gnd', ['1trg', '1thr', '1rst', '2trg', '2thr', '2rst']]],
      timer_556: [['vcc', 'gnd', ['1_trigger', '1_threshold', '1_reset', '2_trigger', '2_threshold', '2_reset']]],
    };
    const timers = parts.filter((p) => PINS[p.kind] && p.params?.inputClamps !== false);
    if (!timers.length) return { parts, nets };
    const netOf = new Map();
    for (const n of nets) for (const t of n.terminals) netOf.set(`${t.part}\0${t.terminal}`, n);
    const outParts = [...parts];
    const outNets = nets.map((n) => ({ ...n, terminals: [...n.terminals] }));
    const byId = new Map(outNets.map((n) => [n.id, n]));
    const card = { is: 1e-14, n: 1, rs: 50 };
    for (const u of timers) {
      for (const [vccPin, gndPin, inputs] of PINS[u.kind]) {
        const vccNet = netOf.get(`${u.id}\0${vccPin}`);
        const gndNet = netOf.get(`${u.id}\0${gndPin}`);
        if (!vccNet || !gndNet || vccNet === gndNet) continue;
        for (const pin of inputs) {
          const inNet = netOf.get(`${u.id}\0${pin}`);
          if (!inNet || inNet.terminals.every((t) => t.part === u.id)) continue;
          const add = (suffix, anodeNet, cathodeNet) => {
            if (anodeNet === cathodeNet) return;
            const id = `${u.id}_clamp_${pin}_${suffix}`;
            outParts.push({ id, kind: 'diode', params: { ...card }, terminals: ['anode', 'cathode'] });
            byId.get(anodeNet.id).terminals.push({ part: id, terminal: 'anode' });
            byId.get(cathodeNet.id).terminals.push({ part: id, terminal: 'cathode' });
          };
          add('hi', inNet, vccNet);
          add('lo', gndNet, inNet);
        }
      }
    }
    return { parts: outParts, nets: outNets };
  }

  /**
   * A TRANSISTOR LEAD THAT LEADS NOWHERE IS AN OPEN LEAD. A net whose only
   * member able to carry current is one BJT terminal carries no current
   * (Kirchhoff: there is nowhere for it to flow), so the solver sees that
   * terminal as unconnected -- exactly the open lead the stamps already
   * handle when a terminal is on no net at all. "Able to carry current"
   * excludes a two-terminal passive (resistor, capacitor, diode, LED, zener,
   * inductor) whose other lead is itself on no net or on such a dead net:
   * a collector wired to an empty breadboard strip, or to a resistor or LED
   * whose far end hangs in the air, is still an open collector.
   *
   * Why: kept as a node, such a lead is a row held by nothing but the
   * collector-base junction. The default BJT carries no base-collector
   * charge, so at a base edge that node must jump by volts within one time
   * point, further than Newton's per-iteration junction limit takes it, and
   * no smaller step helps: a 555 astable driving a transistor whose collector
   * connects to nothing failed `transient-solve-not-converged` within
   * milliseconds (r12, 2026-11-25), while the same transistor with its lead
   * on no net at all solved. The drawn net keeps its id; only the solver
   * view drops it, so the node reads 0 V like any other unconnected terminal.
   */
  static _openLoneTransistorLeads(nets, parts) {
    const byId = new Map(parts.map((p) => [p.id, p]));
    if (!parts.some((p) => p.kind === 'npn' || p.kind === 'pnp')) return nets;
    const PASSIVE = new Set(['resistor', 'capacitor', 'diode', 'led', 'zener', 'inductor']);
    const netOf = new Map();
    for (const n of nets) for (const t of n.terminals) netOf.set(`${t.part}\0${t.terminal}`, n);
    const dead = new Set();
    const live = (t) => {
      const p = byId.get(t.part);
      if (!p || !PASSIVE.has(p.kind) || (p.terminals?.length ?? 0) !== 2) return true;
      const other = p.terminals.find((x) => x !== t.terminal);
      const on = netOf.get(`${t.part}\0${other}`);
      return Boolean(on) && !dead.has(on);
    };
    const isBjt = (t) => ['npn', 'pnp'].includes(byId.get(t.part)?.kind);
    for (let changed = true; changed;) {
      changed = false;
      for (const n of nets) {
        if (dead.has(n) || !n.terminals.some(isBjt)) continue;
        const carriers = n.terminals.filter(live);
        if (carriers.length <= 1 && carriers.every(isBjt)) { dead.add(n); changed = true; }
      }
    }
    return dead.size ? nets.filter((n) => !dead.has(n)) : nets;
  }

  /**
   * Merge nets that share any (part, terminal) — electrically they are
   * one node, whatever the wire-derivation upstream produced. Union-find
   * keyed on terminal membership; the surviving net keeps the FIRST
   * net's id in input order (deterministic), and every merge is reported
   * so the drawing tooling can flag the duplication at its source.
   * @param {import('./types.js').Net[]} nets
   * @returns {{nets: import('./types.js').Net[], merges: Array<{terminal: string, into: string, from: string}>}}
   */
  static _coalesceSharedTerminals(nets) {
    const owner = new Map(); // "part\0terminal" → index of first net seen
    const parent = nets.map((_, i) => i);
    const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const merges = [];
    nets.forEach((net, i) => {
      for (const t of net.terminals) {
        const key = `${t.part}\0${t.terminal}`;
        const first = owner.get(key);
        if (first === undefined) { owner.set(key, i); continue; }
        const a = find(first);
        const b = find(i);
        if (a !== b) {
          const into = Math.min(a, b);
          const from = Math.max(a, b);
          parent[from] = into;
          merges.push({
            terminal: `${t.part}.${t.terminal}`,
            into: nets[into].id,
            from: nets[from].id,
          });
        }
      }
    });
    if (merges.length === 0) return { nets, merges };
    const grouped = new Map();
    nets.forEach((net, i) => {
      const root = find(i);
      if (!grouped.has(root)) grouped.set(root, { id: nets[root].id, terminals: [] });
      grouped.get(root).terminals.push(...net.terminals);
    });
    // Dedupe terminals inside each merged net.
    const out = [...grouped.values()].map(n => {
      const seen = new Set();
      return {
        ...n,
        terminals: n.terminals.filter(t => {
          const k = `${t.part}\0${t.terminal}`;
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        }),
      };
    });
    return { nets: out, merges };
  }

  /**
   * Expand each opt-in macromodel op-amp (`params.model: 'macro'`) into
   * the standard single-pole macromodel on hidden nets — SOLVER VIEW
   * only, like the motor windings (spec-updates/opamp-macromodel.md):
   *
   *   G1 (vccs, gm = 2π·GBW·Cint, iMax = SR·Cint) : (inp,inn) → X
   *   C1 (capacitor, Cint) and Rp (A0/gm)         : X → gnd
   *   E1 (vcvs ×1, rails)                          : X → OUTI
   *   Rout                                         : OUTI → out
   *
   * The pole (GBW/A0), the slew (iMax/Cint = SR exactly), and the rails
   * all come from first-class solver parts — C1 gets adaptive-transient
   * and AC treatment for free, with no device-cadence companion anywhere
   * (the motor-winding lesson). Ground-referenced like every textbook
   * macromodel; a bench with no gnd part keeps the ideal row and says so
   * via getWarnings.
   */
  static _expandOpampMacros(parts, nets, vcc) {
    const notes = [];
    if (!parts.some(p => p.kind === 'opamp' && p.params?.model === 'macro')) {
      return { parts, nets, notes };
    }
    const gndNetId = nets.find(n => n.terminals.some(t => {
      const p = parts.find(pp => pp.id === t.part);
      return p && p.kind === 'gnd';
    }))?.id;
    const outNets = nets.map(n => ({ ...n, terminals: [...n.terminals] }));
    const netHolding = (partId, terminal) => outNets.find(n =>
      n.terminals.some(t => t.part === partId && t.terminal === terminal));
    const outParts = [];
    for (const p of parts) {
      if (!(p.kind === 'opamp' && p.params?.model === 'macro')) {
        outParts.push(p);
        continue;
      }
      if (gndNetId === undefined) {
        notes.push(p.id);
        outParts.push(p); // ideal row stays; the warning says why
        continue;
      }
      const P = p.params ?? {};
      const a0 = P.a0 ?? 1e5;
      const gbw = P.gbw ?? 1e6;
      const slew = P.slew ?? 0.5e6; // V/s
      const cint = P.cint ?? 30e-12;
      const rout = P.rout ?? 100;
      const gm = 2 * Math.PI * gbw * cint;
      const ids = {
        g1: `${p.id}_g1`, c1: `${p.id}_c1`, rp: `${p.id}_rp`,
        e1: `${p.id}_e1`, ro: `${p.id}_ro`,
      };
      outParts.push(
        { id: ids.g1, kind: 'vccs', params: { gm, iMax: slew * cint },
          terminals: ['outp', 'outn', 'inp', 'inn'] },
        { id: ids.c1, kind: 'capacitor', params: { farads: cint }, terminals: ['a', 'b'] },
        { id: ids.rp, kind: 'resistor', params: { ohms: a0 / gm }, terminals: ['a', 'b'] },
        { id: ids.e1, kind: 'vcvs',
          // The buffer carries the macro op-amp's rails AND its output
          // current limit, so `model: 'macro'` and the ideal row answer the
          // same question the same way (spec-updates/opamp-output-limit.md).
          params: { gain: 1, railLow: P.railLow ?? 0, railHigh: P.railHigh ?? vcc,
            iShort: P.iShort ?? OPAMP_ISHORT_DEFAULT },
          terminals: ['outp', 'outn', 'inp', 'inn'] },
        { id: ids.ro, kind: 'resistor', params: { ohms: rout }, terminals: ['a', 'b'] },
      );
      const X = `n_${p.id}_x`;
      const OUTI = `n_${p.id}_outi`;
      netHolding(p.id, 'inp')?.terminals.push({ part: ids.g1, terminal: 'inp' });
      netHolding(p.id, 'inn')?.terminals.push({ part: ids.g1, terminal: 'inn' });
      netHolding(p.id, 'out')?.terminals.push({ part: ids.ro, terminal: 'b' });
      const gndView = outNets.find(n => n.id === gndNetId);
      gndView.terminals.push(
        { part: ids.g1, terminal: 'outn' },
        { part: ids.c1, terminal: 'b' },
        { part: ids.rp, terminal: 'b' },
        { part: ids.e1, terminal: 'inn' },
        { part: ids.e1, terminal: 'outn' },
      );
      outNets.push({
        id: X,
        terminals: [
          { part: ids.g1, terminal: 'outp' },
          { part: ids.c1, terminal: 'a' },
          { part: ids.rp, terminal: 'a' },
          { part: ids.e1, terminal: 'inp' },
        ],
      });
      outNets.push({
        id: OUTI,
        terminals: [{ part: ids.e1, terminal: 'outp' }, { part: ids.ro, terminal: 'a' }],
      });
      // The op-amp itself leaves the solver view: no ideal row, no
      // phantom pins (its terminal entries go too).
      for (const n of outNets) {
        n.terminals = n.terminals.filter(t => t.part !== p.id);
      }
    }
    return { parts: outParts, nets: outNets, notes };
  }

  static _expandComposites(parts, nets) {
    // IDEMPOTENT, BECAUSE THE OUTPUT OF THIS FUNCTION IS A LEGAL INPUT TO IT.
    //
    // A caller that round-trips the board's own list --
    // `setNetlist(board.parts, board.nets)`, which is the obvious way to
    // re-stamp after changing a param -- used to get the composites synthesized
    // a SECOND time, under the same ids, and the duplicates are real loads.
    // Measured on a Pico blink bench:
    //
    //   call 1   7 parts   I(gp25) 2.833 mA   V 3.229173
    //   call 2   9 parts   I(gp25) 4.152 mA   V 3.196200     <- +46.6 %
    //   call 3  11 parts
    //
    // Two onboard LEDs on one pin, and nothing said so: the ids collide, the
    // answer moves, and the summary reads clean. Skipping a composite whose
    // expansion is already present makes the function safe to re-run, which is
    // what any caller reasonably assumes of a pure-looking static.
    const present = new Set(parts.map((p) => p.id));
    const extraParts = [];
    const netCopies = nets.map((n) => ({ ...n, terminals: [...n.terminals] }));
    const netsOf = (partId, terminal) => netCopies.filter(
      (n) => n.terminals.some((t) => t.part === partId && t.terminal === terminal));
    const addLed = (id, anodeNets, cathodeNets, params = {}) => {
      if (present.has(id)) return;   // already expanded — see the note above
      extraParts.push({ id, kind: 'led', params, terminals: ['anode', 'cathode'] });
      for (const n of anodeNets) n.terminals.push({ part: id, terminal: 'anode' });
      for (const n of cathodeNets) n.terminals.push({ part: id, terminal: 'cathode' });
    };
    for (const p of parts) {
      if (p.kind === 'rgb_led') {
        const cath = netsOf(p.id, 'cathode');
        // Each die keeps its own colour, so its forward voltage follows it
        // (led-color.js: red 1.9 V, green and blue InGaN ~3.1 V in an RGB
        // package — the green die of an RGB LED is InGaN, not GaP).
        addLed(`${p.id}_r`, netsOf(p.id, 'r_anode'), cath, { color: 'red' });
        addLed(`${p.id}_g`, netsOf(p.id, 'g_anode'), cath, { color: 'true-green' });
        addLed(`${p.id}_b`, netsOf(p.id, 'b_anode'), cath, { color: 'blue' });
      } else if (p.kind === 'seven_segment') {
        const common = netsOf(p.id, 'common');
        for (const seg of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp']) {
          const segment = netsOf(p.id, seg);
          const anode = p.params?.common === 'anode';
          addLed(`${p.id}_${seg}`, anode ? common : segment, anode ? segment : common);
        }
      } else if (p.kind === 'seven_seg_3' || p.kind === 'seven_seg_4') {
        // Multiplexed displays (3-digit 056SMG-3; 4-digit as on the Prechin
        // A2's tubes): eight shared segment lines, one common per digit.
        // Each digit is eight LEDs from the shared segment net to that
        // digit's common. The multiplex physics falls out for free: a
        // segment lights only while ITS digit's common is selected (high
        // for params.common='anode', low for the default cathode), and
        // the brightness filter integrates the scan duty exactly as it
        // does for the matrices.
        const nDigits = p.kind === 'seven_seg_4' ? 4 : 3;
        for (let digit = 0; digit < nDigits; digit++) {
          const common = netsOf(p.id, `com${digit}`);
          for (const seg of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp']) {
            const segment = netsOf(p.id, seg);
            const anode = p.params?.common === 'anode';
            addLed(`${p.id}_d${digit}_${seg}`, anode ? common : segment, anode ? segment : common);
          }
        }
      } else if (p.kind === 'pi_pico') {
        if (present.has(`${p.id}_onboard`)) continue;   // already expanded
        // Onboard LED: GP25 → 1 kΩ resistor → LED → GND (hardwired on PCB).
        // Expand to synthetic resistor + LED so ledBrightness('<id>_onboard')
        // reports the onboard LED state — same pattern as seven_segment.
        let gp25Nets = netsOf(p.id, 'gp25');
        const gndNets = netsOf(p.id, 'gnd_1');
        if (gp25Nets.length === 0) {
          // GP25 unwired is the NORMAL case — the LED is on the PCB, no
          // jumper ever touches it. Synthesize the internal anode net so
          // the onboard LED exists on every seated Pico, wires or not
          // (gating on an external gp25 net left ledBrightness dark on
          // exactly the benches the feature was built for).
          const internalAnode = {
            id: `${p.id}__onboard_anode`, terminals: [{ part: p.id, terminal: 'gp25' }],
          };
          netCopies.push(internalAnode);
          gp25Nets = [internalAnode];
        }
        {
          // If gnd_1 has no net yet, look for any gnd terminal that does
          let cathNets = gndNets;
          if (cathNets.length === 0) {
            for (const gn of ['gnd_2','gnd_3','gnd_4','gnd_5','gnd_6','gnd_7','agnd','swd_gnd']) {
              cathNets = netsOf(p.id, gn);
              if (cathNets.length > 0) break;
            }
          }
          if (cathNets.length === 0) {
            // No ground net connected — create an internal ground net
            // tied to the pi_pico's gnd_1 terminal for the onboard LED
            const internalGnd = {
              id: `${p.id}__onboard_gnd`, terminals: [{ part: p.id, terminal: 'gnd_1' }],
            };
            netCopies.push(internalGnd);
            cathNets = [internalGnd];
          }
          // Internal net between resistor and LED anode
          const midNet = {
            id: `${p.id}__onboard_mid`, terminals: [],
          };
          netCopies.push(midNet);
          // Synthetic 1 kΩ resistor: gp25 → a, b → midNet
          const rId = `${p.id}_onboard_r`;
          extraParts.push({ id: rId, kind: 'resistor', params: { resistance: 1000 }, terminals: ['a', 'b'] });
          for (const n of gp25Nets) n.terminals.push({ part: rId, terminal: 'a' });
          midNet.terminals.push({ part: rId, terminal: 'b' });
          // Synthetic LED: anode → midNet, cathode → gnd
          const ledId = `${p.id}_onboard`;
          extraParts.push({ id: ledId, kind: 'led', params: {}, terminals: ['anode', 'cathode'] });
          midNet.terminals.push({ part: ledId, terminal: 'anode' });
          for (const n of cathNets) n.terminals.push({ part: ledId, terminal: 'cathode' });
        }
      }
    }
    return extraParts.length
      ? { parts: [...parts, ...extraParts], nets: netCopies }
      : { parts, nets };
  }

  setNetlist(parts, nets) {
    this._autoTmaxCache = null;
    this._bounces = null;
    this._newtonSeed = null; // junction/region state belongs to the old netlist
    this._capVoltagesPrev = new Map();
    this._inductorCurrentsPrev = new Map();
    this._gearPrevDtSec = null;
    this._rescueState = { last: null, counts: {}, events: [], succeeded: null };
    this._nonConvergedAtNs = null; // a failure on the old netlist says nothing about this one
    this._ledFanout = undefined; // netlist changed: recompute the fan-out memo
    this._wiperLoaded = undefined; // ditto for the loaded-wiper routing memo
    this._wiperMcuPins = undefined; // and the MCU pins sitting on a wiper net
    this._qualCache = new Map(); // qualified-pin resolutions are per-netlist
    this._pinNetCache = new Map(); // pin -> net id (per-netlist, see _pinVoltage)
    this._mcuSurface = undefined;
    this._hasQualifiedPin = false;
    // Validate the netlist and reject malformed input. Without this,
    // a wrong terminal name (e.g. {a,b} instead of {anode,cathode} for
    // an LED) silently produces brightness 0 — a plausible wrong answer.
    const errors = validateNetlist(parts, nets);
    ({ parts, nets } = BoardImpl._expandComposites(parts, nets));
    // ONE TERMINAL IS ONE NODE. Input netlists exist in the wild where a
    // terminal appears in two nets (five shipped circuits: a gnd pin
    // reached by two independently-derived wire groups). The old solver
    // MUTATED the caller's nets during its gnd-island merge, which
    // accidentally repaired those inputs; the non-mutation fix preserved
    // the drawn input — duplication included — and every getNets()
    // consumer then saw a terminal on two nets, resolver-order deciding
    // which one answered (found by the schematic completeness gate,
    // adjudicated 2026-08-23). Coalesce deterministically HERE, and say
    // so via getWarnings rather than repairing in silence.
    const coalesced = BoardImpl._coalesceSharedTerminals(nets);
    nets = coalesced.nets;
    this._netMergeNotes = coalesced.merges;
    const fatal = errors.filter(e => e.severity === 'error');
    if (fatal.length > 0) {
      throw new Error(
        'Invalid netlist:\n' + fatal.map(e => `  - ${e.message}`).join('\n')
      );
    }

    this.parts = parts;
    bindPartsToHost(parts, this);
    this.nets = nets;
    this.partMap = new Map(parts.map(p => [p.id, p]));
    this.netMap = new Map(nets.map(n => [n.id, n]));
    this._capacitorTopology = null;
    // SOLVER-INTERNAL view: motor winding inductances become first-class
    // solver inductors on hidden series nets (_expandMotorWindings — the
    // why lives there). The PUBLIC parts/nets above stay exactly what the
    // user drew: topology consumers (DRC, corpus invariants, exporters)
    // must keep seeing the diode on the net the motor pin is wired to,
    // not one hop into the motor's insides.
    // Loudspeakers/earphones are voice coils, the radio front end a set of
    // passives plus RF detectors (src/transducers.js, src/radio.js). A
    // circuit with none of these parts passes through untouched.
    const tdView = expandTransducers(parts, nets);
    // Thermocouple, hand-wound coil, electrolysis cell (src/sensing-transducers.js).
    // `_stimuli`: sound and falling magnets that move with time on their own.
    const coilView = expandSensingTransducers(tdView.parts, tdView.nets);
    this._stimuli = [tdView.acoustics, coilView.stimulus].filter(Boolean);
    // Dual-gate MOSFETs are two solver `nmos` in series on a hidden middle
    // node (src/dual-gate-mosfet.js), the mixer IC a Gilbert-cell core with
    // hidden biases and an oscillator transistor (src/mixer-ic.js): both
    // BEFORE the radio expansion, so the RF bands see their transistors; the
    // FM IF IC's input termination likewise (src/fm-if-ic.js).
    // A circuit without either passes through.
    const tetrodeView = expandDualGateMosfets(coilView.parts, coilView.nets);
    const mixerView0 = expandMixerIcs(tetrodeView.parts, tetrodeView.nets);
    const mixerView = expandFmIfIcs(mixerView0.parts, mixerView0.nets);
    const radioView = expandRadio(mixerView.parts, mixerView.nets, { controls: () => this.controls });
    this._radio = radioView.radio;
    // Parts the radio front end replaces in the solve (a coil by its windings'
    // copper or inductance, a junction's rectified current in its rf_detect
    // companion): where their terminal currents are (branchCurrent).
    this._currentAliases = new Map();
    for (const [id, term, src, srcTerm] of radioView.aliases ?? []) {
      if (!this._currentAliases.has(id)) this._currentAliases.set(id, []);
      this._currentAliases.get(id).push([term, src, srcTerm]);
    }
    if (this._radio && this._broadcast) this._radio.setStations(this._broadcast);
    // Field probes and junctions in reverse breakdown (src/fields.js): the
    // room's mains wiring, a charged object, the learner's finger; avalanche
    // noise. A circuit with neither passes through untouched.
    const fieldView = expandFields(radioView.parts, radioView.nets,
      { controls: () => this.controls, voltages: () => this.nodeVoltages });
    this._fields = fieldView.fields;
    const genView = BoardImpl._expandFunctionGenerators(fieldView.parts, fieldView.nets);
    const photoView = BoardImpl._expandLedPhotocurrents(genView.parts, genView.nets);
    // Optical links (src/optics.js): a receiver a light_path points at gets a
    // hidden photocurrent fed by its emitter's solved current.
    const opticView = expandOptics(photoView.parts, photoView.nets, { controls: () => this.controls,
      // A chopper on a motor's shaft (optics.js chopperTransmission) reads
      // the motor's own mechanical state.
      shaftAngle: (id, tSec, output) => motorShaftAngle(this._deviceStates.get(id), tSec,
        this.parts.find(p => p.id === id), output),
      shaftSpeed: (id, output) => {
        const part = this.parts.find(p => p.id === id);
        const w = Math.abs(this._deviceStates.get(id)?.velocity ?? this._deviceStates.get(id)?.omega ?? 0);
        return output && part?.kind === 'gearmotor' ? w / (Number(part.params?.gearRatio ?? 48) || 1) : w;
      } });
    this._optics = opticView.optics;
    const piezoView = BoardImpl._expandPiezoCapacitance(opticView.parts, opticView.nets);
    const windingView = BoardImpl._expandMotorWindings(piezoView.parts, piezoView.nets);
    const capView = BoardImpl._expandPolarizedCaps(windingView.parts, windingView.nets);
    const parView = expandPassiveParasitics(capView.parts, capView.nets);
    const bridgeView = BoardImpl._expandBridgeClampDiodes(parView.parts, parView.nets);
    const solveView = BoardImpl._expandTimerInputClamps(bridgeView.parts, bridgeView.nets);
    const lm741View = expandLm741LinearPoles(solveView.parts, solveView.nets);
    // LM358/LM324 macromodel (src/ground-sensing-opamp.js); only when its
    // solver stage is registered, i.e. registerAnalogAmps() has run.
    const gsView = getDevice(GROUND_SENSING_STAGE)
      ? expandGroundSensingOpAmps(lm741View.parts, lm741View.nets) : lm741View;
    // LM386 audio power amp macromodel (src/lm386.js), same pattern.
    const linearView = getDevice(LM386_STAGE_KIND) ? expandLm386(gsView.parts, gsView.nets) : gsView;
    const macroView = BoardImpl._expandOpampMacros(linearView.parts, linearView.nets, this.vcc);
    // An IR transmitter IS an IR LED electrically. The solver sees it as an
    // `led` of the same id (so its branch current and the LED junction model,
    // knee and limiting are the LED's) with the IR forward voltage unless the
    // part declares its own vf. The public part stays an `ir_transmitter`:
    // it is not a visible LED, and its device model still reports emission.
    // A laser diode likewise: an LED (red junction, 2.2 V) whose LIGHT is a
    // threshold law (src/optics.js); `opticalKind` keeps the drawn kind.
    this._solveParts = macroView.parts.map(p => p.kind === 'ir_transmitter'
      ? { ...p, kind: 'led', params: { color: 'ir', ...p.params } }
      : p.kind === 'laser_diode'
        ? Object.defineProperty({ ...p, kind: 'led', params: { color: 'red', vf: 2.2, ...p.params } },
          'opticalKind', { value: 'laser_diode', enumerable: false })
        : p);
    this._solveNets = BoardImpl._openLoneTransistorLeads(macroView.nets, this._solveParts);
    this._macroFallbacks = macroView.notes;

    // RESOLVE EACH JUNCTION'S MODEL ONCE, HERE, FOR THE WHOLE SOLVE.
    //
    // `junctionCurrent` in mna.js carries the comment "must match what was
    // stamped" — the model used to READ a solved voltage has to be the one used
    // to STAMP the matrix. Deciding per call site would let those two disagree
    // whenever the inputs differed, and the disagreement would be silent: a
    // current read off a matrix built for the other model.
    //
    // So it is decided in one place, on the solve-local parts (derived data,
    // rebuilt with every netlist — never the caller's objects), and every site
    // downstream reads that answer rather than recomputing it.
    // PART CARDS RESOLVE HERE, before anything reads a parameter. A part
    // naming `params.part: '2N2222'` gets the card's numbers merged in, with
    // anything set explicitly winning -- a card is a DEFAULT with provenance,
    // not an override. Resolving once, into the private copy, keeps the rule
    // that every downstream site reads an answer rather than recomputing it;
    // it is also why a card cannot disagree with the solver by construction.
    for (const p of this._solveParts) {
      if (p.params && p.params.part) p.params = resolveParams(p.params);
    }
    {
      for (const p of this._solveParts) {
        if (p.kind === 'led' || p.kind === 'diode') {
          p._junctionModel = junctionModelOf(p, this._junctionHeadroomFor(p));
        }
      }
    }
    // THE OPT-IN THERMAL MODEL (src/thermal.js): parts with rth / heatedBy
    // get a temperature; every other circuit builds nothing here.
    {
      const entries = buildThermalEntries(this._solveParts);
      this._thermal = entries ? { entries, temps: new Map() } : null;
      this._resetThermal();
    }
    // A new netlist is a new bench: every reactive part starts at rest.
    // The clear has to come BEFORE the seeding below, not after it — it
    // used to run after, which silently undid the whole seeding pass and
    // left every HIDDEN reactive part (motor windings, macromodel poles)
    // absent from capVoltages, because the public-parts loop further down
    // re-seeded only what the user drew.
    this.capVoltages.clear();
    this._deviceSupplies?.clear();
    for (const p of this._solveParts) {
      if (p.kind === 'inductor' && !this.inductorCurrents.has(p.id)) {
        this.inductorCurrents.set(p.id, 0);
      }
      // Hidden reactive parts (motor windings, macromodel poles) need
      // their history seeded like any drawn part — an unseeded macro cap
      // let the DC solve teleport the output past the slew limit.
      if (p.kind === 'capacitor' && !this.capVoltages.has(p.id)) {
        this.capVoltages.set(p.id, 0);
      }
    }
    this.ledHistory.clear();
    this._ledWindowFloor = null;
    this._meterWatches.clear();
    this.buzzerEdges.clear();
    this.drivenTones.clear();
    this.nodeVoltages.clear();
    this.ledCurrents.clear();

    for (const p of parts) {
      if (p.kind === 'led') {
        this.ledHistory.set(p.id, []);
      }
      if (p.kind === 'buzzer') {
        this.buzzerEdges.set(p.id, []);
      }
      if (p.kind === 'capacitor') {
        if (!this.capVoltages.has(p.id)) {
          this.capVoltages.set(p.id, 0); // start uncharged
        }
      }
      if (p.kind === 'shift_register') {
        this._shiftRegisters.set(p.id, {
          shiftReg: 0,    // 8-bit shift register
          latchReg: 0,    // 8-bit output latch
          // lastClock / lastLatch start unknown: primed (devices/edge-detect.js)
        });
      }
      if (p.kind === 'led_cube') {
        // Default: 8 scan lines × 8 data bits.
        // The STC12 cube scans 8 lines (4 layers × 2 colour groups)
        // with P0 as 8-bit data. A voxel lit on exactly one scan line
        // has 12.5% duty (1/8), not 25%.
        const layers = /** @type {number} */ (p.params.layers ?? 8);
        const cols = /** @type {number} */ (p.params.cols ?? 8);
        const polarity = /** @type {string} */ (p.params.polarity ?? 'active-high');
        const voxels = layers * cols;
        // History: array of {tNs, litMask} where litMask is a BigInt bitmask
        this._cubes.set(p.id, {
          layers, cols, polarity,
          history: [{ tNs: 0n, litMask: 0n }],
        });
      }
    }

    // Topology caches die with the topology (the qualification and
    // MCU-surface caches were built against the OLD nets).
    this._fastNetCache = new Map();
    this._fastNets = new Map();
    this._digitalOverlay = new Map();
    this._solveDirty = false;
    this._mcuSurface = null;
    this._qualCache = null;
    // Dual-function package pins (one pin, two datasheet names) resolved
    // once per netlist — see pin-aliases.js for the measurement and the
    // unique-match rule. null on every bench that has none, which is
    // almost all of them, so _pinSources() pays nothing for this.
    this._pinAliases = buildPinAliasTable(parts);

    this._seedInitialControls();
    this._deviceStates = new Map();
    this._eventProbeRefused = null; // per-netlist: ids are reused across netlists
    this._eventProbeCandidates = null;
    // Displays a controller MODULE carries on itself (setPartMatrix), for parts
    // with no registered device model — a micro:bit is an `mcu` part here.
    this._partOverlays = null;
    for (const p of parts) {
      const st = initDeviceState(p);
      if (st) {
        // Remember which drives the model itself owns (power rails) —
        // the GPIO pre-pass below must never overwrite those.
        st._staticDrives = new Set(Object.keys(st.drives ?? {}));
        this._deviceStates.set(p.id, st);
      }
    }
    this._deviceDriveParts = [];
    for (const part of parts) {
      const state = this._deviceStates.get(part.id);
      if (state) this._deviceDriveParts.push({ part, state, terminals: null });
    }

    // Keep the fully expanded and parameter-resolved circuit as the immutable
    // base for opt-in instrument loads. A scope channel may be attached and
    // removed repeatedly; rebuilding from this base makes that operation
    // idempotent and keeps virtual probes out of the public topology.
    this._scopeBaseParts = this._solveParts;
    this._scopeBaseNets = this._solveNets;
    this._rebuildScopeLoadView();

    this._transientBlanketShunt = false;
    this._seedOpampPoles();
    this._solvePowerOn();
    this._recordLedSamples();
    this._notifyChange('netlist');
  }

  // ─── Boundary A: McuToBoard ──────────────────────────────────────────────

  /**
   * @param {PinId} pin
   * @param {PinMode} mode
   * @param {boolean} driveHigh
   */
  setPin(pin, mode, driveHigh) {
    // Canonical key, original spelling kept for the read surface — the
    // solver joins case-blind, the UI shows what the caller wrote.
    const asGiven = String(pin);
    pin = asGiven.toLowerCase();
    // A DIRECT WRITE TAKES THE PIN BACK FROM A DRIVEN PWM, exactly as it does
    // from a driven tone below: `digitalWrite(9, LOW)` after `analogWrite(9,
    // 64)` stops the timer on silicon. The board's own PWM edges come through
    // here too, flagged, and must not cancel themselves.
    if (!this._pwmEdge && this.drivenPwm.size > 0) this.drivenPwm.delete(pin);
    const prev = this.pinStates.get(pin);
    this.pinStates.set(pin, { mode, driveHigh, as: asGiven });
    if (isActiveDrive(mode, driveHigh)) this._activelyDriven.add(pin);
    // A device sees an edge at its next update; until then the edge is owed
    // to it (see dueDeviceDeadline).
    if (!prev || prev.mode !== mode || prev.driveHigh !== driveHigh) this._unseenEdge = true;
    if (!this._hasQualifiedPin && this._resolveQualified(pin)) this._hasQualifiedPin = true;

    // Digital fast path: when the driven net's only consumers are pure
    // digital decoders (I2C slaves, SPI displays, shift registers) and
    // passives, an emulator bit-banging the bus does not need an MNA
    // solve per edge — a 1024-byte display clear is ~60k edges, and
    // per-edge solving made the in-app Pico sim run ~1000x slower than
    // wall clock (measured 2026-08-17). The decoders get their edges
    // eagerly at logic level through their update/FSM; the solve is
    // DEFERRED to the next analog read, so every observable voltage
    // stays exact. Nets with an analog observer (LED, buzzer, scope,
    // cube, anything not a decoder) never take this branch — edge
    // timing IS their signal.
    const fast = this._digitalFastInfo(pin);
    if (fast) {
      this._solveDirty = true;
      if (this._settleDigital()) this._flushSolve();
      this._notifyChange('pin', { pin: asGiven, mode, driveHigh });
      return;
    }

    this._solve();
    this._recordLedSamples();

    // Update scope channel min/max for voltage changes between sample points
    if (this._scopeChannels.size > 0) {
      this._feedScopeVoltages();
    }

    // A DIRECT WRITE TAKES THE PIN BACK FROM THE TIMER, whether or not the level
    // changed: `turn off buzzer` after `set buzzer to 440 hz` must silence it,
    // and the stored level may already match. Guarded on there being a tone at
    // all, so the ordinary case costs one map lookup rather than a net walk.
    if (this.drivenTones.size > 0) {
      const sounding = this._buzzerOnPin(pin);
      if (sounding) this.drivenTones.delete(sounding.id);
    }

    // Record buzzer edges on state change
    if (prev && prev.driveHigh !== driveHigh) {
      this._recordBuzzerEdges(pin);
    }

    // Update LED cube voxel state
    for (const [cubeId] of this._cubes) {
      this._updateCube(cubeId);
    }

    this._notifyChange('pin', { pin: asGiven, mode, driveHigh });
  }

  /** Materialize any deferred digital state through a real solve. Every
   *  analog read surface calls this first, so a caller can never observe
   *  the fast path — only its absence of intermediate solves. */
  _flushSolve() {
    if (!this._solveDirty) return;
    this._solve();
    this._recordLedSamples();
  }

  /**
   * Qualify a pin for the digital fast path and cache the verdict.
   *
   * A pin qualifies when its net's members are exactly: the MCU-surface
   * part it belongs to, passive resistors, and at least one DIGITAL
   * decoder — a registered device with update() (I2C slave, SPI display,
   * etc.) or a built-in shift_register. Anything else on the net — an
   * LED, a buzzer, a transistor, another MCU — is an analog consumer
   * whose signal lives in the edges, so the eager solve stays. Scope
   * channels and probes anywhere on the board disable the fast path
   * wholesale: waveform fidelity is the point of both.
   *
   * @param {string} pinLower - canonical lowercase pin id
   * @returns {{netId: string, pinLower: string, vLogic: number,
   *   feeders: Array<{part: Part, terminalNets: Map<string, string>}>} | null}
   */
  _digitalFastInfo(pinLower) {
    if (this._scopeChannels.size > 0 || this._probes.size > 0) return null;
    if (!this._fastNetCache) this._fastNetCache = new Map();
    if (this._fastNetCache.has(pinLower)) return this._fastNetCache.get(pinLower);
    let info = null;
    resolve: {
      // Qualified adapter pins resolve directly to their own chip surface.
      const qualified = this._resolveQualified(pinLower);
      let homePart = qualified ? this.partMap.get(qualified.partId) : null;
      let homeTerminal = qualified?.terminal;
      if (qualified && homePart?.kind !== 'w65c22') break resolve;
      if (!qualified) {
        for (const part of this.parts) {
          const model = getDevice(part.kind);
          if (part.kind !== 'mcu' && !model?.gpioFollowsPinStates) continue;
          for (const terminal of part.terminals) {
            if (String(terminal).toLowerCase() === pinLower) {
              homePart = part;
              homeTerminal = String(terminal);
              break;
            }
          }
          if (homePart) break;
        }
      }
      if (!homePart) break resolve;
      const netId = this._netForTerminal(homePart.id, homeTerminal);
      if (!netId) break resolve;
      const net = this.nets.find((n) => n.id === netId);
      if (!net) break resolve;
      const feeders = [];
      const seen = new Set();
      let i2c = false;
      let pullupNet;
      let otherResistance = false;
      for (const t of net.terminals) {
        if (t.part === homePart.id) continue;
        const part = this.partMap.get(t.part);
        if (!part) break resolve;
        if (part.kind === 'resistor') {
          const other = this._netForTerminal(part.id, t.terminal === 'a' ? 'b' : 'a');
          const source = this.nets.find(n => n.id === other);
          const isPullup = source?.terminals.some(term => this.partMap.get(term.part)?.kind === 'vcc');
          if (isPullup && (pullupNet === undefined || pullupNet === other)) pullupNet = other;
          else otherResistance = true;
          continue;
        }
        // A digital decoder is: (a) a registered device whose state
        // carries an I2C slave (_i2c) or declares digitalFastPath, or
        // (b) a built-in shift register (74HC595 FSM). Both operate at
        // logic level and never need analog edge timing. Their update/FSM
        // runs in the settle loop at the resolved digital level, exactly
        // as one MNA solve would conclude — but without the matrix.
        // Devices that have analog concerns (probes, muxes, level
        // shifters) do NOT qualify even though they have update().
        const model = getDevice(part.kind);
        const st = this._deviceStates.get(part.id);
        i2c ||= Boolean(st?._i2c && (t.terminal === 'scl' || t.terminal === 'sda'));
        const isDigitalDecoder = (st && st._i2c)
          || (model && model.digitalFastPath)
          || part.kind === 'shift_register';
        if (isDigitalDecoder) {
          if (!seen.has(part.id)) {
            seen.add(part.id);
            // Terminal→net map so the decoder's read() never rescans.
            const terminalNets = new Map();
            for (const term of part.terminals) {
              const n = this._netForTerminal(part.id, term);
              if (n) terminalNets.set(term, n);
            }
            feeders.push({ part, terminalNets });
          }
          continue;
        }
        break resolve; // analog consumer — edges are its signal
      }
      // A released I²C line is high only through a real pull-up. Let the
      // electrical solver handle missing or competing pull-up paths.
      if (!feeders.length || (i2c && (pullupNet === undefined || otherResistance))) break resolve;
      const homeModel = getDevice(homePart.kind);
      const vLogic = (homeModel && homeModel.vcc) ?? this.vcc;
      info = { netId, pinLower, vLogic, feeders, pullupNet: i2c ? pullupNet : undefined };
      if (!this._fastNets) this._fastNets = new Map();
      this._fastNets.set(netId, info);
    }
    this._fastNetCache.set(pinLower, info);
    return info;
  }

  /** The bus level a fast net settles to: the strongest driver among the
   *  master pin's Thévenin source and every slave drive a decoder holds
   *  on this net; nothing driving means the pull-up wins. This is the
   *  digital twin of what one MNA solve would conclude — an I2C read
   *  works BECAUSE the slave's data/ACK drive beats the released master. */
  _fastNetLevel(info) {
    // A source stiffer than this counts as driving; anything weaker is a
    // released output (device models publish "off" as {vTh: 0, rTh: 1e9},
    // which must NOT read as a low drive) or a mere keeper — the bus
    // pull-up out-argues those. Real drivers are 25–50 Ω; the weakest
    // intentional source, the input pull-down, is 50 kΩ.
    const R_DRIVING = 1e5;
    let best = null;
    const consider = (d) => {
      if (d && typeof d === 'object' && d.rTh < R_DRIVING &&
          (!best || d.rTh < best.rTh)) best = d;
    };
    const ps = this.pinStates.get(info.pinLower);
    if (ps) consider(pinThevenin(ps.mode, ps.driveHigh, info.vLogic));
    for (const f of info.feeders) {
      const st = this._deviceStates.get(f.part.id);
      if (!st || !st.drives) continue;
      for (const [term, n] of f.terminalNets) {
        if (n !== info.netId) continue;
        consider(st.drives[term]);
      }
    }
    if (best) return best.vTh;
    if (info.pullupNet !== undefined) return this.nodeVoltages.get(info.pullupNet) ?? 0;
    return info.vLogic;
  }

  /**
   * Digital settle: recompute every fast net's level and feed the
   * decoders until nothing changes — the fixpoint the analog settle loop
   * reaches through repeated solves, at logic level and zero solves.
   * One master edge per call; a decoder that responds (ACK, read-bit
   * data) changes its drive, the recompute sees it, and the next
   * iteration publishes the new bus level for the master to read.
   */
  _settleDigital() {
    if (!this._fastNets || this._fastNets.size === 0) return false;
    let needsSolve = false;
    for (let round = 0; round < 8; round++) {
      let changed = false;
      for (const [netId, info] of this._fastNets) {
        const level = this._fastNetLevel(info);
        if (this._digitalOverlay.get(netId) !== level) {
          this._digitalOverlay.set(netId, level);
          changed = true;
        }
      }
      if (!changed) break;
      const fed = new Set();
      for (const [, info] of this._fastNets) {
        for (const f of info.feeders) {
          if (fed.has(f.part.id)) continue;
          fed.add(f.part.id);
          if (f.part.kind === 'shift_register') {
            // Built-in FSM: feed via the same _updateShiftRegisters path,
            // but with voltages from the overlay so deferred state is seen.
            this._settleShiftRegister(f.part.id, f.terminalNets);
            continue;
          }
          const model = getDevice(f.part.kind);
          if (!model || !model.update) continue;
          const state = this._deviceStates.get(f.part.id);
          if (!state) continue;
          const read = (terminal) => {
            const n = f.terminalNets.get(terminal);
            if (!n) return 0;
            const ov = this._digitalOverlay.get(n);
            return ov !== undefined ? ov : (this.nodeVoltages.get(n) ?? 0);
          };
          // An unconnected pin reads 0 V, indistinguishable from a grounded
          // one; models whose open pin has its own internal bias ask here.
          read.connected = (terminal) => Boolean(f.terminalNets.get(terminal));
          read.sameNet = (t1, t2) => {
            const n = f.terminalNets.get(t1);
            return Boolean(n) && n === f.terminalNets.get(t2);
          };
          const previousPort = f.part.kind === 'pcf8574' ? state.outputReg : undefined;
          const previousExpanderDrives = f.part.kind === 'mcp23017'
            ? Object.entries(state.drives) : undefined;
          const previousSdaDrive = state._i2c?.driveLow;
          const previousDout = f.part.kind === 'max7219' ? state.drives.dout : undefined;
          model.update(f.part, state, read, this.timeNs);
          // A fast SCL edge can change ACK or data on a slow SDA net.
          // Settle that electrical drive before the master samples SDA.
          const sda = f.terminalNets.get('sda');
          if (sda !== undefined && previousSdaDrive !== state._i2c?.driveLow && !this._fastNets.has(sda))
            needsSolve = true;
          // A cascaded MAX7219 reads DOUT on the next clock rise, even
          // though the inter-chip net has no MCU pin to trigger a solve.
          const dout = f.terminalNets.get('dout');
          if (previousDout && previousDout !== state.drives.dout && dout !== undefined && !this._fastNets.has(dout))
            needsSolve = true;
          // Keep the expander’s pulse visible on downstream nets, for example
          // when its E output clocks a separate parallel HD44780.
          if (previousPort !== undefined && state.outputReg !== previousPort)
            needsSolve = true;
          // MCP23017 writes can change GPIO drivers and pull-ups beyond
          // the fast bus. Recompute those voltages before a GPIO read.
          if (previousExpanderDrives?.some(([terminal, drive]) => {
            const net = f.terminalNets.get(terminal);
            return net !== undefined && !this._fastNets.has(net) && state.drives[terminal] !== drive;
          })) needsSolve = true;
        }
      }
    }
    return needsSolve;
  }

  /** Settle one shift register from the digital overlay — the same FSM
   *  _updateShiftRegisters runs, but reading voltages from the overlay
   *  so deferred edges are visible. */
  _settleShiftRegister(partId, terminalNets) {
    const sr = this._shiftRegisters.get(partId);
    if (!sr) return;
    const VCC = this.vcc;
    const VIH = 0.7 * VCC;
    const VIL = 0.3 * VCC;

    const readV = (terminal) => {
      const n = terminalNets.get(terminal);
      if (!n) return 0;
      const ov = this._digitalOverlay.get(n);
      return ov !== undefined ? ov : (this.nodeVoltages.get(n) ?? 0);
    };

    const clockHigh = readV('clock') > VIH;
    const latchHigh = readV('latch') > VIH;
    const oeV = readV('oe');
    const oeActive = oeV < VIL;

    if (rose(sr, 'lastClock', clockHigh)) {
      const dataHigh = readV('data') > VIH;
      sr.shiftReg = ((sr.shiftReg << 1) | (dataHigh ? 1 : 0)) & 0xff;
    }

    if (rose(sr, 'lastLatch', latchHigh)) {
      sr.latchReg = sr.shiftReg;
    }
    sr.oeActive = oeActive;
  }

  /** One-shot, opt-in whole-capture work limit; ordinary advanceTo is unchanged. */
  advanceToBounded(tNs, limits) {
    return this._advanceToBoundedCapture(tNs, limits);
  }

  /** Finite synchronous stream; observations are provisional until final receipt. */
  advanceToBoundedStream(tNs, limits, options) {
    if (!options || typeof options !== 'object' || Array.isArray(options)
      || Object.keys(options).length !== 2
      || Object.keys(options).some(key => key !== 'stepNs' && key !== 'onStep')) {
      throw new Error('advanceToBoundedStream requires stepNs and synchronous onStep');
    }
    const {stepNs, onStep} = options;
    if (typeof tNs !== 'bigint' || tNs <= 0n || tNs > BigInt(Number.MAX_SAFE_INTEGER)
      || typeof stepNs !== 'bigint' || stepNs <= 0n || typeof onStep !== 'function'
      || (tNs - 1n) / stepNs + 1n > 200n) {
      throw new Error('advanceToBoundedStream requires positive time/step and at most 200 observations');
    }
    return this._advanceToBoundedCapture(tNs, limits, {stepNs, onStep});
  }

  _advanceToBoundedCapture(tNs, limits, stream = null) {
    if (this._boundedAdvanceContext) {
      const error = new Error('advanceToBounded refuses reentrant capture');
      if (this._boundedAdvanceContext.stream) this._boundedAdvanceContext.failure ||= error;
      throw error;
    }
    if (this.timeNs !== 0n || this._lastBoundedAdvance || this._transientAnalysisWork.advances) {
      throw new Error('advanceToBounded requires a fresh Board at time zero');
    }
    if (typeof tNs !== 'bigint' || tNs <= 0n || tNs > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('advanceToBounded requires a positive bigint target within the safe nanosecond horizon');
    }
    if (this.drivenPwm.size) throw new Error('advanceToBounded refuses driven PWM');
    const ceilings = { maxAttempts: 20000, maxSolves: 60001, maxAdvances: 200 };
    if (!limits || typeof limits !== 'object' || Array.isArray(limits)
      || Object.keys(limits).length !== 3
      || Object.keys(limits).some(key => !Object.hasOwn(ceilings, key))) {
      throw new Error('advanceToBounded requires bounded maxAttempts/maxSolves/maxAdvances');
    }
    const selected = Object.fromEntries(Object.keys(ceilings).map(key => [key, limits[key]]));
    if (Object.entries(ceilings).some(([key, ceiling]) =>
      !Number.isSafeInteger(selected[key]) || selected[key] < 1 || selected[key] > ceiling)) {
      throw new Error('advanceToBounded requires bounded maxAttempts/maxSolves/maxAdvances');
    }
    const context = { limits: Object.freeze(selected), work: { attempts: 0, solves: 0, advances: 0 } };
    if (stream) context.stream = true;
    this._boundedAdvanceContext = context;
    let failure = null;
    try {
      if (!stream) this.advanceTo(tNs);
      else {
        let index = 0;
        for (let target = stream.stepNs; ; target += stream.stepNs) {
          const endpoint = target < tNs ? target : tNs;
          this.advanceTo(endpoint);
          if (context.failure) throw context.failure;
          if (this.timeNs !== endpoint) throw new Error('bounded stream did not reach requested chunk endpoint');
          context.observing = true;
          context.observerCalls = (context.observerCalls || 0) + 1;
          let result;
          try {
            result = stream.onStep(Object.freeze({index, timeNs: endpoint,
              qualified: false, work: Object.freeze({...context.work})}));
          } finally { context.observing = false; }
          if (result && typeof result.then === 'function') {
            Promise.resolve(result).catch(() => {});
            throw new Error('bounded stream requires a synchronous observer');
          }
          if (context.failure) throw context.failure;
          if (this.timeNs !== endpoint) throw new Error('bounded stream observer changed capture time');
          index++;
          if (endpoint === tNs) break;
        }
      }
      if (context.failure) throw context.failure;
      if (this._deviceSubstepOverflow || this._transientAttemptOverflow) {
        throw new Error('advanceToBounded refuses incomplete device/transient work');
      }
    } catch (error) {
      failure = error.code === 'WHOLE_ADVANCE_BUDGET_EXCEEDED'
        ? 'whole-advance-budget-exceeded' : 'whole-advance-refused';
      this._transientAccuracyUnmet ||= { code: failure, timeSec: Number(this.timeNs) / 1e9,
        detail: error.message };
      this._invalidateLiveMeasurements(error);
      throw error;
    } finally {
      this._lastBoundedAdvance = Object.freeze({ limits: context.limits,
        work: Object.freeze({ ...context.work }), requestedTimeNs: tNs.toString(),
        ...(stream ? {stream: Object.freeze({stepNs: stream.stepNs.toString(),
          observerCalls: context.observerCalls || 0})} : {}),
        completed: failure === null, failure });
      this._boundedAdvanceContext = null;
    }
    return this._lastBoundedAdvance;
  }

  _chargeBoundedAdvanceWork(counter) {
    const context = this._boundedAdvanceContext;
    if (!context) return;
    if (context.failure) throw context.failure;
    const key = `max${counter[0].toUpperCase()}${counter.slice(1)}`;
    if (context.work[counter] >= context.limits[key]) {
      const error = new Error(`whole-advance work budget exceeded: ${counter} limit ${context.limits[key]}`);
      error.code = 'WHOLE_ADVANCE_BUDGET_EXCEEDED';
      context.failure = error;
      throw error;
    }
    context.work[counter]++;
  }

  /**
   * Whether a device has something to do by `tNs` that an input read would
   * see: a scheduled wake inside (now, tNs] — an HC-SR04 echo ending, a
   * DS18B20 releasing its slot — or a pin edge no device has processed yet
   * (a 1-Wire slave answers the master's falling edge).
   *
   * CPU adapters push input levels into their peripherals at slice
   * boundaries and after their own writes. A level a DEVICE changes on its
   * own inside a slice was invisible until the slice ended: a 2 ms echo
   * read as one 10 ms slice (171 cm for 37), and a presence pulse 30 us
   * after reset was never seen at all. An adapter asks this before handing
   * the CPU an input, and advances the board to the CPU's time when true.
   * @param {bigint} tNs
   */
  dueDeviceDeadline(tNs) {
    if (typeof tNs !== 'bigint' || tNs <= this.timeNs) return false;
    if (this._deviceStates.size === 0) return false;
    if (this._unseenEdge) return true;
    return this._earliestDeviceDeadline(this.timeNs, tNs) !== null;
  }

  /**
   * Process a small, resumable live-clock quantum at real event boundaries.
   * This is a scheduling limit, NOT a renewable whole-analysis work budget.
   * The caller yields between calls and uses processedTimeNs, not its target.
   */
  advanceToLive(tNs, options = {}) {
    if (this._liveAdvanceContext) {
      const error = new Error('advanceToLive refuses reentrant clock advancement');
      this._liveAdvanceContext.failure ||= error;
      throw error;
    }
    if (!options || typeof options !== 'object' || Array.isArray(options)
      || Object.keys(options).some(key => key !== 'maxSteps')) {
      throw new Error('advanceToLive requires only maxSteps between 1 and 128');
    }
    const requestedSteps = options.maxSteps;
    const maxSteps = requestedSteps === undefined ? 32 : requestedSteps;
    if (!Number.isSafeInteger(maxSteps) || maxSteps < 1 || maxSteps > 128) {
      throw new Error('advanceToLive requires only maxSteps between 1 and 128');
    }
    if (typeof tNs !== 'bigint' || tNs < this.timeNs
      || tNs > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('advanceToLive requires a nondecreasing safe bigint target');
    }
    // Sample options first: a getter must not change analysis authority after
    // it was checked (for example by completing a finite capture).
    if (this._boundedAdvanceContext || this._lastBoundedAdvance
      || !['interactive-v1','interactive-v2'].includes(this._transientAnalysisProfile.id)) {
      throw new Error('advanceToLive refuses finite or precision analysis reuse');
    }
    const assertHealthy = () => {
      // A pending charge state needs this first accepted step; it is not a
      // failed history. All convergence and budget failures still refuse.
      this._assertMeasurementSolution(this._mnaCache, {allowPendingCharge: true});
      if (this._transientAttemptOverflow || this._transientAccuracyUnmet) {
        throw new Error('advanceToLive refuses failed transient history');
      }
    };
    assertHealthy();
    const startedTimeNs = this.timeNs;
    const context = { entering: false, failure: null };
    this._liveAdvanceContext = context;
    let steps = 0;
    try {
      while (this.timeNs < tNs && steps < maxSteps) {
        // Reactive MNA can need many adaptive solves inside one scheduling
        // interval (e.g. a probe-loaded flyback ring). Yield at its existing
        // public waveform/analysis bound, rather than making callers insert
        // measurement endpoints to avoid exhausting the integration backstop.
        // This bounds CLOCK span, not CPU work: all solver limits and genuine
        // failures still apply. Unbounded/static and nonreactive paths retain
        // their historical 1 ms span. Board clocks have nanosecond resolution.
        const reactiveBound = this._hasReactive() && this._needsMNA()
          ? this._transientStepBound({ forLiveChunk: true }).maxStepSec : null;
        const spanNs = reactiveBound === null ? 1_000_000n
          : BigInt(Math.max(1, Math.floor(Math.min(1e-3, reactiveBound) * 1e9)));
        const ceiling = this.timeNs + spanNs;
        let endpoint = ceiling < tNs ? ceiling : tNs;
        endpoint = this._earliestDeviceDeadline(this.timeNs, endpoint) ?? endpoint;
        for (const pwm of this.drivenPwm.values()) {
          const edge = pwmNextEdgeNs(pwm);
          if (edge !== null && edge < endpoint) endpoint = edge;
        }
        if (endpoint <= this.timeNs) throw new Error('advanceToLive requires a future event boundary');
        // Permit exactly this ordinary entry, never a listener's nested entry.
        context.entering = true;
        this.advanceTo(endpoint);
        if (context.failure) throw context.failure;
        if (this.timeNs !== endpoint) throw new Error('advanceToLive clock changed during an interval');
        assertHealthy();
        steps++;
      }
      return Object.freeze({ startedTimeNs: startedTimeNs.toString(),
        requestedTimeNs: tNs.toString(), processedTimeNs: this.timeNs.toString(),
        completed: this.timeNs === tNs, steps, maxSteps });
    } finally {
      this._liveAdvanceContext = null;
    }
  }

  /** @param {bigint} tNs */
  advanceTo(tNs, options = undefined) {
    if (options && typeof options === 'object' && Object.keys(options).length > 0) {
      this.checkTransientBudget(tNs, options);
    }
    if (this._externalClock && !this._externalClock.entered) throw new Error('Circuit time is owned by the connected mechanics');
    const live = this._liveAdvanceContext;
    if (live) {
      if (!live.entering) {
        const error = new Error('live clock listener cannot advance time');
        live.failure ||= error;
        throw error;
      }
      live.entering = false;
    }
    const context = this._boundedAdvanceContext;
    if (context?.observing) {
      const error = new Error('bounded stream observer cannot advance capture time');
      context.failure ||= error;
      throw error;
    }
    // A DRIVEN PWM IS REAL SWITCHING. With none (every emulator route, which
    // publishes its own timer edges), this is the plain advance. With one, the
    // advance is split at each of its edges, and each edge is a real setPin at
    // its exact time — so every consumer (the LED integrator, a motor's
    // mechanical state, a servo's pulse decoder, a buzzer, a scope) reads the
    // same waveform an emulated timer would have produced, and none of them
    // needs a PWM-specific path. See setPwm.
    if (this._transientBudgetLimits) {
      const estimate = this.checkTransientBudget(tNs, this._transientBudgetLimits);
      if (estimate.limits.timeoutMs !== null) {
        this._transientRunDeadlineMs = Date.now() + estimate.limits.timeoutMs;
      }
    }
    if (this.drivenPwm.size === 0 || tNs <= this.timeNs) {
      try { this._advanceTime(tNs); }
      finally { this._transientRunDeadlineMs = null; }
      return;
    }
    for (;;) {
      let next = null;
      for (const e of this.drivenPwm.values()) {
        const t = pwmNextEdgeNs(e);
        if (t !== null && (next === null || t < next)) next = t;
      }
      if (next === null || next > tNs) break;
      if (next > this.timeNs) this._advanceTime(next);
      for (const e of [...this.drivenPwm.values()]) {
        if (pwmNextEdgeNs(e) !== next) continue;
        if (e.high) {
          e.high = false;
        } else {
          e.riseNs += e.periodNs;
          e.high = true;
        }
        this._drivePwmLevel(e);
      }
    }
    try { this._advanceTime(tNs); }
    finally { this._transientRunDeadlineMs = null; }
  }

  /** One level of a driven PWM onto its pin, without cancelling the PWM. */
  _drivePwmLevel(e) {
    this._pwmEdge = true;
    try {
      this.setPin(e.as, e.mode, e.high);
    } finally {
      this._pwmEdge = false;
    }
  }

  /**
   * Drive a PWM on a pin, the way an MCU's timer does: a standing square wave
   * at `percent` duty (the fraction of each period the pin is driven HIGH),
   * until it is changed or the pin is written directly with setPin.
   *
   * This is the method the generated stc12 drivers have always called
   * (`_board().setPwm(pin, percent)`, guarded on it existing) and that no
   * board implemented, so a `set <pin> to 25 percent` was a silent no-op —
   * the same defect setTone had. It is also what a host without a cycle-level
   * timer uses (the Scratch VM, the MakeCode simulator bridge, the micro:bit+
   * extension): those can only say "this pin is at 25 %", never emit edges.
   *
   * THE MODEL IS TRUE SWITCHING, NOT AN AVERAGE. The board itself switches
   * the pin at real edge times inside advanceTo, so a PWM driven here reaches
   * the circuit exactly as an emulated timer's does (avr8js OCR, rp2040js PWM
   * slices already publish their edges through setPin): LED brightness is the
   * windowed average current, a motor integrates its torque over the real
   * on/off intervals, a servo decodes the real pulse width. An averaged
   * (duty × V) drive was rejected because it is wrong for the load this
   * matters most for: a red LED at 25 % of 5 V (1.25 V) sits below its knee
   * and would read DARK, where the switched average is 25 % of full-on.
   *
   * ERROR BOUND. ledBrightness() averages a 20 ms window. It holds whole
   * periods when 20 ms is a multiple of the period (the 500 Hz default and
   * 50 Hz servo frames), and the result is then the exact duty average. At
   * any other carrier the partial period at the window's edge shifts one
   * reading by at most (period / 20 ms) of full-on, depending on the phase:
   * up to 10.2 % at Arduino's 490.196 Hz, the same bound its emulated
   * timer has. Averaging readings over time removes that phase term. Between
   * the edges the solve is the ordinary per-instant solve, so reactive parts
   * (capacitors, the motor winding) see the real ripple.
   *
   * @param {PinId} pin
   * @param {number} percent 0..100, clamped; 0 and 100 are steady levels
   * @param {{hz?: number, pulseUs?: number}} [opts] carrier frequency (default
   *   500 Hz); `pulseUs` gives the HIGH time directly and overrides `percent`
   *   (a servo frame: `{hz: 50, pulseUs: 1500}`)
   * @returns {boolean} false (with a warning) when the value is not a number
   */
  setPwm(pin, percent, opts = {}) {
    const asGiven = String(pin);
    const key = asGiven.toLowerCase();
    const hz = opts.hz === undefined ? DEFAULT_PWM_HZ : Number(opts.hz);
    const duty = opts.pulseUs === undefined
      ? Number(percent) / 100
      : Number(opts.pulseUs) * hz / 1e6;
    if (!Number.isFinite(duty) || !Number.isFinite(hz) || hz <= 0) {
      this._recordRefusedControl(asGiven, 'pwm',
        `duty ${percent}${opts.pulseUs === undefined ? '' : ` / pulse ${opts.pulseUs} us`} at ${opts.hz ?? DEFAULT_PWM_HZ} Hz is not a PWM`);
      return false;
    }
    const d = Math.min(1, Math.max(0, duty));
    const periodNs = BigInt(Math.max(2, Math.round(1e9 / hz)));
    const highNs = BigInt(Math.round(d * Number(periodNs)));
    const cur = this.drivenPwm.get(key);
    // The same PWM written again (a loop re-issuing analogWrite, a host that
    // re-reports every pin) keeps its phase: restarting it would stretch a
    // period on every write and bias the duty.
    if (cur && cur.periodNs === periodNs && cur.highNs === highNs) return true;
    const prevMode = this.pinStates.get(key)?.mode;
    const mode = prevMode === 'quasi' || prevMode === 'opendrain' ? prevMode : 'pushpull';
    const e = { as: asGiven, mode, duty: d, hz, periodNs, highNs, riseNs: this.timeNs, high: highNs > 0n };
    this.drivenPwm.set(key, e);
    this._drivePwmLevel(e);
    return true;
  }

  /**
   * The PWM the board is driving on a pin, or null (none, or taken back by
   * a direct setPin).
   * @param {PinId} pin
   * @returns {{duty: number, hz: number}|null}
   */
  getPwm(pin) {
    const e = this.drivenPwm.get(String(pin).toLowerCase());
    return e ? { duty: e.duty, hz: e.hz } : null;
  }

  /** The plain time advance (no driven-PWM edges); see advanceTo. */
  _advanceTime(tNs) {
    // No flush here, deliberately: the rp2040js adapter calls advanceTo
    // before EVERY published edge ("time first, edge second"), so a flush
    // would resurrect the per-edge solve the fast path exists to remove.
    // This is sound because deferred state only ever lives on nets whose
    // sole consumers are digital decoders — every net an LED sampler,
    // probe, or reactive integrator can see is unchanged since the last
    // real solve, so the analog work below reads correct values. The
    // decoders themselves read through the overlay (_updateDevices).
    const prevNs = this.timeNs;
    if (tNs < prevNs) return;
    if (tNs === prevNs) {
      // Same time: still record probes/LED samples (first call at t=0)
      this._recordLedSamples();
      if (this._scopeChannels.size > 0) this._updateScopeChannels(tNs);
      if (this._netEnvelopeConfig) this._updateNetEnvelopes(tNs);
      for (const [netId, data] of this._probes) {
        const v = this.nodeVoltages.get(netId) ?? 0;
        data.push({ tNs, v: Number.isFinite(v) ? v : 0 });
        if (data.length > this._probeMaxSamples) data.splice(0, data.length - this._probeMaxSamples);
      }
      this._notifyChange('time', { tNs });
      return;
    }

    const hasDevices = this._deviceStates.size > 0 || this._shiftRegisters.size > 0
      || Boolean(this._bounces?.size);

    // Sub-step through device deadlines so timed transitions fire at the
    // correct time, not just at the destination. Without this, a relay with
    // a 5ms deadline jumped 0→100ms would only see 100ms, and an encoder
    // would undercount edges by the entire interval.
    if (hasDevices && (this.powered || this._hasReactive())) {
      // A DETERMINISTIC, PER-DEVICE EVENT BUDGET. Device sub-steps are taken
      // exactly where the devices ask for them (_wakeNs and friends); what is
      // bounded is how often ONE device may ask, relative to the simulated
      // time it covers: at most DEVICE_EVENT_BURST wakes plus one per
      // DEVICE_EVENT_SPACING_NS of the advance so far. History of this rule:
      //  - a flat 200 per advanceTo was exhausted by any long advance;
      //  - "one event per simulated us" was wrong: the precision op-amp models
      //    legitimately tick every 10-300 ns while they slew or settle;
      //  - a 30 s wall-clock limit made results depend on machine load
      //    (lab-motor-speed failed on a busy box, passed on an idle one).
      // Counting PER DEVICE scales with circuit size by construction (twenty
      // op-amps each tick at their own rate) and still catches one runaway in
      // a crowd: a device waking every nanosecond forever exceeds its budget
      // after ~DEVICE_EVENT_BURST / (1 - 1/spacing) wakes, i.e. ~250 ns in.
      // The advance then throws with the clock at the time actually simulated.
      // The opt-in bounded capture keeps its deterministic flat 200 sub-steps:
      // its receipt vocabulary (maxAdvances <= 200) was specified against it.
      const bounded = !!this._boundedAdvanceContext;
      const MAX_DEVICE_SUBSTEPS = bounded ? 200 : Infinity;
      const deviceEvents = new Map();
      let runaway = null;
      let steps = 0;
      let cursor = prevNs;

      while (cursor < tNs && steps < MAX_DEVICE_SUBSTEPS) {
        // Find the earliest device deadline in (cursor, tNs]
        const deadline = this._earliestDeviceDeadline(cursor, tNs);
        const nextT = deadline ?? tNs;
        if (!bounded && deadline !== null) {
          const allowance = DEVICE_EVENT_BURST + Number(nextT - prevNs) / DEVICE_EVENT_SPACING_NS;
          for (const id of this._devicesWakingAt(nextT)) {
            const n = (deviceEvents.get(id) ?? 0) + 1;
            deviceEvents.set(id, n);
            const share = n / allowance;
            if (share > this._deviceEventPeak) this._deviceEventPeak = share;
            if (n > allowance) runaway ??= { partId: id, events: n, allowance };
          }
          if (runaway) break;
        }

        // Advance time to this point
        this.timeNs = nextT;
        const dtSec = Number(nextT - cursor) / 1e9;

        // Integrate reactive components for this sub-interval -- after the
        // thermal model has moved over it (`_stepThermalBefore`).
        this._stepThermalBefore(dtSec);
        if (dtSec > 0) {
          if (this._needsMNA() && (this._hasReactive() || this._hasTimeVaryingSource())) {
            this._integrateTransientMNA(dtSec);
          } else if (this.powered) {
            this._integrateCapacitors(dtSec);
            this._integrateInductors(dtSec);
          } else {
            // Power off with stored energy: same rule as the fast path —
            // the discharge is solved against the dead network.
            this._integrateTransientMNA(dtSec);
          }
        }

        // A bouncing contact moves exactly at its scheduled instants.
        if (this._applyBounces(nextT)) this._solve();

        // Update devices at this time and re-solve if state changed
        for (let round = 0; round < 5; round++) {
          if (!this._updateDevices()) break;
          this._solve();
        }
        this._unseenEdge = false;

        // A scheduled device can change LED current before the requested
        // endpoint. Record that settled edge now so perceived brightness
        // integrates its actual duration, independent of host frame chunks.
        this._recordLedSamples();

        // Feed the scope at every sub-step, not only at the advance's
        // end: a digital channel records its transition AT the wake that
        // caused it (E4.2 — the end-of-advance feed alone collapsed a
        // whole ring oscillation into one sample), and analog envelopes
        // get the same per-event fidelity.
        if (this._scopeChannels.size > 0) this._updateScopeChannels(nextT);
        if (this._netEnvelopeConfig) this._updateNetEnvelopes(nextT);

        cursor = nextT;
        steps++;

        // If we hit the destination and no deadline pulled us earlier, done
        if (nextT >= tNs) break;
      }

      // If we hit the sub-step cap, report it
      if ((runaway || steps >= MAX_DEVICE_SUBSTEPS) && cursor < tNs) {
        this._deviceSubstepOverflow = true;
        // The bounded wrapper owns its separate refusal/receipt vocabulary
        // (and its historical clock contract) and refuses on its own.
        if (this._boundedAdvanceContext) {
          this.timeNs = tNs;
        } else {
          // NEVER REPORT TIME THAT WAS NOT SIMULATED. The ordinary clock used
          // to jump to the requested destination while the devices stopped
          // at the budget: an integrator then read 0.36 V/s instead of
          // 0.9 V/s with getTime() claiming the full interval, and only a
          // later instrument read threw. The clock now stays where the
          // simulation actually got to, and the advance itself throws.
          this.timeNs = cursor;
          this._transientAccuracyUnmet ||= {
            code: 'device-substep-budget-exceeded', timeSec: Number(cursor) / 1e9,
            requestedTimeSec: Number(tNs) / 1e9, deviceSubsteps: steps,
            partId: runaway?.partId, deviceEvents: runaway?.events,
            deviceEventAllowance: runaway ? Math.floor(runaway.allowance) : undefined,
          };
          this._notifyChange('time', { tNs: cursor });
          const error = new Error(`advanceTo: device sub-step budget exhausted at ${cursor} ns of `
            + `the requested ${tNs} ns: device "${runaway?.partId}" asked for ${runaway?.events} wakes, `
            + `more than ${DEVICE_EVENT_BURST} plus one per ${DEVICE_EVENT_SPACING_NS} ns simulated `
            + '(a device that never settles)');
          error.partId = runaway?.partId;
          error.code = 'DEVICE_SUBSTEP_BUDGET_EXHAUSTED';
          error.simulatedTimeNs = cursor;
          throw error;
        }
      }
    } else {
      // No devices: original fast path
      this.timeNs = tNs;

      if (tNs > prevNs) this._stepThermalBefore(Number(tNs - prevNs) / 1e9);
      if (tNs > prevNs && (this.powered || this._hasReactive())) {
        const dtSec = Number(tNs - prevNs) / 1e9;
        if (this._needsMNA() && (this._hasReactive() || this._hasTimeVaryingSource())) {
          this._integrateTransientMNA(dtSec);
        } else if (this.powered) {
          this._integrateCapacitors(dtSec);
          this._integrateInductors(dtSec);
        } else {
          // Power off with stored energy: route through the transient
          // MNA so the discharge is solved against the dead network.
          this._integrateTransientMNA(dtSec);
        }
      }
    }

    // Record LED current samples at this timestamp
    this._recordLedSamples();

    // Update scope channels (fixed cadence, min/max decimation)
    if (this._scopeChannels.size > 0) {
      this._updateScopeChannels(tNs);
    }
    if (this._netEnvelopeConfig) this._updateNetEnvelopes(tNs);

    // Record oscilloscope probe samples
    for (const [netId, data] of this._probes) {
      const v = this.nodeVoltages.get(netId) ?? 0;
      data.push({ tNs, v: Number.isFinite(v) ? v : 0 });
      if (data.length > this._probeMaxSamples) {
        data.splice(0, data.length - this._probeMaxSamples);
      }
    }

    this._notifyChange('time', { tNs });
  }

  /**
   * Select a fixed, reviewed transient integration profile. This is not an
   * arbitrary tolerance knob: callers cannot smuggle zero/NaN tolerances or
   * unbounded work into the solver. The precision profile controls local
   * integration error for numerical analysis; it does not promise that every
   * output is globally accurate to the same tolerance.
   *
   * Must be selected on a fresh board, before transient state exists.
   * @param {'interactive-v1'|'interactive-v2'|'precision-v1'} id
   * @param {{maxStepSec?: number}} [options]
   * @returns {Readonly<Record<string, number|string>>}
   */
  configureTransientAnalysis(id, options = undefined) {
    if (this.timeNs !== 0n || this._trapValid || this.capCurrents.size || this.inductorVoltages.size) {
      throw new Error('configureTransientAnalysis: requires a fresh board at time zero');
    }
    const profiles = TRANSIENT_ANALYSIS_PROFILES;
    if (!Object.prototype.hasOwnProperty.call(profiles, id)) {
      throw new Error(`configureTransientAnalysis: unsupported profile ${String(id)}`);
    }
    if (options !== undefined && (options === null || Array.isArray(options)
      || typeof options !== 'object')) {
      throw new Error('configureTransientAnalysis: options must be an object');
    }
    const optionKeys = options === undefined ? [] : Object.keys(options);
    const unknown = optionKeys.filter(key => key !== 'maxStepSec');
    if (unknown.length) {
      throw new Error(`configureTransientAnalysis: unsupported option ${unknown[0]}`);
    }
    const profile = { ...profiles[id] };
    if (Object.prototype.hasOwnProperty.call(options ?? {}, 'maxStepSec')) {
      const requested = options.maxStepSec;
      if (!Number.isFinite(requested) || requested <= 0) {
        throw new Error('configureTransientAnalysis: maxStepSec must be finite and positive');
      }
      if (requested < profile.minStepSec) {
        throw new Error(`configureTransientAnalysis: maxStepSec must be at least ${profile.minStepSec}`);
      }
      profile.authoredMaxStepSec = requested;
    }
    this._transientAnalysisProfile = Object.freeze(profile);
    this._transientAccuracyUnmet = null;
    this._transientAnalysisWork = { attempts: 0, solves: 0, advances: 0 };
    return this.transientAnalysisStatus().profile;
  }

  /** A copy-safe qualification record for the most recent transient work. */
  transientAnalysisStatus() {
    const rescue = this.rescueReport();
    const autoTmax = this.estimateAutoTmax();
    return {
      profile: Object.freeze({ ...this._transientAnalysisProfile }),
      integrationMode: this._transientIntegrationMode(),
      stepBound: Object.freeze(this._transientStepBound()),
      accuracyMet: this._transientAccuracyUnmet ? false
        : this._transientAnalysisWork.advances > 0 ? true : null,
      failure: this._transientAccuracyUnmet ? Object.freeze({ ...this._transientAccuracyUnmet }) : null,
      work: Object.freeze({ ...this._transientAnalysisWork }),
      rescue,
      rescueRung: rescue.rung,
      rescueStage: rescue.stage,
      rescueLadder: rescue,
      autoTmax,
      autoTmaxSec: autoTmax.tmaxSec,
      ...(this._lastBoundedAdvance ? { boundedAdvance: this._lastBoundedAdvance } : {}),
    };
  }

  /** Record one ordered convergence/fidelity rescue event. @private */
  _recordRescue(stage, details = {}) {
    const state = this._rescueState;
    state.counts[stage] = (state.counts[stage] || 0) + 1;
    const event = Object.freeze({ stage, rung: stage, ...details });
    state.last = event;
    state.succeeded = !String(details.error ?? '').length;
    if (state.events.length >= 64) state.events.shift();
    state.events.push(event);
  }

  /** Fold a solveMNA result's ladder metadata into the board's report. @private */
  _recordSolveRescue(res, timeSec = null, stepSec = null) {
    const meta = res?.rescue;
    if (!meta) return;
    const rung = meta.rung ?? null;
    if (!rung) {
      this._rescueState.succeeded = false;
      this._rescueState.failures = (this._rescueState.failures ?? 0) + 1;
      return;
    }
    if (!meta.fallbackUsed && rung === 'voltage-limiting') {
      const st = this._rescueState;
      st.counts[rung] = (st.counts[rung] || 0) + 1;
      if (!st.last) {
        st.last = Object.freeze({
          stage: rung, rung, ...(timeSec !== null ? { timeSec } : {}),
          ...(stepSec !== null ? { stepSec } : {}),
        });
      }
      st.succeeded = meta.succeeded;
      return;
    }
    if (meta.fallbackUsed || (rung && rung !== 'voltage-limiting')) {
      this._recordRescue(rung, {
        fallbackUsed: true,
        attempted: Object.freeze([...(meta.attempted ?? [])]),
        ...(meta.detail ? { detail: meta.detail } : {}),
        ...(timeSec !== null ? { timeSec } : {}),
        ...(stepSec !== null ? { stepSec } : {}),
      });
    }
    this._rescueState.succeeded = meta.succeeded;
  }

  /** Copy-safe rescue ladder state: rung/order/counts/events. */
  rescueReport() {
    const st = this._rescueState;
    const last = st.last ? Object.freeze({ ...st.last }) : null;
    return Object.freeze({
      order: RESCUE_RUNG_ORDER,
      rung: last?.rung ?? null,
      stage: last?.stage ?? null,
      last,
      attempted: last?.attempted ?? (last?.rung ? [last.rung] : []),
      succeeded: st.succeeded,
      success: st.succeeded,
      failures: st.failures ?? 0,
      counts: Object.freeze({ ...st.counts }),
      events: Object.freeze(st.events.map((e) => Object.freeze({ ...e }))),
    });
  }

  /** Alias: last/aggregate convergence rescue report. */
  lastRescue() { return this.rescueReport().last; }

  /**
   * Explainable auto-tmax estimate for this board's current circuit.
   * See {@link estimateTransientTmax}.
   */
  estimateAutoTmax(options = {}) {
    if (this._autoTmaxCache && (!options || Object.keys(options).length === 0)) {
      return this._autoTmaxCache;
    }
    const estimate = estimateTransientTmax(this._solveParts ?? this.parts ?? [],
      this._solveNets ?? this.nets ?? [], {
        profile: options.profile ?? this._transientAnalysisProfile,
        ...options,
      });
    if (!options || Object.keys(options).length === 0) this._autoTmaxCache = estimate;
    return estimate;
  }
  autoTmaxEstimate(options = {}) { return this.estimateAutoTmax(options); }
  transientAutoTmax(options = {}) { return this.estimateAutoTmax(options); }
  estimateTmax(options = {}) { return this.estimateAutoTmax(options); }
  suggestMaxStep(options = {}) { return this.estimateAutoTmax(options).tmaxSec; }

  // ─── Automatic decimated net envelopes (non-probed nets) ────────────────
  /**
   * Capture fixed-cadence min/max envelopes for every net (or a selected
   * subset) without needing a scope channel on each net. Memory is bounded by
   * `nets * depth * 2` doubles regardless of the number of accepted steps.
   */
  enableNetEnvelopeCapture(options = {}) {
    if (typeof options === 'number') options = { depth: options };
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('enableNetEnvelopeCapture requires an options object');
    }
    const sampleRateHz = options.sampleRateHz ?? options.rateHz ?? 100_000;
    const depth = options.depth ?? options.maxBuckets ?? 512;
    if (!(Number.isFinite(sampleRateHz) && sampleRateHz > 0 && sampleRateHz <= 1e9)) {
      throw new RangeError('envelope sampleRateHz must be a finite positive rate <= 1e9');
    }
    if (!Number.isSafeInteger(depth) || depth < 1 || depth > 1_000_000) {
      throw new RangeError('envelope depth must be a positive safe integer <= 1000000');
    }
    const allNets = (this._solveNets ?? this.nets ?? []).map((n) => n.id);
    const selected = options.nets ?? options.netIds ?? null;
    let nets;
    if (selected !== null) {
      if (!Array.isArray(selected)) throw new TypeError('envelope nets must be an array of net ids');
      nets = [...new Set(selected.map(String))].filter((id) => allNets.includes(id));
    } else if (options.skipProbed === true) {
      const probed = new Set([...this._scopeChannels.values()].map((ch) => ch.netId).filter(Boolean));
      nets = allNets.filter((id) => !probed.has(id));
    } else {
      nets = allNets;
    }
    const intervalNs = BigInt(Math.max(1, Math.round(1e9 / sampleRateHz)));
    const config = {
      netIds: Object.freeze(nets),
      sampleRateHz,
      depth,
      intervalNs,
      skipProbed: options.skipProbed === true,
    };
    this._netEnvelopeConfig = config;
    this._netEnvelopes = new Map();
    for (const netId of nets) {
      const env = {
        netId, depth, sampleRateHz, intervalNs,
        samples: new Float64Array(depth * 2).fill(NaN),
        writeIndex: 0, count: 0, startTNs: 0n,
        _bucketMin: Infinity, _bucketMax: -Infinity,
        _nextSampleNs: this.timeNs + intervalNs,
      };
      this._resetNetEnvelope(env);
      this._netEnvelopes.set(netId, env);
    }
    const seed = new Map();
    for (const netId of nets) {
      const v = this.nodeVoltages?.get?.(netId);
      if (Number.isFinite(v)) seed.set(netId, v);
    }
    if (seed.size) this._updateNetEnvelopes(this.timeNs, Number(this.timeNs) / 1e9, { nodeVoltages: seed });
    return Object.freeze({ ...config });
  }
  configureEnvelopeCapture(options = {}) { return this.enableNetEnvelopeCapture(options); }
  enableEnvelopeCapture(options = {}) { return this.enableNetEnvelopeCapture(options); }
  enableNetEnvelopes(options = {}) { return this.enableNetEnvelopeCapture(options); }
  captureTransientEnvelopes(options = {}) { return this.enableNetEnvelopeCapture(options); }

  _resetNetEnvelope(env) {
    env.samples.fill(NaN);
    env.writeIndex = 0;
    env.count = 0;
    env.startTNs = 0n;
    env._bucketMin = Infinity;
    env._bucketMax = -Infinity;
    env._nextSampleNs = this.timeNs + env.intervalNs;
  }

  /** @private */
  _updateNetEnvelopes(tNs, exactTimeSec = null, solution = this._mnaCache) {
    if (!this._netEnvelopeConfig || this._netEnvelopes.size === 0) return;
    const voltages = solution?.nodeVoltages instanceof Map ? solution.nodeVoltages : this.nodeVoltages;
    if (!(voltages instanceof Map)) return;
    for (const env of this._netEnvelopes.values()) {
      const val = voltages.get(env.netId);
      if (!Number.isFinite(val)) continue;
      if (val < env._bucketMin) env._bucketMin = val;
      if (val > env._bucketMax) env._bucketMax = val;
      while (tNs >= env._nextSampleNs && !(exactTimeSec !== null
          && exactTimeSec < Number(env._nextSampleNs) / 1e9)) {
        const idx = env.writeIndex * 2;
        env.samples[idx] = env._bucketMin;
        env.samples[idx + 1] = env._bucketMax;
        env.writeIndex = (env.writeIndex + 1) % env.depth;
        env.count++;
        if (env.count > env.depth) {
          env.startTNs = env._nextSampleNs - env.intervalNs * BigInt(env.depth);
        } else if (env.count === 1) {
          env.startTNs = env._nextSampleNs - env.intervalNs;
        }
        env._nextSampleNs += env.intervalNs;
        env._bucketMin = val;
        env._bucketMax = val;
      }
    }
  }

  /** Snapshot a captured net's decimated min/max envelope. */
  getNetEnvelope(netId) {
    const env = this._netEnvelopes.get(String(netId));
    if (!env) return null;
    const valid = Math.min(env.count, env.depth);
    const startIndex = env.count > env.depth ? env.writeIndex : 0;
    const min = [];
    const max = [];
    const bucketStartTNs = [];
    for (let i = 0; i < valid; i++) {
      const idx = ((startIndex + i) % env.depth) * 2;
      min.push(env.samples[idx]);
      max.push(env.samples[idx + 1]);
      bucketStartTNs.push(Number(env.startTNs) + i * Number(env.intervalNs));
    }
    return Object.freeze({
      netId: env.netId,
      capture: 'envelope',
      decimated: true,
      sampleRateHz: env.sampleRateHz,
      intervalNs: env.intervalNs,
      sampleIntervalNs: env.intervalNs,
      depth: env.depth,
      count: env.count,
      stored: valid,
      startTNs: env.startTNs,
      samples: env.samples.slice(),
      min: Object.freeze(min),
      max: Object.freeze(max),
      bucketStartSec: Object.freeze(bucketStartTNs.map((ns) => ns / 1e9)),
      bucketIntervalSec: Number(env.intervalNs) / 1e9,
    });
  }
  getTransientEnvelope(netId) { return this.getNetEnvelope(netId); }
  getEnvelope(netId) { return this.getNetEnvelope(netId); }
  getEnvelopeData(netId) { return this.getNetEnvelope(netId); }
  getNetEnvelopes() {
    const out = {};
    for (const netId of this._netEnvelopes.keys()) out[netId] = this.getNetEnvelope(netId);
    return out;
  }
  getTransientEnvelopes() { return this.getNetEnvelopes(); }
  getAllNetEnvelopes() { return this.getNetEnvelopes(); }
  disableNetEnvelopeCapture() {
    this._netEnvelopeConfig = null;
    this._netEnvelopes = new Map();
  }
  clearNetEnvelopes() {
    for (const env of this._netEnvelopes.values()) this._resetNetEnvelope(env);
  }

  // ─── Pre-run RAM / timeout resource guards ──────────────────────────────
  /** Estimate the transient work and memory for advancing to `tNs`. */
  estimateTransientBudget(tNs, options = {}) {
    if (typeof tNs !== 'bigint' || tNs < 0n || tNs > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('transient budget estimate requires a nonnegative safe bigint target');
    }
    const elapsedNs = tNs > this.timeNs ? tNs - this.timeNs : 0n;
    const durationSec = Number(elapsedNs) / 1e9;
    const profile = this._transientAnalysisProfile;
    const requestedBound = Number(options.maxStepSec ?? options.tmaxSec);
    const derivedBound = this._transientStepBound({ forLiveChunk: true }).maxStepSec;
    const boundSec = Number.isFinite(requestedBound) && requestedBound > 0 ? requestedBound
      : (Number.isFinite(derivedBound) && derivedBound > 0 ? derivedBound
        : (Number.isFinite(profile.maxStepSec) && profile.maxStepSec > 0 ? profile.maxStepSec : 1e-4));
    const estimatedPoints = Math.max(1, Math.ceil(durationSec / boundSec) + 1);
    const scopeBytes = [...(this._scopeChannels?.values() ?? [])].reduce((sum, ch) => sum
      + (ch.type === 'digital' ? (ch.depth ?? 4096) * 2 * 8 : (ch.depth ?? 8192) * 2 * 8), 0);
    const envelopeBytes = [...(this._netEnvelopes?.values() ?? [])]
      .reduce((sum, env) => sum + env.depth * 2 * 8, 0);
    const meterBytes = (this._meterWatches?.size ?? 0) * 256;
    const pointBytes = Number.isFinite(Number(options.pointBytes)) ? Number(options.pointBytes) : 32;
    const estimatedMemoryBytes = 4096 + scopeBytes + envelopeBytes + meterBytes
      + estimatedPoints * pointBytes;
    const msPerPoint = Number.isFinite(Number(options.msPerPoint)) ? Number(options.msPerPoint) : 0.01;
    const estimatedWallMs = 1 + estimatedPoints * msPerPoint;
    const limits = {
      maxPoints: Number.isFinite(Number(options.maxPoints ?? options.maxSamples))
        ? Number(options.maxPoints ?? options.maxSamples) : null,
      maxMemoryBytes: Number.isFinite(Number(options.maxMemoryBytes ?? options.memoryBytes
        ?? options.ramBytes ?? options.maxRamBytes))
        ? Number(options.maxMemoryBytes ?? options.memoryBytes ?? options.ramBytes ?? options.maxRamBytes) : null,
      timeoutMs: Number.isFinite(Number(options.timeoutMs ?? options.maxWallMs
        ?? options.wallTimeoutMs ?? options.maxRuntimeMs))
        ? Number(options.timeoutMs ?? options.maxWallMs ?? options.wallTimeoutMs ?? options.maxRuntimeMs) : null,
    };
    const violations = [];
    if (limits.maxPoints !== null && estimatedPoints > limits.maxPoints) {
      violations.push({ kind: 'points', actual: estimatedPoints, limit: limits.maxPoints });
    }
    if (limits.maxMemoryBytes !== null && estimatedMemoryBytes > limits.maxMemoryBytes) {
      violations.push({ kind: 'memory', actual: estimatedMemoryBytes, limit: limits.maxMemoryBytes });
    }
    if (limits.timeoutMs !== null && estimatedWallMs > limits.timeoutMs) {
      violations.push({ kind: 'timeout', actual: estimatedWallMs, limit: limits.timeoutMs });
    }
    return Object.freeze({
      ok: violations.length === 0,
      violations: Object.freeze(violations.map((v) => Object.freeze({ ...v }))),
      timeNs: tNs,
      durationSec,
      boundSec,
      estimatedPoints,
      estimatedMemoryBytes,
      estimatedWallMs,
      limits: Object.freeze(limits),
      basis: Object.freeze(['transient-step-bound']),
    });
  }
  transientBudgetEstimate(tNs, options = {}) { return this.estimateTransientBudget(tNs, options); }

  /** Throw before running if a pre-run RAM/points/timeout guard is exceeded. */
  checkTransientBudget(tNs, options = {}) {
    const estimate = this.estimateTransientBudget(tNs, options);
    if (estimate.ok) return estimate;
    const first = estimate.violations[0];
    const error = new Error(`transient budget guard refused: ${first.kind} ${first.actual} exceeds ${first.limit} `
      + `(estimated ${estimate.estimatedPoints} points, ${estimate.estimatedMemoryBytes} bytes RAM, `
      + `${estimate.estimatedWallMs.toFixed(3)} ms wall time)`);
    error.code = 'TRANSIENT_BUDGET_EXCEEDED';
    error.reason = first.kind;
    error.estimate = estimate;
    error.violations = estimate.violations;
    throw error;
  }
  preflightTransientRun(tNs, options = {}) { return this.checkTransientBudget(tNs, options); }
  preflightTransient(tNs, options = {}) { return this.checkTransientBudget(tNs, options); }
  checkTransientRunBudget(tNs, options = {}) { return this.checkTransientBudget(tNs, options); }

  /** Install a persistent pre-run guard applied by ordinary advanceTo(). */
  setTransientBudget(limits) {
    if (limits === null || limits === undefined) {
      this._transientBudgetLimits = null;
      return null;
    }
    if (typeof limits !== 'object' || Array.isArray(limits)) {
      throw new TypeError('setTransientBudget requires an object or null');
    }
    const copy = Object.freeze({ ...limits });
    // Validate immediately for nonsensical values without running.
    this._transientBudgetLimits = copy;
    return copy;
  }
  transientBudget() { return this._transientBudgetLimits; }

  // ─── Boundary A: BoardToMcu ──────────────────────────────────────────────

  /**
   * @param {PinId} pin
   * @returns {0 | 1}
   */
  readPin(pin) {
    const v = this._pinVoltage(pin);
    // Standard TTL threshold for 5V: ~1.5V (VIL max ~0.8V, VIH min ~2.0V).
    // Use midpoint ~1.5V for simplicity.
    return v > 1.5 ? 1 : 0;
  }

  /**
   * @param {PinId} pin
   * @returns {number} voltage 0…VCC
   */
  readAnalog(pin) {
    const v = this._pinVoltage(pin);
    return Number.isFinite(v) ? v : 0;
  }

  // ─── Boundary B: instruments ─────────────────────────────────────────────

  /**
   * @param {string} netId
   * @returns {number}
   */
  nodeVoltage(netId) {
    // Overlay-first for the same reason as _pinVoltage: the deferred
    // digital level IS the settled value; everything else is unchanged.
    const ov = this._digitalOverlay.get(netId);
    if (ov !== undefined) return ov;
    // A net not in the overlay but with a dirty solve needs flushing —
    // shift register outputs depend on latchReg updated by the fast path.
    if (this._solveDirty) this._flushSolve();
    if (this._mnaCache?.deferredBjtChargeIds?.length) this._assertMeasurementSolution(this._mnaCache);
    const v = this.nodeVoltages.get(netId) ?? 0;
    return Number.isFinite(v) ? v : 0;
  }

  // ─── Meters: what a DMM shows ───────────────────────────────────────────

  /**
   * The voltage a DMM shows between two nets: the MEAN of the difference over
   * the last 100 ms (METER_WINDOW_NS), not the instantaneous solve.
   *
   * On a steady net the two are the same number. On a PWM net they are not:
   * `nodeVoltage` reads the pin on or off, depending on the instant, and a real
   * meter reads the average — 1.25 V for a 25 % PWM of 5 V into a resistor.
   * The window is five 20 ms cycles, a whole number of periods of the board's
   * default carriers (500 Hz PWM, 50 Hz servo/micro:bit analog), where the mean
   * is exact; at any other carrier the partial period at the window's edge
   * moves a reading by at most period / 100 ms of the swing.
   *
   * The first read of a pair starts watching it and returns the instantaneous
   * value (there is no history yet); later reads average what the board
   * recorded at accepted solve instants since, over at most the window.
   * Continuous segments use linear quadrature; discrete edges remain steps.
   * This is a DC mean, not a true-RMS or bandwidth/noise model. A watch that is
   * not read for 2 s of sim time is dropped.
   *
   * @param {string} netA
   * @param {string|null} [netB] reference net; omitted = ground (0 V)
   * @returns {number}
   */
  meterVoltage(netA, netB = null) {
    return this._meterRead(`v\0${netA}\0${netB ?? ''}`, { kind: 'v', a: netA, b: netB });
  }

  /**
   * The current a DMM in series with `partId`'s `terminal` shows: the mean of
   * branchCurrent over the last 100 ms, signed as branchCurrent is (out of the
   * part). Same window, first-read and expiry rules as meterVoltage.
   * A powered terminal needs a represented, finite current, including zero.
   * Missing/unmodelled or nonfinite current is unavailable, never a measured
   * zero; a watch which loses this authority stays refused for its window.
   * @param {string} partId
   * @param {string} terminal
   * @returns {number}
   */
  meterCurrent(partId, terminal) {
    return this._meterRead(`i\0${partId}\0${terminal}`, { kind: 'i', part: partId, terminal });
  }

  /** Refuse only currents the solver explicitly identifies as non-unique. */
  _assertDeterminateCurrent(solution, partId, terminal) {
    if (!solution?.indeterminateBranchCurrents?.has(partId)) return;
    const railSymbol = this._solveParts.some(part => part.id === partId && part.kind === 'vcc');
    if (railSymbol ? terminal === 'vcc' : terminal === 'pos' || terminal === 'neg') {
      const error = new Error(`indeterminate source current ${partId}.${terminal}: redundant ideal voltage source`);
      error.code = 'INDETERMINATE_BRANCH_CURRENT';
      throw error;
    }
  }

  /** Instrument validity, not a change to the solver or nodeVoltage API. */
  _assertMeasurementSolution(solution = this._mnaCache, {allowPendingCharge = false} = {}) {
    if (this._deviceSubstepOverflow) {
      const error = new Error('measurement unavailable: device sub-step budget exhausted; initialize a fresh Board');
      error.code = 'SOLVE_FAILED_MEASUREMENT';
      throw error;
    }
    if (!this._liveSolveError && solution?.converged !== false && !solution?.railConflicts?.length) {
      if (!allowPendingCharge && solution?.deferredBjtChargeIds?.length) {
        const error = new Error(`measurement not ready: BJT junction charge needs an accepted transient step (${solution.deferredBjtChargeIds.join(', ')})`);
        error.code = 'TRANSIENT_CHARGE_NOT_READY';
        throw error;
      }
      return;
    }
    const detail = this._liveSolveError ? `: ${this._liveSolveError.message}` : ' or rail conflict';
    const error = new Error(`measurement unavailable: circuit solve failed${detail}`);
    error.code = 'SOLVE_FAILED_MEASUREMENT';
    throw error;
  }

  /** Preserve the original live solver exception while invalidating observers. */
  _invalidateLiveMeasurements(error) {
    this._liveSolveError = error;
    this._lastSolveConverged = false;
    const reason = `measurement unavailable: circuit solve failed: ${error.message}`;
    for (const w of this._meterWatches.values()) w.failure ||= reason;
    for (const ch of this._scopeChannels.values()) {
      if (ch.type !== 'digital') ch.failure ||= reason;
    }
    for (const part of this.parts) {
      const model = getDevice(part.kind);
      if (model?.measurement && model.invalidateMeasurement) {
        model.invalidateMeasurement(this._deviceStates.get(part.id), reason);
      }
    }
  }

  /** Only opt-in measurement devices receive observer validity; ordinary reads stay unchanged. */
  _attachMeasurementValidity(model, read, solution = this._mnaCache) {
    if (!model.measurement) return;
    read.measurementError = null;
    try { this._assertMeasurementSolution(solution); }
    catch (error) {
      if (error.code !== 'SOLVE_FAILED_MEASUREMENT') throw error;
      read.measurementError = error.message;
    }
  }

  /** Keep an invalid analog capture invalid even if a later solve recovers. */
  _scopeMeasurementFailed(ch, solution = this._mnaCache) {
    if (solution?.deferredBjtChargeIds?.length) return false; // not a failed capture
    if (ch.type === 'digital') return false;
    if (!ch.failure) {
      try { this._assertMeasurementSolution(solution); }
      catch (error) {
        if (error.code !== 'SOLVE_FAILED_MEASUREMENT') throw error;
        ch.failure = error.message;
      }
    }
    return !!ch.failure;
  }

  /** @private */
  _meterValue(w, solution = null) {
    if (w.kind === 'i' && !this.powered) return 0;
    this._assertMeasurementSolution(solution ?? this._mnaCache);
    if (w.kind === 'v') {
      const at = (net) => {
        if (net == null || net === '') return 0;
        const ov = solution ? undefined : this._digitalOverlay.get(net);
        const v = ov !== undefined ? ov : ((solution?.nodeVoltages ?? this.nodeVoltages).get(net) ?? 0);
        return Number.isFinite(v) ? v : 0;
      };
      return at(w.a) - at(w.b);
    }
    if (!this.powered) return 0;
    if (!solution && !this._mnaCache) this._mnaCache = this._solveMNA(false);
    const result = solution ?? this._mnaCache;
    this._assertMeasurementSolution(result);
    this._assertDeterminateCurrent(result, w.part, w.terminal);
    const currents = result.branchCurrents?.get(w.part);
    const present = currents?.has(w.terminal) === true;
    const i = currents?.get(w.terminal);
    if (!present || !Number.isFinite(i)) {
      const error = new Error(`${present ? 'nonfinite' : 'missing'} terminal current ${w.part}.${w.terminal}: measurement unavailable`);
      error.code = present ? 'NONFINITE_BRANCH_CURRENT' : 'MISSING_BRANCH_CURRENT';
      throw error;
    }
    return i;
  }

  /** @private */
  _meterRead(key, spec) {
    this._flushSolve();
    this._assertMeasurementSolution();
    if (this._transientAccuracyUnmet) {
      throw new Error(`meter mean refused: ${this._transientAccuracyUnmet.code}`);
    }
    let w = this._meterWatches.get(key);
    if (!w) {
      w = { ...spec, hist: [], readNs: this.timeNs };
      const v = this._meterValue(w);
      w.hist.push({ tSec: Number(this.timeNs)/1e9, before:v, v });
      this._meterWatches.set(key, w);
      return w.hist[0].v;
    }
    w.readNs = this.timeNs;
    const now = Number(this.timeNs)/1e9;
    const h = w.hist;
    // An analytic interval must publish its descriptor through the current
    // clock. A missing interval cannot be replaced with a held endpoint.
    if (!w.failure && now>h[h.length-1].tSec && this._transientIntegrationMode()==='source-constrained-inductor-direct') {
      w.failure='source-constrained-inductor-meter-integral-unqualified';
    }
    if (w.failure) throw new Error(`meter mean refused: ${w.failure}`);
    const windowStart = Number(this.timeNs>METER_WINDOW_NS
      ? this.timeNs-METER_WINDOW_NS : 0n)/1e9;
    const from = Math.max(h[0].tSec,windowStart);
    if (now <= from) return h[h.length - 1].v;
    // Clip each linear segment to the actual window; same-time edge updates
    // replace only the right-hand value, preserving the preceding integral.
    let sum = 0;
    let constant, flat=true;
    for (let k = 0; k < h.length; k++) {
      const a=h[k], b=h[k+1], end=b?.tSec ?? now;
      const t0=Math.max(a.tSec,from), t1=Math.min(end,now);
      if (t1<=t0) continue;
      if (b?.analytic) {
        const area=b.analytic.factor * spiceSineIntegral(b.analytic.params,t0,t1,b.analytic.derivative);
        if (!Number.isFinite(area) || !Number.isFinite(sum+area)) {
          w.failure='non-finite-analytic-meter-integral';
          throw new Error(`meter mean refused: ${w.failure}`);
        }
        sum += area;
        flat=false;
        continue;
      }
      if (b?.quadratic) {
        let area;
        try { area=meterQuadraticIntegral(b.quadratic,t0,t1); }
        catch (error) {
          w.failure=`invalid-quadratic-meter-integral: ${error.message}`;
          throw new Error(`meter mean refused: ${w.failure}`);
        }
        if (!Number.isFinite(sum+area)) {
          w.failure='non-finite-quadratic-meter-integral';
          throw new Error(`meter mean refused: ${w.failure}`);
        }
        sum+=area;
        flat=false;
        continue;
      }
      const slope=b && end>a.tSec ? (b.before-a.v)/(end-a.tSec) : 0;
      const v0=a.v+slope*(t0-a.tSec), v1=a.v+slope*(t1-a.tSec);
      if (constant===undefined) constant=v0;
      if (v0!==constant || v1!==constant) flat=false;
      sum+=(v0+v1)/2*(t1-t0);
    }
    return flat && constant!==undefined ? constant : sum/(now-from);
  }

  /** Accepted continuous solves pass their exact instant and matching maps. */
  _recordMeterSamples(atSec = Number(this.timeNs)/1e9, solution = null, analytic = null, quadratic = null) {
    // A final floating-point substep can overshoot the integer clock by an
    // ulp. Never let this numerical artifact publish a future meter point.
    atSec=Math.min(atSec,Number(this.timeNs)/1e9);
    const windowStart = Math.max(0,atSec-Number(METER_WINDOW_NS)/1e9);
    const boundarySlack=2*Number.EPSILON*Math.max(Math.abs(atSec),Number(METER_WINDOW_NS)/1e9);
    for (const [key, w] of this._meterWatches) {
      if (atSec-Number(w.readNs)/1e9 > Number(METER_IDLE_NS)/1e9) { this._meterWatches.delete(key); continue; }
      if (this._transientAccuracyUnmet) w.failure=this._transientAccuracyUnmet.code;
      if (w.failure) continue;
      let v;
      try { v = this._meterValue(w,solution); }
      catch (error) {
        if (error.code !== 'INDETERMINATE_BRANCH_CURRENT'
            && error.code !== 'SOLVE_FAILED_MEASUREMENT'
            && error.code !== 'MISSING_BRANCH_CURRENT'
            && error.code !== 'NONFINITE_BRANCH_CURRENT') throw error;
        w.failure = error.message;
        continue;
      }
      const h = w.hist;
      // Retire out-of-window observations before enforcing capacity. A full
      // rolling window may have room for this sample after its oldest point
      // expires; checking capacity first would falsely refuse that case.
      let keep = 0;
      while (keep + 1 < h.length && h[keep + 1].tSec <= windowStart+boundarySlack) keep++;
      if (keep > 0) h.splice(0, keep);
      const last = h[h.length - 1];
      if (last && atSec<last.tSec) { w.failure='nonmonotonic-meter-time'; continue; }
      if (last && last.tSec === atSec) { last.v = v; }
      else if (solution || !last || last.v !== v) {
        // Remove only a redundant middle point on an unchanged flat segment.
        if (!analytic && !quadratic?.has(key) && !last?.analytic && !last?.quadratic && last && h.length>1 && h[h.length-2].v===last.v
            && last.before===last.v && last.v===v) h.pop();
        let segment;
        if (analytic) {
          const {a,b,reference,source,inductor,currentSign,henrys} = analytic;
          const netFactor = net => net===reference ? 0 : net===a ? 1 : net===b ? -1 : 0;
          const factor = w.kind==='v' ? henrys*currentSign*(netFactor(w.a)-netFactor(w.b))
            : !this.powered ? 0 : w.part===source.id ? (w.terminal==='pos' ? 1 : w.terminal==='neg' ? -1 : 0)
            : w.part===inductor.id ? currentSign*(w.terminal==='a' ? -1 : w.terminal==='b' ? 1 : 0) : 0;
          segment={params:{...source.params},factor,derivative:w.kind==='v'};
        }
        // An exact analytic function integrates any clipped subinterval; its
        // caller endpoints are redundant, unlike adaptive solve observations.
        // Keep visible static edges and every change in the function itself.
        if (segment && last?.analytic && h.length>1 && last.before===last.v
            && segment.factor===last.analytic.factor
            && segment.derivative===last.analytic.derivative
            && ['offset','amplitude','freq','td','theta','phase'].every(
              key => segment.params[key]===last.analytic.params[key])) {
          h.pop();
        }
        if (h.length>=100000) { w.failure='meter-history-limit-exceeded'; continue; }
        h.push({ tSec:atSec, before:solution?v:(last?.v ?? v), v, ...(segment ? {analytic:segment} : {}),
          ...(quadratic?.has(key) ? {quadratic:quadratic.get(key)} : {}) });
      }
    }
  }

  /** Precision meters may integrate only a fully accepted adaptive pair.
   * The start value is already observed; midpoint/end maps are the same two
   * half-step solutions selected by the unchanged LTE gate. No model update,
   * scope publication or new solve is performed by this helper. */
  _acceptedMeterQuadrature(startSec,midSec,endSec,midpoint,endpoint) {
    if (this._transientAnalysisProfile.id !== 'precision-v1' || !this._meterWatches.size
      || this._transientAccuracyUnmet) return null;
    const segments=new Map();
    for (const [key,w] of this._meterWatches) {
      if (w.failure) continue;
      const last=w.hist[w.hist.length-1];
      const rounding=4*Number.EPSILON*Math.max(Math.abs(startSec),1e-12);
      // The existing integration loop may finish <=1 fs before the integer
      // endpoint. Use that actual observed timestamp as the polynomial origin;
      // never move its value forward or extrapolate from a future observation.
      const gap=last ? startSec-last.tSec : Infinity;
      if (!last || gap < -rounding || gap > 1e-15+rounding) {
        w.failure='meter-quadrature-start-not-observed';
        continue;
      }
      let middle,end;
      try { middle=this._meterValue(w,midpoint);end=this._meterValue(w,endpoint); }
      catch (error) {
        if (error.code !== 'INDETERMINATE_BRANCH_CURRENT' && error.code !== 'SOLVE_FAILED_MEASUREMENT'
          && error.code !== 'MISSING_BRANCH_CURRENT' && error.code !== 'NONFINITE_BRANCH_CURRENT') throw error;
        w.failure=error.message;
        continue;
      }
      // Constant segments preserve bit-identical flat means and the existing
      // redundant-point compaction; no polynomial descriptor is needed.
      if (last.v===middle && middle===end) continue;
      segments.set(key,meterQuadraticSegment(last.tSec,midSec,endSec,last.v,middle,end));
    }
    return segments;
  }

  // ─── Oscilloscope probes ────────────────────────────────────────────────

  /**
   * Attach an oscilloscope probe to a net. Starts recording voltage
   * samples at each advanceTo call.
   * @param {string} netId
   */
  addProbe(netId) {
    // A probe wants real waveforms: materialize any deferred digital
    // state and stop qualifying nets for the fast path (the qualifier
    // checks _probes before its cache, so this takes effect at once).
    this._flushSolve();
    if (!this._probes.has(netId)) {
      this._probes.set(netId, []);
    }
  }

  /**
   * Remove a probe from a net.
   * @param {string} netId
   */
  removeProbe(netId) {
    this._probes.delete(netId);
  }

  /**
   * Get the recorded waveform for a probed net.
   * @param {string} netId
   * @returns {Array<{tNs: bigint, v: number}>}
   */
  getProbeData(netId) {
    return this._probes.get(netId) ?? [];
  }

  /**
   * Get all active probe net IDs.
   * @returns {string[]}
   */
  getProbes() {
    return [...this._probes.keys()];
  }

  /** Clear all probe data without removing probes. */
  clearProbeData() {
    for (const [, data] of this._probes) {
      data.length = 0;
    }
  }

  // ─── Scope channels ────────────────────────────────────────────────────

  /**
   * Rebuild the solver-only view with the finite input networks requested by
   * scope channels. These parts are instruments, not authored circuit parts:
   * they stay out of `parts`, `nets`, exports and snapshots of topology, but
   * their electrical consequences are solved by the same MNA as everything
   * else. Rebuilding from the post-expansion base prevents repeated add/remove
   * cycles from accumulating phantom loads.
   * @private
   */
  _rebuildScopeLoadView() {
    if (!this._scopeBaseParts || !this._scopeBaseNets) return;
    const parts = [...this._scopeBaseParts];
    const nets = this._scopeBaseNets.map(n => ({ ...n, terminals: [...n.terminals] }));
    const byNet = new Map(nets.map(n => [n.id, n]));
    const liveCaps = new Set();
    for (const [handle, ch] of this._scopeChannels) {
      if (ch.type !== 'voltage' || ch.referenceNetId === null) continue;
      const tip = byNet.get(ch.netId);
      const reference = byNet.get(ch.referenceNetId);
      if (!tip || !reference) continue;
      const add = (suffix, kind, params) => {
        const id = `@scope:${handle}:${suffix}`;
        parts.push({ id, kind, params, terminals: ['a', 'b'] });
        tip.terminals.push({ part: id, terminal: 'a' });
        reference.terminals.push({ part: id, terminal: 'b' });
        return id;
      };
      if (ch.inputOhms !== null) add('r', 'resistor', { ohms: ch.inputOhms });
      if (ch.inputFarads !== null && ch.inputFarads > 0) {
        const id = add('c', 'capacitor', { farads: ch.inputFarads });
        liveCaps.add(id);
        if (!this.capVoltages.has(id)) this.capVoltages.set(id, 0);
      }
    }
    for (const id of [...this.capVoltages.keys()]) {
      if (String(id).startsWith('@scope:') && !liveCaps.has(id)) this.capVoltages.delete(id);
    }
    this._solveParts = parts;
    this._solveNets = nets;
    this._mnaCache = null;
    this._trapValid = false;
    this._capVoltagesPrev = new Map();
    this._inductorCurrentsPrev = new Map();
    this._gearPrevDtSec = null;
  }

  /** Voltage at a channel's tip relative to its explicit reference, or to
   * engine ground for the historical ideal observer. @private */
  _scopeVoltage(ch) {
    const tip = this.nodeVoltages.get(ch.netId) ?? 0;
    const reference = ch.referenceNetId === null
      ? 0 : (this.nodeVoltages.get(ch.referenceNetId) ?? 0);
    const value = tip - reference;
    return Number.isFinite(value) ? value : 0;
  }

  /**
   * Attach a scope channel with fixed sim-time cadence and (min,max) decimation.
   *
   * @param {object} opts
   * @param {'voltage' | 'current' | 'digital'} opts.type - Channel type
   * @param {string} [opts.netId] - Net to probe (voltage/digital channels)
   * @param {string} [opts.partId] - Part to probe (for current channels)
   * @param {string} [opts.terminal] - Terminal to probe (for current channels)
   * @param {'envelope'|'sample'|'average'} [opts.capture='envelope'] - Average is an opt-in voltage aperture mean.
   * @param {number} [opts.sampleRateHz=100000] - Sim-time sample rate
   * @param {number} [opts.depth=8192] - Ring buffer depth in (min,max) pairs
   *   (voltage) or transitions (digital, default 4096)
   * @param {number} [opts.threshold] - Digital logic threshold in volts
   *   (default vcc/2, captured at add time)
   * @param {string} [opts.referenceNetId] - Explicit differential reference
   *   for a voltage channel. Omit to preserve the historical ideal observer
   *   against engine ground.
   * @param {number} [opts.inputOhms] - Finite resistance stamped from tip to
   *   reference. Requires referenceNetId.
   * @param {number} [opts.inputFarads] - Finite parallel capacitance stamped
   *   from tip to reference. Requires referenceNetId; zero is allowed.
   * @param {'display'|'simulation'} [opts.currentClock='display'] - Current
   *   channels only. Simulation mode records accepted-solve current at exact
   *   sample times; display mode preserves sampleCurrentChannels acquisition.
   * @returns {number} Channel handle
   */
  addScopeChannel(opts) {
    if (opts.capture === 'average' && opts.type !== 'voltage') throw new Error('Aperture capture requires a voltage channel');
    if (opts.currentClock !== undefined && (opts.type !== 'current'
      || !['display', 'simulation'].includes(opts.currentClock))) {
      throw new Error('scope currentClock requires current type and display or simulation');
    }
    if (opts.currentClock === 'simulation' &&
      (!this.parts.some(part => part.id === opts.partId)
        || this._netForTerminal(opts.partId, opts.terminal) === undefined)) {
      throw new Error('simulation current scope requires a connected part terminal');
    }
    if (opts.currentClock === 'simulation' &&
      (!(Number.isFinite(opts.sampleRateHz ?? 100000) && (opts.sampleRateHz ?? 100000) > 0
          && (opts.sampleRateHz ?? 100000) <= 1e9)
        || !Number.isSafeInteger(opts.depth ?? 8192) || (opts.depth ?? 8192) < 1
        || (opts.depth ?? 8192) > 1000000
        || (opts.capture !== undefined && opts.capture !== 'sample'))) {
      throw new Error('simulation current scope requires finite cadence, bounded depth and sample capture');
    }
    const referenceNetId = opts.referenceNetId ?? null;
    const hasInputResistance = opts.inputOhms !== undefined;
    const hasInputCapacitance = opts.inputFarads !== undefined;
    const loadsCircuit = hasInputResistance || hasInputCapacitance;
    if (opts.type === 'voltage' && referenceNetId !== null) {
      if (!this.netMap?.has(opts.netId)) {
        throw new Error(`scope probe tip net "${opts.netId}" does not exist`);
      }
      if (!this.netMap.has(referenceNetId)) {
        throw new Error(`scope probe reference net "${referenceNetId}" does not exist`);
      }
    }
    if (loadsCircuit) {
      if (opts.type !== 'voltage') {
        throw new Error('scope input loading is supported only for voltage channels');
      }
      if (referenceNetId === null) {
        throw new Error('a loaded scope probe requires an explicit referenceNetId');
      }
      if (referenceNetId === opts.netId) {
        throw new Error('a loaded scope probe tip and reference must be different nets');
      }
      if (hasInputResistance && !(Number.isFinite(opts.inputOhms) && opts.inputOhms > 0)) {
        throw new Error('scope inputOhms must be a positive finite number');
      }
      if (hasInputCapacitance && !(Number.isFinite(opts.inputFarads) && opts.inputFarads >= 0)) {
        throw new Error('scope inputFarads must be a non-negative finite number');
      }
    }
    const handle = this._nextScopeHandle++;
    if (opts.type === 'digital') {
      // E4.2: a logic-analyzer channel stores (t, level) TRANSITIONS,
      // not sampled envelopes — with E4.1 every gate flip and source
      // edge lands on a solve point, so the timestamps are exact, and
      // a quiet net costs nothing however long the run.
      const depth = opts.depth ?? 4096;
      this._scopeChannels.set(handle, {
        type: 'digital',
        netId: opts.netId ?? null,
        threshold: opts.threshold ?? this.vcc / 2,
        depth,
        // Interleaved [tNs0, level0, tNs1, level1, ...]; NaN = unwritten.
        trans: new Float64Array(depth * 2).fill(NaN),
        writeIndex: 0,
        count: 0,
        _lastLevel: null,
      });
      return handle;
    }
    const sampleRateHz = opts.sampleRateHz ?? 100_000;
    const depth = opts.depth ?? 8192;
    const intervalNs = BigInt(Math.round(1e9 / sampleRateHz));
    // 'envelope' (the default, unchanged) keeps the (min,max) of everything
    // that happened inside the bucket — right for DRAWING, because it is what
    // keeps a narrow pulse visible at a coarse timebase.
    //
    // 'sample' records the instantaneous value at the sample instant into both
    // slots, i.e. a true uniformly-spaced sample series. A transform needs
    // that and cannot use the other: an envelope's min and max are two
    // different instants reported as one, so an FFT over it is a spectrum of a
    // signal that never existed (bw-circuit-ui D24 / X2.2). The value stored is
    // the solution at the FIRST solve point at or after the sample instant — a
    // zero-order hold from above, within one solve step of the sample time, and
    // with E4.1 every source edge is already a solve point.
    // Legacy current channels are display sampled. The explicit simulation
    // clock instead records accepted-solve samples through the shared grid.
    const capture = opts.capture === 'average' ? 'average' : opts.capture === 'sample' || opts.type === 'current' ? 'sample' : 'envelope';
    if (capture === 'average' && (!Number.isInteger(depth) || depth < 1)) throw new Error('Aperture capture requires a positive integer depth');

    const ch = {
      type: opts.type,
      ...(opts.currentClock === 'simulation' ? {currentClock: 'simulation'} : {}),
      netId: opts.netId ?? null,
      referenceNetId,
      inputOhms: hasInputResistance ? opts.inputOhms : null,
      inputFarads: hasInputCapacitance ? opts.inputFarads : null,
      partId: opts.partId ?? null,
      terminal: opts.terminal ?? null,
      sampleRateHz,
      intervalNs,
      capture,
      depth,
      // Ring buffer: interleaved [min0, max0, min1, max1, ...]
      // Unwritten regions are NaN, never flat 0 — per boundary-B v2.
      samples: new Float64Array(depth * 2).fill(NaN),
      writeIndex: 0,     // next write position (in pairs, 0..depth-1)
      count: 0,          // how many pairs have been written total
      startTNs: 0n,      // sim-time of the oldest sample in the buffer
      // For voltage channels: track running (min, max) within current bucket
      _bucketMin: Infinity,
      _bucketMax: -Infinity,
      _nextSampleNs: this.timeNs + intervalNs, // next sample point
      // For 'sample' channels: the previous solve point, so the value AT the
      // sample instant can be interpolated rather than held from whichever
      // solve happened to land next. See _updateScopeChannels.
      _prevTNs: this.timeNs,
      _prevExactTimeSec: null,
      _prevVal: null,
    };

    if (capture === 'average') ch._aperture = createScopeAperture(intervalNs, this.timeNs);
    this._scopeChannels.set(handle, ch);
    // A passive DC board may have used the closed-form walker before this
    // observer selected MNA. Acquire its static snapshot once at attachment,
    // not by flushing a later endpoint into a transient sample. Reactive and
    // device histories must keep their actual accepted-step authority.
    if (ch.currentClock === 'simulation' && this.powered && !this._mnaCache
      && !this._hasReactive() && this._deviceStates.size === 0 && this._shiftRegisters.size === 0
      && !this._liveSolveError && !this._deviceSubstepOverflow && !this._transientAccuracyUnmet) {
      // _solveMNA's existing wrapper owns the shared-budget charge exactly once.
      this._adoptSolution(this._solveMNA(false));
    }
    if (loadsCircuit) {
      this._rebuildScopeLoadView();
      this._solve();
    }
    if (capture === 'average' && !this._scopeMeasurementFailed(ch)) {
      const initial = this._apertureVoltage(ch);
      if (initial !== null) advanceScopeAperture(ch._aperture, Number(this.timeNs)/1e9, initial, () => {});
    }
    return handle;
  }

  /**
   * Remove a scope channel.
   * @param {number} handle
   */
  removeScopeChannel(handle) {
    const loaded = this._scopeChannels.get(handle)?.referenceNetId !== null
      && (this._scopeChannels.get(handle)?.inputOhms !== null
        || this._scopeChannels.get(handle)?.inputFarads !== null);
    this._scopeChannels.delete(handle);
    if (loaded) {
      this._rebuildScopeLoadView();
      this._solve();
    }
  }

  /** Remove all scope channels. */
  clearScopeChannels() {
    const loaded = [...this._scopeChannels.values()].some(ch => ch.referenceNetId !== null
      && (ch.inputOhms !== null || ch.inputFarads !== null));
    this._scopeChannels.clear();
    if (loaded) {
      this._rebuildScopeLoadView();
      this._solve();
    }
  }

  /**
   * Get the waveform data for a scope channel.
   * @param {number} handle
   * @returns {{samples: Float64Array, startTNs: bigint, sampleIntervalNs: bigint,
   *            writeIndex: number, count: number, channelType: string} | null}
   */
  getScopeData(handle) {
    if (this._mnaCache?.deferredBjtChargeIds?.length) this._assertMeasurementSolution(this._mnaCache);
    const ch = this._scopeChannels.get(handle);
    if (!ch) return null;
    if (this._scopeMeasurementFailed(ch)) {
      const error = new Error(`scope capture refused: ${ch.failure}`);
      error.code = 'SOLVE_FAILED_MEASUREMENT';
      throw error;
    }
    if (ch.type === 'digital') {
      return {
        transitions: ch.trans,
        writeIndex: ch.writeIndex,
        count: ch.count,
        depth: ch.depth,
        threshold: ch.threshold,
        channelType: 'digital',
      };
    }
    return {
      samples: ch.samples,
      startTNs: ch.startTNs,
      sampleIntervalNs: ch.intervalNs,
      writeIndex: ch.writeIndex,
      count: ch.count,
      channelType: ch.type,
      // Which of the two things the pairs are. A consumer that transforms the
      // buffer must be able to ASK, rather than assume — assuming was D24.
      capture: ch.capture ?? 'envelope',
      ...(ch.capture === 'average' ? {apertureNs: ch.intervalNs} : {}),
      ...(ch.currentClock === 'simulation' ? {currentClock: 'simulation'} : {}),
    };
  }

  /**
   * Sample display-clock current channels once (call from display loop, ~60 Hz).
   * Simulation-clock channels are acquired independently and are excluded.
   * Returns a Map of handle → instantaneous current.
   * @returns {Map<number, number>}
   */
  sampleCurrentChannels() {
    const results = new Map();
    for (const [handle, ch] of this._scopeChannels) {
      if (ch.type !== 'current') continue;
      if (ch.currentClock === 'simulation') continue; // Never add display-time samples to a clocked ring.
      const current = this.branchCurrent(ch.partId, ch.terminal);
      // Write into ring buffer as a single (min=max=current) pair
      const idx = ch.writeIndex * 2;
      ch.samples[idx] = current;
      ch.samples[idx + 1] = current;
      ch.writeIndex = (ch.writeIndex + 1) % ch.depth;
      ch.count++;
      if (ch.count > ch.depth) {
        ch.startTNs += ch.intervalNs;
      }
      results.set(handle, current);
    }
    return results;
  }

  /**
   * Get all active scope channel handles.
   * @returns {number[]}
   */
  getScopeChannels() {
    return [...this._scopeChannels.keys()];
  }

  /**
   * Update scope channel min/max with current voltages (no flush).
   * Called from setPin/setControl to capture intra-bucket voltage changes.
   * @private
   */
  _feedScopeVoltages() {
    for (const [, ch] of this._scopeChannels) {
      if (ch.type === 'digital') { this._feedDigital(ch, this.timeNs); continue; }
      if (ch.type !== 'voltage' && ch.currentClock !== 'simulation') continue;
      if (this._scopeMeasurementFailed(ch)) continue;
      if (ch.capture === 'average') {
        this._feedAperture(ch, this.timeNs, null, true); continue;
      }
      const val = ch.currentClock === 'simulation' ? this._scopeCurrentSample(ch, this._mnaCache) : this._scopeVoltage(ch);
      if (val === null) continue;
      if (val < ch._bucketMin) ch._bucketMin = val;
      if (val > ch._bucketMax) ch._bucketMax = val;
      // A setPin/setControl edge is a DISCONTINUITY at this instant, not a
      // ramp towards it: a sample channel's interpolation must start from the
      // post-edge value, or the next sample would be drawn part-way up a step
      // that took no time at all.
      if (ch.capture === 'sample') {
        ch._prevTNs = this.timeNs; ch._prevExactTimeSec = null; ch._prevVal = val;
      }
    }
  }

  /** Record a digital channel's level at tNs, only when it changed.
   * @private */
  _feedDigital(ch, tNs) {
    const v = this.nodeVoltages.get(ch.netId) ?? 0;
    const level = (Number.isFinite(v) ? v : 0) > ch.threshold ? 1 : 0;
    if (ch._lastLevel === level) return;
    ch._lastLevel = level;
    const idx = ch.writeIndex * 2;
    ch.trans[idx] = Number(tNs);
    ch.trans[idx + 1] = level;
    ch.writeIndex = (ch.writeIndex + 1) % ch.depth;
    ch.count++;
  }

  /**
   * Feed accepted analog values into voltage and simulation-current channels. MNA may supply its
   * actual fractional solve time; the integer label alone is not sample readiness.
   * Called from advanceTo when time crosses sample boundaries.
   * @private
   */
  _updateScopeChannels(tNs, exactTimeSec = null, solution = this._mnaCache) {
    for (const [, ch] of this._scopeChannels) {
      if (ch.type === 'digital') { this._feedDigital(ch, tNs); continue; }
      if (ch.type !== 'voltage' && ch.currentClock !== 'simulation') continue;
      if (this._scopeMeasurementFailed(ch, solution)) continue;

      if (ch.capture === 'average') {
        this._feedAperture(ch, tNs, exactTimeSec, false); continue;
      }

      // Accepted analog value, with OUT-of-terminal polarity for currents.
      const val = ch.currentClock === 'simulation' ? this._scopeCurrentSample(ch, solution) : this._scopeVoltage(ch);
      if (val === null) continue;

      // Track running min/max for this bucket
      if (val < ch._bucketMin) ch._bucketMin = val;
      if (val > ch._bucketMax) ch._bucketMax = val;

      // Flush completed buckets
      while (tNs >= ch._nextSampleNs
          && !(ch.capture === 'sample' && exactTimeSec !== null
            && exactTimeSec < Number(ch._nextSampleNs) / 1e9)) {
        const idx = ch.writeIndex * 2;
        // A 'sample' channel stores the value AT the sample instant, linearly
        // interpolated between the two solve points that bracket it. Holding
        // the later solve's value instead (the obvious implementation) is a
        // zero-order hold whose time error is a whole solve step: measured on
        // a 1 kHz sine at 100 kHz capture, 618 mV of a 2 V amplitude, because
        // the transient controller was taking 50 µs steps. Interpolation
        // brings the same bench to under 1 mV. Fractional readiness also keeps
        // the existing sample-grid barrier from being skipped prematurely.
        const s = ch.capture === 'sample' ? sampleAtInstant(ch, tNs, val, exactTimeSec) : 0;
        ch.samples[idx] = ch.capture === 'sample' ? s : ch._bucketMin;
        ch.samples[idx + 1] = ch.capture === 'sample' ? s : ch._bucketMax;
        ch.writeIndex = (ch.writeIndex + 1) % ch.depth;
        ch.count++;

        // Update start time when buffer wraps.
        //
        // An envelope pair is labelled by the START of the bucket it covers; a
        // sample is labelled by the INSTANT it was taken, which is one interval
        // later. Getting that wrong is not a rounding matter: the whole series
        // reads one sample early, and on a 1 kHz sine at 100 kHz that is a
        // 126 mV disagreement with the closed form that looks exactly like an
        // amplitude error.
        if (ch.count > ch.depth) {
          ch.startTNs = ch._nextSampleNs - ch.intervalNs * BigInt(
            ch.capture === 'sample' ? ch.depth - 1 : ch.depth);
        } else if (ch.count === 1) {
          ch.startTNs = ch.capture === 'sample'
            ? ch._nextSampleNs
            : ch._nextSampleNs - ch.intervalNs;
        }

        ch._nextSampleNs += ch.intervalNs;
        // Reset bucket for next interval
        ch._bucketMin = val;
        ch._bucketMax = val;
      }
      if (ch.capture === 'sample') {
        ch._prevTNs = tNs; ch._prevExactTimeSec = exactTimeSec; ch._prevVal = val;
      }
    }
  }

  /** The opt-in aperture path never substitutes zero for an absent value. */
  _apertureVoltage(ch) {
    const tip=this.nodeVoltages.get(ch.netId);
    const reference=ch.referenceNetId === null ? 0 : this.nodeVoltages.get(ch.referenceNetId);
    if (!Number.isFinite(tip) || !Number.isFinite(reference)) return null;
    const value=tip-reference;
    return Number.isFinite(value) ? value : null;
  }

  _feedAperture(ch, tNs, exactTimeSec, edge) {
    const value=this._apertureVoltage(ch);
    if (value === null) {ch.failure ||= 'Scope aperture voltage unavailable'; return;}
    const emit=(endNs, mean) => {
      const idx=ch.writeIndex*2;
      ch.samples[idx]=mean; ch.samples[idx+1]=mean;
      ch.writeIndex=(ch.writeIndex+1)%ch.depth; ch.count++;
      // Means are labelled by their aperture END, with its duration explicit.
      ch.startTNs=endNs-ch.intervalNs*BigInt(Math.min(ch.count,ch.depth)-1);
    };
    try {
      (edge ? edgeScopeAperture : advanceScopeAperture)(ch._aperture,
        exactTimeSec ?? Number(tNs)/1e9,value,emit);
      ch._nextSampleNs=ch._aperture.endNs;
    } catch (error) {ch.failure ||= error.message;}
  }

  /** Accepted-solve snapshot only: do not flush a later endpoint into a sample. */
  _scopeCurrentSample(ch, solution) {
    try {
      this._assertMeasurementSolution(solution);
      if (!this.powered) return 0;
      this._assertDeterminateCurrent(solution, ch.partId, ch.terminal);
      const current = solution?.branchCurrents?.get(ch.partId)?.get(ch.terminal);
      if (!Number.isFinite(current)) {
        const error = new Error(`simulation current sample unavailable: ${ch.partId}.${ch.terminal}`);
        error.code = 'SIM_SCOPE_CURRENT_UNAVAILABLE';
        throw error;
      }
      return current;
    } catch (error) {
      if (!['SOLVE_FAILED_MEASUREMENT', 'INDETERMINATE_BRANCH_CURRENT',
        'SIM_SCOPE_CURRENT_UNAVAILABLE'].includes(error.code)) throw error;
      ch.failure ||= error.message;
      return null;
    }
  }

  /**
   * @param {string} partId
   * @param {string} terminal
   * @returns {number}
   */
  // Amperes leaving the part through the named terminal into its net.
  branchCurrent(partId, terminal) {
    this._flushSolve();
    if (!this.powered) return 0; // no current without power

    // Cache the MNA result — only re-solve when the state has changed.
    // The cache is invalidated by _solve() (called by setPin, setControl,
    // setPower, setNetlist).
    if (!this._mnaCache) {
      this._mnaCache = this._solveMNA(false);
    }
    this._assertMeasurementSolution(this._mnaCache);
    // An electrolytic's current is its solver capacitor's (_expandPolarizedCaps).
    if (this.partMap?.get(partId)?.kind === 'polarized_cap' && (terminal === 'pos' || terminal === 'neg')) {
      partId = `${partId}_cap`;
      terminal = terminal === 'pos' ? 'a' : 'b';
    }
    this._assertDeterminateCurrent(this._mnaCache, partId, terminal);
    const partCurrents = this._mnaCache.branchCurrents.get(partId);
    const aliases = this._currentAliases?.get(partId);
    if (!partCurrents && !aliases) return 0;
    let i = partCurrents?.get(terminal) ?? 0;
    // A part the radio front end replaces (src/radio.js expandRadio): its
    // current through this terminal is that of the solver parts standing in
    // for it there — a ferrite rod's winding by its copper, a transistor's
    // rectified current by its rf_detect companion.
    for (const [term, src, srcTerm] of aliases ?? []) {
      if (term === terminal) i += this._mnaCache.branchCurrents.get(src)?.get(srcTerm) ?? 0;
    }
    // A light-path receiver's optical photocurrent is solved in a hidden part
    // beside it (src/optics.js expandOptics); it flows through the receiver's
    // own leads, so it is part of the receiver's current.
    const twin = this._solveParts?.find(p => p.id === `${partId}_optical`);
    const twinTerminal = twin?.hostTerminals
      && Object.keys(twin.hostTerminals).find(k => twin.hostTerminals[k] === terminal);
    if (twinTerminal) i += this._mnaCache.branchCurrents.get(twin.id)?.get(twinTerminal) ?? 0;
    return Number.isFinite(i) ? i : 0;
  }

  /** Total amperes delivered by an ideal supply rail, not an alias's share. */
  railCurrent(netId) {
    if (typeof netId !== 'string' || netId.length === 0) {
      throw new Error('rail current unavailable: requires a nonempty net ID');
    }
    this._flushSolve();
    const known = this._solveParts.some(part => part.kind === 'vcc'
      && this._netForTerminal(part.id, 'vcc') === netId);
    if (!known) throw new Error(`rail current unavailable: ${netId} is not an ideal supply rail`);
    if (!this.powered) return 0;
    if (!this._mnaCache) this._mnaCache = this._solveMNA(false);
    const result = this._mnaCache;
    if (result.converged === false || result.railConflicts?.length) {
      throw new Error(`rail current unavailable for ${netId}: solve failed or rail conflict`);
    }
    const amps = result.railCurrents?.get(netId);
    if (!Number.isFinite(amps)) throw new Error(`rail current unavailable for ${netId}: no finite aggregate`);
    return amps;
  }

  /**
   * The companion elements THIS BOARD'S CURRENT SOLVE stamped for a part.
   *
   * READ THE NAME OF WHAT THIS IS. It is not "the DC operating point" and it is
   * not a model. It is a snapshot of the same solve every other reading on this
   * board comes from — `nodeVoltage`, `branchCurrent`, the meters — taken at
   * `timeNs`, with whatever transient companions were in play at that instant
   * (a charged capacitor is a conductance and a source, not an open). The first
   * version of this comment said "DC linearisation at the converged operating
   * point"; both halves were wrong, because `_solveMNA(false)` is the live
   * instantaneous solve and convergence was neither checked nor reported.
   * Caught in review. If you want a true DC bias, advance the board to
   * steady state, or use `operatingPoint()`, which refuses what it cannot do.
   *
   * The return therefore carries its own provenance, so a caller cannot pick up
   * the records without the two facts that qualify them:
   *
   *   {converged, timeNs, records}
   *
   * `converged: false` means the solver did not settle and the records describe
   * an iterate, not an answer. Do not average it, publish it, or oracle against
   * it — say the circuit did not settle, as the bench does.
   *
   * Record shapes, one per companion, terminal NAMES not net ids:
   *
   *   {kind: 'cond',    tA, tB, g}        conductance between two terminals
   *   {kind: 'norton',  t, g, vth}        Thevenin vth behind 1/g, to ground
   *   {kind: 'between', tP, tN, g, vth}   the same, floating between two pins
   *   {kind: 'inject',  t, amps}          a current pushed into a terminal
   *
   * The soft-start ramp is already applied to `vth` and `amps`. Records are
   * copies: a caller cannot edit what the solve stamped.
   *
   * WHY IT IS EXPOSED. A part a target format has no card for used to be
   * dropped from an export, and a dropped part does not make a deck smaller, it
   * makes it a DIFFERENT CIRCUIT — which the foreign simulator then answers
   * about with total confidence. Measured against ngspice on the shipped
   * corpus: a `74hc595` dropped this way left eight LED branches at 0 V against
   * the engine's 1.842233 V, and a `buzzer` dropped this way left its node at
   * the full 5 V rail against the engine's 4.0 (5 x 100/125). 42 kinds are in
   * that state, in 1,250 of 2,163 corpus circuits. Writing these records
   * instead keeps the two solvers on one circuit; an exporter that kept its own
   * table of each device's value instead is the defect that made all 45 LDR
   * circuits disagree by a factor of 1,000.
   *
   * An export built on this is valid AT THIS SNAPSHOT ONLY and must say so.
   *
   * @param {string} partId
   * @returns {{converged: boolean, timeNs: bigint, records: Array<Record<string, *>>}}
   *   `records` is empty when the part is not a registered device or built-in
   *   that records companions, when it drove nothing, or when the board is
   *   unpowered — which is NOT the same as a companion of zero conductance.
   */
  deviceCompanions(partId) {
    this._flushSolve();
    if (!this.powered) {
      return { converged: this._lastSolveConverged !== false, timeNs: this.timeNs, records: [] };
    }
    if (!this._mnaCache) this._mnaCache = this._solveMNA(false);
    const rec = this._mnaCache.deviceStamps?.get(partId);
    return {
      converged: this._lastSolveConverged !== false,
      timeNs: this.timeNs,
      records: rec ? rec.map(r => ({ ...r })) : [],
    };
  }

  /**
   * @param {string} a
   * @param {string} b
   * @returns {number | 'requires-power-off'}
   */
  resistance(a, b) {
    if (this.powered) return 'requires-power-off';

    const testCurrent = 0.001; // 1 mA test current
    // testNodeB is used as the reference (V=0), so R = V_A / I_test
    const result = this._solveMNA(true, a, b, testCurrent);
    const vA = result.nodeVoltages.get(a) ?? 0;
    const r = Math.abs(vA) / testCurrent;
    return Number.isFinite(r) ? r : 0;
  }

  // ─── Boundary B: transducers ─────────────────────────────────────────────

  /**
   * Instantaneous LED brightness 0…1: the present solved current relative to
   * 20 mA, with no time window (see ledBrightness for the perceived mean).
   * @param {string} partId
   * @returns {number} 0…1
   */
  ledBrightnessNow(partId) {
    if (this._solveDirty) this._flushSolve();
    const i = this.ledCurrents.get(partId);
    if (i === undefined) {
      const history = this.ledHistory.get(partId);
      const last = history?.[history.length - 1];
      return last ? Math.min(1, Math.max(0, last.current / LED_I_RATED)) : 0;
    }
    return Math.min(1, Math.max(0, i / LED_I_RATED));
  }

  /**
   * Perceived LED brightness 0…1: the MEAN current over the last 20 ms
   * (relative to 20 mA), so a PWM'd LED reads its duty, as the eye sees it.
   * Being a mean, it follows a change over 20 ms — except a change made by a
   * user action (setControl / setPartParam / setDeviceControl), which starts
   * a fresh window for the LEDs it stepped. For the present current alone,
   * use ledBrightnessNow().
   * @param {string} partId
   * @returns {number}
   */
  ledBrightness(partId) {
    const history = this.ledHistory.get(partId);
    if (!history || history.length === 0) return 0;

    const now = this.timeNs;
    let windowStart = now > BRIGHTNESS_WINDOW_NS ? now - BRIGHTNESS_WINDOW_NS : 0n;
    // A user action that stepped this LED starts its window (see
    // _solveForUserAction); at the action's own instant the reading is the
    // present current.
    const floor = this._ledWindowFloor?.get(partId);
    if (floor !== undefined && floor > windowStart) {
      if (floor >= now) return this.ledBrightnessNow(partId);
      windowStart = floor;
    }

    // Find the most recent sample at or before windowStart (the "initial" value
    // for the window), plus all samples within the window.
    let initialCurrent = 0;
    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i].tNs <= windowStart) {
        initialCurrent = history[i].current;
        break;
      }
    }

    // Build the step function over [windowStart, now].
    // Each segment holds a constant current until the next change.
    /** @type {Array<{tNs: bigint, current: number}>} */
    const steps = [];

    // Start of window: either the initial sample's value or 0
    steps.push({ tNs: windowStart, current: initialCurrent });

    // Add all samples within the window
    for (const s of history) {
      if (s.tNs > windowStart && s.tNs <= now) {
        steps.push(s);
      }
    }

    // Integrate the step function
    const windowNs = now - windowStart;
    if (windowNs <= 0n) {
      // Time hasn't advanced — return instantaneous value
      const last = history[history.length - 1];
      return Math.min(1, Math.max(0, last.current / LED_I_RATED));
    }

    let weightedSum = 0;
    for (let i = 0; i < steps.length; i++) {
      const nextT = i + 1 < steps.length ? steps[i + 1].tNs : now;
      const dt = nextT - steps[i].tNs;
      weightedSum += steps[i].current * Number(dt);
    }

    const avgCurrent = weightedSum / Number(windowNs);
    return Math.min(1, Math.max(0, avgCurrent / LED_I_RATED));
  }

  /**
   * @param {string} partId
   * @returns {{hz: number, on: boolean}}
   */
  buzzerTone(partId) {
    // A DRIVEN tone outranks measured edges. Real hardware makes a note with a
    // timer toggling the pin; the program only advances simulated time when it
    // waits, so it cannot emit those edges itself — `set <buzzer> to 440 hz`
    // between two half-second waits would produce two edges, not 440. So
    // setTone() records the oscillation and this reports it, flagged `driven`
    // so a consumer can still tell a modelled note from a measured waveform.
    const driven = this.drivenTones.get(partId);
    if (driven && driven.hz > 0) {
      return {hz: driven.hz, on: this.powered !== false, driven: true, sinceNs: driven.sinceNs};
    }
    // A piezo element keeps its own crossing times (devices/digital-ics.js):
    // it is driven by whatever is across it, not by one MCU pin.
    if (this.partMap?.get(partId)?.kind === 'piezo') {
      return this._piezoTone(this._deviceStates.get(partId)?._edges);
    }
    const kind = this.partMap?.get(partId)?.kind;
    if (kind === 'speaker' || kind === 'earphone') return this._transducerTone(partId);
    const edges = this.buzzerEdges.get(partId);
    if (!edges || edges.length < 2) return this._buzzerDcTone(partId);

    // Measure period from the last two edges
    const last = edges[edges.length - 1];
    const prev = edges[edges.length - 2];
    const halfPeriodNs = Number(last - prev);
    if (halfPeriodNs <= 0) return { hz: 0, on: false };

    // Staleness check: if the last edge is more than 100ms ago,
    // the buzzer has stopped toggling (e.g., after a debug halt).
    // Report as off rather than a meaninglessly low frequency.
    const age = this.timeNs - last;
    if (age > 100_000_000n) return this._buzzerDcTone(partId);

    const hz = 1e9 / (2 * halfPeriodNs); // two edges = one full period
    return { hz, on: true };
  }

  /**
   * A piezo's pitch from its crossing times, which alternate rising and
   * falling. Two neighbours are one HALF-period only at 50 % duty -- a 555 or
   * a Schmitt-gate oscillator is lopsided, and through a series resistor the
   * piezo's own voltage is a lopsided RC wave (lab-nand-pips read 526 Hz for
   * a 567 Hz gate) -- so the period is taken between crossings of the same
   * direction, averaged over up to the last four periods.
   */
  _piezoTone(edges, timing) {
    if (!edges || edges.length < 3) return { hz: 0, on: false };
    const last = edges[edges.length - 1];
    if (expiredAudioCrossings(edges, this.timeNs, timing)) return { hz: 0, on: false };
    const periods = Math.min(AUDIO_PERIODS, Math.floor((edges.length - 1) / 2));
    const spanNs = Number(last - edges[edges.length - 1 - 2 * periods]);
    if (!(spanNs > 0)) return { hz: 0, on: false };
    return { hz: 1e9 * periods / spanNs, on: true };
  }

  /**
   * A loudspeaker's or earphone's sound (src/transducers.js): the pitch of
   * its coil current (same-direction crossings, as for the piezo) and its
   * loudness, `level` = I_rms / I_rated (amplitude follows the current; 1 at
   * rated power, capped at 1), `amps` the RMS of the current's AC part. A
   * crystal earphone is read from its voltage: `level` = V_rms / 1 V.
   */
  _transducerTone(partId) {
    const state = this._deviceStates.get(partId);
    const part = this.partMap.get(partId);
    if (!state || !part) return { hz: 0, on: false, level: 0, amps: 0 };
    const card = state._card ?? transducerCard(part);
    const rms = state.rms ?? 0;
    const level = Math.min(1, card.crystal ? rms : rms / card.ratedAmps);
    const timing = transducerTiming(state._edges ?? []);
    const tone = this._piezoTone(state._edges, timing);
    const amps = card.crystal ? 0 : rms;
    const quiet = { hz: 0, on: false, level: 0, amps, irregularity: 0, noise: false };
    if (!tone.on) return quiet;
    const { irregularity } = timing;
    return { ...tone, level, amps, irregularity, noise: irregularity > NOISE_IRREGULARITY };
  }

  /**
   * The field environment's state (src/fields.js): mains, each field
   * probe's position, each junction's breakdown current and its rms noise
   * current. Null when the circuit has neither.
   */
  fieldReport() {
    return this._fields ? this._fields.report(Number(this.timeNs) / 1e9) : null;
  }

  /**
   * The bench's broadcast environment: the AM stations every antenna picks
   * up (src/radio.js). Each station: `{id, hz, fieldVPerM, depth, audio}`
   * with audio `{type:'tone', hz}`, `{type:'two-tone', hz:[f1, f2], period}`,
   * `{type:'chord', hz:[f1, f2]}` or `{type:'none'}`. An antenna's own
   * `params.stations` override this for that antenna.
   * @param {object[]} stations
   */
  setBroadcast(stations) {
    this._broadcast = normalizeStations(stations);
    if (this._radio) this._radio.setStations(this._broadcast);
    this._notifyChange('world', { key: 'broadcast', value: this._broadcast });
  }

  /** The broadcast environment in force (the default three stations when unset). */
  getBroadcast() {
    return (this._broadcast ?? normalizeStations(DEFAULT_STATIONS)).map(s => ({ ...s }));
  }

  /**
   * The radio front end's state: stations, and per detecting junction the
   * carrier voltage of each station across it and its envelope now. Null
   * when the circuit has no antenna.
   */
  radioReport() {
    return this._radio ? this._radio.report(Number(this.timeNs) / 1e9) : null;
  }

  /** Latched failure of the RF solver while the board is powered. */
  radioFailure() {
    return this.powered ? this._radio?.error ?? null : null;
  }

  /**
   * Per-station RF voltage (V peak) at a net from the last RF solve, e.g.
   * the top of the tuned circuit; null without an antenna or before the
   * first solve.
   * @param {string} netId
   */
  rfVoltage(netId) {
    return this._radio?.netAmplitudes(netId) ?? null;
  }

  /** Re-solve the RF network now, at the last accepted operating point. */
  refreshRadio() {
    if (!this._radio) return null;
    const solution = this._radio._opView ? this._radio._opView(this._mnaCache) : this._mnaCache;
    this._radio.refresh(this, Number(this.timeNs) / 1e9, solution);
    return this.radioReport();
  }

  /** The carrier-frequency AC solve the round-3 phasor front end runs (src/radio.js). */
  _radioSweep(sourceId, freqs, solution, rf, radio) {
    const view = radio.rfView(this._solveParts, this._solveNets);
    return acSweep({
      parts: view.parts,
      nets: view.nets,
      pinSources: this._pinSources(),
      controls: this.controls,
      vcc: this.vcc,
      opVoltages: solution.nodeVoltages,
      opBranchCurrents: currentsIntoTerminals(solution.branchCurrents ?? new Map()),
      opRegions: solution.opampRegions,
      deviceStates: this._deviceStates,
      partTemperatures: this._thermal?.temps ?? null,
      sourceId,
      freqs,
      rf,
    });
  }

  /**
   * The RF network the radio's envelope bands integrate (src/radio.js,
   * src/rf-bands.js): the small-signal assembly at the operating point,
   * without the junctions the bands stamp themselves, as a dense builder.
   */
  _radioSystem(radio, solution, external) {
    const view = radio.rfView(this._solveParts, this._solveNets);
    return acSweep({
      parts: view.parts,
      nets: view.nets,
      pinSources: this._pinSources(),
      controls: this.controls,
      vcc: this.vcc,
      opVoltages: solution.nodeVoltages,
      opBranchCurrents: currentsIntoTerminals(solution.branchCurrents ?? new Map()),
      opRegions: solution.opampRegions,
      deviceStates: this._deviceStates,
      partTemperatures: this._thermal?.temps ?? null,
      sourceId: null,
      freqs: [],
      rf: { external },
      dense: true,
    });
  }


  /**
   * An ACTIVE buzzer has a built-in oscillator: sustained DC across it
   * IS sound (its own doc said so; the implementation demanded MCU
   * edges — audit escalation E2). Rated tone via params.toneHz,
   * datasheet-typical 2400 Hz default.
   */
  _buzzerDcTone(partId) {
    const part = this.partMap.get(partId);
    if (!part || part.kind !== 'buzzer' || !this.powered) return { hz: 0, on: false };
    const netOf = (terminal) => {
      const n = this.nets.find((x) => x.terminals.some((t) => t.part === partId && t.terminal === terminal));
      return n ? n.id : null;
    };
    const v = Math.abs((this.nodeVoltages.get(netOf('a')) ?? 0) - (this.nodeVoltages.get(netOf('b')) ?? 0));
    if (v > 2.0) return { hz: part.params?.toneHz ?? 2400, on: true, dc: true };
    return { hz: 0, on: false };
  }

  /**
   * Seven-segment display brightness: returns brightness for each segment.
   * The display part has terminals: a, b, c, d, e, f, g, dp, common.
   * Each segment is an LED between its terminal and the common terminal.
   *
   * @param {string} partId
   * @returns {{ a: number, b: number, c: number, d: number, e: number, f: number, g: number, dp: number }}
   */
  sevenSegmentBrightness(partId) {
    const result = { a: 0, b: 0, c: 0, d: 0, e: 0, f: 0, g: 0, dp: 0 };
    const segments = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'];
    for (const seg of segments) {
      const ledId = `${partId}_${seg}`;
      result[seg] = this.ledBrightness(ledId);
    }
    return result;
  }

  /**
   * 3-digit seven-segment brightness, one map per digit. The contract for
   * the UI face: index = digit (com0..com2), keys = segments. Built on the
   * same synthetic LEDs the composite expansion creates.
   *
   * @param {string} partId
   * @returns {Array<{ a: number, b: number, c: number, d: number, e: number, f: number, g: number, dp: number }>}
   */
  sevenSeg3Brightness(partId, digits = 3) {
    const segments = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'];
    return Array.from({ length: digits }, (_, digit) => {
      const m = {};
      for (const seg of segments) m[seg] = this.ledBrightness(`${partId}_d${digit}_${seg}`);
      return m;
    });
  }

  /**
   * RGB LED brightness: returns brightness for each channel.
   * The part has terminals: r, g, b, common.
   *
   * @param {string} partId
   * @returns {{ r: number, g: number, b: number }}
   */
  rgbLedBrightness(partId) {
    return {
      r: this.ledBrightness(`${partId}_r`),
      g: this.ledBrightness(`${partId}_g`),
      b: this.ledBrightness(`${partId}_b`),
    };
  }

  /**
   * LED cube voxel brightness: POV-integrated over ~20ms.
   *
   * A voxel is lit when its layer select is active AND its column data
   * bit is active. Polarity is a parameter: 'active-high' (default)
   * means a pin HIGH lights the voxel; 'active-low' means pin LOW does.
   *
   * Returns a flat array of brightness values [0..1] for all voxels,
   * in layer-major order: [layer0_col0, layer0_col1, ..., layer3_col15].
   *
   * @param {string} partId
   * @returns {number[]}
   */
  cubeBrightness(partId) {
    const cube = this._cubes.get(partId);
    if (!cube) return [];

    const { layers, cols, history } = cube;
    const total = layers * cols;
    const result = new Array(total).fill(0);

    const now = this.timeNs;
    const windowStart = now > BRIGHTNESS_WINDOW_NS ? now - BRIGHTNESS_WINDOW_NS : 0n;
    const windowNs = now - windowStart;
    if (windowNs <= 0n) return result;

    // Find initial state before window
    let initialMask = 0n;
    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i].tNs <= windowStart) {
        initialMask = history[i].litMask;
        break;
      }
    }

    // Build step function over the window
    /** @type {Array<{tNs: bigint, mask: bigint}>} */
    const steps = [{ tNs: windowStart, mask: initialMask }];
    for (const s of history) {
      if (s.tNs > windowStart && s.tNs <= now) {
        steps.push({ tNs: s.tNs, mask: s.litMask });
      }
    }

    // Integrate each voxel's lit time
    for (let i = 0; i < steps.length; i++) {
      const nextT = i + 1 < steps.length ? steps[i + 1].tNs : now;
      const dt = Number(nextT - steps[i].tNs);
      const mask = steps[i].mask;

      for (let v = 0; v < total; v++) {
        if ((mask >> BigInt(v)) & 1n) {
          result[v] += dt;
        }
      }
    }

    // Normalize to 0..1
    const windowF = Number(windowNs);
    for (let v = 0; v < total; v++) {
      result[v] = Math.min(1, result[v] / windowF);
    }

    return result;
  }

  /**
   * Update cube voxel state from current pin states.
   * Called from advanceTo after pin state changes.
   * @param {string} partId
   */
  _updateCube(partId) {
    const cube = this._cubes.get(partId);
    if (!cube) return;

    const part = this.partMap.get(partId);
    if (!part) return;

    const { layers, cols, polarity, history } = cube;
    const activeHigh = polarity !== 'active-low';

    // Read select and data pin states from the part's params
    const selectPins = /** @type {string[]} */ (part.params.selectPins ?? []);
    const dataPins = /** @type {string[]} */ (part.params.dataPins ?? []);

    let litMask = 0n;

    for (let layer = 0; layer < layers && layer < selectPins.length; layer++) {
      const selState = this.pinStates.get(String(selectPins[layer]).toLowerCase());
      if (!selState) continue;

      const selActive = activeHigh ? selState.driveHigh : !selState.driveHigh;
      if (!selActive) continue;

      for (let col = 0; col < cols && col < dataPins.length; col++) {
        const dataState = this.pinStates.get(String(dataPins[col]).toLowerCase());
        if (!dataState) continue;

        const dataActive = activeHigh ? dataState.driveHigh : !dataState.driveHigh;
        if (dataActive) {
          litMask |= 1n << BigInt(layer * cols + col);
        }
      }
    }

    // Record only if changed
    const last = history.length > 0 ? history[history.length - 1] : null;
    if (!last || last.litMask !== litMask) {
      history.push({ tNs: this.timeNs, litMask });

      // Prune when large
      if (history.length > 200) {
        const windowStart = this.timeNs > BRIGHTNESS_WINDOW_NS
          ? this.timeNs - BRIGHTNESS_WINDOW_NS : 0n;
        let keepIdx = -1;
        for (let i = history.length - 1; i >= 0; i--) {
          if (history[i].tNs <= windowStart) { keepIdx = i; break; }
        }
        if (keepIdx > 0) history.splice(0, keepIdx);
      }
    }
  }

  // ─── Boundary B: user interaction ────────────────────────────────────────

  /**
   * @param {string} partId
   * @param {number} value
   */
  setControl(partId, value) {
    const prev = this.controls.get(partId);
    this.controls.set(partId, value);
    this._scheduleBounce(partId, prev, value);
    // A field probe's knob is a hand moving: it starts now (src/fields.js).
    this._fields?.onControl(partId, value, Number(this.timeNs) / 1e9);
    // Keep the new setting for reset. Re-solving a failed transient here
    // uses invalid history and can stall the editor while fixing a switch.
    const controlledPart = this.parts?.find((p) => p.id === partId);
    const preserveReactiveState = controlledPart
      && ['potentiometer', 'ldr', 'ntc', 'vsource', 'isource', 'vcc', 'battery'].includes(controlledPart.kind);
    if (!this._transientAccuracyUnmet) this._solveForUserAction({ preserveReactiveState });
    this._notifyChange('control', { partId, value });
  }

  /**
   * CONTACT BOUNCE (params.bounceMs on a button or switch). A real contact
   * hits, rebounds and hits again a few times within milliseconds before it
   * rests, so a counter clocked straight from a button counts several steps
   * per press. When a contact's control changes and its params.bounceMs is
   * positive, the new state takes effect at once (first touch / first
   * separation) and `bounces` (default 4; half as many on release, at least
   * one) brief reversals follow inside bounceMs. Their times come from a
   * seeded PRNG (params.bounceSeed, else a hash of the part id) advanced per
   * change, so a run reproduces exactly; later rebounds come sooner after
   * each other and are shorter, as the spring's energy dies away. The
   * reversals are scheduled on the board clock (_earliestDeviceDeadline) and
   * applied at their exact instants; a contact without bounceMs switches once.
   */
  _scheduleBounce(partId, prev, value) {
    const part = this.parts?.find((p) => p.id === partId);
    if (!part || (part.kind !== 'button' && part.kind !== 'switch')) return;
    const bounceMs = Number(part.params?.bounceMs);
    const closedNow = Number(value) >= 0.5;
    const closedBefore = Number(prev) >= 0.5;
    this._bounces?.delete(partId);
    if (!(bounceMs > 0) || closedNow === closedBefore) return;
    const nPress = Math.max(0, Math.round(Number(part.params?.bounces ?? 4)));
    const n = closedNow ? nPress : Math.max(nPress > 0 ? 1 : 0, Math.floor(nPress / 2));
    if (!n) return;
    this._bounceCount ??= new Map();
    const k = (this._bounceCount.get(partId) ?? 0) + 1;
    this._bounceCount.set(partId, k);
    let seed = Number.isFinite(Number(part.params?.bounceSeed)) ? Number(part.params.bounceSeed) >>> 0 : 0;
    if (!part.params?.bounceSeed && part.params?.bounceSeed !== 0) for (const ch of String(partId)) seed = Math.imul(seed ^ ch.charCodeAt(0), 2654435761) >>> 0;
    let st = (seed + Math.imul(k, 0x9e3779b9)) >>> 0;
    const rand = () => { // mulberry32
      st = (st + 0x6d2b79f5) >>> 0;
      let x = st;
      x = Math.imul(x ^ (x >>> 15), x | 1);
      x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
    // Gaps between successive events shrink geometrically (ratio 0.6) and
    // carry +-30 % jitter; the whole run is scaled to end inside bounceMs.
    const raw = [];
    for (let i = 0; i < 2 * n; i++) raw.push(Math.pow(0.6, Math.floor(i / 2)) * (i % 2 ? 0.35 : 1) * (0.7 + 0.6 * rand()));
    const total = raw.reduce((a, b) => a + b, 0);
    const spanNs = bounceMs * 1e6 * 0.95;
    const t0 = BigInt(this.timeNs);
    const events = [];
    let acc = 0;
    for (let i = 0; i < raw.length; i++) {
      acc += raw[i] / total * spanNs;
      // even i: the contact springs back (reverses), odd i: it lands again
      events.push({ tNs: t0 + BigInt(Math.max(1, Math.round(acc))), value: i % 2 === 0 ? (closedNow ? 0 : 1) : (closedNow ? 1 : 0) });
    }
    (this._bounces ??= new Map()).set(partId, events);
  }

  /** The next scheduled contact-bounce instant in (afterNs, beforeNs], or null. */
  _nextBounceNs(afterNs, beforeNs) {
    if (!this._bounces?.size) return null;
    let best = null;
    for (const events of this._bounces.values()) {
      for (const e of events) {
        if (e.tNs > afterNs && e.tNs <= beforeNs && (best === null || e.tNs < best)) best = e.tNs;
        if (e.tNs > afterNs) break;
      }
    }
    return best;
  }

  /** Apply every bounce event due at or before tNs; true when a contact moved. */
  _applyBounces(tNs) {
    if (!this._bounces?.size) return false;
    let moved = false;
    for (const [id, events] of this._bounces) {
      while (events.length && events[0].tNs <= tNs) {
        const e = events.shift();
        if (this.controls.get(id) !== e.value) { this.controls.set(id, e.value); moved = true; }
      }
      if (!events.length) this._bounces.delete(id);
    }
    return moved;
  }

  /**
   * Re-solve after a USER action (a control, a part parameter, a device
   * verb) and make the LED read surface see it at once.
   *
   * ledBrightness() is a 20 ms windowed mean — right for PWM, where it is what
   * the eye sees — but a button press is not PWM. Two things made it lag: this
   * path never recorded the new LED current (setPin always did), so the whole
   * interval up to the next advance was integrated at the OLD current; and an
   * LED stepped by the press kept 20 ms of pre-press history in its mean. An
   * LED whose current the action changed now starts a fresh window at the
   * action's instant; LEDs it did not touch (a PWM'd one elsewhere on the
   * bench) keep theirs.
   */
  _solveForUserAction(options = {}) {
    const before = new Map(this.ledCurrents);
    let preserved = false;
    if (options.preserveReactiveState === true && this._liveReactiveStateActive()) {
      preserved = this._solvePreservingReactiveState();
    }
    if (!preserved) this._solve();
    const untouched = new Map();
    for (const [id, i] of this.ledCurrents) {
      const was = before.get(id) ?? 0;
      if (ledStepped(was, i)) {
        (this._ledWindowFloor ??= new Map()).set(id, this.timeNs);
      } else {
        untouched.set(id, was);
      }
    }
    // The event solve holds the devices' own charge (mna.js, parasiticHold),
    // so a transistor the action switches moves its LED nanoseconds into the
    // transient rather than at the event itself. An LED that steps within
    // LED_ACTION_GRACE_SEC of the action counts as stepped BY it (see accept
    // in _integrateTransientMNA), as it did when the event solve moved it.
    this._ledActionWatch = untouched.size ? { tNs: this.timeNs, before: untouched } : null;
    this._recordLedSamples();
  }

  /** Any stored reactive energy or live transient history to preserve? @private */
  _liveReactiveStateActive() {
    if (!this._hasReactive()) return false;
    if (this._trapValid || this.capCurrents.size || this.inductorVoltages.size) return true;
    for (const v of this.capVoltages.values()) if (v !== 0) return true;
    for (const v of this.inductorCurrents.values()) if (v !== 0) return true;
    return this.timeNs > 0n;
  }

  /**
   * Re-solve after an analog parameter/control edit WITHOUT resetting the
   * stored reactive state: capacitor voltages and inductor currents are held
   * as constraints at this instant, so a slider edit changes the surrounding
   * network rather than injecting a spurious reset spike. Returns false when
   * the constrained instant solve cannot converge, letting the caller fall
   * back to the ordinary event path.
   * @private
   */
  _solvePreservingReactiveState() {
    if (!this.powered) return false;
    this._solveDirty = false;
    this._digitalOverlay.clear();
    this._syncDeviceGpioDrives();
    const capVs = new Map(this.capVoltages);
    const indIs = new Map(this.inductorCurrents);
    const options = {
      powerOff: false,
      temperatureC: this.temperatureC,
      partTemperatures: this._thermal?.temps,
      capVoltages: capVs,
      holdInductorCurrents: indIs,
      tSeconds: Number(this.timeNs) / 1e9,
      deviceStates: this._deviceStates,
      qualifiedSources: this._qualifiedSources(),
      nonlinearGuess: this.nodeVoltages?.size ? this.nodeVoltages : undefined,
      opampRegionsGuess: this._mnaCache?.opampRegions,
      newtonSeed: this._newtonSeed ?? undefined,
    };
    let result;
    try {
      result = this._solveLiveMNA(this._pinSources(), options);
    } catch { return false; }
    if (!result || result.converged !== true || !(result.nodeVoltages instanceof Map)) return false;
    const adoptPreserved = (res) => {
      this.nodeVoltages = new Map(res.nodeVoltages);
      for (const part of this.parts) {
        if (part.kind !== 'led') continue;
        const c = res.branchCurrents?.get(part.id);
        this.ledCurrents.set(part.id, Math.max(0, c ? -(c.get('anode') ?? 0) : 0));
      }
      this._mnaCache = res;
      this._liveSolveError = null;
      this._lastSolveConverged = true;
      if (res.newtonState) this._newtonSeed = res.newtonState;
    };
    adoptPreserved(result);
    // Device models still see the edit (e.g. an enable/supply control can
    // refuse a prebiased restart). Re-solve the constrained instant if a
    // device drive moves, without touching the stored reactive state.
    for (let round = 0; round < 10; round++) {
      const devices = this._deviceStates.size > 0 || this._shiftRegisters.size > 0
        ? this._updateDevices() : false;
      const optical = this._optics ? this._optics.observe(result, this._opticalTempOf()) : false;
      if (!devices && !optical) break;
      const next = this._solveLiveMNA(this._pinSources(), {
        ...options,
        nonlinearGuess: this.nodeVoltages?.size ? this.nodeVoltages : undefined,
        opampRegionsGuess: result.opampRegions,
      });
      if (!next || next.converged !== true || !(next.nodeVoltages instanceof Map)) return false;
      result = next;
      adoptPreserved(result);
    }
    // Stored V_C and I_L are retained verbatim; only method history is
    // restarted so the next accepted step uses the new network without a
    // discontinuity artefact from the pre-edit derivative history.
    this._trapValid = false;
    this.capCurrents = new Map();
    this.inductorVoltages = new Map();
    this._capVoltagesPrev = new Map();
    this._inductorCurrentsPrev = new Map();
    this._gearPrevDtSec = null;
    return true;
  }

  /**
   * An accepted transient step at `atSec`, while a user action is being
   * watched: an LED whose current stepped since the action, within
   * LED_ACTION_GRACE_SEC of it, takes the action's instant as its window
   * start and its new current from that instant on (ledBrightness).
   */
  _watchLedsAfterAction(atSec, res) {
    const watch = this._ledActionWatch;
    if (!watch) return;
    const t0 = Number(watch.tNs) / 1e9;
    if (atSec > t0 + LED_ACTION_GRACE_SEC) { this._ledActionWatch = null; return; }
    for (const [id, was] of watch.before) {
      const c = res?.branchCurrents?.get(id);
      const i = Math.max(0, c ? -(c.get('anode') ?? 0) : 0);
      if (!ledStepped(was, i)) continue;
      watch.before.delete(id);
      (this._ledWindowFloor ??= new Map()).set(id, watch.tNs);
      const history = this.ledHistory.get(id);
      if (!history) continue;
      const last = history[history.length - 1];
      if (last && last.tNs === watch.tNs) last.current = i;
      else if (!last || last.tNs < watch.tNs) history.push({ tNs: watch.tNs, current: i });
    }
    if (!watch.before.size) this._ledActionWatch = null;
  }

  /**
   * Give every contact control its AUTHORED starting position. A `switch`
   * or `button` had no way to start closed: its control channel defaulted to
   * open and nothing read its params, so a circuit that needs a closed
   * contact at t = 0 had to be followed by a setControl call. The params
   * `closed` (switch) / `pressed` (button) — either name on either kind,
   * true/false or 1/0 — now seed the control when no value is set yet; a
   * later setControl (or a restored snapshot's value) always wins. A
   * slide_switch seeds from its `position` param the same way.
   */
  _seedInitialControls() {
    for (const p of this.parts ?? []) {
      if (this.controls.has(p.id)) continue;
      if (p.kind === 'switch' || p.kind === 'button') {
        const authored = p.params?.closed ?? p.params?.pressed;
        if (authored === undefined || authored === null) continue;
        // validateNetlist has already refused anything but true/false/1/0.
        if (authored === true || authored === 1) this.controls.set(p.id, 1);
      }
    }
  }

  /**
   * Boundary B: high-level device intent — the write counterpart of
   * getDeviceState() (spec-updates/set-device-control.md). Routes to the
   * device model's optional `control(part, state, verb, value)` hook;
   * `verb === 'state'` falls back to the plain control channel. Refusals
   * return false AND surface in getWarnings() — the devices extension
   * called this method for months while no board defined it, so every
   * actuator block was a silent no-op; silence is not an option twice.
   *
   * @param {string} partId
   * @param {string} verb
   * @param {*} value
   * @returns {boolean} true if a device accepted the verb
   */
  setDeviceControl(partId, verb, value) {
    const part = this.parts.find(p => p.id === partId);
    if (!part) {
      this._recordRefusedControl(partId, verb, 'no such part');
      return false;
    }
    // A motor's speed and a servo's angle are what the MCU pin that drives
    // the part says, so the intent is carried out ON THAT PIN, as a PWM the
    // board switches (setPwm) — one mechanism with analogWrite and the
    // emulated timers, which every consumer already reads (spec-updates/
    // set-pwm.md, "Actuator intent").
    if (DRIVEN_MOTOR_KINDS.has(part.kind) && verb === 'speed') return this._motorSpeed(part, value);
    if (DRIVEN_MOTOR_KINDS.has(part.kind) && verb === 'direction') return this._motorDirection(part, value);
    const model = getDevice(part.kind);
    const state = this._deviceStates.get(partId);
    if (part.kind === 'servo' && verb === 'angle' && state) this._servoPulse(part, state, value);
    if (model && model.control && state) {
      let handled = false;
      try {
        handled = model.control(part, state, verb, value) === true;
      } catch (err) {
        this._recordRefusedControl(partId, verb, String(err?.message ?? err));
        return false;
      }
      if (handled) {
        this._solveForUserAction();
        this._notifyChange('deviceControl', { partId, verb });
        return true;
      }
    }
    // Plain on/off intent maps to the existing control channel — the same
    // semantics setControl has always had (buzzer enable, switch state).
    if (verb === 'state' && typeof value === 'number') {
      this.setControl(partId, value);
      return true;
    }
    this._recordRefusedControl(partId, verb,
      `"${part.kind}" has no simulator action for this`);
    return false;
  }

  /**
   * The MCU pins that drive a part, found by walking its nets.
   *
   * From each named terminal of `part`, the walk crosses nets and the parts on
   * them — a base resistor, a driver transistor, an H-bridge — up to `maxHops`
   * parts deep, and collects every MCU-surface terminal it reaches (the bare
   * `mcu` body or any `gpioFollowsPinStates` board). A power rail stops it: a
   * net holding a supply or ground, or an MCU power pin, is shared by
   * everything and says nothing about who drives this part.
   *
   * Each hit carries `enable`: whether the net it was found on also holds an
   * enable-named terminal (EN/ENA/ENB/EN1/EN12/PWM), the pin an H-bridge takes
   * its speed from.
   *
   * @param {object} part
   * @param {string[]} terminals where to start
   * @param {number} [maxHops]
   * @returns {Array<{pin: string, enable: boolean}>} unique by pin
   */
  _mcuPinsDriving(part, terminals, maxHops = 3) {
    const RAIL_KINDS = /^(vcc|gnd|ground|battery|power|power_supply|dc_supply|supply|vsource|dc_source|coin_cell)$/i;
    const POWER_PIN = /^(vcc|vdd|vss|gnd|5v|3v3|3\.3v|3v|vin|vbus|vsys|aref|ioref|reset|rst)$/i;
    const ENABLE = /^(en|ena|enb|en\d+|enable|pwm)$/i;
    const isSurface = (p) => p.kind === 'mcu' || !!getDevice(p.kind)?.gpioFollowsPinStates;
    const isRail = (net) => net.terminals.some((t) => {
      const p = this.partMap.get(t.part);
      if (!p) return false;
      if (RAIL_KINDS.test(p.kind)) return true;
      return isSurface(p) && POWER_PIN.test(String(t.terminal));
    });
    // The DRAWN netlist, not the solver view: the solver moves an expanded
    // motor's 'a' onto a hidden winding net, which no MCU pin is on.
    const netOf = new Map();
    for (const net of this.nets) {
      for (const t of net.terminals) netOf.set(`${t.part}\0${t.terminal}`, net.id);
    }
    const hits = new Map();
    const seenParts = new Set([part.id]);
    const seenNets = new Set();
    let frontier = terminals.map((terminal) => netOf.get(`${part.id}\0${terminal}`)).filter(Boolean);
    for (let depth = 0; depth <= maxHops && frontier.length; depth++) {
      const next = [];
      for (const netId of frontier) {
        if (seenNets.has(netId)) continue;
        seenNets.add(netId);
        const net = this.netMap.get(netId);
        if (!net || isRail(net)) continue;
        const enable = net.terminals.some((t) => ENABLE.test(String(t.terminal))
          && !isSurface(this.partMap.get(t.part) || {}));
        for (const t of net.terminals) {
          const p = this.partMap.get(t.part);
          if (!p) continue;
          if (isSurface(p)) {
            const pin = String(t.terminal);
            const prev = hits.get(pin.toLowerCase());
            hits.set(pin.toLowerCase(), { pin, enable: enable || !!prev?.enable });
            continue;
          }
          if (seenParts.has(p.id) || depth === maxHops) continue;
          seenParts.add(p.id);
          for (const other of p.terminals || []) {
            const n = netOf.get(`${p.id}\0${other}`);
            if (n && !seenNets.has(n)) next.push(n);
          }
        }
      }
      frontier = next;
    }
    return [...hits.values()];
  }

  /**
   * Run a single HC-SR04 transaction for a host-executed program. The
   * module's deadlines indicate when to sample the actual MCU input.
   * Native CPU emulators clock the same pins themselves.
   * @returns {number|null} echo pulse width in microseconds, or no echo
   */
  measureUltrasonic(partId, declaredPins) {
    if (!this.powered || this._externalClock) return null;
    const fromWire = (part, role) => {
      // The echo may pass through a resistor divider for a 3.3 V input.
      const pins = this._mcuPinsDriving(part, [role], role === 'echo' ? 1 : 0);
      return pins.length === 1 ? pins[0].pin : null;
    };
    const matchesPin = (actual, declared) =>
      actual != null && (declared == null || actual.toLowerCase() === declared.toLowerCase());
    const sensors = this.parts.filter(part => part.kind === 'ultrasonic');
    const named = sensors.find(part => part.id === partId || part.declName === partId);
    const candidates = named ? [named] : declaredPins ? sensors : [];
    const wired = candidates.map(part => ({
      part, trig: fromWire(part, 'trig'), echo: fromWire(part, 'echo'),
    })).filter(({ trig, echo }) => trig !== echo
      && matchesPin(trig, declaredPins?.trig) && matchesPin(echo, declaredPins?.echo));
    if (wired.length !== 1) return null;
    const { part, trig, echo } = wired[0];
    const state = this.getDeviceState(part.id);
    if (!state) return null;
    const start = this.getTime();
    if (state._sampledNs != null && start - state._sampledNs < 60_000_000n) return state._sampledEchoUs;

    this.setPin(echo, 'input', false);
    this.setPin(trig, 'pushpull', false);
    this.advanceTo(start + 2_000n);
    this.setPin(trig, 'pushpull', true);
    this.advanceTo(start + 12_000n);
    this.setPin(trig, 'pushpull', false);

    const timeout = start + 30_000_000n;
    let width = null;
    if (state._wakeNs > this.getTime() && state._wakeNs < timeout) {
      this.advanceTo(state._wakeNs);
      const rise = this.getTime();
      if (this.readPin(echo) && state._wakeNs > rise && state._wakeNs <= timeout) {
        this.advanceTo(state._wakeNs);
        if (!this.readPin(echo)) width = Number(this.getTime() - rise) / 1000;
      }
    }
    if (width === null) this.advanceTo(timeout);
    state._sampledNs = start;
    state._sampledEchoUs = width;
    return width;
  }

  /**
   * The one MCU pin that drives `part`, or null with the reason recorded.
   * Several candidates narrow to those on an enable net; still several is
   * refused by name rather than guessed.
   * @returns {string|null}
   */
  _drivingPin(part, terminals, verb) {
    let pins = this._mcuPinsDriving(part, terminals);
    if (pins.length > 1 && pins.some((p) => p.enable)) pins = pins.filter((p) => p.enable);
    if (pins.length === 1) return pins[0].pin;
    this._recordRefusedControl(part.id, verb, pins.length
      ? `driven by several MCU pins (${pins.map((p) => p.pin).join(', ')}); drive one of them`
      : 'no MCU pin drives it');
    return null;
  }

  /**
   * `set motor speed to N`: N % duty (0..100, clamped — the C and MicroPython
   * drivers' clamp) on the pin that drives the motor, switched by the board.
   * The motor integrates its torque over the real on/off intervals, so its
   * speed follows the duty exactly as it does under analogWrite.
   */
  _motorSpeed(part, value) {
    const pct = Number(value);
    if (!Number.isFinite(pct)) {
      this._recordRefusedControl(part.id, 'speed', `${value} is not a speed`);
      return false;
    }
    const duty = Math.max(0, Math.min(100, pct));
    const bridge = this._motorBridge(part);
    if (bridge) {
      const intent = this._motorIntentOf(part.id);
      intent.duty = duty;
      const ok = this._applyBridge(part, bridge, intent, 'speed');
      if (ok) this._notifyChange('deviceControl', { partId: part.id, verb: 'speed' });
      return ok;
    }
    const pin = this._drivingPin(part, ['a', 'b'], 'speed');
    if (!pin) return false;
    const ok = this.setPwm(pin, duty);
    if (ok) this._notifyChange('deviceControl', { partId: part.id, verb: 'speed' });
    return ok;
  }

  /**
   * `set motor direction to D` (forward | reverse | brake | coast).
   *
   * A direction is a property of the DRIVER, not of the motor: only a motor
   * whose two leads sit on one H-bridge channel's outputs can be reversed.
   * The board finds that channel (an `h_bridge`, which the L293D and KiCad's
   * L298 map onto), the MCU pins on its IN pins and, if driven, its EN pin,
   * and sets them by the L293D truth table — forward drives the input whose
   * output carries the motor's `a` lead high and the other low, reverse the
   * opposite, brake both high (EN high), coast drops EN. The speed is a PWM
   * on the active input with the other low and EN held high (sign-magnitude
   * drive, braking between pulses), so a direction change moves the PWM to
   * the other input. A program that drives the inputs itself and only sets a
   * speed keeps its inputs, and the speed is a PWM on EN (B5's route).
   *
   * What it cannot drive is refused by name, never guessed: a motor on ONE
   * MCU pin (a single transistor, or the pin itself) turns one way only, so
   * reverse and brake are refused there and forward is accepted as already
   * true; a bridge whose IN pins are not both MCU pins cannot be steered;
   * coast needs an MCU pin on EN (with EN tied high, both inputs low is a
   * brake, not a coast).
   */
  _motorDirection(part, value) {
    const dir = String(value).trim().toLowerCase();
    if (!MOTOR_DIRECTIONS.has(dir)) {
      this._recordRefusedControl(part.id, 'direction',
        `"${value}" is not a direction (forward, reverse, brake or coast)`);
      return false;
    }
    const bridge = this._motorBridge(part);
    if (!bridge) {
      const pins = this._mcuPinsDriving(part, ['a', 'b']);
      if (pins.length === 1) {
        if (dir === 'forward') return true;
        this._recordRefusedControl(part.id, 'direction',
          `driven by one MCU pin (${pins[0].pin}) through a single switch, which turns it one way only; ` +
          `${dir} needs an H-bridge (an L293D) between the pins and the motor`);
        return false;
      }
      this._recordRefusedControl(part.id, 'direction', pins.length
        ? `driven by several MCU pins (${pins.map((p) => p.pin).join(', ')}) but not through one H-bridge channel`
        : 'no MCU pin drives it');
      return false;
    }
    const intent = this._motorIntentOf(part.id);
    const prev = intent.dir;
    intent.dir = dir;
    const ok = this._applyBridge(part, bridge, intent, 'direction');
    if (!ok) intent.dir = prev;
    else this._notifyChange('deviceControl', { partId: part.id, verb: 'direction' });
    return ok;
  }

  /** The motor's last commanded speed and direction (the bridge's state). */
  _motorIntentOf(partId) {
    if (!this._motorIntents) this._motorIntents = new Map();
    let intent = this._motorIntents.get(partId);
    if (!intent) { intent = { duty: null, dir: null }; this._motorIntents.set(partId, intent); }
    return intent;
  }

  /**
   * The H-bridge channel whose two outputs carry this motor's two leads, with
   * the MCU pin on each of its control inputs (null where none drives it), or
   * null when the motor is not across one channel. `inA` is the input whose
   * output is on the motor's `a` lead, so forward is always inA high.
   */
  _motorBridge(part) {
    const netOf = new Map();
    for (const net of this.nets) {
      for (const t of net.terminals) netOf.set(`${t.part}\0${t.terminal}`, net.id);
    }
    const netA = netOf.get(`${part.id}\0a`);
    const netB = netOf.get(`${part.id}\0b`);
    if (!netA || !netB || netA === netB) return null;
    for (const bridge of this.parts) {
      if (bridge.kind !== 'h_bridge') continue;
      for (const ch of H_BRIDGE_CHANNELS) {
        const o1 = netOf.get(`${bridge.id}\0${ch.outs[0]}`);
        const o2 = netOf.get(`${bridge.id}\0${ch.outs[1]}`);
        let inA, inB;
        if (o1 === netA && o2 === netB) [inA, inB] = ch.ins;
        else if (o1 === netB && o2 === netA) [inB, inA] = ch.ins;
        else continue;
        const one = (terminal) => {
          const hits = this._mcuPinsDriving(bridge, [terminal], 1);
          return hits.length === 1 ? hits[0].pin : null;
        };
        return {
          bridge, terminals: { en: ch.en, inA, inB },
          pins: { en: one(ch.en), inA: one(inA), inB: one(inB) },
        };
      }
    }
    return null;
  }

  /**
   * Put a motor's speed and direction onto its H-bridge's MCU pins (see
   * _motorDirection for the table). Returns false, with the reason recorded,
   * when the pins this needs are not MCU pins.
   */
  _applyBridge(part, bridge, intent, verb) {
    const { pins, terminals, bridge: br } = bridge;
    const dir = intent.dir ?? 'forward';
    const duty = intent.duty;
    const name = (t) => `${br.id}.${t.toUpperCase()}`;
    const level = (pin, high) => this.setPin(pin, 'pushpull', high);
    const steer = pins.inA && pins.inB;
    if (verb === 'direction' && !steer) {
      const missing = [['inA', terminals.inA], ['inB', terminals.inB]]
        .filter(([k]) => !pins[k]).map(([, t]) => name(t));
      this._recordRefusedControl(part.id, 'direction',
        `${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not driven by an MCU pin, so the bridge cannot be steered`);
      return false;
    }
    if (dir === 'coast') {
      if (!pins.en) {
        this._recordRefusedControl(part.id, verb,
          `${name(terminals.en)} is not driven by an MCU pin, so the bridge cannot release the motor (both inputs low brakes it)`);
        return false;
      }
      level(pins.en, false);
      return true;
    }
    if (dir === 'brake') {
      if (!steer) return this._refuseUnsteered(part, verb, bridge);
      if (pins.en) level(pins.en, true);
      level(pins.inA, true);
      level(pins.inB, true);
      return true;
    }
    const active = dir === 'reverse' ? pins.inB : pins.inA;
    const idle = dir === 'reverse' ? pins.inA : pins.inB;
    // A program that drives the inputs itself and never named a direction
    // keeps them: the speed then goes where B5 put it, a PWM on EN.
    const programSteers = intent.dir === null && steer
      && (this.pinStates.has(active.toLowerCase()) || this.pinStates.has(idle.toLowerCase()));
    if (programSteers || !steer) {
      if (!pins.en) return this._refuseUnsteered(part, verb, bridge);
      return duty !== null ? this.setPwm(pins.en, duty) : true;
    }
    // Sign-magnitude: EN held on, the speed a PWM on the active input, the
    // other input low, so between pulses both outputs sit low and the
    // winding current recirculates through the low side (a brake), never
    // through the clamp diodes. Measured on the L293D bench, 10 ms at 50 %:
    // 207-273 integrator attempts (0.2-0.3 s) this way, 6712-7005 (4.8-5.5 s)
    // with the same duty on EN, where every pulse commutates the diodes.
    if (pins.en) level(pins.en, true);
    level(idle, false);
    return this.setPwm(active, duty ?? 100);
  }

  _refuseUnsteered(part, verb, bridge) {
    this._recordRefusedControl(part.id, verb,
      `neither ${bridge.bridge.id}.EN nor both of its inputs are driven by MCU pins`);
    return false;
  }

  /**
   * `set servo angle to N`, on a servo an MCU pin drives: the 50 Hz frame
   * whose pulse THIS servo decodes to N degrees (its own minPulseUs /
   * maxPulseUs / maxAngle), so the horn moves by the same decode an emulated
   * timer's pulses go through and the canvas sees a signal. The target is
   * still set directly by the model's control hook, as before, so a servo no
   * pin drives (a bench with the signal left open) keeps working.
   */
  _servoPulse(part, state, value) {
    const deg = Number(value);
    if (!Number.isFinite(deg)) return;
    const pin = this._mcuPinsDriving(part, ['signal']);
    if (pin.length !== 1) return;
    const cal = servoCalibration(part);
    const a = Math.max(0, Math.min(cal.maxAngle, deg));
    this.setPwm(pin[0].pin, 0, {
      hz: 50, pulseUs: cal.minPulseUs + (a / cal.maxAngle) * (cal.maxPulseUs - cal.minPulseUs),
    });
  }

  /** @param {string} partId @param {string} verb @param {string} why */
  _recordRefusedControl(partId, verb, why) {
    if (!this._refusedControls) this._refusedControls = new Map();
    const key = `${partId}\0${verb}`;
    const cur = this._refusedControls.get(key);
    if (cur) { cur.count++; return; }
    if (this._refusedControls.size >= 20) return; // bounded; first 20 shapes
    this._refusedControls.set(key, { partId, verb, why, count: 1 });
  }

  /**
   * Set a named parameter on a part's params object.
   * Used by the environment-stimulus extension to inject world conditions
   * (temperature, humidity, magnetic field, etc.) into device models.
   * @param {string} partId
   * @param {string} param - Parameter name (e.g. 'temperature', 'field')
   * @param {*} value
   */
  setPartParam(partId, param, value) {
    const part = this.parts.find(p => p.id === partId);
    if (!part) return;
    const constrained = this._meterWatches.size ? this._sourceConstrainedInductorDirect() : null;
    if (constrained && (partId===constrained.source.id || partId===constrained.inductor.id)) {
      // Parameter jumps can imply ideal-inductor impulses; do not invent an
      // integral for them or rewrite already observed intervals retroactively.
      for (const w of this._meterWatches.values()) w.failure='source-constrained-inductor-parameter-edit-unqualified';
    }
    if (!part.params) part.params = {};
    part.params[param] = value;
    // Keep the solver-owned copies (and scope-load base) in step without
    // rebuilding the topology, so reactive state survives the parameter edit.
    for (const view of [this._solveParts, this._scopeBaseParts]) {
      for (const target of view ?? []) {
        if (target.id !== partId || target === part) continue;
        if (!target.params) target.params = {};
        target.params[param] = value;
      }
    }
    this._autoTmaxCache = null;
    const state = this._deviceStates.get(partId);
    if (state) getDevice(part.kind)?.onParamChange?.(part, state, param);
    if (part.kind === 'function_gen') this._syncFunctionGen(part, param, value);
    this._solveForUserAction({ preserveReactiveState: true });
    this._notifyChange('param', { partId, param, value });
  }

  /**
   * Get a named parameter from a part's params object.
   * @param {string} partId
   * @param {string} param
   * @returns {*}
   */
  getPartParam(partId, param) {
    const part = this.parts.find(p => p.id === partId);
    return part?.params?.[param];
  }

  /**
   * @param {boolean} on
   */
  /**
   * Bench temperature in celsius (E2.2). Default 25. Consumers: every
   * silicon junction's forward drop (−2 mV/°C — diode, LED, zener
   * forward, BJT Vbe) and the TMP36's default reading. A part whose
   * user-set param already fixes the quantity (params.tempC on a TMP36,
   * an explicit control) is NOT overridden.
   * @param {number} celsius
   */
  setTemperature(celsius) {
    const t = Number(celsius);
    if (!Number.isFinite(t)) return;
    if (t === this.temperatureC) return;
    // The world notifies every board sharing it (this one included), which
    // re-solves and emits 'temperature' (see setWorld).
    this.temperatureC = t;
  }

  /** Bench temperature in °C: the world's temperatureC at this board's sim time. */
  get temperatureC() {
    return this._world.get('temperatureC', Number(this.timeNs) / 1e9);
  }

  set temperatureC(celsius) {
    this._world.set('temperatureC', celsius);
  }

  /** @returns {import('./world.js').World} */
  get world() { return this._world; }

  /**
   * Make this board read `world` (src/world.js). Boards in one project share
   * one world: every board sharing it re-solves and is notified when any of
   * them (or the world itself) changes a value.
   * @param {import('./world.js').World} world
   */
  setWorld(world) {
    if (!world || typeof world.get !== 'function' || typeof world.subscribe !== 'function') {
      throw new Error('setWorld needs a World (src/world.js)');
    }
    if (world === this._world) return;
    const before = this._world ? this.temperatureC : null;
    this._worldUnsubscribe?.();
    this._world = world;
    this._worldUnsubscribe = world.subscribe((key, value) => this._onWorldChange(key, value));
    if (before !== null) {
      this._solve();
      this._notifyChange('world', { key: null, value: null });
    }
  }

  /**
   * Bench positions for parts (step 2, docs/WORLD.md): the circuit
   * designer's layout coordinates, handed over by the host because the
   * engine netlist carries no layout. `positions` maps part id → {x, y};
   * entries without finite numbers are dropped. Replaces the previous set.
   * @param {Record<string, {x: number, y: number}>|Map<string, {x: number, y: number}>} positions
   */
  setPartPositions(positions) {
    const next = new Map();
    const entries = positions instanceof Map ? positions.entries() : Object.entries(positions || {});
    for (const [id, p] of entries) {
      const x = Number(p?.x), y = Number(p?.y);
      if (Number.isFinite(x) && Number.isFinite(y)) next.set(String(id), { x, y });
    }
    this._partPositions = next;
    this._solve();
    this._notifyChange('world', { key: 'positions', value: null });
  }

  /**
   * Where this board sits on the shared bench: added to every part position,
   * so boards laid out side by side in one project share one coordinate frame.
   */
  setBenchOrigin(x, y) {
    const ox = Number(x), oy = Number(y);
    if (!Number.isFinite(ox) || !Number.isFinite(oy)) return;
    this._benchOrigin = { x: ox, y: oy };
    this._solve();
    this._notifyChange('world', { key: 'origin', value: null });
  }

  /**
   * A part's position on the shared bench, or null when it has none: a
   * position from setPartPositions, else finite part.x / part.y from the
   * netlist; plus the board's bench origin.
   */
  partBenchPosition(part) {
    if (!part) return null;
    const p = this._partPositions?.get(part.id) ??
      (Number.isFinite(part.x) && Number.isFinite(part.y) ? { x: part.x, y: part.y } : null);
    if (!p) return null;
    const o = this._benchOrigin ?? { x: 0, y: 0 };
    return { x: p.x + o.x, y: p.y + o.y };
  }

  _onWorldChange(key, value) {
    this._solve();
    if (key === 'temperatureC') this._notifyChange('temperature', { celsius: this.temperatureC });
    else this._notifyChange('world', { key, value });
  }

  setPower(on) {
    const switchedOn = on && !this.powered;
    this.powered = on;
    if (switchedOn) this._solvePowerOn();
    else this._solve();
    this._recordLedSamples();
    this._notifyChange('power', { on });
  }

  /**
   * Boundary B: true small-signal AC sweep
   * (spec-updates/ac-small-signal.md; the engine answer that replaces the
   * time-domain sine correlation — which stays available in sweep.js as
   * the cross-check the two must agree with on linear circuits).
   *
   * Linearizes at the DC operating point and solves the complex system per
   * frequency; the swept source drives a unit phasor, every other source
   * is killed. Runs against the SOLVER view (motor windings included).
   * Refuses — throws — when the operating point did not converge: an AC
   * answer about a nonexistent bias point is a plausible wrong Bode plot.
   *
   * @param {object} opts
   * @param {string} opts.sourceId - independent voltage/current source to sweep
   * @param {number} [opts.from] - legacy start frequency, Hz
   * @param {number} [opts.to] - legacy end frequency, Hz
   * @param {number} [opts.pointsPerDecade]
   * @param {number[]} [opts.frequencies] - exact, strictly increasing source-analysis grid
   * @param {'interactive-v1'|'source-analysis-v1'} [opts.analysisProfile='interactive-v1']
   * @param {number} [opts.nodeRegularizationSiemens=1e-12]
   * @param {string[]} [opts.probes] - net ids to report (default: all)
   * @returns {Array<{hz: number, results: Map<string, {mag: number, phaseDeg: number}>,
   *   profile: {id: string, nodeRegularizationSiemens: number, sourceBiasPolicy: string}}>}
   */
  runAc({ sourceId, from, to, pointsPerDecade = 20, frequencies, probes,
    analysisProfile = 'interactive-v1', nodeRegularizationSiemens = 1e-12 }) {
    if (!['interactive-v1', 'source-analysis-v1'].includes(analysisProfile)) {
      throw new Error('runAc: unsupported analysisProfile');
    }
    if (!Number.isFinite(nodeRegularizationSiemens) || nodeRegularizationSiemens < 0) {
      throw new Error('runAc: nodeRegularizationSiemens must be finite and >= 0');
    }
    const exactGrid = frequencies !== undefined;
    if (exactGrid) {
      if (analysisProfile !== 'source-analysis-v1' || from !== undefined || to !== undefined
          || !Array.isArray(frequencies) || frequencies.length === 0
          || frequencies.some((hz, index) => !Number.isFinite(hz) || hz <= 0
            || (index > 0 && hz <= frequencies[index - 1]))) {
        throw new Error('runAc: source-analysis frequencies must be a non-empty, finite, positive, strictly increasing exact grid');
      }
    } else if (analysisProfile !== 'interactive-v1' || !(from > 0) || !(to > from)) {
      throw new Error('runAc: interactive-v1 needs 0 < from < to');
    }
    // DC operating point: caps open, inductors shorted — the bias the
    // small-signal model is valid around.
    // Source analysis uses authored DC/DC-bias values, never a waveform's
    // instantaneous value or an interactive source-control override.
    const biasControls = analysisProfile === 'source-analysis-v1' ? new Map() : this.controls;
    const op = this._solveDcOperatingPoint({
      parts: this._solveParts,
      controls: biasControls,
      deviceStates: this._deviceStates,
      tSeconds: Number(this.timeNs) / 1e9,
      dcSources: analysisProfile === 'source-analysis-v1',
    });
    if (op.converged === false) {
      throw new Error('runAc: the DC operating point did not converge — ' +
        'there is no bias point to linearize around');
    }
    let freqs;
    if (exactGrid) freqs = [...frequencies];
    else {
      // The grid is a set of labels, not physics: a client that hands the
      // points out one at a time (bw-circuit-ui's acPoints) reproduces it
      // bit for bit with Math, so Math it stays (a last-bit difference
      // between platforms moves a linear AC answer by as little).
      const decades = Math.log10(to / from);
      const nPts = Math.max(2, Math.round(decades * pointsPerDecade) + 1);
      freqs = Array.from({ length: nPts },
        (_, i) => from * Math.pow(10, (i * decades) / (nPts - 1)));
    }
    return acSweep({
      parts: this._solveParts,
      nets: this._solveNets,
      pinSources: this._pinSources(),
      controls: biasControls,
      vcc: this.vcc,
      opVoltages: op.nodeVoltages,
      opBranchCurrents: currentsIntoTerminals(op.branchCurrents),
      // The region each op-amp settled in at this bias. Without it the sweep
      // linearises a saturated or current-limited stage as if it were linear
      // and reports its ideal gain (spec-updates/ac-operating-region.md).
      opRegions: op.opampRegions,
      deviceStates: this._deviceStates,
      partTemperatures: this._thermal?.temps ?? null,
      sourceId,
      freqs,
      probes,
      nodeRegularizationSiemens,
      analysisProfile,
      sourceBiasPolicy: analysisProfile === 'source-analysis-v1'
        ? 'authored-dc-value-no-interactive-source-controls'
        : 'waveform-at-current-board-time',
    });
  }

  /**
   * Adopt the strict source-on time-zero operating point as the initial state of a
   * fresh non-UIC transient.  This is intentionally a separate operation from
   * `operatingPoint()`: the latter is observational, while this method commits
   * capacitor voltage and ideal-inductor current atomically at time zero.
   *
   * The accepted device/source domain is exactly `operatingPoint()`'s domain;
   * waveform sources use their transient t=0 value, not a separate DC value.
   * Explicit initial-condition fields are not interpreted here; callers must
   * refuse them instead of combining them with the source-declared bias.
   *
   * @returns {{analysis: object, converged: true, nodeVoltages: Map<string, number>,
   *   branchCurrents: Map<string, Map<string, number>>, capacitorVoltages: Map<string, number>,
   *   inductorCurrents: Map<string, number>}}
   */
  initializeTransientFromOperatingPoint({ fallback = 'refuse' } = {}) {
    if (!['refuse', 'proven-zero-state'].includes(fallback)) {
      throw new Error(`initializeTransientFromOperatingPoint: unknown fallback ${fallback}`);
    }
    if (this.timeNs !== 0n) {
      throw new Error('initializeTransientFromOperatingPoint: requires a fresh board at time zero');
    }
    const explicitInitial = this._solveParts.find(part =>
      (part.kind === 'capacitor' || part.kind === 'inductor')
      && ['ic', 'initial', 'initialVoltage', 'initialCurrent'].some(name =>
        Object.prototype.hasOwnProperty.call(part.params ?? {}, name)));
    if (explicitInitial) {
      throw new Error(`initializeTransientFromOperatingPoint: explicit initial condition on ${explicitInitial.id} is unsupported`);
    }
    const nonFreshCap = [...this.capVoltages].find(([, value]) => value !== 0);
    const nonFreshInductor = [...this.inductorCurrents].find(([, value]) => value !== 0);
    if (nonFreshCap || nonFreshInductor || this._trapValid
        || this.capCurrents.size || this.inductorVoltages.size) {
      throw new Error('initializeTransientFromOperatingPoint: reactive state is not fresh');
    }

    // operatingPoint() is independently mutation-tested.  Everything below is
    // prospective until all required storage values have been validated, so a
    // refusal cannot leave a half-biased transient behind.
    const hasTimeVaryingSource = this._solveParts.some(part =>
      (part.kind === 'vsource' || part.kind === 'isource')
      && part.params?.wave && part.params.wave !== 'dc');
    let point;
    try {
      point = this.operatingPoint({ waveformBias: 'time-zero' });
    } catch (error) {
      if (fallback !== 'proven-zero-state' || !this._canInitializeProvenZeroState()) throw error;
      return this._initializeProvenZeroState({ hasTimeVaryingSource });
    }
    if (point.converged !== true) {
      throw new Error('initializeTransientFromOperatingPoint: DC operating point did not converge');
    }
    if ((point.railConflicts ?? []).length) {
      throw new Error('initializeTransientFromOperatingPoint: DC operating point has conflicting constraints');
    }
    const capacitorVoltages = new Map();
    const inductorCurrents = new Map();
    for (const part of this._solveParts) {
      if (part.kind === 'npn' || part.kind === 'pnp') {
        const em = ebersMollParams(part);
        if (em && (em.cje || em.cjc || em.tf)) {
          const at = t => point.nodeVoltages.get(this._netForTerminal(part.id, t));
          const vb = at('base') - (point.branchCurrents.get(part.id)?.get('base') ?? 0) * em.rb;
          const vc = at('collector') - (point.branchCurrents.get(part.id)?.get('collector') ?? 0) * em.rc;
          const sign = part.kind === 'npn' ? 1 : -1;
          for (const [junction, value] of [['be', sign * (vb - at('emitter'))], ['bc', sign * (vb - vc)]]) {
            if (!Number.isFinite(value)) throw new Error(`initializeTransientFromOperatingPoint: missing BJT charge state ${part.id}`);
            capacitorVoltages.set(`@bjt:${part.id}:${junction}`, value);
          }
        }
      }
      // Device parasitics start at the operating point too, not uncharged.
      for (const cap of parasiticCaps(part)) {
        const value = (point.nodeVoltages.get(this._netForTerminal(part.id, cap.a)) ?? 0)
          - (point.nodeVoltages.get(this._netForTerminal(part.id, cap.b)) ?? 0);
        if (Number.isFinite(value)) capacitorVoltages.set(cap.key, value);
      }
      if (part.kind === 'capacitor') {
        const a = this._netForTerminal(part.id, 'a');
        const b = this._netForTerminal(part.id, 'b');
        const value = point.nodeVoltages.get(a) - point.nodeVoltages.get(b);
        if (!Number.isFinite(value)) {
          throw new Error(`initializeTransientFromOperatingPoint: missing finite capacitor voltage for ${part.id}`);
        }
        capacitorVoltages.set(part.id, value);
      } else if (part.kind === 'inductor') {
        // TERMINAL A, AND THE REASON IS UGLY: THIS ENGINE HAS TWO BRANCH-CURRENT
        // CONVENTIONS, AND THIS READS THE OTHER ONE.
        //
        // `operatingPoint()` reports INTO-THE-TERMINAL positive.
        // `solveMNA`'s extraction, which is what `branchCurrent()` returns,
        // reports OUT-OF-PART positive. Both are self-consistent, so net-level
        // KCL holds inside each, and the two are exact negatives of each other.
        // Measured on V -> R1 -> L1 -> R2 -> gnd:
        //
        //   branchCurrent()    L1.a = -2.499988e-2   R1.b = +2.499988e-2
        //   operatingPoint()   L1.a = +2.500000e-2   R1.b = -2.500000e-2
        //
        // `point` here is an `operatingPoint()` result, so terminal A's reading
        // IS the a -> b current and this line is correct as written. It looked
        // wrong from the outside, and the repair that followed flipped
        // `solveMNA`'s PUBLIC inductor signs instead -- which fixed nothing here
        // and broke net-level KCL for every inductor sharing a net with another
        // device, by exactly twice the branch current.
        //
        // The real defect is the two conventions, not this line. Converging them
        // touches every `operatingPoint()` consumer and that API is a separate
        // lane's contract, so it is pinned by
        // `test/inductor-kcl-convention.test.mjs` rather than silently fixed
        // here: the test asserts BOTH conventions as they are, so a change to
        // either one reds with the remedy named instead of moving a sign.
        const value = point.branchCurrents.get(part.id)?.get('a');
        if (!Number.isFinite(value)) {
          throw new Error(`initializeTransientFromOperatingPoint: missing finite inductor current for ${part.id}`);
        }
        inductorCurrents.set(part.id, value);
      }
    }

    // A successful operating point is not by itself a quiescence certificate:
    // biased static circuits and a waveform sampled at zero both have valid
    // time-zero points.  Reuse the deliberately narrow proven-zero topology
    // authority, then verify the result it produced byte-for-value before
    // allowing a caller to omit all later transient integration work.
    const quiescent = !hasTimeVaryingSource
      && this._canInitializeProvenZeroState()
      && [...point.nodeVoltages.values()].every(value => value === 0)
      && [...point.branchCurrents.values()].every(values =>
        [...values.values()].every(value => value === 0))
      && [...capacitorVoltages.values()].every(value => value === 0)
      && [...inductorCurrents.values()].every(value => value === 0);

    this.capVoltages = new Map(capacitorVoltages);
    this.inductorCurrents = new Map(inductorCurrents);
    this.capCurrents = new Map([...capacitorVoltages.keys()].map(id => [id, 0]));
    this.inductorVoltages = new Map([...inductorCurrents.keys()].map(id => [id, 0]));
    this.nodeVoltages = new Map(point.nodeVoltages);
    // NEGATED ON THE WAY IN, so `branchCurrent()` speaks ONE convention for the
    // whole life of the board.
    //
    // `point` is an `operatingPoint()` result and that API is INTO-THE-TERMINAL
    // positive; `_mnaCache.branchCurrents` is what `branchCurrent()` returns,
    // and that is OUT-OF-PART positive everywhere else. Seeding the cache
    // verbatim made every device's public current INVERT for as long as this
    // cache stood, and then invert back on the next solve -- so the sign a
    // meter reported depended on whether the board had just been initialised.
    //
    // Measured at volts = -4 on the RCL bench in
    // `test/nonuic-transient.test.mjs`: straight after initialisation
    // `branchCurrent('L1','b')` read +1.333333e-3 where every other moment in
    // the board's life gives -1.333333e-3.
    //
    // This is the ONE boundary where the two conventions meet, so it is the one
    // place the conversion belongs. It is not the fix for the underlying
    // duplication -- see `test/inductor-kcl-convention.test.mjs`, which pins
    // both conventions and names the remedy -- but it stops the inconsistency
    // leaking into the public reader.
    this._mnaCache = { nodeVoltages: new Map(point.nodeVoltages),
      indeterminateBranchCurrents: new Set(point.indeterminateBranchCurrents),
      railCurrents: new Map([...(point.railCurrents ?? [])].map(([net, i]) => [net, -i])),
      branchCurrents: new Map([...point.branchCurrents].map(([id, values]) =>
        [id, new Map([...values].map(([terminal, i]) => [terminal, -i]))])),
      converged: true, deviceStamps: new Map() };
    this._lastSolveConverged = true;
    this._liveSolveError = null;
    this._trapValid = false;
    this._transH = 1e-4;
    this._newtonSeed = null;
    this._lastTransientSolves = 0;
    this._transientAttemptOverflow = false;
    this._transientAccuracyUnmet = null;
    this._transientAnalysisWork = { attempts: 0, solves: 0, advances: 0 };

    return {
      analysis: {
        ...point.analysis,
        kind: 'non-uic-transient-initialization',
        initialization: quiescent
          ? 'source-declared-quiescent-zero-state'
          : hasTimeVaryingSource
            ? 'source-declared-waveform-time-zero-operating-point'
            : 'source-declared-dc-operating-point',
        quiescent,
        storage: 'capacitor-voltage-and-inductor-current',
        integrationRestart: 'backward-euler',
        timeNs: 0n,
      },
      converged: true,
      nodeVoltages: new Map(point.nodeVoltages),
      branchCurrents: new Map([...point.branchCurrents].map(([id, values]) => [id, new Map(values)])),
      capacitorVoltages: new Map(capacitorVoltages),
      inductorCurrents: new Map(inductorCurrents),
    };
  }

  /**
   * Prove the narrow case where zero is an exact transient initial state even
   * though DC branch-current attribution is not unique (notably parallel ideal
   * inductors). This is deliberately stricter than transient solvability.
   * @private
   */
  _canInitializeProvenZeroState() {
    if (!this.powered || this._solveParts.some(part =>
      !['resistor', 'capacitor', 'inductor', 'vsource', 'isource', 'gnd'].includes(part.kind))) return false;
    const byId = new Map(this._solveParts.map(part => [part.id, part]));
    if ([...this.controls].some(([id]) => byId.get(id)?.kind !== 'vsource')) return false;

    const nodes = new Set(this._solveNets.map(net => net.id));
    const adjacency = new Map([...nodes].map(id => [id, new Set()]));
    const connect = (a, b) => {
      if (!adjacency.has(a) || !adjacency.has(b)) return false;
      adjacency.get(a).add(b); adjacency.get(b).add(a); return true;
    };
    const idealParent = new Map([...nodes].map(id => [id, id]));
    const root = id => {
      let value = id;
      while (idealParent.get(value) !== value) value = idealParent.get(value);
      while (idealParent.get(id) !== id) { const next = idealParent.get(id); idealParent.set(id, value); id = next; }
      return value;
    };
    const joinIdeal = (a, b) => {
      const left = root(a); const right = root(b);
      if (left === right) return false;
      idealParent.set(left, right); return true;
    };
    let ground = null;
    try {
      for (const part of this._solveParts) {
        if (part.kind === 'gnd') {
          const net = this._netForTerminal(part.id, 'gnd');
          if (!nodes.has(net) || (ground !== null && ground !== net)) return false;
          ground = net; continue;
        }
        if (part.kind === 'resistor' || part.kind === 'capacitor' || part.kind === 'inductor') {
          const parameter = part.kind === 'resistor' ? 'ohms' : part.kind === 'capacitor' ? 'farads' : 'henrys';
          if (!Number.isFinite(part.params?.[parameter]) || part.params[parameter] <= 0) return false;
          if (!connect(this._netForTerminal(part.id, 'a'), this._netForTerminal(part.id, 'b'))) return false;
          continue;
        }
        const pos = this._netForTerminal(part.id, 'pos'); const neg = this._netForTerminal(part.id, 'neg');
        const value = part.kind === 'vsource'
          ? (this.controls.has(part.id) ? Number(this.controls.get(part.id)) : sourceVoltage(part, 0, this.vcc))
          : sourceCurrent(part, 0);
        if (!Number.isFinite(value) || value !== 0) return false;
        if (part.kind === 'isource') continue;
        const rInternal = part.params?.rInternal ?? 0;
        const iLimit = part.params?.iLimit ?? 0;
        if (!Number.isFinite(rInternal) || rInternal < 0 || !Number.isFinite(iLimit) || iLimit !== 0
            || !connect(pos, neg)) return false;
        if (rInternal === 0 && !joinIdeal(pos, neg)) return false;
      }
    } catch { return false; }
    if (ground === null) return false;
    const reached = new Set([ground]); const pending = [ground];
    while (pending.length) for (const next of adjacency.get(pending.pop()) || []) {
      if (!reached.has(next)) { reached.add(next); pending.push(next); }
    }
    return reached.size === nodes.size;
  }

  /** @private */
  _initializeProvenZeroState({ hasTimeVaryingSource }) {
    const capacitorVoltages = new Map(this._solveParts.filter(part => part.kind === 'capacitor').map(part => [part.id, 0]));
    const inductorCurrents = new Map(this._solveParts.filter(part => part.kind === 'inductor').map(part => [part.id, 0]));
    const nodeVoltages = new Map(this._solveNets.map(net => [net.id, 0]));
    const branchCurrents = new Map(this._solveParts.map(part =>
      [part.id, new Map(part.terminals.map(terminal => [terminal, 0]))]));
    this.capVoltages = new Map(capacitorVoltages);
    this.inductorCurrents = new Map(inductorCurrents);
    this.capCurrents = new Map([...capacitorVoltages.keys()].map(id => [id, 0]));
    this.inductorVoltages = new Map([...inductorCurrents.keys()].map(id => [id, 0]));
    this.nodeVoltages = new Map(nodeVoltages);
    this._mnaCache = { nodeVoltages: new Map(nodeVoltages), branchCurrents: new Map(branchCurrents),
      converged: true, deviceStamps: new Map() };
    this._lastSolveConverged = true;
    this._liveSolveError = null;
    this._trapValid = false;
    this._transH = 1e-4;
    this._newtonSeed = null;
    this._lastTransientSolves = 0;
    this._transientAttemptOverflow = false;
    this._transientAccuracyUnmet = null;
    this._transientAnalysisWork = { attempts: 0, solves: 0, advances: 0 };
    return {
      analysis: {
        kind: 'non-uic-transient-initialization',
        scope: 'grounded-linear-r-c-l-v-i-proven-zero-state',
        supportedKinds: ['resistor', 'capacitor', 'inductor', 'vsource', 'isource', 'gnd'],
        sources: 'exact-waveform-time-zero-zero-only',
        initialization: hasTimeVaryingSource
          ? 'source-declared-waveform-time-zero-zero-state'
          : 'source-declared-quiescent-zero-state',
        quiescent: !hasTimeVaryingSource,
        storage: 'explicit-zero-capacitor-voltage-and-inductor-current',
        integrationRestart: 'backward-euler',
        timeNs: 0n,
      },
      converged: true,
      nodeVoltages: new Map(nodeVoltages),
      branchCurrents: new Map([...branchCurrents].map(([id, values]) => [id, new Map(values)])),
      capacitorVoltages: new Map(capacitorVoltages),
      inductorCurrents: new Map(inductorCurrents),
    };
  }

  /**
   * The explicit Shockley card the transient solves an undeclared diode/LED
   * with (operatingPoint's `junctions: 'engine'`). Refuses, naming the
   * reason, whatever is not that exponential device.
   */
  _engineJunctionCard(part, what) {
    const params = part.params ?? {};
    const route = part._junctionModel ?? junctionModelOf(part, undefined);
    if (route !== 'shockley') {
      throw new Error(`operatingPoint: unsupported ${what} ${part.id}; the engine routes it to the `
        + `piecewise knee (${route}), a different device from the calibrated exponential, `
        + "which junctions: 'engine' does not derive");
    }
    const derivable = new Set(['vf', 'color', 'is', 'n', 'rs']);
    const extra = Object.keys(params).find(name => !derivable.has(name));
    if (extra) {
      throw new Error(`operatingPoint: unsupported ${what} ${part.id}; parameter ${extra} `
        + "is outside what junctions: 'engine' derives (vf, color, and any of is, n, rs)");
    }
    const opts = junctionOpts({ ...part, _junctionModel: 'shockley' });
    const vf = junctionVf(part);
    // The 25 C card: calibrated at the part's nominal vf, NOT effVf. The
    // explicit path then applies the bench shift to it as to any stated Is.
    const p = shockleyParams({ n: opts.n, rs: opts.rs, is: params.is }, vf);
    return {
      part: part.id, kind: part.kind,
      params: { model: 'shockley', is: p.is, n: opts.n, rs: p.rs },
      from: params.is !== undefined ? 'stated is'
        : `vf=${vf} V at 20 mA (engine calibration, 25 C)`,
    };
  }

  /**
   * Compute, but do not adopt, a DC operating point for the first proven
   * public domain: grounded static native R/C/L/D/Z/Q/M/V/I/E/G networks.
   * Semiconductor devices must explicitly select a supported model and its
   * complete admitted DC parameter set.
   * This is not
   * an instantaneous read: capacitors are open, independent of stored charge.
   * Positive current means current INTO the named part terminal.
   *
   * `junctions: 'engine'` (opt-in) admits a diode or LED that declares NO
   * `model` and only `vf`/`color`, when the engine itself routes it to the
   * exponential path (junctionModelOf → 'shockley', the default since the
   * 2026-11-23 ruling). It is solved with the SAME card the transient stamps:
   * n and rs from junctionOpts, Is calibrated by shockleyParams so junction +
   * rs drop the part's (per-colour) vf at 20 mA. The card is the 25 C card;
   * the bench temperature then shifts it exactly as it shifts any stated Is.
   * Nothing is silent: every derived card is listed in
   * `analysis.diodes.derived`. The default, 'explicit', is unchanged. A part
   * routed to the piecewise knee (`model: 'pwl'`, or JUNCTION_ROUTING pwl /
   * headroom) is still refused: the knee is a different device, not a
   * missing parameter.
   */
  operatingPoint({ waveformBias = 'refuse', junctions = 'explicit' } = {}) {
    if (!['refuse', 'dc-value', 'time-zero'].includes(waveformBias)) {
      throw new Error(`operatingPoint: unknown waveform bias mode ${waveformBias}`);
    }
    if (!['explicit', 'engine'].includes(junctions)) {
      throw new Error(`operatingPoint: unknown junctions mode ${junctions}`);
    }
    /** part id → derived explicit Shockley card (junctions: 'engine' only) */
    const derivedCards = new Map();
    if (!this.powered) {
      throw new Error('operatingPoint: the board is powered off; a source-on DC point was not computed');
    }
    for (const part of this._solveParts) {
      if (!OPERATING_POINT_KINDS.has(part.kind)) {
        throw new Error(`operatingPoint: unsupported part ${part.id} (${part.kind}); `
          + 'the supported domain is static R/C/L/V/I, explicit Shockley D/LED/Z/NPN, '
          + 'explicit grounded-bulk Level-1 NMOS, '
          + 'plus ideal VCVS/VCCS only');
      }
      if (part.kind === 'vsource' || part.kind === 'isource') {
        const wave = String(part.params?.wave ?? 'dc').toLowerCase();
        if (wave !== 'dc' && waveformBias === 'refuse') {
          throw new Error(`operatingPoint: unsupported time-varying source ${part.id} (${wave}); `
            + 'no waveform sample is silently treated as DC');
        }
        if (wave !== 'dc' && waveformBias === 'dc-value') {
          sourceDcValue(part, part.kind === 'isource' ? 0.001 : this.vcc);
        }
      }
      if (part.kind === 'vsource') {
        const wave = String(part.params?.wave ?? 'dc').toLowerCase();
        if ((part.params?.iLimit ?? 0) > 0) {
          throw new Error(`operatingPoint: unsupported current-limited source ${part.id}; `
            + 'constant-voltage and constant-current mode selection is stateful');
        }
        const posNet = this._netForTerminal(part.id, 'pos');
        const negNet = this._netForTerminal(part.id, 'neg');
        const volts = this.controls.has(part.id)
          ? Number(this.controls.get(part.id))
          : Number(waveformBias === 'dc-value'
            ? sourceDcValue(part, this.vcc) : sourceVoltage(part, 0, this.vcc));
        const internalOhms = Number(part.params?.rInternal) || 0;
        if (internalOhms <= 0 && posNet !== undefined && posNet === negNet && volts !== 0) {
          throw new Error(`operatingPoint: inconsistent ideal voltage constraint ${part.id}; `
            + `${volts} V cannot be imposed across the same net ${posNet}`);
        }
      }
      if (part.kind === 'diode' || part.kind === 'led') {
        let params = part.params ?? {};
        const what = part.kind === 'led' ? 'LED' : 'diode';
        if (junctions === 'engine' && params.model === undefined) {
          const card = this._engineJunctionCard(part, what);
          derivedCards.set(part.id, card);
          params = { ...params, ...card.params };
        }
        if (params.model !== 'shockley') {
          throw new Error(`operatingPoint: unsupported ${what} ${part.id}; `
            + "model must be explicitly 'shockley'"
            + (part.kind === 'led' && params.vf !== undefined
              ? ` (this LED declares only vf=${params.vf}, which is the knee model: `
                + "add is, n and rs, or pass junctions: 'engine' to solve it with the "
                + "engine's own calibrated card)" : ''));
        }
        for (const name of ['is', 'n']) {
          if (typeof params[name] !== 'number' || !Number.isFinite(params[name])
              || params[name] <= 0) {
            throw new Error(`operatingPoint: unsupported ${what} ${part.id}; `
              + `${name} must be an explicit finite number greater than zero`);
          }
        }
        if (typeof params.rs !== 'number' || !Number.isFinite(params.rs) || params.rs < 0) {
          throw new Error(`operatingPoint: unsupported ${what} ${part.id}; `
            + 'rs must be an explicit finite number greater than or equal to zero');
        }
        const admitted = part.kind === 'led'
          ? LED_OPERATING_POINT_PARAMS : DIODE_OPERATING_POINT_PARAMS;
        // A derived card's inputs (vf, color) are what it was derived FROM.
        const extra = Object.keys(params).find(name => !admitted.has(name)
          && !(derivedCards.has(part.id) && (name === 'vf' || name === 'color')));
        if (extra) {
          throw new Error(`operatingPoint: unsupported ${what} ${part.id}; `
            + `parameter ${extra} is outside the explicit Shockley DC domain`);
        }
        for (const terminal of ['anode', 'cathode']) {
          if (this._netForTerminal(part.id, terminal) === undefined) {
            throw new Error(`operatingPoint: unsupported ${what} ${part.id}; `
              + `terminal ${terminal} is not connected to a supplied net`);
          }
        }
      }
      if (part.kind === 'zener') {
        const params = part.params ?? {};
        if (params.model !== 'shockley') {
          throw new Error(`operatingPoint: unsupported zener ${part.id}; `
            + "model must be explicitly 'shockley'");
        }
        for (const name of ['is', 'n', 'vz', 'ibv']) {
          if (typeof params[name] !== 'number' || !Number.isFinite(params[name])
              || params[name] <= 0) {
            throw new Error(`operatingPoint: unsupported zener ${part.id}; `
              + `${name} must be an explicit finite number greater than zero`);
          }
        }
        if (typeof params.rs !== 'number' || !Number.isFinite(params.rs) || params.rs < 0) {
          throw new Error(`operatingPoint: unsupported zener ${part.id}; `
            + 'rs must be an explicit finite number greater than or equal to zero');
        }
        const extra = Object.keys(params).find(name => !ZENER_OPERATING_POINT_PARAMS.has(name));
        if (extra) {
          throw new Error(`operatingPoint: unsupported zener ${part.id}; `
            + `parameter ${extra} is outside the explicit Shockley breakdown DC domain`);
        }
        for (const terminal of ['anode', 'cathode']) {
          if (this._netForTerminal(part.id, terminal) === undefined) {
            throw new Error(`operatingPoint: unsupported zener ${part.id}; `
              + `terminal ${terminal} is not connected to a supplied net`);
          }
        }
      }
      if (part.kind === 'npn') {
        const params = part.params ?? {};
        if (params.model !== 'shockley') {
          throw new Error(`operatingPoint: unsupported npn ${part.id}; `
            + "model must be explicitly 'shockley'");
        }
        for (const name of ['is', 'beta']) {
          if (typeof params[name] !== 'number' || !Number.isFinite(params[name])
              || params[name] <= 0) {
            throw new Error(`operatingPoint: unsupported npn ${part.id}; `
              + `${name} must be an explicit finite number greater than zero`);
          }
        }
        for (const name of ['br', 'n', 'vaf', 'ikf']) {
          if (Object.prototype.hasOwnProperty.call(params, name)
              && (typeof params[name] !== 'number' || !Number.isFinite(params[name])
                || params[name] <= 0)) {
            throw new Error(`operatingPoint: unsupported npn ${part.id}; `
              + `${name} must be a finite number greater than zero when declared`);
          }
        }
        if (Object.prototype.hasOwnProperty.call(params, 'rb')
            && (typeof params.rb !== 'number' || !Number.isFinite(params.rb)
              || params.rb < 0)) {
          throw new Error(`operatingPoint: unsupported npn ${part.id}; `
            + 'rb must be a finite number greater than or equal to zero when declared');
        }
        if (Object.prototype.hasOwnProperty.call(params, 'rc')
            && (typeof params.rc !== 'number' || !Number.isFinite(params.rc)
              || params.rc < 0)) {
          throw new Error(`operatingPoint: unsupported npn ${part.id}; `
            + 'rc must be a finite number greater than or equal to zero when declared');
        }
        const chargeFields = ['cje', 'cjc', 'tf'];
        const declaredChargeFields = chargeFields.filter(name =>
          Object.prototype.hasOwnProperty.call(params, name));
        if (declaredChargeFields.length !== 0 && declaredChargeFields.length !== chargeFields.length) {
          throw new Error(`operatingPoint: unsupported npn ${part.id}; `
            + 'cje, cjc and tf must be declared together');
        }
        for (const name of declaredChargeFields) {
          if (typeof params[name] !== 'number' || !Number.isFinite(params[name])
              || params[name] < 0) {
            throw new Error(`operatingPoint: unsupported npn ${part.id}; `
              + `${name} must be a finite number greater than or equal to zero when declared`);
          }
        }
        if (Object.prototype.hasOwnProperty.call(params, '_model')
            && (typeof params._model !== 'string' || !params._model.length)) {
          throw new Error(`operatingPoint: unsupported npn ${part.id}; `
            + '_model must be a non-empty inert source-model name when retained');
        }
        const extra = Object.keys(params).find(name => !NPN_OPERATING_POINT_PARAMS.has(name));
        if (extra) {
          throw new Error(`operatingPoint: unsupported npn ${part.id}; `
            + `parameter ${extra} is outside the explicit Ebers-Moll DC domain`);
        }
        for (const terminal of ['base', 'collector', 'emitter']) {
          if (this._netForTerminal(part.id, terminal) === undefined) {
            throw new Error(`operatingPoint: unsupported npn ${part.id}; `
              + `terminal ${terminal} is not connected to a supplied net`);
          }
        }
      }
      if (part.kind === 'nmos') {
        const params = part.params ?? {};
        if (params.model !== 'level1') {
          throw new Error(`operatingPoint: unsupported nmos ${part.id}; `
            + "model must be explicitly 'level1'");
        }
        if (typeof params.vth !== 'number' || !Number.isFinite(params.vth)) {
          throw new Error(`operatingPoint: unsupported nmos ${part.id}; `
            + 'vth must be an explicit finite number');
        }
        for (const name of ['kp', 'w', 'l']) {
          if (typeof params[name] !== 'number' || !Number.isFinite(params[name])
              || params[name] <= 0) {
            throw new Error(`operatingPoint: unsupported nmos ${part.id}; `
              + `${name} must be an explicit finite number greater than zero`);
          }
        }
        if (typeof params.lambda !== 'number' || !Number.isFinite(params.lambda)
            || params.lambda < 0) {
          throw new Error(`operatingPoint: unsupported nmos ${part.id}; `
            + 'lambda must be an explicit finite number greater than or equal to zero');
        }
        const groundedBulk = params.bulkAtGround === true
          && !Object.prototype.hasOwnProperty.call(params, 'bulkOnSource');
        const sourceTiedBulk = params.bulkOnSource === true
          && !Object.prototype.hasOwnProperty.call(params, 'bulkAtGround');
        if (!groundedBulk && !sourceTiedBulk) {
          throw new Error(`operatingPoint: unsupported nmos ${part.id}; `
            + 'bulkAtGround must explicitly prove the fourth terminal is the reference net, '
            + 'or bulkOnSource must exclusively prove it is tied to source');
        }
        const hasGamma = Object.prototype.hasOwnProperty.call(params, 'gamma');
        const hasPhi = Object.prototype.hasOwnProperty.call(params, 'phi');
        if (hasGamma !== hasPhi) {
          throw new Error(`operatingPoint: unsupported nmos ${part.id}; `
            + 'gamma and phi must be declared together');
        }
        if (hasGamma) {
          if (!groundedBulk) {
            throw new Error(`operatingPoint: unsupported nmos ${part.id}; `
              + 'gamma/phi body effect requires an explicitly grounded bulk');
          }
          if (typeof params.gamma !== 'number' || !Number.isFinite(params.gamma)
              || params.gamma < 0) {
            throw new Error(`operatingPoint: unsupported nmos ${part.id}; `
              + 'gamma must be a finite number greater than or equal to zero');
          }
          if (typeof params.phi !== 'number' || !Number.isFinite(params.phi)
              || params.phi <= 0) {
            throw new Error(`operatingPoint: unsupported nmos ${part.id}; `
              + 'phi must be a finite number greater than zero');
          }
        }
        if (Object.prototype.hasOwnProperty.call(params, '_model')
            && (typeof params._model !== 'string' || !params._model.length)) {
          throw new Error(`operatingPoint: unsupported nmos ${part.id}; `
            + '_model must be a non-empty inert source-model name when retained');
        }
        const extra = Object.keys(params).find(name => !NMOS_OPERATING_POINT_PARAMS.has(name));
        if (extra) {
          throw new Error(`operatingPoint: unsupported nmos ${part.id}; `
            + `parameter ${extra} is outside the explicit grounded-bulk Level-1 DC domain`);
        }
        for (const terminal of ['gate', 'drain', 'source']) {
          if (this._netForTerminal(part.id, terminal) === undefined) {
            throw new Error(`operatingPoint: unsupported nmos ${part.id}; `
              + `terminal ${terminal} is not connected to a supplied net`);
          }
        }
      }
      if (part.kind === 'pmos') {
        const params = part.params ?? {};
        if (params.model !== 'level1') {
          throw new Error(`operatingPoint: unsupported pmos ${part.id}; `
            + "model must be explicitly 'level1'");
        }
        if (typeof params.vth !== 'number' || !Number.isFinite(params.vth)) {
          throw new Error(`operatingPoint: unsupported pmos ${part.id}; `
            + 'vth must be an explicit finite number');
        }
        for (const name of ['kp', 'w', 'l']) {
          if (typeof params[name] !== 'number' || !Number.isFinite(params[name])
              || params[name] <= 0) {
            throw new Error(`operatingPoint: unsupported pmos ${part.id}; `
              + `${name} must be an explicit finite number greater than zero`);
          }
        }
        if (typeof params.lambda !== 'number' || !Number.isFinite(params.lambda)
            || params.lambda < 0) {
          throw new Error(`operatingPoint: unsupported pmos ${part.id}; `
            + 'lambda must be an explicit finite number greater than or equal to zero');
        }
        if (Object.prototype.hasOwnProperty.call(params, '_model')
            && (typeof params._model !== 'string' || !params._model.length)) {
          throw new Error(`operatingPoint: unsupported pmos ${part.id}; `
            + '_model must be a non-empty inert source-model name when retained');
        }
        const extra = Object.keys(params).find(name => !PMOS_OPERATING_POINT_PARAMS.has(name));
        if (extra) {
          throw new Error(`operatingPoint: unsupported pmos ${part.id}; `
            + `parameter ${extra} is outside the explicit-bulk Level-1 DC domain`);
        }
        for (const terminal of ['gate', 'drain', 'source', 'bulk']) {
          if (this._netForTerminal(part.id, terminal) === undefined) {
            throw new Error(`operatingPoint: unsupported pmos ${part.id}; `
              + `terminal ${terminal} is not connected to a supplied net`);
          }
        }
      }
      if (part.kind === 'inductor') {
        const params = part.params ?? {};
        if (typeof params.henrys !== 'number' || !Number.isFinite(params.henrys)
            || params.henrys <= 0) {
          throw new Error(`operatingPoint: unsupported inductor ${part.id}; `
            + 'henrys must be an explicit finite number greater than zero');
        }
        const extra = Object.keys(params).find(name => !INDUCTOR_OPERATING_POINT_PARAMS.has(name));
        if (extra) {
          throw new Error(`operatingPoint: unsupported inductor ${part.id}; `
            + `parameter ${extra} is outside the ideal DC inductor domain`);
        }
        const netA = this._netForTerminal(part.id, 'a');
        const netB = this._netForTerminal(part.id, 'b');
        for (const [terminal, net] of [['a', netA], ['b', netB]]) {
          if (net === undefined) {
            throw new Error(`operatingPoint: unsupported inductor ${part.id}; `
              + `terminal ${terminal} is not connected to a supplied net`);
          }
        }
        if (netA === netB) {
          throw new Error(`operatingPoint: unsupported self-shorted inductor ${part.id}; `
            + `a and b both resolve to ${netA}, so its branch current is indeterminate`);
        }
      }
      if (part.kind === 'vcvs' || part.kind === 'vccs'
          || part.kind === 'ccvs' || part.kind === 'cccs') {
        const parameter = part.kind === 'vcvs' ? 'gain'
          : part.kind === 'vccs' ? 'gm'
          : part.kind === 'ccvs' ? 'rm' : 'beta';
        if (typeof part.params?.[parameter] !== 'number'
            || !Number.isFinite(part.params[parameter])) {
          throw new Error(`operatingPoint: unsupported ${part.kind} ${part.id}; `
            + `${parameter} must be an explicit finite number`);
        }
        const nonideal = NONIDEAL_CONTROLLED_PARAMS.find(name =>
          Object.prototype.hasOwnProperty.call(part.params ?? {}, name));
        if (nonideal) {
          throw new Error(`operatingPoint: unsupported non-ideal ${part.kind} ${part.id}; `
            + `declared ${nonideal} is outside the ideal controlled-source domain`);
        }
        for (const terminal of CONTROLLED_SOURCE_TERMINALS) {
          if (this._netForTerminal(part.id, terminal) === undefined) {
            throw new Error(`operatingPoint: unsupported ${part.kind} ${part.id}; `
              + `terminal ${terminal} is not connected to a supplied net`);
          }
        }
        if (part.kind === 'vcvs' || part.kind === 'ccvs') {
          const outpNet = this._netForTerminal(part.id, 'outp');
          const outnNet = this._netForTerminal(part.id, 'outn');
          if (outpNet === outnNet) {
            throw new Error(`operatingPoint: unsupported same-net ideal ${part.kind.toUpperCase()} output ${part.id}; `
              + `outp and outn both resolve to ${outpNet}`);
          }
        }
        if (part.kind === 'ccvs' || part.kind === 'cccs') {
          const inpNet = this._netForTerminal(part.id, 'inp');
          const innNet = this._netForTerminal(part.id, 'inn');
          if (inpNet === innNet) {
            throw new Error(`operatingPoint: unsupported same-net ideal ${part.kind.toUpperCase()} sense branch ${part.id}; `
              + `inp and inn both resolve to ${inpNet}`);
          }
        }
      }
    }

    // An ideal inductor at DC is a zero-volt constraint. Two parallel ideal
    // zero-volt constraints have a determined total current but no determined
    // split, so their individual branch-current reports would be fiction.
    const idealPairs = new Map();
    const pairKey = (a, b) => a < b ? `${a}\0${b}` : `${b}\0${a}`;
    for (const part of this._solveParts) {
      let terminals;
      if (part.kind === 'inductor') {
        terminals = ['a', 'b'];
      } else if (part.kind === 'vsource') {
        const wave = String(part.params?.wave ?? 'dc').toLowerCase();
        const volts = this.controls.has(part.id)
          ? Number(this.controls.get(part.id))
          : Number(waveformBias === 'dc-value'
            ? sourceDcValue(part, this.vcc) : sourceVoltage(part, 0, this.vcc));
        const internalOhms = Number(part.params?.rInternal) || 0;
        if ((waveformBias === 'refuse' && wave !== 'dc') || volts !== 0 || internalOhms > 0) continue;
        terminals = ['pos', 'neg'];
      } else {
        continue;
      }
      const a = this._netForTerminal(part.id, terminals[0]);
      const b = this._netForTerminal(part.id, terminals[1]);
      if (a === undefined || b === undefined || a === b) continue;
      const key = pairKey(a, b);
      const prior = idealPairs.get(key);
      if (prior && (part.kind === 'inductor' || prior.kind === 'inductor')) {
        throw new Error(`operatingPoint: parallel ideal constraints ${prior.id} and ${part.id} `
          + `share nets ${a}, ${b}; their individual branch currents are indeterminate`);
      }
      idealPairs.set(key, part);
    }
    const floating = dcFloatingNets(this._solveParts, this._solveNets);
    if (floating.length) {
      throw new Error(`operatingPoint: DC-floating net${floating.length === 1 ? '' : 's'} `
        + `${floating.join(', ')}; capacitors, current sources, and ideal control pins do not anchor voltage`);
    }

    // solveMNA's current-limit loop writes a private top-level field on source
    // parts. The accepted domain excludes that mode, and shallow copies make
    // this observational even if the implementation later inspects the field.
    const inductorIds = new Set(this._solveParts
      .filter(part => part.kind === 'inductor').map(part => part.id));
    const parts = this._solveParts.map(part => inductorIds.has(part.id)
      ? { ...part, kind: 'vsource', params: { volts: 0 }, terminals: ['pos', 'neg'] }
      : derivedCards.has(part.id)
        ? { ...part, params: { ...part.params, ...derivedCards.get(part.id).params } }
        : { ...part });
    const nets = this._solveNets.map(net => ({
      ...net,
      terminals: net.terminals.map(terminal => {
        if (!inductorIds.has(terminal.part)) return { ...terminal };
        return { ...terminal, terminal: terminal.terminal === 'a' ? 'pos' : 'neg' };
      }),
    }));
    const op = this._solveDcOperatingPoint({
      parts,
      nets,
      controls: new Map(this.controls),
      deviceStates: new Map(),
      tSeconds: 0,
      dcSources: waveformBias === 'dc-value',
    });
    const nmosBulkModes = new Set(parts.filter(part => part.kind === 'nmos').map(part =>
      part.params?.bulkOnSource === true ? 'source' : 'ground'));
    const nmosMetadata = nmosBulkModes.size === 1 && nmosBulkModes.has('source') ? {
      model: 'explicit-spice-level1-source-tied-bulk',
      requiredParameters: ['vth', 'kp', 'w', 'l', 'lambda', 'bulkOnSource'],
      defaults: { bulkIs: 1e-14, bulkN: 1 },
      thermalVoltage: MOS_BULK_THERMAL_VOLTAGE,
      temperatureModel: 'fixed',
    } : nmosBulkModes.size > 1 ? {
      model: 'explicit-spice-level1-known-bulk',
      requiredParameters: ['vth', 'kp', 'w', 'l', 'lambda'],
      admittedBulkTopologies: ['ground', 'source'],
      defaults: { bulkIs: 1e-14, bulkN: 1 },
      thermalVoltage: MOS_BULK_THERMAL_VOLTAGE,
      temperatureModel: 'fixed',
    } : {
      model: 'explicit-spice-level1-grounded-bulk',
      requiredParameters: ['vth', 'kp', 'w', 'l', 'lambda', 'bulkAtGround'],
      optionalParameterGroups: [['gamma', 'phi']],
      defaults: { bulkIs: 1e-14, bulkN: 1 },
      thermalVoltage: MOS_BULK_THERMAL_VOLTAGE,
      temperatureModel: 'fixed',
    };
    return {
      analysis: {
        kind: 'dc-operating-point',
        scope: 'grounded-static-native-r-c-l-d-led-z-q-m-v-i-e-g-exact-ideal-l-explicit-shockley-d-led-z-npn-level1-nmos-pmos',
        supportedKinds: [...OPERATING_POINT_KINDS],
        capacitors: 'open',
        sources: waveformBias === 'dc-value' ? 'explicit-waveform-dcValue-bias'
          : waveformBias === 'time-zero' ? 'waveform-time-zero-bias' : 'fixed-dc-only',
        controlledSources: 'ideal-explicit-finite-parameters-only',
        inductors: 'exact-ideal-dc-short-explicit-henrys',
        diodes: {
          model: 'explicit-shockley',
          parameters: ['is', 'n', 'rs'],
          // One junction law, so one entry: an LED is admitted on exactly these
          // terms. `vf` and `color` may ride along on an LED and change nothing —
          // vf is the Newton seed, color is a label.
          kinds: ['diode', 'led'],
          ledNonElectricalParameters: ['vf', 'color'],
          // Only in the opt-in mode, so the default result keeps its shape:
          // the cards solved in place of absent ones.
          ...(junctions === 'engine' ? {
            junctions,
            derived: [...derivedCards.values()].map(c => ({
              part: c.part, kind: c.kind, ...c.params, from: c.from,
            })),
          } : {}),
          thermalVoltage: JUNCTION_THERMAL_VOLTAGE,
          temperatureModel: 'fixed',
        },
        zeners: {
          model: 'explicit-shockley-with-breakdown',
          parameters: ['is', 'n', 'rs', 'vz', 'ibv'],
          thermalVoltage: JUNCTION_THERMAL_VOLTAGE,
          temperatureModel: 'fixed',
        },
        npn: {
          model: 'explicit-ebers-moll',
          requiredParameters: ['is', 'beta'],
          optionalParameters: ['br', 'n', 'vaf', 'ikf', 'rb', 'rc', 'cje', 'cjc', 'tf'],
          defaults: { br: 1, n: 1, vaf: 'infinite', ikf: 'infinite', rb: 0, rc: 0,
            cje: 0, cjc: 0, tf: 0 },
          thermalVoltage: JUNCTION_THERMAL_VOLTAGE,
          temperatureModel: 'fixed',
        },
        nmos: nmosMetadata,
        pmos: {
          model: 'explicit-spice-level1-explicit-bulk-terminal',
          requiredParameters: ['vth', 'kp', 'w', 'l', 'lambda'],
          requiredTerminals: ['gate', 'drain', 'source', 'bulk'],
          defaults: { bulkIs: 1e-14, bulkN: 1 },
          thermalVoltage: MOS_BULK_THERMAL_VOLTAGE,
          temperatureModel: 'fixed',
        },
        sourceDefaults: { vsourceVolts: this.vcc, isourceAmps: 0.001 },
        tSeconds: 0,
        powered: true,
        currentConvention: 'positive-into-part-terminal',
      },
      converged: op.converged === true,
      nodeVoltages: new Map(op.nodeVoltages),
      // OP represents inductors internally as zero-volt sources. Keep this
      // narrowly scoped observation contract on actual sources/supply symbols.
      indeterminateBranchCurrents: new Set([...(op.indeterminateBranchCurrents ?? [])]
        .filter(id => this._solveParts.some(part => part.id === id && ['vsource', 'vcc'].includes(part.kind)))),
      // As with OP branch currents, positive means INTO the supply. Live
      // railCurrent() converts this sign back when adopting the initial state.
      railCurrents: new Map([...(op.railCurrents ?? [])].map(([net, i]) => [net, -i])),
      branchCurrents: (() => {
        const currents = currentsIntoTerminals(op.branchCurrents);
        for (const id of inductorIds) {
          const source = currents.get(id);
          if (!source) continue;
          currents.set(id, new Map([
            ['a', source.get('pos') ?? 0],
            ['b', source.get('neg') ?? 0],
          ]));
        }
        return currents;
      })(),
      railConflicts: [...(op.railConflicts ?? [])],
    };
  }

  // ─── Internal: inductor integration ───────────────────────────────────────

  /**
   * Integrate inductor currents using backward Euler companion model.
   * V = L · dI/dt → I_new = I_old + (V_across / L) · dt
   *
   * At each step, the inductor acts like a current source (I_old) in
   * parallel with a conductance (dt/L). For the closed-form path, we
   * compute the voltage across the inductor from the surrounding network
   * and update the current.
   *
   * @param {number} dtSec
   */
  _integrateInductors(dtSec) {
    if (dtSec <= 0) return;

    for (const part of this.parts) {
      if (part.kind !== 'inductor') continue;

      const henrys = /** @type {number} */ (part.params.henrys ?? 0.01);
      if (henrys <= 0) continue;

      const netA = this._netForTerminal(part.id, 'a');
      const netB = this._netForTerminal(part.id, 'b');
      if (!netA || !netB) continue;

      const vA = this.nodeVoltages.get(netA) ?? 0;
      const vB = this.nodeVoltages.get(netB) ?? 0;
      const vAcross = vA - vB;

      // Backward Euler: I_new = I_old + (V / L) × dt
      const iOld = this.inductorCurrents.get(part.id) ?? 0;
      const iNew = iOld + (vAcross / henrys) * dtSec;

      this.inductorCurrents.set(part.id, iNew);
    }
  }

  // ─── State getters ───────────────────────────────────────────────────────

  /** Current simulation time in nanoseconds. @returns {bigint} */
  getTime() { return this.timeNs; }

  /** Whether the board is powered. @returns {boolean} */
  isPowered() { return this.powered; }

  /** Supply voltage. @returns {number} */
  getVcc() { return this.vcc; }

  /**
   * Current state of an MCU pin.
   * @param {PinId} pin
   * @returns {{ mode: PinMode, driveHigh: boolean } | null}
   */
  getPinState(pin) {
    const s = this.pinStates.get(String(pin).toLowerCase());
    return s ? { mode: s.mode, driveHigh: s.driveHigh } : null;
  }

  /**
   * Current value of a user control (pot position, button state).
   * @param {string} partId
   * @returns {number | undefined}
   */
  getControl(partId) {
    return this.controls.get(partId);
  }

  /**
   * Current voltage across a capacitor.
   * @param {string} partId
   * @returns {number}
   */
  getCapVoltage(partId) {
    return this.capVoltages.get(this._polarizedCapId(partId)) ?? 0;
  }

  // ─── Thermal model (opt-in, src/thermal.js) ─────────────────────────────

  /**
   * A part's temperature in the thermal model, degrees C, or null when the
   * part does not take part (no rth / heatedBy; it is at the bench).
   * @param {string} partId
   * @returns {number|null}
   */
  partTemperature(partId) {
    return this._thermal?.temps.get(partId) ?? null;
  }

  /** Every thermal-model part's temperature: [{id, celsius}] ([] without). */
  partTemperatures() {
    return this._thermal ? [...this._thermal.temps].map(([id, celsius]) => ({ id, celsius })) : [];
  }

  /** Back to the bench: every thermal part at the bench temperature. */
  /** Temperature lookup for the optical model: own (thermal) else bench. */
  _opticalTempOf() {
    const temps = this._thermal?.temps;
    const bench = this.temperatureC ?? 25;
    return (id) => temps?.get(id) ?? bench;
  }

  /**
   * Optical links (src/optics.js): emitters' radiant power (mW) and each
   * receiver's optical light (0..1 full-light scale) and photocurrent, or
   * null when the circuit has no light_path.
   * @returns {{emitters: Record<string, number>, receivers: Record<string, {light: number, amps: number}>}|null}
   */
  opticalReport() {
    return this._optics ? this._optics.report(Number(this.timeNs) / 1e9) : null;
  }

  _resetThermal() {
    const th = this._thermal;
    if (!th) return;
    const bench = this.temperatureC;
    // A part in surroundings of its own (params.surroundC) starts there.
    for (const e of th.entries) th.temps.set(e.id, surroundOf(e.part) ?? bench);
    th.solvedAt = new Map(th.temps);
  }

  /**
   * The air speed over the bench, m/s: the world's airflowMs plus what this
   * board's fans move. A motor (dc_motor / gearmotor / dc_motor_encoder) with
   * params.airflowGain (m/s per rad/s of shaft speed) adds
   * airflowGain x |speed|, so a thermostat that switches a fan on can cool its
   * own self-heated sensor. Motors without the param move no air.
   */
  _airflowMs() {
    const v = Number(this._world.get('airflowMs', Number(this.timeNs) / 1e9));
    let air = Number.isFinite(v) ? v : 0;
    if (this._fanPartsOf !== this.parts) {
      this._fanPartsOf = this.parts;
      this._fanParts = (this.parts ?? []).filter((p) => DRIVEN_MOTOR_KINDS.has(p.kind)
        && Number(p.params?.airflowGain) > 0);
    }
    for (const p of this._fanParts) {
      const st = this._deviceStates.get(p.id);
      const w = Math.abs(Number(st?.velocity ?? st?.omega ?? 0));
      if (Number.isFinite(w)) air += Number(p.params.airflowGain) * w;
    }
    return Math.max(0, air);
  }

  /** Effective airflow over the bench, m/s (world plus fans; see _airflowMs). */
  effectiveAirflowMs() { return this._airflowMs(); }

  /**
   * Watts each thermal part dissipates in the live solve: the sum over its
   * terminals of V(net) x current INTO the part (branchCurrents are out of
   * the part, hence the sign).
   * @returns {Map<string, number>}
   */
  _thermalPowers() {
    const out = new Map();
    if (!this.powered) return out;
    let sol = this._mnaCache;
    if (!sol) {
      try { sol = this._mnaCache = this._solveMNA(false); } catch { return out; }
    }
    if (!sol || sol.converged === false) return out;
    for (const e of this._thermal.entries) {
      const currents = sol.branchCurrents.get(e.id);
      if (!currents) continue;
      let p = 0;
      for (const [terminal, i] of currents) {
        const net = this._netForTerminal(e.id, terminal);
        const v = net ? (sol.nodeVoltages.get(net) ?? 0) : 0;
        if (Number.isFinite(v) && Number.isFinite(i)) p -= v * i;
      }
      out.set(e.id, p);
    }
    return out;
  }

  /**
   * THE THERMAL MODEL MOVES BEFORE THE CIRCUIT IS INTEGRATED OVER THE SAME
   * INTERVAL, NOT AFTER IT.
   *
   * It used to step at the very end of an advance, after the circuit had been
   * integrated over the whole interval at the OLD temperatures. Its re-solve
   * then changed the NTC's resistance and every junction's drop, but anything
   * with dynamics of its own -- an LM358 comparator's output pole and slew,
   * a motor -- had no time left to respond, so a comparator whose inputs had
   * crossed read the old output until the NEXT advance (and a learner who
   * changed the room temperature saw nothing until the following frame).
   * Stepping the temperatures over each sub-interval first, from the power
   * dissipated at its start (each thermal step is exact for its held power),
   * lets the circuit's own integration respond to them in the same advance.
   * Opt-in like the model itself: null on every circuit without thermal params.
   */
  _stepThermalBefore(dtSec) {
    if (!this._thermal || !(dtSec > 0)) return;
    // When the interval is about to be integrated, that integration stamps
    // the new temperatures itself; an operating-point re-solve here would
    // only restart it. Measured on lab-airflow-sensor with 4 m/s of air: the
    // cooling sensor crossed THERMAL_RESOLVE_K every 2 ms, every re-solve
    // reset the trapezoidal history, and each restart from the 1 ns seed cost
    // ~65 attempts -- 1,700 per 50 ms while the fan coasted to a stop.
    const integrated = this._needsMNA() && (this._hasReactive() || this._hasTimeVaryingSource());
    this._stepThermal(dtSec, !integrated);
  }

  /**
   * Step the thermal model over `dtSec` of simulated time. Sub-steps at a
   * quarter of the shortest effective time constant (each step is exact for
   * its held power), and re-solves the circuit only when some part has moved
   * by more than THERMAL_RESOLVE_K since the temperatures last stamped -- so a
   * circuit at thermal equilibrium costs no solves at all.
   */
  _stepThermal(dtSec, resolve = true) {
    const th = this._thermal;
    if (!th || !(dtSec > 0)) return;
    const air = this._airflowMs();
    const bench = this.temperatureC;
    const hMax = shortestTau(th.entries, air) / 4;
    let remaining = dtSec;
    for (let i = 0; remaining > 0; i++) {
      // Bounded work per advance: the last step takes the rest (still exact
      // for its held power, merely coarser in the coupling).
      const h = i >= THERMAL_MAX_SUBSTEPS ? remaining : Math.min(remaining, hMax);
      stepThermal(th.entries, th.temps, this._thermalPowers(), bench, air, h);
      remaining -= h;
      let moved = 0;
      for (const [id, c] of th.temps) moved = Math.max(moved, Math.abs(c - (th.solvedAt.get(id) ?? c)));
      if (moved > THERMAL_RESOLVE_K) {
        th.solvedAt = new Map(th.temps);
        if (this.powered && resolve) this._solve();
      }
    }
  }

  /**
   * Current through an inductor (DC steady-state).
   * @param {string} partId
   * @returns {number}
   */
  getInductorCurrent(partId) {
    return this.inductorCurrents.get(partId) ?? 0;
  }

  // ─── Part queries ───────────────────────────────────────────────────────

  /** All parts in the current netlist. @returns {Part[]} */
  getParts() { return this.parts; }

  /** All nets in the current netlist. @returns {Net[]} */
  getNets() { return this.nets; }

  /**
   * Get the expected terminal names for a part kind.
   * Returns null for MCU (terminals are PinIds) and composites.
   * Useful for the UI inspector panel.
   *
   * @param {string} kind
   * @returns {string[] | null}
   */
  static getTerminalsForKind(kind) {
    const map = {
      vcc: ['vcc'], gnd: ['gnd'],
      resistor: ['a', 'b'], capacitor: ['a', 'b'], inductor: ['a', 'b'],
      diode: ['anode', 'cathode'], led: ['anode', 'cathode'],
      zener: ['anode', 'cathode'],
      potentiometer: ['a', 'b', 'wiper'],
      button: ['a', 'b'], switch: ['a', 'b'],
      buzzer: ['a', 'b'], ldr: ['a', 'b'], ntc: ['a', 'b'],
      npn: ['base', 'collector', 'emitter'],
      pnp: ['base', 'collector', 'emitter'],
      nmos: ['gate', 'drain', 'source'],
      pmos: ['gate', 'drain', 'source'],
      opamp: ['inp', 'inn', 'out'],
      vsource: ['pos', 'neg'],
      isource: ['pos', 'neg'],
      ir_receiver: ['vcc', 'gnd', 'out'],
      temp_sensor: ['vcc', 'gnd', 'dq'],
      eeprom: ['sda', 'scl', 'vcc', 'gnd'],
      shift_register: ['data', 'clock', 'latch', 'oe', 'q0', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7'],
      char_lcd: ['rs', 'rw', 'e', 'd0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'vcc', 'gnd', 'vo', 'bl_a', 'bl_k'],
      // Device-registry kinds
      gate_and: ['in0', 'in1', 'out'],
      gate_or: ['in0', 'in1', 'out'],
      gate_not: ['in0', 'out'],
      gate_nand: ['in0', 'in1', 'out'],
      gate_nor: ['in0', 'in1', 'out'],
      gate_xor: ['in0', 'in1', 'out'],
      relay: ['coil_a', 'coil_b', 'com', 'nc', 'no'],
      dc_motor: ['a', 'b'],
      servo: ['signal', 'vcc', 'gnd'],
      timer_555: ['vcc', 'gnd', 'trigger', 'threshold', 'control', 'discharge', 'output', 'reset'],
    };
    return map[kind] ?? null;
  }

  /**
   * Get all known part kinds.
   * @returns {string[]}
   */
  static getPartKinds() {
    return [
      'vcc', 'gnd', 'resistor', 'capacitor', 'inductor',
      'diode', 'led', 'zener', 'potentiometer',
      'button', 'switch', 'buzzer', 'ldr', 'ntc',
      'npn', 'pnp', 'nmos', 'pmos', 'opamp',
      'vsource', 'isource', 'seven_segment', 'seven_seg_3', 'seven_seg_4', 'rgb_led',
      'shift_register', 'char_lcd', 'led_matrix', 'led_cube',
      'ir_receiver', 'temp_sensor', 'eeprom', 'mcu',
      // Device-registry kinds (registered at runtime, listed here for discovery)
      'gate_and', 'gate_or', 'gate_not', 'gate_nand', 'gate_nor', 'gate_xor',
      'relay', 'dc_motor', 'servo', 'timer_555',
      'battery', 'vreg', 'fuse',
      'h_bridge', 'stepper', 'solenoid',
      'ultrasonic', 'pir', 'tilt_sensor', 'flex_sensor', 'force_sensor', 'phototransistor', 'light_sensor',
      'neopixel', 'bargraph',
      'decade_counter', 'dff', 'jkff', 'darlington_driver', 'piezo',
      // Analog ICs + discrete
      'tip120', 'lm393', 'tmp36', 'light_bulb', 'optocoupler',
      // Real DIP chips (chip-composer)
      '74hc00', '74hc02', '74hc04', '74hc08', '74hc10', '74hc11', '74hc14',
      '74hc20', '74hc21', '74hc27', '74hc32', '74hc73', '74hc74', '74hc86',
      '74hc93', '74hc132', 'cd4093', 'cd4511',
      // Misc parts
      'dc_motor_encoder', 'keypad_4x4', 'dip_switch', 'vibration_motor', 'polarized_cap',
      // Named variants (real part numbers)
      'battery_9v', 'battery_aa', 'battery_coin', 'lm7805', 'ld1117v33',
      'gas_sensor', 'ambient_light', 'ir_transmitter',
      '74hc95', 'lm339', 'timer_556',
      // Tier 1 catalogue parts
      'photodiode', 'soil_moisture', 'water_level_probe', 'relay_dpdt', 'solar_cell', 'gearmotor',
      '74hc75', '74hc283', 'header', 'usb_a', 'ir_remote', 'clock_display',
      'pcf8574', 'char_lcd_i2c', 'mcp4725',
      // Board kinds (multi-arch, per bw-parts 004)
      'arduino_uno', 'arduino_nano', 'pi_pico',
    ];
  }

  /** All LED part IDs. @returns {string[]} */
  getLeds() { return this.parts.filter(p => p.kind === 'led').map(p => p.id); }

  /** All buzzer part IDs. @returns {string[]} */
  getBuzzers() { return this.parts.filter(p => p.kind === 'buzzer').map(p => p.id); }

  /**
   * All controllable parts: pots, buttons, switches, LDRs, NTCs, vsources.
   * vsource control value = voltage (for bench supply knob).
   * @returns {Array<{id: string, kind: string, value: number}>}
   */
  /**
   * The volts a vcc symbol delivers: knob, then its authored rail, then the
   * board default. FIVE sites read this — two net seeds, two closed-form
   * source traces and the knob readout — and they must agree, or the seed says
   * one voltage and the solve finds another, or the panel shows a third. The
   * MNA stamp applies the same precedence against the controls map it is
   * handed; `test/vcc-supply-knob.test.mjs` holds the two together on a
   * nonlinear bench, where the net moves from the resolver to the solver.
   * @param {object} part
   * @returns {number}
   */
  _railVolts(part) {
    const knob = this.controls.get(part.id);
    if (Number.isFinite(knob)) return Number(knob);
    return Number.isFinite(part?.params?.volts) ? part.params.volts : this.vcc;
  }

  getControls() {
    // NOT 'vcc'. A supply rail is bench CONFIGURATION, not a stimulus: adding it
    // here put a knob on every bench that has a supply — which is nearly all of
    // them — and changed what getControls() means for every existing consumer.
    // Lite caught it by name: a bench asserting it "carries exactly one control,
    // and it is the discharge switch" started reporting ['vcc1', 'sw_discharge'].
    // The rail is edited through its own `volts` param instead (bw-circuit-ui's
    // inline editor offers it), which `_railVolts` honours either way, so a
    // control set by some other route still works and nothing is lost.
    const controllable = ['potentiometer', 'button', 'switch', 'slide_switch', 'ldr', 'ntc', 'light_sensor', 'vsource', 'tuning_cap',
      'field_probe', LIGHT_PATH_KIND,
      // A ferrite rod turns: 0..1 is 0..360° (src/radio.js, direction finding).
      'ferrite_coil',
      // Relative humidity at a salt-film comb, 0..1 = 0..100 % RH (src/sensing-transducers.js).
      'humidity_comb',
      // A magnetic field source's distance to its pickup, 0 far .. 1 near (src/magnetic-coupling.js).
      'induction_loop',
      // A dipole turns (0..1 = 0..360°); the FM IF IC's knob tunes its
      // quadrature tank (0.5 = on quadHz) (src/radio.js, src/fm-if-ic.js).
      'dipole', 'fm_if'];
    return this.parts
      // An antenna with a clock carries the hour of the day on its dial
      // (0..1 = 00:00..24:00): the sky wave by night (src/radio.js stationField).
      .filter(p => controllable.includes(p.kind) || lightControlDefault(p) !== null || (p.kind === 'antenna' && p.params?.clock))
      .map(p => lightControlDefault(p) !== null ? {
        // Light-sensing parts take the LDR's control path (world.js
        // lightLevel): the value is the light they see now -- a set control,
        // else their `light` param or the world's light, else their default.
        id: p.id, kind: p.kind, value: lightLevel(p, lightControlDefault(p)),
      } : ({
        id: p.id, kind: p.kind,
        // A vcc symbol IS a bench supply, and the solver has honoured
        // `params.volts` on it for as long as the 3.3 V rail has existed — but
        // it was not listed here, so no panel offered the knob and the only way
        // to run a circuit at 9 V was to edit its JSON by hand. Its rest value
        // is its own authored rail, falling back to the board's.
        value: this.controls.get(p.id)
          ?? (p.kind === 'vsource' ? (p.params?.volts ?? 5)
            : p.kind === 'slide_switch' ? (p.params?.position ?? 0)
              : p.kind === 'tuning_cap' ? (p.params?.position ?? 0.5)
                : p.kind === 'field_probe' ? (p.params?.position ?? 0)
                  : p.kind === LIGHT_PATH_KIND ? pathKnobRest(p)
                    : p.kind === 'ferrite_coil' ? (p.params?.slideWinding ? Number(p.params?.slide ?? 0) : Number(p.params?.angleDeg ?? 0) / 360)
                      : p.kind === 'dipole' ? (Number(p.params?.angleDeg ?? 0) / 360)
                      : p.kind === 'fm_if' ? 0.5
                      : p.kind === 'antenna' ? Math.min(24, Math.max(0, Number(p.params?.hourOfDay ?? 12))) / 24
                      : p.kind === 'humidity_comb' ? combHumidityPct(p, undefined) / 100
                        : p.kind === 'induction_loop' ? inductionLoopCard(p).position : 0),
      }));
  }

  /**
   * Get the state of a registered device or built-in shift register.
   * Returns the device's internal state object (drives, FSM state, etc.)
   * or null if the part has no device state.
   *
   * For shift registers: { shiftReg, latchReg, oeActive }
   * For registry devices: whatever the model's init() returned + mutations
   *
   * @param {string} partId
   * @returns {object | null}
   */
  /**
   * Fast-path I2C: feed one complete transaction (address byte first,
   * payload after) straight into every I2C-slave device's decoder —
   * synthesized edges on the pure state machine, ZERO solver work.
   *
   * Why it exists: the simulator JS driver bit-bangs the bus through
   * setPin, and every edge is a full MNA solve — a single 1024-byte
   * display clear is ~29k solves, and the calculator's first frame took
   * longer than the app's run budget (found 2026-08-17: displayOn
   * arrived, the text never did). The C/emulator chains keep the real
   * electrical bit-bang; this is the honest shortcut for the pure-JS
   * runner, same decoder, same handlers, same framing rules.
   *
   * @param {number[]} bytes — [addressByte, ...payload]
   * @returns {number} how many slave decoders were fed
   */
  i2cInject(bytes) {
    let fed = 0;
    for (const [, st] of this._deviceStates) {
      if (!st || !st._i2c || !st._i2c.handlers) continue;
      const s = st._i2c;
      const edge = (scl, sda) => feedI2CSlave(s, scl, sda);
      edge(true, true);                      // bus idle
      edge(true, false); edge(false, false); // START
      for (const b of bytes) {
        for (let k = 7; k >= 0; k--) {
          const bit = ((b >> k) & 1) === 1;
          edge(false, bit);
          edge(true, bit);
          edge(false, bit);
        }
        edge(false, true); edge(true, true); edge(false, true); // ACK clock
      }
      edge(false, false); edge(true, false); edge(true, true);  // STOP
      fed++;
    }
    if (fed) this._notifyChange('device', { i2cInject: bytes.length });
    return fed;
  }

  /** One time owner. The owner may advance an emulator synchronously inside run(). */
  claimExternalClock() {
    if (this._externalClock) throw new Error('Circuit clock already has an owner');
    const lease = {entered: false}; this._externalClock = lease;
    return {
      run: action => {
        if (this._externalClock !== lease) throw new Error('Circuit clock lease was released');
        if (lease.entered) throw new Error('Circuit clock work is not reentrant');
        lease.entered = true;
        try { const result = action(); if (result && typeof result.then === 'function') throw new Error('Circuit clock work must be synchronous'); return result; }
        finally { lease.entered = false; }
      },
      isActive: () => this._externalClock === lease,
      release: () => { if (this._externalClock === lease) this._externalClock = null; },
    };
  }

  /** Attach a motor rotor to an external mechanical solver, without a second inertia integrator. */
  attachMechanicalShaft(partId, initial = {angleRad: 0, velocityRadS: 0}) {
    const part = this.parts.find(p => p.id === partId), state = this._deviceStates.get(partId);
    if (!part || !state || !DRIVEN_MOTOR_KINDS.has(part.kind)) throw new Error('Choose a DC motor shaft');
    if (state.externalShaft) throw new Error('Motor shaft already has an owner');
    const resistance = part.params?.windingR ?? part.params?.R ?? 10;
    const kE = part.params?.kV ?? 0.01, kT = part.params?.kT ?? kE;
    if (![resistance, kE, kT].every(Number.isFinite) || resistance <= 0 || kE < 0 || kT < 0) throw new Error('Invalid electrical motor parameters');
    const shaft = {lastNs: this.timeNs, chargeC: 0, armatureWorkJ: 0, copperLossJ: 0, angleRad: 0, voltageV: 0};
    state.externalShaft = shaft;
    try { this.setMechanicalShaftState(partId, initial); } catch (error) { delete state.externalShaft; throw error; }
    return () => { if (state.externalShaft === shaft) delete state.externalShaft; };
  }

  setMechanicalShaftState(partId, sample) {
    const part = this.parts.find(p => p.id === partId), state = this._deviceStates.get(partId);
    if (!part || !state?.externalShaft) throw new Error('Motor shaft is not externally owned');
    publishShaftState(part, state, sample, this.vcc);
    this._solve();
  }

  /** Publish mechanical feedback measured together at this circuit time. */
  setMechanicalShaftStates(samples) {
    const seen = new Set();
    const updates = samples.map(sample => {
      const partId = sample?.partId;
      if (seen.has(partId)) throw new Error('Duplicate motor shaft sample');
      seen.add(partId);
      const part = this.parts.find(p => p.id === partId), state = this._deviceStates.get(partId);
      if (!part || !state?.externalShaft) throw new Error('Motor shaft is not externally owned');
      const edge = validateShaftSample(part, state, sample);
      return {part, state, sample, edge};
    });
    for (const {part, state, sample, edge} of updates) {
      applyShaftSample(part, state, sample, this.vcc, edge);
    }
    if (updates.length) this._solve();
  }

  /** Consume the electrical torque integral since the previous mechanical step (N m s). */
  takeMechanicalShaftImpulse(partId) {
    const part = this.parts.find(p => p.id === partId), state = this._deviceStates.get(partId), shaft = state?.externalShaft;
    if (!part || !shaft) throw new Error('Motor shaft is not externally owned');
    const kT = part.params?.kT ?? part.params?.kV ?? 0.01;
    const result = {impulseNms: kT * shaft.chargeC, chargeC: shaft.chargeC, currentA: state.current ?? 0,
      voltageV: shaft.voltageV, armatureWorkJ: shaft.armatureWorkJ, copperLossJ: shaft.copperLossJ};
    shaft.chargeC = shaft.armatureWorkJ = shaft.copperLossJ = 0;
    return result;
  }

  /** Ideal powered position servo: PWM decoding stays electrical, pose is external. */
  attachExternalServo(partId, angleDeg = 90) {
    const part = this.parts.find(p => p.id === partId), state = this._deviceStates.get(partId);
    if (part?.kind !== 'servo' || !state || state.externalServo || !Number.isFinite(angleDeg)) throw new Error('Choose an unowned position servo');
    const owner = {powered: false}; state.externalServo = owner; state.actualAngle = angleDeg; this._solve();
    const valid = () => {if (this._deviceStates.get(partId) !== state || state.externalServo !== owner) throw new Error('Servo connection was released');};
    return {
      sample: value => {valid();if (!Number.isFinite(value)) throw new Error('Invalid servo shaft angle');state.actualAngle = value;},
      target: () => {valid();return {angleDeg:state.targetAngle,powered:owner.powered,signal:state.signal};},
      release: () => {if (state.externalServo === owner) delete state.externalServo;}
    };
  }

  /** An ideal single-ray distance, consumed by the real ultrasonic pulse model. */
  attachExternalDistanceSensor(partId) {
    const part = this.parts.find(p => p.id === partId), state = this._deviceStates.get(partId);
    if (part?.kind !== 'ultrasonic' || !state || state.externalDistance) throw new Error('Choose an unowned ultrasonic sensor');
    const owner = {distanceMm:null};state.externalDistance=owner;
    return {
      sample: value => {
        if (this._deviceStates.get(partId) !== state || state.externalDistance !== owner) throw new Error('Sensor connection was released');
        if (value !== null && (!Number.isFinite(value) || value < 0 || value > 100000)) throw new Error('Invalid sensor distance');
        owner.distanceMm=value;
      },
      release: () => {if (state.externalDistance === owner) delete state.externalDistance;}
    };
  }

  getDeviceState(partId) {
    // Built-in shift register
    const sr = this._shiftRegisters.get(partId);
    if (sr) return { shiftReg: sr.shiftReg, latchReg: sr.latchReg, oeActive: sr.oeActive ?? true };
    // Registry devices, then a controller module's own display (setPartMatrix)
    return this._deviceStates.get(partId) ?? this._partOverlays?.get(partId) ?? null;
  }

  /**
   * Publish the LED matrix a controller MODULE carries on itself (the
   * micro:bit's 5x5, as its emulator reports it) onto that part, as
   * `matrix: {width, height, brightness, levels}` — `brightness` 0..1 and
   * `levels` 0..9 per LED, row-major. A part with a registered device model
   * gets it on its own state; one without (an `mcu` part) gets an overlay that
   * getDeviceState returns, so the part's face can read it the same way.
   *
   * @param {string} partId
   * @param {{width:number,height:number,brightness:Float64Array,levels:Uint8Array}} matrix
   */
  setPartMatrix(partId, matrix) {
    const st = this._deviceStates.get(partId);
    if (st) {
      st.matrix = matrix;
      return;
    }
    if (!this._partOverlays) this._partOverlays = new Map();
    const overlay = this._partOverlays.get(partId);
    if (overlay) overlay.matrix = matrix;
    else this._partOverlays.set(partId, { matrix });
  }

  /**
   * Return I2C handler objects from all devices on the board that expose them.
   * Each entry has { onAddress, onWriteByte, onReadByte, onStop? }.
   * Used by the TWI bridge to route hardware-TWI transactions to device models
   * without going through the bit-level I2C slave engine.
   * @returns {Array<{onAddress: Function, onWriteByte: Function, onReadByte: Function, onStop?: Function}>}
   */
  getI2CHandlers() {
    const result = [];
    for (const [, state] of this._deviceStates) {
      if (state.i2cHandlers) result.push(state.i2cHandlers);
    }
    return result;
  }

  /**
   * All MCU pin IDs currently tracked.
   * @returns {Array<{pin: string, mode: string, driveHigh: boolean}>}
   */
  getPinStates() {
    return [...this.pinStates.entries()].map(([pin, s]) => ({
      pin: s.as ?? pin, mode: s.mode, driveHigh: s.driveHigh,
    }));
  }

  // ─── Change notification ────────────────────────────────────────────────

  /**
   * Register a callback for board state changes.
   * Called after every setPin, setControl, setPower, advanceTo, and setNetlist.
   *
   * @param {(event: {type: string, detail?: any}) => void} fn
   */
  onChange(fn) {
    if (!this._changeListeners) this._changeListeners = [];
    this._changeListeners.push(fn);
  }

  /**
   * Remove a previously registered change listener.
   * @param {(event: {type: string, detail?: any}) => void} fn
   */
  offChange(fn) {
    if (!this._changeListeners) return;
    this._changeListeners = this._changeListeners.filter(f => f !== fn);
  }

  /** @param {string} type @param {any} [detail] */
  _notifyChange(type, detail) {
    if (!this._changeListeners) return;
    const event = { type, detail };
    for (const fn of this._changeListeners) {
      try { fn(event); } catch { /* listener error must not break the board */ }
    }
  }

  // ─── Circuit warnings ──────────────────────────────────────────────────

  /**
   * Check the circuit for potential problems: overcurrent, missing
   * ground path, LED without resistor, etc.
   *
   * Warning types emitted (for UI filter/label matching):
   *   - 'overcurrent'       — single LED exceeds rated current
   *   - 'no-resistor'       — LED has no series current limiter
   *   - 'aggregate-current' — chip/port total exceeds budget
   *   - 'non-convergence'   — MNA solver did not converge
   *   - 'substep-overflow'  — advanceTo hit device sub-step cap
   *
   * Each warning has: severity, message, and optionally:
   *   partId   — single offending part (overcurrent, no-resistor)
   *   partIds  — array of contributing parts (aggregate-current)
   *   unratedIds — parts excluded from the total (aggregate-current)
   *   type     — machine-readable warning type string
   *
   * @returns {Array<{severity: 'warning'|'danger', message: string, partId?: string,
   *           partIds?: string[], unratedIds?: string[], type?: string}>}
   */
  getWarnings() {
    /** @type {Array<{severity: 'warning'|'danger', message: string, partId?: string,
     *           partIds?: string[], unratedIds?: string[], type?: string}>} */
    const warnings = [];

    // A terminal that appeared in two nets was coalesced at setNetlist —
    // the merge is correct physics, but the drawing that produced it is
    // worth fixing at the source, so it stays visible.
    if (this._netMergeNotes?.length) {
      for (const { terminal, into, from } of this._netMergeNotes) {
        warnings.push({
          severity: 'warning',
          type: 'net-coalesced',
          message: `${terminal} appeared in both ${into} and ${from} — merged: ` +
            'one pin is one node. The drawing (or its wire derivation) lists ' +
            'the terminal twice.',
        });
      }
    }

    // A macromodel op-amp on a bench with no ground keeps the ideal row —
    // said out loud, because a flat AC response from a part configured
    // for GBW would otherwise be a silent downgrade.
    if (this._macroFallbacks?.length) {
      for (const id of this._macroFallbacks) {
        warnings.push({
          severity: 'warning',
          type: 'opamp-macro-no-ground',
          partId: id,
          message: `${id} is configured as a macromodel op-amp, but the bench ` +
            'has no ground net to reference the internal pole against — it is ' +
            'running as an IDEAL op-amp (no bandwidth, no slew) until a gnd ' +
            'part exists.',
        });
      }
    }

    // Refused device-control verbs are user-intent feedback and show
    // regardless of power state (spec-updates/set-device-control.md).
    if (this._refusedControls) {
      for (const { partId, verb, why, count } of this._refusedControls.values()) {
        warnings.push({
          severity: 'warning',
          type: 'device-control-refused',
          partId,
          message: `"${verb}" on ${partId} was ignored — ${why}` +
            (count > 1 ? ` (${count}×)` : ''),
        });
      }
    }

    // Parameters outside what a part can be: say what the engine used.
    for (const p of this.parts ?? []) {
      if (p.kind === 'ferrite_coil' && Number(p.params?.couplingRatio) > 1) {
        warnings.push({
          severity: 'warning',
          type: 'param-clamped',
          partId: p.id,
          message: `${p.id}: couplingRatio ${p.params.couplingRatio} asks for a coupling winding with more turns ` +
            'than the main winding; it is a fraction of the main turns, so 1 is used.',
        });
      }
    }

    if (!this.powered) return warnings;

    // An RF band the radio front end had to stop (src/radio.js RfBand._refuse).
    const rfFailure = this.radioFailure();
    if (rfFailure) {
      warnings.push({
        severity: 'danger',
        type: 'rf-refused',
        message: `Radio front end: ${rfFailure}. The RF there is not simulated from that point on.`,
      });
    }

    // Transient attempt overflow: the adaptive integrator hit its runaway
    // backstop and finished the interval with one coarse BE step.
    if (this._transientAttemptOverflow) {
      warnings.push({
        severity: 'warning',
        message: 'Transient integration hit its step-attempt backstop — the last ' +
          'stretch of this interval was integrated coarsely. Waveforms there are ' +
          'approximate.',
      });
    }
    // A transient step that failed outright (Newton at minimum step, a
    // non-finite state) is refused by every instrument; say so here too, so a
    // UI that only reads node voltages is not left showing a stale state.
    const unmet = this._transientAccuracyUnmet;
    if (unmet && unmet.code !== 'step-attempt-budget-exceeded') {
      const accuracyOnly = /accuracy-unmet|error-estimate/.test(unmet.code);
      warnings.push({
        severity: accuracyOnly ? 'warning' : 'danger',
        code: accuracyOnly ? 'transient-accuracy-unmet' : 'transient-solve-failed',
        message: `Transient simulation ${accuracyOnly ? 'could not meet its accuracy' : 'failed'} at ` +
          `t = ${(unmet.timeSec * 1e3).toFixed(3)} ms (${unmet.code}${unmet.hint ? `: ${unmet.hint}` : ''})` +
          (accuracyOnly ? ' — waveforms there are approximate.' : ' — the voltages shown are not a solution.'),
      });
    }

    // No gnd symbol: say which node the readings are relative to.
    if (this._solveParts?.length && !this._solveParts.some((p) => p.kind === 'gnd')) {
      const ref = chooseGroundReference(this._solveParts, this._solveNets ?? this.nets);
      // Only worth a warning when the choice was a judgement call: a single
      // supply's negative terminal is the reference anyone would pick, and
      // warning on every one-battery circuit taught learners to ignore the
      // panel (seen on every gallery bench, 2026-11-23).
      if (ref && (ref.choices > 1 || ref.stacked > 1)) {
        warnings.push({
          severity: 'warning',
          code: 'implicit-ground-reference',
          netId: ref.netId,
          partId: ref.partId,
          message: `No ground (gnd) part: voltages are measured from net "${ref.netId}", ` +
            `the negative terminal of supply "${ref.partId}"` +
            (ref.stacked > 1 ? ` (bottom of a stack of ${ref.stacked} supplies)` : '') +
            '. Add a gnd part to choose the reference yourself.',
        });
      }
    }

    // Device sub-step overflow: advanceTo hit the cap on device sub-steps.
    if (this._deviceSubstepOverflow) {
      warnings.push({
        severity: 'warning',
        message: 'Device sub-step limit reached — some timed transitions may have been ' +
          'skipped. This happens when many device deadlines fall within one advanceTo interval.',
      });
    }

    // Non-convergence: the solver could not find a consistent operating point.
    // This is a RESULT, not an error — the UI can render "circuit did not settle".
    if (this._lastSolveConverged === false) {
      warnings.push({
        severity: 'danger',
        code: 'solve-not-converged',
        message: 'Circuit did not converge — voltages shown are approximate. ' +
          'This can happen with circuits that have no stable operating point.',
      });
    } else if (this._nonConvergedAtNs != null) {
      warnings.push({
        severity: 'warning',
        code: 'solve-not-converged-earlier',
        message: `Circuit did not converge at t = ${(Number(this._nonConvergedAtNs) / 1e6).toFixed(3)} ms. ` +
          'It has converged since, but a circuit that remembers a state (a latch, a flip-flop) ' +
          'may have lost it there; switch the power off and on to start clean.',
      });
    }

    for (const part of this.parts) {
      if (part.kind === 'led') {
        // Use closed-form current if available, fall back to MNA
        let current = this.ledCurrents.get(part.id) ?? 0;
        if (current === 0) {
          try { current = -this.branchCurrent(part.id, 'anode'); } catch {}
        }
        if (current > 0.025) { // > 25 mA
          warnings.push({
            severity: 'danger',
            partId: part.id,
            message: `${part.id}: current ${(current * 1000).toFixed(1)} mA exceeds 20 mA rating. Add or increase the series resistor.`,
          });
        }
      }

      // Check for MCU pins driving into VCC or GND directly (short circuit)
      if (part.kind === 'mcu') {
        for (const terminal of part.terminals) {
          const state = this._pinStateFor(part.id, terminal);
          if (!state || state.mode === 'input') continue;

          // Find the net this pin is on
          const net = this.nets.find(n => n.terminals.some(
            t => t.part === part.id && t.terminal === terminal
          ));
          if (!net) continue;

          // Check if this net is directly connected to VCC or GND
          for (const t of net.terminals) {
            if (t.part === part.id) continue;
            const other = this.partMap.get(t.part);
            if (!other) continue;
            if (other.kind === 'vcc' && state.mode !== 'input' && !state.driveHigh) {
              warnings.push({
                severity: 'danger',
                partId: part.id,
                message: `${terminal}: pin drives LOW but is wired directly to VCC. This is a short circuit.`,
              });
            }
            if (other.kind === 'gnd' && state.mode !== 'input' && state.driveHigh && state.mode === 'pushpull') {
              warnings.push({
                severity: 'danger',
                partId: part.id,
                message: `${terminal}: pin drives HIGH but is wired directly to GND. This is a short circuit.`,
              });
            }
          }
        }
      }
    }

    // Check for LED wired backward (cathode to VCC, anode to GND). A reverse
    // bias alone is not that mistake (backwardLedExempt), and "swap anode and
    // cathode" is only advice when the reverse voltage would light it the
    // other way round, i.e. exceeds its own forward voltage.
    for (const part of this.parts) {
      if (part.kind !== 'led') continue;
      const anodeNet = this._netForTerminal(part.id, 'anode');
      const cathodeNet = this._netForTerminal(part.id, 'cathode');
      if (!anodeNet || !cathodeNet) continue;

      const anodeV = this.nodeVoltages.get(anodeNet) ?? 0;
      const cathodeV = this.nodeVoltages.get(cathodeNet) ?? 0;
      if (cathodeV > anodeV + Math.max(0.5, ledVf(part)) && !this._backwardLedExempt(part, anodeNet, cathodeNet)) {
        warnings.push({
          severity: 'warning',
          partId: part.id,
          message: `${part.id}: LED appears to be wired backward (cathode at ${cathodeV.toFixed(1)}V > anode at ${anodeV.toFixed(1)}V). Swap anode and cathode.`,
        });
      }
    }

    // An electrolytic held in reverse (the polarized_cap device latches it).
    for (const [id, st] of this._deviceStates) {
      if (!st?.reversed || this.partMap.get(id)?.kind !== 'polarized_cap') continue;
      warnings.push({
        severity: 'warning',
        type: 'polarized-cap-reversed',
        partId: id,
        message: `${id}: electrolytic capacitor is reverse-biased (${(-st.voltage).toFixed(1)} V on its negative lead). ` +
          'Turn it round: + to the more positive side.',
      });
    }

    // Check for output pins with nothing connected. Only a pin the program has
    // actively driven counts (see _activelyDriven): every 8051 port pin idles
    // quasi-high from reset, and so does every pin the designer arms before a
    // run, so "has a non-input state" flagged all unused pins of a bench.
    for (const part of this.parts) {
      if (part.kind !== 'mcu') continue;
      for (const terminal of part.terminals) {
        const state = this._pinStateFor(part.id, terminal);
        if (!state || state.mode === 'input') continue;
        const key = String(terminal).toLowerCase();
        const alias = this._pinAliases?.get(part.id)?.get(key);
        if (!this._activelyDriven.has(this.pinStates.has(key) || alias === undefined ? key : alias)) continue;

        const net = this.nets.find(n => n.terminals.some(
          t => t.part === part.id && t.terminal === terminal
        ));
        if (!net) continue;

        // Check if this pin's net has only the MCU terminal (nothing else connected)
        const externalTerminals = net.terminals.filter(t => t.part !== part.id);
        if (externalTerminals.length === 0) {
          warnings.push({
            severity: 'warning',
            partId: part.id,
            message: `${terminal}: output pin is driving but nothing is connected to it.`,
          });
        }
      }
    }

    // Note: drawable-only parts have minimal electrical models (supply
    // current + input impedance) but no functional simulation. The part
    // loads the net correctly but its behavior is not modeled.
    // This is stated honestly rather than hidden.

    // Aggregate current budget check — uses actual solved currents when
    // available (realistic), falls back to kind maximums (upper bound).
    const solvedCurrents = new Map();
    for (const part of this.parts) {
      if (part.kind === 'led') {
        const i = this.ledCurrents.get(part.id);
        if (i !== undefined && i > 0) solvedCurrents.set(part.id, i);
      }
    }
    const budgetWarnings = checkCurrentBudget(this.parts, solvedCurrents.size > 0 ? solvedCurrents : undefined);
    for (const w of budgetWarnings) warnings.push(w);

    return warnings;
  }

  // ─── UI render state ─────────────────────────────────────────────────────

  /**
   * Get everything the UI needs to render the current board state in one call.
   * Avoids the UI having to make 20+ individual queries per frame.
   *
   * @returns {{
   *   powered: boolean,
   *   timeNs: bigint,
   *   vcc: number,
   *   leds: Array<{id: string, brightness: number, color?: string}>,
   *   buzzers: Array<{id: string, hz: number, on: boolean}>,
   *   controls: Array<{id: string, kind: string, value: number}>,
   *   pins: Array<{pin: string, mode: string, driveHigh: boolean}>,
   *   warnings: Array<{severity: string, partId?: string, message: string}>,
   *   nodeVoltages: Array<{net: string, voltage: number}>,
   *   capacitors: Array<{id: string, voltage: number}>,
   * }}
   */
  getRenderState() {
    return {
      powered: this.powered,
      timeNs: this.timeNs,
      vcc: this.vcc,
      leds: this.parts
        .filter(p => p.kind === 'led')
        .map(p => ({
          id: p.id,
          brightness: this.ledBrightness(p.id),
          color: /** @type {string | undefined} */ (p.params.color),
        })),
      buzzers: this.parts
        .filter(p => p.kind === 'buzzer' || p.kind === 'speaker' || p.kind === 'earphone')
        .map(p => ({ id: p.id, ...this.buzzerTone(p.id) })),
      controls: this.getControls(),
      pins: this.getPinStates(),
      warnings: this.getWarnings(),
      nodeVoltages: this.nets.map(n => ({
        net: n.id,
        voltage: this.nodeVoltage(n.id),
      })),
      capacitors: this.parts
        .filter(p => p.kind === 'capacitor' || p.kind === 'polarized_cap')
        .map(p => ({ id: p.id, voltage: this.getCapVoltage(p.id) })),
      ...(this._thermal ? { temperatures: this.partTemperatures() } : {}),
    };
  }

  // ─── Reset ──────────────────────────────────────────────────────────────

  /**
   * Reset simulation state without changing the netlist.
   * Clears pin states, time, capacitor voltages, LED history, buzzer edges.
   * Parts, nets, and controls are preserved.
   */
  reset() {
    this._autoTmaxCache = null;
    this._externalClock = null;
    this._bounces = null;
    this.pinStates.clear();
    this.drivenPwm.clear();
    this._activelyDriven.clear();
    this.timeNs = 0n;
    // A new run from rest: the supplies rise again from zero.
    this._powerOnNs = this.powered ? 0n : null;
    this.capVoltages.clear();
    this.ledHistory.clear();
    this._ledWindowFloor = null;
    this._meterWatches.clear();
    this.buzzerEdges.clear();
    this.drivenTones.clear();
    this.nodeVoltages.clear();
    this.ledCurrents.clear();
    this.inductorCurrents.clear();
    // A reset starts a new transient history at t=0. The adaptive step seed,
    // the trapezoidal history and the failed-history latch belong to the old
    // history: seed them as a fresh board does, or the restarted run begins
    // from the last step size of the previous run.
    this.capCurrents = new Map();
    this.inductorVoltages = new Map();
    this._capVoltagesPrev = new Map();
    this._inductorCurrentsPrev = new Map();
    this._gearPrevDtSec = null;
    this._rescueState = { last: null, counts: {}, events: [], succeeded: null };
    this._trapValid = false;
    this._newtonSeed = null;
    this._transH = 1e-4;
    this._transientAttemptOverflow = false;
    this._transientAccuracyUnmet = null;
    for (const env of this._netEnvelopes.values()) this._resetNetEnvelope(env);
    this._radio?.reset();
    this._fields?.reset();
    for (const s of this._stimuli ?? []) s.reset();
    this._optics?.reset();
    // Device models that integrate over time (a motor's speed and winding
    // current) start from rest too; a spinning motor at t = 0 meets a
    // stopped drive and a fresh integrator, a stiff edge the controller
    // cannot resolve.
    for (const part of this.parts) { const state = this._deviceStates.get(part.id); if (state) {delete state.externalShaft;delete state.externalServo;delete state.externalDistance;} resetDeviceState(part, state); }

    // Clock reset starts a new capture epoch on the SAME configured handles.
    // Keep failure latches: clearing a ring cannot reconstruct refused history.
    for (const ch of this._scopeChannels.values()) {
      ch.writeIndex = 0;
      ch.count = 0;
      if (ch.type === 'digital') {
        ch.trans.fill(NaN);
        ch._lastLevel = null;
      } else {
        ch.samples.fill(NaN);
        ch.startTNs = 0n;
        ch._bucketMin = Infinity;
        ch._bucketMax = -Infinity;
        ch._nextSampleNs = ch.intervalNs;
        ch._prevTNs = 0n;
        ch._prevExactTimeSec = null;
        ch._prevVal = null;
        if (ch.capture === 'average') ch._aperture = createScopeAperture(ch.intervalNs, 0n);
      }
    }

    // Re-initialize cap voltages and LED/buzzer tracking
    for (const p of this.parts) {
      if (p.kind === 'led') this.ledHistory.set(p.id, []);
      if (p.kind === 'buzzer') this.buzzerEdges.set(p.id, []);
      if (p.kind === 'capacitor') this.capVoltages.set(p.id, 0);
    }
    for (const p of (this._solveParts ?? [])) {
      if (p.kind === 'capacitor' && !this.capVoltages.has(p.id) && this.partMap.get(p.id.replace(/_cap$/, ''))?.kind === 'polarized_cap') {
        this.capVoltages.set(p.id, 0);
      }
    }
    // A reset is a new run: every part in the thermal model is back at the bench.
    this._resetThermal();
    this._seedOpampPoles();

    // A powered reset is a power-on from rest, so solve it as a fresh board
    // is solved: the unpowered board first, then the supplies through the
    // power-on path. A single cold solve here (no Newton seed, cleared
    // inductor currents) did not converge on 54-motor-driver's NPN + motor +
    // flyback bench, and the first advance of the run then threw
    // "measurement unavailable: circuit solve failed" — the designer resets
    // on every green flag, so the run stopped before the program wrote a pin.
    if (this.powered) {
      this.powered = false;
      try { this._solve(); } finally { this.powered = true; }
      this._solvePowerOn();
    } else {
      this._solve();
    }
    this._recordLedSamples();
    for (const ch of this._scopeChannels.values()) {
      if (ch.type === 'digital') this._feedDigital(ch, 0n);
      if (ch.capture === 'average' && !this._scopeMeasurementFailed(ch)) {
        const initial = this._apertureVoltage(ch);
        if (initial !== null) advanceScopeAperture(ch._aperture, 0, initial, () => {});
      }
    }
    this._notifyChange('reset');
  }

  // ─── State snapshot ─────────────────────────────────────────────────────

  /**
   * Take a snapshot of the current board state for save/undo.
   * @returns {object}
   */
  snapshot() {
    return {
      timeNs: this.timeNs,
      powered: this.powered,
      pinStates: new Map(this.pinStates),
      activelyDriven: new Set(this._activelyDriven),
      drivenPwm: new Map([...this.drivenPwm].map(([k, e]) => [k, { ...e }])),
      controls: new Map(this.controls),
      capVoltages: new Map(this.capVoltages),
      inductorCurrents: new Map(this.inductorCurrents),
      ...(this._thermal ? { partTemperatures: new Map(this._thermal.temps) } : {}),
      powerOnNs: this._powerOnNs,
    };
  }

  /**
   * Restore a previously taken snapshot.
   * @param {object} snap
   */
  restore(snap) {
    this._newtonSeed = null; // the snapshot carries no Newton state; start cold
    this.timeNs = snap.timeNs;
    this.powered = snap.powered;
    // A snapshot that never saw a power-on (an empty board) keeps the one
    // this board's own setNetlist took.
    this._powerOnNs = snap.powerOnNs ?? this._powerOnNs;
    this.pinStates = new Map(snap.pinStates);
    // An older snapshot has no record: treat what it holds as it is now.
    this._activelyDriven = snap.activelyDriven ? new Set(snap.activelyDriven)
      : new Set([...this.pinStates].filter(([, s]) => isActiveDrive(s.mode, s.driveHigh)).map(([k]) => k));
    // A driven PWM is a pin state and comes back with the pins: the designer
    // snapshots and restores around every edit (see below), and a program's
    // analogWrite must not stop because a wire was moved.
    this.drivenPwm = new Map([...(snap.drivenPwm ?? [])].map(([k, e]) => [k, { ...e }]));
    this.controls = new Map(snap.controls);
    // A switch the snapshot never saw starts in its authored position.
    this._seedInitialControls();
    this.capVoltages = new Map(snap.capVoltages);
    if (this._thermal && snap.partTemperatures) {
      for (const [id, c] of snap.partTemperatures) if (this._thermal.temps.has(id)) this._thermal.temps.set(id, c);
    }
    this.inductorCurrents = new Map(snap.inductorCurrents ?? []);
    // A snapshot older than a part carries no state for it, and the designer
    // restores exactly such a snapshot after every edit: `Circuit._syncNetlist`
    // snapshots, rebuilds the board, and restores — so a capacitor added since
    // the snapshot came back UNSEEDED. That is what made a freshly loaded
    // `43-rc-timing` read 5.0000 V on a capacitor getCapVoltage held at 0
    // (D23). A reactive part the snapshot never saw starts where a new one
    // does: uncharged, at rest.
    //
    // Except an op-amp's HIDDEN pole capacitor (ground-sensing-opamp.js): it
    // is not a part the learner placed but the amplifier's internal state,
    // and setNetlist seeds it from the bias point. Zeroing it here undid that
    // seed on every load through the designer (which restores a snapshot of
    // the EMPTY board it replaced), so every LM358 started railed low and
    // spent its first tens of microseconds slewing to where it already was --
    // 76-multimeter took 68 adaptive attempts for a static 1 ms. A pole the
    // snapshot never saw is seeded again, as setNetlist does.
    const unseenPoles = new Set();
    for (const p of (this._solveParts ?? this.parts)) {
      if (p.kind === 'capacitor' && !this.capVoltages.has(p.id)) {
        this.capVoltages.set(p.id, 0);
        // LM386 poles too: setNetlist and reset() seed both kinds, and a load
        // that left the LM386's at 0 V started 121 benches from another state
        // than every green-flag run (which resets) does.
        if (isHiddenPoleCapacitor(p.id) || isLm386PoleCapacitor(p.id)) unseenPoles.add(p.id);
      }
      if (p.kind === 'inductor' && !this.inductorCurrents.has(p.id)) {
        this.inductorCurrents.set(p.id, 0);
      }
    }
    if (unseenPoles.size) this._seedOpampPoles(unseenPoles);
    // Trapezoidal history is NOT snapshotted: _solve() below invalidates
    // it, so the first step after a restore re-seeds with BE — cleared
    // here only so stale values never look meaningful in a debugger.
    this.capCurrents = new Map();
    this.inductorVoltages = new Map();
    this._capVoltagesPrev = new Map();
    this._inductorCurrentsPrev = new Map();
    this._gearPrevDtSec = null;

    // Re-initialize LED/buzzer tracking
    this.ledHistory.clear();
    this._ledWindowFloor = null;
    this._meterWatches.clear();
    this.buzzerEdges.clear();
    this.drivenTones.clear();
    for (const p of this.parts) {
      if (p.kind === 'led') this.ledHistory.set(p.id, []);
      if (p.kind === 'buzzer') this.buzzerEdges.set(p.id, []);
    }

    this._solve();
    this._recordLedSamples();
    this._notifyChange('restore');
  }

  // ─── Internal: MNA solver bridge ──────────────────────────────────────────

  /** Shared capacitor-open DC solve used by public OP analysis and runAc. */
  _solveDcOperatingPoint({ parts, nets = this._solveNets, controls, deviceStates, tSeconds,
    dcSources = false }) {
    this._chargeBoundedAdvanceWork('solves');
    return solveMNA(parts, nets, this._pinSources(), controls, this.vcc, {
      tSeconds,
      dcSources,
      temperatureC: this.temperatureC,
      partTemperatures: this._thermal?.temps,
      deviceStates,
      qualifiedSources: this._qualifiedSources(),
      powerOff: !this.powered,
    });
  }

  /**
   * Run the MNA solver on the current netlist.
   * @param {boolean} powerOff - if true, omit active sources (for resistance)
   * @param {string} [testNodeA] - inject test current from this net
   * @param {string} [testNodeB] - inject test current to this net
   * @param {number} [testCurrent] - test current magnitude
   */
  /**
   * The node voltages of a DC BIAS POINT: capacitors open, inductors short.
   *
   * NOT a second operating-point API. `operatingPoint()` is a strict, narrow,
   * refuse-by-name contract over static R/C/L/V/I, explicit Shockley diodes and
   * ideal controlled sources, and it is right to refuse everything else. This is
   * the ordinary solve with ONE question changed, for callers that already
   * accept the ordinary solve's domain -- transistors included -- and need the
   * bias point rather than the instant.
   *
   * WHY IT HAS TO EXIST. `_solveMNA` always passes `capVoltages`, because an
   * instrument must see the circuit as it is at `timeNs`: a half-charged
   * capacitor pins its nets at its stored voltage. At t = 0 every capacitor is
   * uncharged, so it pins its two nets EQUAL -- a short. That is correct for an
   * instrument and wrong for `.op`, and there was no way to ask for the other
   * answer.
   *
   * NON-MUTATING, and the word is load-bearing. It touches no cached solve, no
   * `capVoltages`, no `nodeVoltages`, no device state, and it does not advance
   * time. Two callers reading a board in two different ways must not be able to
   * change what the other sees.
   *
   * Reports its own convergence, because a non-converged solve is an iterate and
   * not an answer, and a caller that cannot see the difference will publish one
   * as the other.
   *
   * @returns {{converged: boolean, nodeVoltages: Map<string, number>}}
   */
  biasPointVoltages() {
    this._syncDeviceGpioDrives();
    this._chargeBoundedAdvanceWork('solves');
    const res = solveMNA(this._solveParts, this._solveNets, this._pinSources(),
      this.controls, this.vcc, {
        powerOff: false,
        temperatureC: this.temperatureC,
        partTemperatures: this._thermal?.temps,
        capacitorsOpen: true,
        tSeconds: Number(this.timeNs) / 1e9,
        deviceStates: this._deviceStates,
        qualifiedSources: this._qualifiedSources(),
      });
    return {
      converged: res.converged !== false,
      nodeVoltages: new Map(res.nodeVoltages),
    };
  }

  /**
   * Start every LM358/LM324/LM386 macromodel pole at the bench's bias point, as a
   * SPICE transient starts from its operating point: solve the instant with
   * the hidden pole capacitors left out (open) and every drawn capacitor at
   * its stored voltage, then store each pole's voltage across its capacitor.
   * Without this a static stage would slew up from 0 V after every netlist
   * load and reset; drawn capacitors keep the power-on-at-rest rule. A solve
   * that fails leaves the poles at 0 V (the plain power-on start).
   */
  _seedOpampPoles(only = null) {
    const hidden = (this._solveParts ?? []).filter(p => p.kind === 'capacitor'
      && (isHiddenPoleCapacitor(p.id) || isLm386PoleCapacitor(p.id))
      && (only === null || only.has(p.id)));
    if (!hidden.length) return;
    for (const cap of hidden) this.capVoltages.set(cap.id, 0);
    if (!this.powered) return;
    const drop = new Set(hidden.map(p => p.id));
    const parts = this._solveParts.filter(p => !drop.has(p.id));
    const nets = this._solveNets.map(n => ({ ...n, terminals: n.terminals.filter(t => !drop.has(t.part)) }));
    let res;
    try {
      this._syncDeviceGpioDrives();
      this._chargeBoundedAdvanceWork('solves');
      res = solveMNA(parts, nets, this._pinSources(), this.controls, this.vcc, {
        powerOff: false,
        temperatureC: this.temperatureC,
        capVoltages: this.capVoltages,
        tSeconds: Number(this.timeNs) / 1e9,
        deviceStates: this._deviceStates,
        qualifiedSources: this._qualifiedSources(),
      });
    } catch { return; }
    if (res?.converged === false) return;
    for (const cap of hidden) {
      const a = this._solveNetOf(cap.id, 'a', this._solveNets);
      const b = this._solveNetOf(cap.id, 'b', this._solveNets);
      const v = (res.nodeVoltages.get(a) ?? 0) - (res.nodeVoltages.get(b) ?? 0);
      if (Number.isFinite(v)) this.capVoltages.set(cap.id, v);
    }
  }

  _solveNetOf(partId, terminal, nets) {
    return nets.find(n => n.terminals.some(t => t.part === partId && t.terminal === terminal))?.id;
  }

  _solveMNA(powerOff, testNodeA, testNodeB, testCurrent, warmFrom = null) {
    this._syncDeviceGpioDrives();
    const options = {
      powerOff,
      temperatureC: this.temperatureC,
      partTemperatures: this._thermal?.temps,
      testNodeA,
      testNodeB,
      testCurrent,
      // Instruments must see the circuit as it IS: a half-charged capacitor
      // pins its nets at its stored voltage, and a waveform source is at its
      // value for the current simulation time.
      capVoltages: this.capVoltages,
      // An event that continues the present state holds the devices' own
      // capacitances where the transient left them (mna.js, parasiticHold).
      ...(warmFrom && !powerOff && !testNodeA && !testNodeB ? { holdDeviceCharge: true } : {}),
      tSeconds: Number(this.timeNs) / 1e9,
      deviceStates: this._deviceStates,
      qualifiedSources: this._qualifiedSources(),
      nonlinearGuess: powerOff ? undefined : this.nodeVoltages,
      opampRegionsGuess: powerOff ? undefined : this._mnaCache?.opampRegions,
    };
    if (powerOff || testNodeA || testNodeB) {
      this._chargeBoundedAdvanceWork('solves');
      return solveMNA(this._solveParts, this._solveNets, this._pinSources(), this.controls, this.vcc, options);
    }
    // A discrete event can supply a detached warm start. Other live solves
    // continue from the previous Newton seed or settle from power-on.
    if (warmFrom) {
      options.warmStart = {
        nodeVoltages: warmFrom.nodeVoltages,
        opampRegions: warmFrom.opampRegions,
        ...(warmFrom.warmState ?? {}),
      };
    }
    options.newtonSeed = this._newtonSeed ?? undefined;
    options.settleMetastable = !this._newtonSeed && !warmFrom;
    const result = this._solveLiveMNA(this._pinSources(), options);
    if (result?.newtonState) this._newtonSeed = result.newtonState;
    return result;
  }

  _solveLiveMNA(pinSources, options) {
    try {
      this._chargeBoundedAdvanceWork('solves');
      options.reuseBoardTopology = true;
      const result = solveMNA(this._solveParts, this._solveNets, pinSources, this.controls, this.vcc, options);
      this._liveSolveError = null;
      this._recordSolveRescue(result, Number(this.timeNs) / 1e9);
      return result;
    } catch (error) {
      this._invalidateLiveMeasurements(error);
      throw error;
    }
  }

  /** Copy pin states onto board-kind device drives — the engine half of
   *  the contract board-kinds.js declares (`gpioFollowsPinStates`): a GPIO
   *  terminal the adapter drives via setPin() gets the same Thévenin
   *  treatment an MCU-kind pin gets, at the board's own logic level.
   *  Power-rail entries set at init are never touched. */
  _syncDeviceGpioDrives() {
    for (const device of this._deviceDriveParts) {
      const model = getDevice(device.part.kind);
      if (!model || !model.gpioFollowsPinStates) continue;
      const st = device.state;
      // Pin spelling and the model's reserved power terminals belong to
      // the netlist. The pin states themselves can change on every solve.
      device.terminals ??= device.part.terminals
        .filter(terminal => !st._staticDrives.has(terminal))
        .map(terminal => ({ terminal, pin: String(terminal).toLowerCase() }));
      const vLogic = model.vcc ?? this.vcc;
      for (const { terminal, pin } of device.terminals) {
        const ps = this.pinStates.get(pin);
        // pinThevenin returns the STRING 'high-z' for undriven modes, not
        // null — storing it as a drive made stampDevice compute 1/NaN and
        // poisoned the whole matrix (every node NaN, rendered as 0 V; a
        // fully-staged bench with a correct gp15 drive read dark because
        // 28 innocent input pins each stamped NaN).
        const thev = ps ? pinThevenin(ps.mode, ps.driveHigh, vLogic) : null;
        if (thev && typeof thev === 'object') st.drives[terminal] = thev;
        else delete st.drives[terminal];   // high-Z / no state: no source
      }
    }
  }

  /** Build the pin source map from current pin states.
   *
   * Keyed by the NETLIST'S OWN terminal spelling: the solver joins
   * pinSources to terminals by exact string, and the terminal case is the
   * netlist author's (sidecars say d13/gp15, hand-written tests say P1.0).
   * pinStates keys are canonical lowercase; the bridge lives here, in
   * board-land, so the gated solver never learns about spelling. */
  /** Lowercased terminal names on every MCU-surface part (kind 'mcu' or a
   *  gpioFollowsPinStates device). A pin id matching one of these is a BARE
   *  pin — 'p1.0' is the 8051's P1.0, never part 'p1' terminal '0'. */
  _mcuSurfaceTerminals() {
    if (this._mcuSurface) return this._mcuSurface;
    const set = new Set();
    for (const part of this.parts) {
      const model = getDevice(part.kind);
      if (part.kind !== 'mcu' && !(model && model.gpioFollowsPinStates)) continue;
      for (const t of part.terminals) set.add(String(t).toLowerCase());
    }
    this._mcuSurface = set;
    return set;
  }

  /**
   * Resolve a chip-qualified pin id — `<partId>.<terminal>` — onto a part
   * terminal. This is how a machine adapter addresses chips the board has
   * no electrical model for: a 6502 machine's VIA emits `via.pa0`, and the
   * board turns that into a drive on whatever net the seated w65c22's PA0
   * terminal is wired to. No device model required — the part only has to
   * exist in the netlist. Bare MCU pin names win: they are checked first,
   * so an 8051's 'P1.0' never parses as part 'P1'.
   * @param {string} keyLower - already-lowercased pin id
   * @returns {{ partId: string, terminal: string } | null} canonical spelling
   */
  _resolveQualified(keyLower) {
    if (!keyLower.includes('.')) return null;
    if (this._mcuSurfaceTerminals().has(keyLower)) return null;
    if (!this._qualCache) this._qualCache = new Map();
    if (this._qualCache.has(keyLower)) return this._qualCache.get(keyLower);
    let resolved = null;
    const dot = keyLower.indexOf('.');
    const partKey = keyLower.slice(0, dot);
    const termKey = keyLower.slice(dot + 1);
    for (const part of this.parts) {
      if (String(part.id).toLowerCase() !== partKey) continue;
      for (const t of part.terminals) {
        if (String(t).toLowerCase() === termKey) {
          resolved = { partId: part.id, terminal: String(t) };
          break;
        }
      }
      break;
    }
    // Brickwright's 8086 Blocks use P1/P2/P3 for 8255 ports A/B/C.
    // Resolve them only on a PC bench with one unambiguous 8255.
    const parallelPin = !resolved && /^p([1-3])\.([0-7])$/.exec(keyLower);
    if (parallelPin && this.parts.some(part => /^(i)?808[68]$/.test(part.kind))) {
      const interfaces = this.parts.filter(part => part.kind === 'i8255');
      if (interfaces.length === 1) {
        const port = 'abc'[Number(parallelPin[1]) - 1];
        const key = `p${port}${parallelPin[2]}`;
        const [ppi] = interfaces;
        const terminal = ppi.terminals.find(p => String(p).toLowerCase() === key);
        if (terminal !== undefined) resolved = {partId: ppi.id, terminal: String(terminal)};
      }
    }
    this._qualCache.set(keyLower, resolved);
    return resolved;
  }

  /** Thévenin drives for qualified pins, grouped per part — the machine-chip
   *  half of what _pinSources() does for the MCU body. */
  _qualifiedSources() {
    if (!this._hasQualifiedPin && this._shiftRegisters.size === 0) return null;
    /** @type {Map<string, Map<string, import('./types.js').TheveninSource>>} */
    const out = new Map();
    // A shift register's q outputs are Thevenin drivers exactly like a pin,
    // and the closed-form net resolver already treats them that way
    // (_gatherSourcesInner). MNA had no stamp for the part at all, so the
    // moment ONE nonlinear part — an LED, which is what every gallery bench
    // puts there — pushed the output net onto the MNA path, all eight outputs
    // sat at 0 V while the latch register held the right byte. Only the MNA
    // side is filled in here; the closed-form path still drives them itself,
    // so no output is driven twice.
    for (const part of this.parts) {
      if (part.kind !== 'shift_register') continue;
      const sr = this._shiftRegisters.get(part.id);
      if (!sr || sr.oeActive === false) continue; // /OE inactive: high-Z, no source
      const rOut = /** @type {number} */ (part.params?.rOut ?? 50);
      let terms = out.get(part.id);
      if (!terms) { terms = new Map(); out.set(part.id, terms); }
      for (let i = 0; i < 8; i++) {
        terms.set(`q${i}`, { vTh: ((sr.latchReg >> i) & 1) ? this.vcc : 0, rTh: rOut });
      }
    }
    if (!this._hasQualifiedPin) return out.size ? out : null;
    for (const [key, state] of this.pinStates) {
      const q = this._resolveQualified(key);
      if (!q) continue;
      const thev = pinThevenin(state.mode, state.driveHigh, this.vcc);
      if (!thev || typeof thev !== 'object') continue; // high-z: no source
      let terms = out.get(q.partId);
      if (!terms) { terms = new Map(); out.set(q.partId, terms); }
      terms.set(q.terminal, thev);
    }
    return out.size ? out : null;
  }

  /**
   * The pin state driving one MCU-body terminal.
   *
   * The case-blind join, plus dual-function package pins: the STC12's
   * PDIP-40 pin 9 is RST by default and GPIO P4.7 under P4SW, so a netlist
   * that named it one way used to be undrivable through the other — the
   * unused spelling was bit-identical to a terminal that does not exist
   * (measured; src/pin-aliases.js carries the volts and the unique-match
   * rule). The pin's OWN declared name always wins; the alias only fills a
   * terminal nothing drove.
   *
   * Every electrical lookup of an MCU terminal goes through here: the MNA
   * path's `_pinSources`, both closed-form source traces, the digital fast
   * path's qualifier, and the DRC's "is this pin driving" questions. A pin
   * that drove on one path and not another would be exactly the "plausible,
   * wrong" split this project forbids.
   *
   * @param {string} partId
   * @param {string} terminal terminal name in any spelling
   * @returns {PinState | undefined}
   */
  _pinStateFor(partId, terminal) {
    const key = String(terminal).toLowerCase();
    const own = this.pinStates.get(key);
    if (own) return own;
    const alias = this._pinAliases?.get(partId)?.get(key);
    return alias === undefined ? undefined : this.pinStates.get(alias);
  }

  _pinSources() {
    /** @type {Map<string, import('./types.js').TheveninSource>} */
    const pinSources = new Map();
    for (const part of this.parts) {
      if (part.kind !== 'mcu') continue;
      for (const terminal of part.terminals) {
        const state = this._pinStateFor(part.id, terminal);
        if (state) pinSources.set(terminal, pinThevenin(state.mode, state.driveHigh, this.vcc));
      }
    }
    return pinSources;
  }

  /**
   * Does this netlist contain parts the closed-form walker cannot represent?
   * If so, node voltages must come from the full MNA solve — the walker would
   * silently report voltages as if those parts were absent, which is the
   * "plausible, wrong" answer this project's doctrine forbids.
   */
  /**
   * WHICH JUNCTION MODEL THIS PART USES, and the reason there is a choice.
   *
   * MEASURED 2026-09-12 against test/golden/ngspice_diode.json, 19 cases over
   * five junction families:
   *
   *     PWL default        mean 11.4% error   worst 100%
   *     Shockley default   mean  1.8% error   worst 7.8%
   *
   * The 100% is not a calibration offset. Two 2.0 V LEDs on a 3.3 V rail read
   * 0.000 mA under PWL where ngspice and Shockley both say 0.020 mA: the hard
   * knee reports a conducting circuit as DARK. That is the failure this routing
   * exists to prevent.
   *
   * SO WHY NOT SHOCKLEY EVERYWHERE. Routing a junction past the walker costs
   * about 4x per solve (measured: ~80 us -> ~330 us on a one-LED circuit, ratio
   * stable across three runs on a loaded box). Paid on every LED circuit
   * including the ones where PWL is already within 2%, that is a real cost in a
   * live editor.
   *
   * THE THRESHOLD IS DERIVED, NOT PICKED. Sweeping supply headroom
   * (Vcc - sum of forward drops) against the worst disagreement over R and
   * topology gives a curve that asymptotes at ~13.7%:
   *
   *     headroom <= 0 V    93-100%   <- qualitative: PWL says cut off
   *              1.0 V       32.8%
   *              2.0 V       18.7%   <- within 1.4x of the asymptote
   *              4.0 V       13.7%   asymptote
   *
   * Above ~2 V the walker is as good as it will ever be and routing buys
   * nothing; below it the error climbs steeply into the qualitative failure. So
   * 2 V is where the walker stops being adequate, and that is the number.
   *
   * CONSERVATIVE BY CONSTRUCTION: the headroom is computed against the sum of
   * EVERY junction's forward drop, not per series path. Parallel branches are
   * therefore over-counted, headroom is under-estimated, and the decision errs
   * toward MNA — slower, never less accurate.
   */
  /**
   * Headroom for ONE junction: the supply less the forward drops of the
   * junctions IN SERIES WITH IT.
   *
   * This used to sum vf over EVERY junction in the netlist, so routing depended
   * on parts sharing no current path. lego-38 measured the consequence: a
   * second LED on a different, undriven pin — carrying 0.0000 A — moved the
   * first LED's current, because the global sum dropped the computed headroom
   * from 3.00 V to 1.00 V and flipped that LED from the piecewise path to the
   * exponential one. A part conducting nothing cannot change another branch,
   * and a routing input a parallel branch can move is not headroom.
   *
   * Series membership is derived from the netlist: two junctions are in series
   * when a net joins them AND NOTHING ELSE, so the same current must pass
   * through both. A net with a third terminal is a branch point and ends the
   * chain. That keeps the case E1.3b cared about — a string of junctions
   * against a supply barely clearing their sum — while making a parallel
   * branch irrelevant, which it physically is.
   */
  _junctionHeadroomFor(part) {
    const vfOf = p => Number(junctionVf(p)) || 0;
    const isJunction = p => p.kind === 'led' || p.kind === 'diode';
    const byId = new Map(this.parts.map(p => [p.id, p]));
    const allNets = this.nets || [];
    const chain = new Set([part.id]);
    const queue = [part.id];
    while (queue.length) {
      const id = queue.pop();
      for (const net of allNets) {
        const terms = net.terminals || [];
        if (terms.length !== 2) continue;          // a branch point ends the chain
        if (!terms.some(t => t.part === id)) continue;
        for (const t of terms) {
          const other = byId.get(t.part);
          if (!other || chain.has(other.id) || !isJunction(other)) continue;
          chain.add(other.id);
          queue.push(other.id);
        }
      }
    }
    let total = 0;
    for (const id of chain) { const p = byId.get(id); if (p) total += vfOf(p); }
    return (Number(this.vcc) || 0) - total;
  }

  _needsMNA() {
    // A finite probe input is a real parallel branch, and the capacitance is
    // real storage. The closed-form walker knows neither; answering from it
    // would display an unloaded voltage while the scope claims a loaded one.
    for (const [, ch] of this._scopeChannels) {
      if (ch.currentClock === 'simulation') return true; // Accepted branch-current authority, never a walker guess.
      if (ch.type === 'voltage' && ch.referenceNetId !== null
          && (ch.inputOhms !== null || ch.inputFarads !== null)) return true;
    }
    // A part at its own temperature (thermal model) is beyond the walker.
    if (this._thermal) return true;
    // So is a supply with a power-on rise (mna.js SUPPLY_RISE_SEC).
    if (this._longestSupplyRise() > 0) return true;
    for (const p of this.parts) {
      if (MNA_ONLY_KINDS.has(p.kind) || getDevice(p.kind)) return true;
      // An LED with a photocurrent carries a hidden solver element.
      if (p.kind === 'led' && Number(p.params?.photoSensitivity) > 0) return true;
      // An opted-in Shockley junction is beyond the walker's knee
      // vocabulary: letting the walker answer nodeVoltage while the
      // instruments answer from the exponential model is two truths on
      // one bench (spec-updates/shockley-junction-limiting.md).
      // The stamp from setNetlist — the same answer the solver will use.
      // A DIODE, that is: an exponential LED in a plain chain is one scalar
      // equation the walker solves on the MNA's own device (_solveLedChain,
      // ledSeriesCurrent), so it stays on the closed-form path.
      if (p.kind === 'diode' && (p._junctionModel ?? junctionModelOf(p)) === 'shockley') return true;
    }
    // A potentiometer with a LOADED wiper is beyond the walker:
    // _solvePot answers the unloaded midpoint while _solveLedChain treats
    // that midpoint as an ideal source — a stitched answer that violates
    // KCL at the wiper by exactly what the load draws (measured: a 10 kΩ
    // pot at 50 % feeding 220 Ω + LED read 2.5000 V while sourcing
    // 2.174 mA from nowhere; found by the examples owner's KCL residual
    // check, 2026-08-23).
    //
    // AN MCU *INPUT* IS HIGH-Z. AN MCU *OUTPUT* IS 25 OHMS, AND THIS EXEMPTED
    // THE PART RATHER THAN THE MODE.
    //
    // The test was `other.kind !== 'mcu'`, which is a claim about a part where
    // the thing that matters is a claim about a pin: a push-pull pin, an
    // open-drain pin driving low, and both input-pullup and input-pulldown all
    // LOAD the wiper. Only a plain input does not. So the walker answered for a
    // pot whose wiper was being driven, and `_solvePot` returns the UNLOADED
    // midpoint.
    //
    // Measured on the gallery topology {vcc, pot 10k, mcu} with the wiper on
    // P1.3, the pin push-pull high:
    //
    //   engine                       2.500000 V   (the bare midpoint)
    //   ngspice                      4.975248 V
    //   (5/25 + 5/5000)/(1/25 + 1/5000 + 1/5000) = 4.975248 V   analytic
    //
    // 2.48 V out, and it accounted for 11 of the 47 remaining disagreements in
    // the 2,163-circuit gallery sweep -- every one of them an `analogRead`
    // example on a board kind whose GPIO is a bare `mcu`. The same circuit
    // passes on every dev-board kind, because those are not `kind === 'mcu'`
    // and so were never exempted.
    //
    // `pinThevenin` is asked rather than a mode list restated here: it already
    // returns the string 'high-z' for exactly the modes that do not load, and a
    // second copy of that rule is how the two would drift apart.
    //
    // The topological half is still memoised; the MODE half cannot be, because
    // it changes on every `setPin`. So the pins are collected once and their
    // modes consulted per call.
    if (this._wiperLoaded === undefined) {
      this._wiperLoaded = false;
      this._wiperMcuPins = [];
      for (const p of this.parts) {
        if (p.kind !== 'potentiometer') continue;
        const wnetId = this._netForTerminal(p.id, 'wiper');
        if (!wnetId) continue;
        const wnet = (this._solveNets ?? this.nets).find(n => n.id === wnetId);
        if (!wnet) continue;
        for (const t of wnet.terminals) {
          if (t.part === p.id) continue;
          const other = this.partMap.get(t.part);
          if (!other) continue;
          if (other.kind === 'mcu') this._wiperMcuPins.push(String(t.terminal).toLowerCase());
          else { this._wiperLoaded = true; break; }
        }
        if (this._wiperLoaded) break;
      }
    }
    if (this._wiperLoaded) return true;
    for (const pin of this._wiperMcuPins ?? []) {
      const ps = this.pinStates.get(pin);
      if (!ps) continue;                       // never driven: still high-Z
      let th;
      try { th = pinThevenin(ps.mode, ps.driveHigh, this.vcc); } catch { return true; }
      if (th !== 'high-z') return true;        // a driven pin loads the wiper
    }
    // Shared-LED fan-out is beyond the walker's vocabulary: _solveLedChain
    // traces each LED's series path INDEPENDENTLY, so two LEDs sharing a
    // net (a multiplexed display's segment bus, a charlieplexed pair)
    // produce a phantom operating point — a diode 'conducting' at full
    // brightness while the shared resistor carries no current (found via
    // the seven_seg_3 composite, 2026-08-16; reproduced with three bare
    // LEDs on one anode net). The walker's own doctrine applies: beyond
    // the vocabulary, one full MNA solve answers everything coherently.
    // Qualified pins drive arbitrary part terminals — outside the walker's
    // vocabulary entirely.
    if (this._hasQualifiedPin) return true;
    // RESOLVED (was KNOWN GAP 2026-08-17): rail-parallel caps now handled
    // in _integrateCapacitors — the rSource=0 instant-charge path sets the
    // cap voltage to vTarget directly. Series RC exponentials preserved.
    if (this._ledFanout === undefined) {
      const seen = new Set();
      this._ledFanout = false;
      for (const net of this.nets) {
        let count = 0;
        for (const t of net.terminals) {
          const part = this.partMap.get(t.part);
          if (part && part.kind === 'led') count++;
        }
        if (count >= 2) { this._ledFanout = true; break; }
      }
      void seen;
    }
    return this._ledFanout;
  }

  /** Any capacitor or inductor present? */
  /**
   * Does any default transistor carry input capacitance (`parasiticCaps`)?
   * Such a network is not memoryless: a latch or a thyristor holds its state
   * between source events, so a time-varying source's pulse must be
   * integrated through rather than skipped by one endpoint solve.
   */
  _hasDeviceCapacitance() {
    for (const p of (this._solveParts ?? this.parts)) {
      if (parasiticCaps(p).length) return true;
    }
    return false;
  }

  _hasReactive() {
    // SOLVER view, not the drawing: hidden reactive parts (motor
    // windings, macromodel poles) must pull advanceTo into transient
    // integration too — a macro op-amp's internal capacitor never
    // charged because this scanned only the public parts, and the
    // follower sat at 0 V forever.
    for (const p of (this._solveParts ?? this.parts)) {
      if (p.kind === 'capacitor' || p.kind === 'inductor' || p.kind === 'transformer') return true;
      if (p.kind === 'npn' || p.kind === 'pnp') {
        // Declared nonzero or invalid charge must reach the transient validator,
        // including a piecewise card which cannot implement it.
        if (['cje', 'cjc', 'tf'].some(field => p.params?.[field] !== undefined
          && (!Number.isFinite(p.params[field]) || p.params[field] !== 0))) return true;
      }
    }
    return false;
  }

  /**
   * Current transient execution mode. A network with no storage, scheduled
   * device state, shift-register state, or scope time grid has no history to
   * integrate: its value at t depends only on the sources at t. Such a board
   * can solve each requested endpoint directly. Opening a scope deliberately
   * leaves it on the adaptive path because scope buckets require intermediate
   * samples, not merely the final endpoint.
   *
   * @returns {'algebraic-direct'|'source-constrained-inductor-direct'|'adaptive'}
   */
  _transientIntegrationMode() {
    if (this._sourceConstrainedInductorDirect()) return 'source-constrained-inductor-direct';
    return !this._hasReactive() && !this._hasDeviceCapacitance()
      && this._deviceStates.size === 0
      && this._shiftRegisters.size === 0
      && this._scopeChannels.size === 0
      && this._meterWatches.size === 0
      ? 'algebraic-direct' : 'adaptive';
  }

  /**
   * Recognize the one reactive topology whose state is not free: an ideal
   * current source directly across one ideal inductor. KCL fixes iL(t) from
   * the source at every instant and vL=L*diL/dt, so subtracting two nearly
   * equal companion currents is both needless and ill-conditioned.
   */
  _sourceConstrainedInductorDirect() {
    if (this._scopeChannels.size || this._deviceStates.size || this._shiftRegisters.size) return null;
    const parts = this._solveParts ?? this.parts;
    if (parts.length !== 3) return null;
    const inductor = parts.find(part => part.kind === 'inductor');
    const source = parts.find(part => part.kind === 'isource');
    const ground = parts.find(part => part.kind === 'gnd');
    if (!inductor || !source || !ground || source.params?.wave !== 'spice-sine') return null;
    const henrys = Number(inductor.params?.henrys ?? inductor.params?.henries);
    if (!(henrys > 0) || !Number.isFinite(henrys)) return null;
    const a = this._netForTerminal(inductor.id, 'a');
    const b = this._netForTerminal(inductor.id, 'b');
    const pos = this._netForTerminal(source.id, 'pos');
    const neg = this._netForTerminal(source.id, 'neg');
    const reference = this._netForTerminal(ground.id, 'gnd');
    if (!a || !b || !pos || !neg || !reference || a === b
        || this._solveNets.length !== 2 || ![a, b].includes(reference)) return null;
    const same = pos === a && neg === b;
    const opposite = pos === b && neg === a;
    if (!same && !opposite) return null;
    return { inductor, source, a, b, reference, henrys,
      currentSign: same ? 1 : -1 };
  }

  /** Any source whose value moves with time? */
  _hasTimeVaryingSource() {
    // An antenna's stations are modulated: the detected programme is a
    // waveform even though no drawn source has one.
    if (this._radio) return true;
    // A supply with a power-on rise is a waveform while it rises.
    if (this._longestSupplyRise() > 0) return true;
    // Mains fields and junction noise move with time (src/fields.js).
    if (this._fields?.timeVarying) return true;
    // Sound at a listening transducer, a magnet falling through a coil.
    if (this._stimuli?.some(s => s.timeVarying())) return true;
    // A plucked string modulates its light path in time.
    if (this._optics?.hasModulation()) return true;
    for (const p of (this._solveParts ?? this.parts)) {
      if ((p.kind === 'vsource' || p.kind === 'isource')
          && p.params && p.params.wave && p.params.wave !== 'dc') {
        return true;
      }
    }
    return false;
  }

  /**
   * Conservative anti-alias ceiling derived from authored source features.
   * `null` means a moving/unknown waveform could not be characterised and the
   * caller must retain the fixed profile ceiling. Exact source corners remain
   * separate step barriers; this bound controls the intervals between them.
   *
   * @returns {number|null}
   */
  _sourceWaveformStepSec() {
    let bound = Infinity;
    let found = false;
    const admit = featureSec => {
      if (!(typeof featureSec === 'number' && Number.isFinite(featureSec) && featureSec > 0)) {
        return false;
      }
      bound = Math.min(bound, featureSec / SOURCE_WAVEFORM_INTERVALS);
      found = true;
      return true;
    };
    for (const part of (this._solveParts ?? this.parts)) {
      if (part.kind !== 'vsource' && part.kind !== 'isource') continue;
      const p = part.params ?? {};
      const wave = p.wave ?? 'dc';
      if (wave === 'dc') continue;
      if (wave === 'spice-pulse') {
        // Corners already land exactly and adaptive LTE resolves each finite
        // ramp. The repeating period is the independent anti-alias authority;
        // dividing a 1 ns ramp again would only manufacture 15 ps steps.
        if (!admit(p.per)) return null;
      } else if (wave === 'spice-pwl') {
        if (!Array.isArray(p.points) || p.points.length < 2) return null;
        for (let i = 1; i < p.points.length; i++) {
          if (!Array.isArray(p.points[i - 1]) || !Array.isArray(p.points[i])
              || !admit(p.points[i][0] - p.points[i - 1][0])) return null;
        }
      } else if (wave === 'spice-exp') {
        if (![p.tau1, p.tau2].every(admit)) return null;
      } else if (wave === 'spice-sine') {
        if (!admit(1 / p.freq)) return null;
        if (p.theta > 0 && !admit(1 / p.theta)) return null;
      } else if (wave === 'sine' || wave === 'triangle'
          || wave === 'square' || wave === 'pulse') {
        const freq = p.freq ?? 1000;
        if (!admit(1 / freq)) return null;
      } else if (wave === 'pcm') {
        // PCM is piecewise linear and has no separate corner scheduler, so
        // visit every authored sample interval rather than dividing it again.
        const rate = p.rate ?? 44100;
        if (!(typeof rate === 'number' && Number.isFinite(rate) && rate > 0)) return null;
        bound = Math.min(bound, 1 / rate);
        found = true;
      } else {
        return null;
      }
    }
    return found && Number.isFinite(bound) ? bound : null;
  }

  _fastestAliasingWaveform() {
    let periodSec = Infinity;
    let basis = null;
    for (const part of (this._solveParts ?? this.parts)) {
      if (part.kind !== 'vsource' && part.kind !== 'isource') continue;
      const { wave, freq = 1000 } = part.params ?? {};
      if (wave !== 'sine' && wave !== 'spice-sine' && wave !== 'triangle') continue;
      if (!Number.isFinite(freq) || freq <= 0) continue;
      const period = 1 / freq;
      if (period >= periodSec) continue;
      periodSec = period;
      basis = wave === 'triangle' ? 'fast-triangle-fidelity' : 'fast-sine-fidelity';
    }
    return { periodSec, basis };
  }

  /**
   * Effective internal transient-step ceiling before the finite duration of a
   * particular advance is known. The profile ceiling is a trace-fidelity cap:
   * it applies when a waveform source or scope makes intermediate time
   * observable. An authored analysis ceiling is independent and applies even
   * to a static-source storage network. Keeping these authorities separate is
   * what lets `.tran ... TMAX` honestly request 0.1 s without turning the
   * interactive profile's 100 us waveform cap into 200,000 invented steps.
   *
   * @returns {{maxStepSec:number|null,basis:string[]}}
   */
  _transientStepBound({ forLiveChunk = false } = {}) {
    const profile = this._transientAnalysisProfile;
    let maxStepSec = Infinity;
    const basis = [];
    if (this._scopeChannels.size > 0) {
      maxStepSec = Math.min(maxStepSec, profile.maxStepSec);
      basis.push('profile-scope-fidelity');
    } else if (this._hasTimeVaryingSource()) {
      const sourceStepSec = this._sourceWaveformStepSec();
      // The source-derived bound is a precision-analysis relaxation, never a
      // tightening: existing fast waveforms already rely on adaptive LTE and
      // exact corners, and must not gain thousands of invented substeps. The
      // interactive default keeps its shipped byte-for-behaviour cap.
      const derivedStepSec = profile.id === 'precision-v1' && sourceStepSec !== null
        ? Math.max(profile.maxStepSec, sourceStepSec)
        : null;
      maxStepSec = Math.min(maxStepSec, derivedStepSec ?? profile.maxStepSec);
      basis.push(derivedStepSec !== null
        ? 'source-waveform-fidelity'
        : (profile.id === 'precision-v1'
          ? 'profile-waveform-fidelity-fallback'
          : 'profile-waveform-fidelity'));
    }
    if (Number.isFinite(profile.authoredMaxStepSec)) {
      maxStepSec = Math.min(maxStepSec, profile.authoredMaxStepSec);
      basis.push('authored-analysis-maximum');
    }
    const opticStep = this._optics?.maxStepSec();
    if (opticStep > 0) {
      maxStepSec = Math.min(maxStepSec, opticStep);
      basis.push('optical-modulation-fidelity');
    }
    const rfStep = this._radio?.maxStepSec();
    if (rfStep > 0) {
      maxStepSec = Math.min(maxStepSec, rfStep);
      basis.push('rf-envelope-fidelity');
    }
    const fieldStep = this._fields?.maxStepSec();
    if (fieldStep > 0) {
      maxStepSec = Math.min(maxStepSec, fieldStep);
      basis.push('field-noise-fidelity');
    }
    for (const s of this._stimuli ?? []) {
      const h = s.maxStepSec();
      if (h > 0) { maxStepSec = Math.min(maxStepSec, h); basis.push('physical-stimulus-fidelity'); }
    }
    for (const [, ch] of this._scopeChannels) {
      if (ch.capture === 'sample' && (ch.type === 'voltage' || ch.currentClock === 'simulation')) {
        maxStepSec = Math.min(maxStepSec, Number(ch.intervalNs) / 1e9);
        basis.push('scope-sample-grid');
      }
    }
    // Full and half trials can agree at recurring waveform phases while
    // missing entire cycles. Sample within fast sine and triangle periods
    // without reducing the outer live quantum.
    if (!forLiveChunk && profile.id === 'interactive-v2' && this._hasTimeVaryingSource()) {
      const waveform = this._fastestAliasingWaveform();
      if (waveform.basis && waveform.periodSec <= maxStepSec) {
        maxStepSec = waveform.periodSec / 4;
        basis.push(waveform.basis);
      }
    }
    return { maxStepSec: Number.isFinite(maxStepSec) ? maxStepSec : null, basis };
  }

  /**
   * Full-MNA instantaneous solve: node voltages, LED currents and the
   * instrument cache all come from one solution.
   */
  _solveViaMNA(warmFrom = null) {
    let res = this._solveMNA(false, undefined, undefined, undefined, warmFrom);
    this._adoptSolution(res);
    // Devices react to the solved voltages (a gate sees its input change),
    // may change what they drive, and the network is re-solved — to a
    // bounded fixpoint, so a chain of gates settles within one event.
    // Optical links join the fixpoint: a receiver whose light moved with its
    // emitter's new current is re-solved too (src/optics.js).
    for (let round = 0; round < 10; round++) {
      const devices = this._updateDevices();
      const optical = this._optics ? this._optics.observe(res, this._opticalTempOf()) : false;
      if (!devices && !optical) break;
      res = this._solveMNA(false, undefined, undefined, undefined, res.converged !== false ? res : warmFrom);
      this._adoptSolution(res);
    }
  }

  /** Adopt an MNA solution as the board's current answer. */
  _adoptSolution(res) {
    this._liveSolveError = null;
    this.nodeVoltages = new Map(res.nodeVoltages);
    for (const part of this.parts) {
      if (part.kind !== 'led') continue;
      const c = res.branchCurrents.get(part.id);
      this.ledCurrents.set(part.id, Math.max(0, c ? -(c.get('anode') ?? 0) : 0));
    }
    this._mnaCache = res;
    // Track non-convergence — a solver that cannot converge must say so.
    // Returning the last iterate as if it were an answer is the numerical
    // form of the silent-degradation bug.
    this._lastSolveConverged = res.converged !== false;
    // And it must KEEP saying so. A static latch remembers its state only
    // through the previous solution, so a solve that failed lost that memory:
    // the next event's solve converges happily -- to the wrong state (a
    // thyristor that should have latched reads off) -- and `converged`
    // alone would then report nothing. Remember the first failure until
    // the netlist changes or power is cycled; getWarnings names it.
    if (res.converged === false && this._nonConvergedAtNs == null) this._nonConvergedAtNs = this.timeNs;
    for (const ch of this._scopeChannels.values()) this._scopeMeasurementFailed(ch, res);
    if (this._meterWatches.size > 0 && !res.deferredBjtChargeIds?.length) this._recordMeterSamples();
  }

  /**
   * Find the earliest device deadline strictly after `afterNs` and at or before `beforeNs`.
   * Returns the deadline bigint, or null if no deadline exists in that range.
   *
   * Devices with deadlines: relay (_pendingState.deadlineNs), ultrasonic (_echoEndNs).
   * Continuous devices (motor, servo, encoder) use a max sub-step interval instead.
   */
  /** Ids of the devices whose own deadline is exactly `tNs` (event accounting). */
  _devicesWakingAt(tNs) {
    const ids = [];
    for (const [id, state] of this._deviceStates) {
      // Loose equality on purpose: a model may hold its deadline as a number.
      if ((state._pendingState && state._pendingState.deadlineNs == tNs)
        || (state._measuring && state._echoEndNs == tNs)
        || (state._nextEdgeNs && state._nextEdgeNs == tNs)
        || (state._wakeNs && state._wakeNs == tNs)) ids.push(id);
    }
    return ids;
  }

  /**
   * The largest share of its per-device wake budget any device has used in
   * any advance on this board (0 = none, 1 = at the limit). For headroom
   * measurements; it never affects a result.
   */
  deviceEventBudgetPeak() { return this._deviceEventPeak; }

  _earliestDeviceDeadline(afterNs, beforeNs) {
    let earliest = this._nextBounceNs(afterNs, beforeNs);

    // Check registry device states for known deadline fields
    for (const [, state] of this._deviceStates) {
      // Relay-style deadline
      if (state._pendingState && state._pendingState.deadlineNs > afterNs &&
          state._pendingState.deadlineNs <= beforeNs) {
        if (earliest === null || state._pendingState.deadlineNs < earliest) {
          earliest = state._pendingState.deadlineNs;
        }
      }
      // Ultrasonic echo end
      if (state._measuring && state._echoEndNs > afterNs &&
          state._echoEndNs <= beforeNs) {
        if (earliest === null || state._echoEndNs < earliest) {
          earliest = state._echoEndNs;
        }
      }
      // Generic timed edge (PWM sensors like the Memsic 2125): a model
      // that sets _nextEdgeNs gets sub-stepped TO the edge, because
      // pulseIn-grade timing is the point — the 1 ms grid is not enough.
      if (state._nextEdgeNs && state._nextEdgeNs > afterNs &&
          state._nextEdgeNs <= beforeNs) {
        if (earliest === null || state._nextEdgeNs < earliest) {
          earliest = state._nextEdgeNs;
        }
      }
      // CANONICAL wake (spec-updates/scheduled-device-events.md): any
      // model may set state._wakeNs and be stepped TO it exactly — the
      // gate tpd machinery rides this; the legacy fields above keep
      // working for the devices that predate it.
      if (state._wakeNs && state._wakeNs > afterNs &&
          state._wakeNs <= beforeNs) {
        if (earliest === null || state._wakeNs < earliest) {
          earliest = state._wakeNs;
        }
      }
    }

    // For continuous devices (motor, encoder, servo): impose a max sub-step
    // of 1ms so they don't lose resolution on long jumps.
    // Only if the interval is large enough to warrant sub-stepping.
    const MAX_DEVICE_INTERVAL = 1_000_000n; // 1ms
    if (beforeNs - afterNs > MAX_DEVICE_INTERVAL) {
      const periodicDeadline = afterNs + MAX_DEVICE_INTERVAL;
      if (periodicDeadline <= beforeNs) {
        if (earliest === null || periodicDeadline < earliest) {
          earliest = periodicDeadline;
        }
      }
    }

    return earliest;
  }

  /**
   * Update 74HC595 shift register FSMs. Returns true if any output changed.
   * Called from the settle loop alongside _updateDevices.
   */
  /**
   * The power-on solve: the device fixpoint inside it primes edge detectors
   * (`_primingEdges`) rather than clocking them. A counter powered up under
   * a steady clock level counts nothing, also when its clock is driven by a
   * gate that starts at its init level and settles at the other one.
   */
  /**
   * The solveMNA options of the supplies' power-on rise at board time `tSec`
   * of a transient: how long ago they were switched on, and the rise of a
   * supply that states none. Empty when nothing can still be rising.
   * @param {number} tSec
   */
  _powerOnAge(tSec) {
    if (!this.powered || this._powerOnNs === null) return {};
    const age = tSec - Number(this._powerOnNs) / 1e9;
    if (!(age < this._longestSupplyRise())) return {};
    return { powerOnAgeSec: age, supplyRiseSec: this.supplyRiseSec ?? 0 };
  }

  /** The longest power-on rise any supply of this netlist has (seconds). */
  _longestSupplyRise() {
    let rise = Number(this.supplyRiseSec) > 0 ? Number(this.supplyRiseSec) : 0;
    for (const p of this._solveParts ?? this.parts) {
      const r = Number(p.params?.riseSec);
      if (r > rise) rise = r;
    }
    return rise;
  }

  _solvePowerOn() {
    this._primingEdges = this.powered;
    if (this.powered) this._powerOnNs = this.timeNs;
    try {
      this._solve();
    } finally {
      this._primingEdges = false;
    }
  }

  _updateShiftRegisters() {
    if (this._shiftRegisters.size === 0) return false;
    const priming = { priming: this._primingEdges };
    let changed = false;
    const VCC = this.vcc;
    const VIH = 0.7 * VCC;
    const VIL = 0.3 * VCC;

    for (const part of this.parts) {
      if (part.kind !== 'shift_register') continue;
      const sr = this._shiftRegisters.get(part.id);
      if (!sr) continue;

      // Overlay-first: if the digital fast path has deferred state for
      // a net, the overlay value is the electrically settled level — the
      // stale nodeVoltages would re-clock edges that _settleShiftRegister
      // already processed.
      const readV = (terminal) => {
        const n = this._netForTerminal(part.id, terminal);
        if (!n) return 0;
        const ov = this._digitalOverlay.get(n);
        return ov !== undefined ? ov : (this.nodeVoltages.get(n) ?? 0);
      };

      const dataV = readV('data');
      const clockV = readV('clock');
      const latchV = readV('latch');
      const oeV = readV('oe');

      const clockHigh = clockV > VIH;
      const latchHigh = latchV > VIH;
      const dataBit = dataV > VIH ? 1 : 0;
      const oeActive = oeV < VIL; // active LOW

      // Rising edge on clock: shift in data bit
      if (rose(sr, 'lastClock', clockHigh, priming)) {
        sr.shiftReg = ((sr.shiftReg << 1) | dataBit) & 0xFF;
      }

      // Rising edge on latch: copy shift to output
      if (rose(sr, 'lastLatch', latchHigh, priming)) {
        if (sr.latchReg !== sr.shiftReg) {
          sr.latchReg = sr.shiftReg;
          changed = true;
        }
      }

      // Update output drives based on OE and latch contents
      // (This is read by the MNA via the closed-form or MNA solver)
      // We store the drive state for the solver to pick up
      sr.oeActive = oeActive;
    }
    return changed;
  }

  /**
   * One update pass over all registered devices. True if any changed.
   * `atNs` is the time the devices are told: inside a transient chunk it
   * is the SUB-STEP time, not `this.timeNs` — the board sets timeNs to
   * the chunk end before integrating, so every timed device inside a
   * long advanceTo used to see the far future (a tpd gate scheduled its
   * flip relative to the chunk end and never fired mid-chunk).
   * @param {bigint} [atNs]
   * @param {boolean} [acceptedTransient] Accepted adaptive substep provenance;
   *   exposed only to models opting into transientUpdateContext.
   */
  /**
   * Whether a device update that reported a change is a DISCONTINUITY for the
   * transient integrator (deviceUpdateIsEdge): its discrete state changed
   * (discreteStateChange), or a drive appeared, vanished, changed its
   * resistance or reference, or moved its level by more than the analysis
   * tolerance. A gate drives its output to the voltage it reads on its own
   * supply pin, so on a rail that moves (a battery's internal resistance
   * under a changing load) its drive level changed on every accepted step,
   * often only in the last bit (9 vs 9.000000000000002), and every one of
   * those restarted the trapezoidal history with a backward-Euler seed and a
   * quarter step: a CD4093 window beside an LM386 blinker spent ~1,000
   * attempts per 100 us in which nothing switched. Such a drive is restamped
   * at the next solve all the same; only the restart is skipped.
   */
  _deviceUpdateIsEdge(before, after, supplyBefore = null, supplyNow = null) {
    // A state too large (or not plain enough) to snapshot: every reported
    // change stays an edge, as before.
    if (before === null) return true;
    const profile = this._transientAnalysisProfile;
    const tolOf = (a, b) => profile.absoluteVoltage + profile.relativeTolerance * Math.max(Math.abs(a), Math.abs(b));
    const da = before.drives ?? {};
    const db = after.drives ?? {};
    for (const k of new Set([...Object.keys(da), ...Object.keys(db)])) {
      const x = da[k] ?? null;
      const y = db[k] ?? null;
      if ((x === null) !== (y === null)) return true;
      if (x === null) continue;
      if (typeof x !== 'object' || typeof y !== 'object') return true;
      for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (key === 'vTh') {
          if (!(Number.isFinite(x.vTh) && Number.isFinite(y.vTh))) return true;
          if (Math.abs(x.vTh - y.vTh) <= tolOf(x.vTh, y.vTh)) continue;
          // A level that is the same FRACTION of the part's own supply (a
          // gate's high at its supply pin, a sensor's mid-rail output) only
          // followed that supply, which moves continuously: while the
          // supplies rise at power-on such a drive moved on every accepted
          // step, and every step restarted the history at a 1 ns seed.
          if (!(supplyBefore > 0 && supplyNow > 0)
            || Math.abs(x.vTh / supplyBefore - y.vTh / supplyNow) * Math.max(supplyBefore, supplyNow)
              > tolOf(x.vTh, y.vTh)) return true;
        } else if (x[key] !== y[key]) return true;
      }
    }
    const rest = (s) => { const o = { ...s }; delete o.drives; return o; };
    return discreteStateChange(rest(before), rest(after), { left: EVENT_STATE_BUDGET });
  }

  /** A device state's snapshot for _deviceUpdateIsEdge, or null when it cannot be taken. */
  _deviceEdgeSnapshot(state) {
    const copy = plainStateCopy(state, { left: EVENT_STATE_BUDGET });
    return copy === NOT_PLAIN ? null : copy;
  }

  /**
   * BELOW ITS SUPPLY, LOGIC DOES NOT CLOCK. No logic family is specified
   * below 2 V (74HC's minimum; 4000-series and TTL need more): there the
   * input stages and the flip-flops inside are not logic at all. A clocked
   * part whose own supply pins see less than that therefore only tracks its
   * inputs (the edge detector primes, src/devices/edge-detect.js), like at
   * the power-on settle, and acts on the first edge after its supply is up.
   * This is what makes the supply's power-on rise (mna.js SUPPLY_RISE_SEC)
   * safe for counters: a transistor that switches on at 0.7 V of a rising
   * rail pulls a clock line low long before the counter can count it.
   * Parts without a wired supply pin (behavioural parts on the board rail)
   * are unaffected.
   * @param {Part} part
   * @param {Function} read
   */
  /** The voltage across a part's own supply pins (vcc/vdd to gnd/vss), or null. */
  _ownSupply(part, read) {
    const t = part.terminals;
    if (!Array.isArray(t)) return null;
    const pos = t.includes('vcc') ? 'vcc' : t.includes('vdd') ? 'vdd' : null;
    const neg = t.includes('gnd') ? 'gnd' : t.includes('vss') ? 'vss' : null;
    if (!pos || !neg || !read.connected(pos) || !read.connected(neg)) return null;
    return read(pos) - read(neg);
  }

  _belowLogicSupply(part, read) {
    const supply = this._ownSupply(part, read);
    // Exactly 0 V is a supply pin on a net nothing drives: the models read
    // that as the board's default rail (`read('vcc') || 5`), and so does this.
    if (supply === null || read(part.terminals.includes('vcc') ? 'vcc' : 'vdd') === 0) return false;
    return supply < LOGIC_MIN_SUPPLY_V;
  }

  _updateDevices(atNs = this.timeNs, solution = this._mnaCache, measurementOnly = false, acceptedTransient = false) {
    if (solution?.deferredBjtChargeIds?.length) return false;
    let changed = false;
    // Power-on settle: edge detectors record, they do not clock. The first
    // pass that changes nothing has seen the settled levels; priming ends.
    const priming = this._primingEdges && !measurementOnly;
    // Built-in shift registers
    if (!measurementOnly && this._shiftRegisters.size > 0) {
      if (this._updateShiftRegisters()) changed = true;
    }
    // Registry devices
    if (this._deviceStates.size === 0) {
      if (priming && !changed) this._primingEdges = false;
      return changed;
    }
    for (const part of this.parts) {
      const model = getDevice(part.kind);
      if (!model || !model.update) continue;
      if (measurementOnly && !model.measurement) continue;
      const state = this._deviceStates.get(part.id);
      const read = (terminal) => {
        const n = this._netForTerminal(part.id, terminal);
        if (!n) return 0;
        // Overlay first: while the digital fast path holds deferred
        // levels, the last-solved voltage on those nets is stale — a
        // decoder reading it would see phantom edges.
        const ov = this._digitalOverlay.get(n);
        return ov !== undefined ? ov : (this.nodeVoltages.get(n) ?? 0);
      };
      // An unconnected pin reads 0 V, indistinguishable from a grounded one;
      // a model whose open pin has an internal bias (555 CV) asks here.
      read.connected = (terminal) => Boolean(this._netForTerminal(part.id, terminal));
      // Whether two of this part's terminals are wired together (a gate's
      // output fed back into an input of the same chip).
      read.sameNet = (t1, t2) => {
        const n = this._netForTerminal(part.id, t1);
        return Boolean(n) && n === this._netForTerminal(part.id, t2);
      };
      this._attachMeasurementValidity(model, read, solution);
      if (model.transientUpdateContext === true) read.transient = acceptedTransient;
      if (priming || this._belowLogicSupply(part, read)) read.priming = true;
      // On an accepted transient step, `changed` means a discontinuity: the
      // trapezoidal history restarts and the step shrinks. A drive that only
      // tracks its own moving supply is not one (deviceUpdateIsEdge).
      const before = acceptedTransient && state ? this._deviceEdgeSnapshot(state) : undefined;
      // The part's own supply now and at its previous accepted update: a
      // drive that follows it in proportion is no edge (_deviceUpdateIsEdge).
      let supplyNow = null, supplyBefore = null;
      if (before !== undefined) {
        supplyNow = this._ownSupply(part, read);
        supplyBefore = this._deviceSupplies.get(part.id) ?? null;
        this._deviceSupplies.set(part.id, supplyNow);
      }
      try {
        if (model.update(part, state, read, atNs)
          && (before === undefined || this._deviceUpdateIsEdge(before, state, supplyBefore, supplyNow))) changed = true;
      } catch (error) {
        // A rejected accepted-step model invalidates the whole analog capture,
        // including earlier partial samples. Preserve ordinary callback and
        // observational semantics, and rethrow the original admission error.
        if (acceptedTransient && model.transientUpdateContext === true) {
          this._invalidateLiveMeasurements(error);
          this._transientAccuracyUnmet ||= {
            code: 'device-update-refused', stage: 'device-update',
            timeSec: Number(atNs) / 1e9, partId: part.id, detail: error.message,
          };
        }
        throw error;
      }
    }
    if (priming && !changed) this._primingEdges = false;
    return changed;
  }

  /**
   * Transient integration through MNA — adaptive trapezoidal with
   * backward-Euler restarts (spec-updates/adaptive-transient.md).
   *
   * Step control is step-doubling: one trapezoidal step of h against two of
   * h/2; the element states (capacitor voltages, inductor currents) carry
   * the error norm, the half-step result is the accepted one, and h scales
   * by err^(-1/3) (trap is order 2). The difference between the two is
   * scaled to the accepted result's own error by Richardson's 1/(2^p - 1)
   * (see LOCAL ERROR ESTIMATE below). The first step after any discrete
   * event (`_trapValid` false — setPin/setControl/power/netlist/device
   * flip) runs BE to re-seed the trapezoidal history; square/pulse source
   * edges truncate the step so the edge is a solve point, never straddled,
   * and restart BE on the far side. With the solver's factor-reuse ladder
   * the extra half-step solves are numeric refactors, not fresh
   * factorizations.
   *
   * Sampling ceiling: a scope retains the profile cap; a source-only analysis
   * derives a conservative anti-alias cap from its shortest authored feature.
   * Adaptive LTE, exact source-corner barriers and authored maxima can only
   * tighten it. An idle advance with neither runs to h = dtRemaining.
   *
   * @param {number} dtSec
   */
  _integrateTransientMNA(dtSec) {
    this._chargeBoundedAdvanceWork('advances');
    const tEnd = Number(this.timeNs) / 1e9;
    const t0 = tEnd - dtSec;
    const profile = this._transientAnalysisProfile;
    const RELTOL = profile.relativeTolerance;
    const ABSTOL_V = profile.absoluteVoltage;
    const ABSTOL_I = profile.absoluteCurrent;
    const H_MIN = profile.minStepSec;
    // A BE seed step is UNCONTROLLED (no error estimate), so it must be
    // tiny: a 100 µs BE step on a 5 kHz tank (ωh ≈ 3) eats the stored
    // energy before the trapezoidal controller ever runs. 1 ns keeps the
    // damping negligible AND makes the first observation after a source
    // edge or device wake effectively instant — a solve point lands just
    // past the discontinuity, so a tpd gate schedules from the edge, not
    // from wherever the next chunk boundary happened to fall (measured:
    // an 80 ns-late observation shifted a scheduled flip by 80 ns).
    const H_SEED = profile.seedStepSec;
    // The same copy-safe bound reported by transientAnalysisStatus(): profile
    // waveform/scope fidelity, authored analysis maximum and sample grid each
    // contribute independently. A board with none keeps the historical
    // endpoint-sized ceiling.
    const activeStepBound = this._transientStepBound().maxStepSec;
    const hMax = Math.min(dtSec, activeStepBound ?? dtSec);
    // A runaway backstop far above any real circuit; hitting it is
    // reported, never silently absorbed (the old 200-step cap's honesty,
    // kept at the new scale).
    const MAX_ATTEMPTS = profile.maxAttempts;

    this._syncDeviceGpioDrives();
    const pinSources = this._pinSources();
    const qual = this._qualifiedSources();
    let nSolves = 0;
    let gearPrevCv = this._capVoltagesPrev instanceof Map && this._capVoltagesPrev.size
      ? new Map(this._capVoltagesPrev) : null;
    let gearPrevIl = this._inductorCurrentsPrev instanceof Map && this._inductorCurrentsPrev.size
      ? new Map(this._inductorCurrentsPrev) : null;
    let gearPrevDtSec = Number.isFinite(this._gearPrevDtSec) && this._gearPrevDtSec > 0
      ? this._gearPrevDtSec : null;
    const canonicalGearRescue = () => profile.floorHistoryRestart === true && rescueAllowed;

    const constrained = this._sourceConstrainedInductorDirect();
    if (constrained) {
      this._chargeBoundedAdvanceWork('attempts');
      const amps = sourceCurrent(constrained.source, tEnd);
      const current = constrained.currentSign * amps;
      const voltage = constrained.henrys * constrained.currentSign
        * spiceSineDerivative(constrained.source.params ?? {}, tEnd);
      const voltageA = constrained.a === constrained.reference ? 0 : voltage;
      const voltageB = constrained.b === constrained.reference ? 0 : -voltage;
      this.nodeVoltages = new Map([
        [constrained.reference, 0], [constrained.a, voltageA], [constrained.b, voltageB],
      ]);
      this.inductorCurrents = new Map([[constrained.inductor.id, current]]);
      this.inductorVoltages = new Map([[constrained.inductor.id, voltage]]);
      this._mnaCache = {
        nodeVoltages: new Map(this.nodeVoltages),
        branchCurrents: new Map([
          [constrained.inductor.id, new Map([['a', -current], ['b', current]])],
          [constrained.source.id, new Map([['pos', amps], ['neg', -amps]])],
          ...this._solveParts.filter(part => part.kind === 'gnd')
            .map(part => [part.id, new Map()]),
        ]),
        converged: true,
        deviceStamps: new Map(),
      };
      this._lastSolveConverged = true;
      this._liveSolveError = null;
      this._trapValid = false;
      this._lastTransientSolves = 0;
      this._transientAttemptOverflow = false;
      this._transientAccuracyUnmet = null;
      this._transientAnalysisWork = {
        attempts: this._transientAnalysisWork.attempts + 1,
        solves: this._transientAnalysisWork.solves,
        advances: this._transientAnalysisWork.advances + 1,
      };
      if (this._meterWatches.size) this._recordMeterSamples(tEnd,this._mnaCache,constrained);
      return;
    }

    const validTransientSolution = r => {
      const maps = [r?.nodeVoltages, r?.branchCurrents, r?.capVoltagesNext,
        r?.capCurrentsNext, r?.inductorCurrentsNext, r?.inductorVoltagesNext];
      const finiteMap = map => map instanceof Map && [...map.values()].every(value =>
        value instanceof Map
          ? [...value.values()].every(Number.isFinite)
          : Number.isFinite(value));
      return r?.converged === true && maps.every(finiteMap);
    };
    const markSolveFailure = (r, stage, atSec) => {
      if (this._transientAccuracyUnmet || validTransientSolution(r)) return;
      this._transientAccuracyUnmet = {
        code: r?.converged === true ? 'non-finite-solve-state' : 'transient-solve-not-converged',
        stage, timeSec: atSec,
      };
      // An exponential transistor card carries only the charge it states. With
      // none, a regenerative circuit (astable, latch) has no solution past its
      // switching point, and this failure is the symptom -- say so, by part.
      const chargeless = (this._solveParts ?? this.parts).filter(p => {
        const em = (p.kind === 'npn' || p.kind === 'pnp') ? ebersMollParams(p) : null;
        return em && !(em.cje || em.cjc || em.tf);
      }).map(p => p.id);
      if (chargeless.length && r?.converged !== true) {
        this._transientAccuracyUnmet.hint = `exponential transistor card(s) ${chargeless.join(', ')} `
          + 'declare no junction charge (cje/cjc/tf); a switching circuit needs it to resolve its edges';
      }
    };
    // Newton state (junction voltages, region FSMs) at the last accepted
    // point seeds the next step's solve -- see `newtonSeed` in solveMNA.
    let seed = this._newtonSeed ?? null;
    // Each step's Newton starts from the last accepted solution, as SPICE
    // starts each timepoint from the previous one: a capacitor-free latch
    // elsewhere on the board must not be re-decided from zero every step.
    const entrySolution = this._mnaCache?.converged !== false
      && !this._mnaCache?.deferredBjtChargeIds?.length ? this._mnaCache : null;
    const warmOf = (r) => r ? { warmStart: { nodeVoltages: r.nodeVoltages,
      opampRegions: r.opampRegions, ...(r.warmState ?? {}) } } : {};
    // The minimum-step rescue (below) continues Newton through pseudo-time,
    // i.e. through node charge. An exponential transistor card that declares
    // no junction charge has, by its own statement, no continuous way across
    // a regenerative edge, and its failure is a diagnostic it must keep
    // (markSolveFailure names it), so such a board gets no rescue.
    const rescueAllowed = !(this._solveParts ?? this.parts).some(p => {
      const em = (p.kind === 'npn' || p.kind === 'pnp') ? ebersMollParams(p) : null;
      return em && !(em.cje || em.cjc || em.tf);
    });
    // THE LEFT LIMIT AT A SOURCE JUMP. A trapezoidal step truncated to end
    // exactly on a square or pulse edge evaluated the source at its end time
    // three ways (full step: t + h; second half: (t + h/2) + h/2), and the
    // rounding put the edge on either side: the full and half results then
    // disagreed by the whole jump (normalized error ~3,000), the step was
    // rejected, and the controller crept up to every edge of a function
    // generator by repeated fifths (a 4046 loop on a 300 Hz square: ten
    // rejected trials per input edge). A step that ends on the jump takes the
    // value before it -- the edge is a solve point, never straddled -- and
    // the backward-Euler seed that starts there sees the new level.
    let jumpEdgeEnd = null;
    const solveStep = (tStart, hs, method, cvS, ilS, ccS, lvS, seedS = seed, rescue = false, gearHistory = null) => {
      nSolves++;
      const gearOpts = method === 'gear2' ? {
        ...((gearHistory?.capVoltagesPrev ?? gearPrevCv)
          ? { capVoltagesPrev: gearHistory?.capVoltagesPrev ?? gearPrevCv } : {}),
        ...((gearHistory?.inductorCurrentsPrev ?? gearPrevIl)
          ? { inductorCurrentsPrev: gearHistory?.inductorCurrentsPrev ?? gearPrevIl } : {}),
        ...(Number.isFinite(gearHistory?.dtPrevSec ?? gearPrevDtSec)
          ? { dtPrevSec: gearHistory?.dtPrevSec ?? gearPrevDtSec } : {}),
      } : {};
      const r = this._solveLiveMNA(pinSources, {
        // At the minimum step only: let solveMNA continue a failed Newton
        // through pseudo-time (`transientRescue`) before the step is lost.
        ...(rescue && rescueAllowed ? { transientRescue: true } : {}),
        ...warmOf(res ?? entrySolution ?? coldEntry),
        // A step that ends ON a source's jump (square/pulse edge) sees the
        // source's value just before it: the jump belongs to the seed step
        // on the far side (see `jumpEdgeEnd` below).
        tSeconds: jumpEdgeEnd !== null && Math.abs(tStart + hs - jumpEdgeEnd) <= 1e-12
          ? jumpEdgeEnd - JUMP_EDGE_LEFT_SEC : tStart + hs,
        temperatureC: this.temperatureC,
        partTemperatures: this._thermal?.temps,
        transient: { dtSec: hs, method, capVoltages: cvS, inductorCurrents: ilS,
          capCurrents: ccS, inductorVoltages: lvS, newtonSeed: seedS ?? undefined, ...gearOpts },
        deviceStates: this._deviceStates,
        qualifiedSources: qual,
        // The supplies' power-on rise (mna.js supplyRampFraction).
        ...this._powerOnAge(tStart + hs),
        // Warm start for nonlinear-current laws: the last published point.
        nonlinearGuess: this.nodeVoltages,
        // Op-amp rail regions remember the last accepted step (hysteresis).
        opampRegionsGuess: (res ?? this._mnaCache)?.opampRegions,
        // A topology whose selective shunt proved singular (an island with
        // no reference) goes straight to the blanket shunt next time.
        blanketShunt: this._transientBlanketShunt === true,
        // Power off strips the sources but NOT the storage: capacitor
        // and inductor companions keep stamping, so stored energy
        // discharges through whatever network remains (the audit found
        // every discharge-on-power-loss demo frozen instead).
        powerOff: !this.powered,
      });
      if (r?.blanketShunt) this._transientBlanketShunt = true;
      this._recordSolveRescue(r, tStart + hs, hs);
      return r;
    };

    let cv = this.capVoltages;
    let il = this.inductorCurrents;
    let cc = this.capCurrents;
    let lv = this.inductorVoltages;
    let trapReady = this._trapValid;
    // Set by accept() when an optical receiver's light jumped (src/optics.js).
    let lightJumped = false;
    // POWER-ON ON A BALANCE POINT, WITH STORAGE. The transient from time
    // zero starts from every capacitor at its stored voltage, which is an
    // algebraic circuit at that instant. When that circuit is a
    // regenerative pair sitting exactly on its balance point (a toggle
    // flip-flop symmetric to the last resistor), the transient has nothing
    // to fall with but rounding noise, and a step that outgrows the pair's
    // nanosecond time constant damps even that: whether it fell depended on
    // how the first advance was chunked and on the junction model's rounding
    // (it stayed balanced for 20 ms with exponential steering diodes). The
    // power-on solve falls off it deterministically (`settleMetastable`);
    // when it did, the device input capacitances start charged to where it
    // fell -- they are picofarads, charged within nanoseconds of power-on --
    // so the transient begins on one side. A stable power-on point is left
    // exactly as it was, and nothing else is seeded.
    let coldEntry = null;
    if (t0 <= 0 && !trapReady && this.powered && this._hasDeviceCapacitance()) {
      const op = this._solveLiveMNA(pinSources, {
        tSeconds: t0, temperatureC: this.temperatureC,
        partTemperatures: this._thermal?.temps, capVoltages: cv,
        deviceStates: this._deviceStates, qualifiedSources: qual,
        settleMetastable: true });
      if (op?.converged && op.fellOffBalance) {
        cv = new Map(cv);
        for (const part of this._solveParts) {
          for (const cap of parasiticCaps(part)) {
            const value = (op.nodeVoltages.get(this._netForTerminal(part.id, cap.a)) ?? 0)
              - (op.nodeVoltages.get(this._netForTerminal(part.id, cap.b)) ?? 0);
            if (Number.isFinite(value)) cv.set(cap.key, value);
          }
        }
        seed = op.newtonState ?? seed;
        coldEntry = op;
      }
    }
    let t = t0;
    let h = Math.min(Math.max(this._transH, H_MIN), hMax, dtSec);
    let attempts = 0;
    let res = null;
    // Time of the last floor-step history restart (see the reject branch).
    let floorRestartAt = null;

    const publish = (r, atSec,quadratic = null) => {
      this.nodeVoltages = new Map(r.nodeVoltages);
      if (this._meterWatches.size > 0) this._recordMeterSamples(atSec,r,null,quadratic);
      if (this._scopeChannels.size > 0) {
        const remNs = BigInt(Math.max(0, Math.round((tEnd - atSec) * 1e9)));
        this._updateScopeChannels(this.timeNs - remNs, atSec, r);
      }
      if (this._netEnvelopeConfig) {
        const remNs = BigInt(Math.max(0, Math.round((tEnd - atSec) * 1e9)));
        this._updateNetEnvelopes(this.timeNs - remNs, atSec, r);
      }
    };
    const accept = (r, atSec,quadratic = null, stage = 'trap', stepSec = null) => {
      markSolveFailure(r, stage, atSec);
      if (stage === 'trap' && validTransientSolution(r)) trapAcceptedSinceRestart = true;
      if (stepSec !== null && Number.isFinite(stepSec) && stepSec > 0) {
        gearPrevCv = new Map(cv);
        gearPrevIl = new Map(il);
        gearPrevDtSec = stepSec;
      }
      cv = r.capVoltagesNext ?? cv;
      il = r.inductorCurrentsNext ?? il;
      cc = r.capCurrentsNext ?? cc;
      lv = r.inductorVoltagesNext ?? lv;
      seed = r.newtonState ?? seed;
      res = r;
      this._recordSolveRescue(r, atSec, stepSec);
      publish(r, atSec,quadratic);
      // One device pass per accepted step, told the SUB-STEP time — the
      // chunk-end time made every scheduled event inside a long advance
      // fire never or late. A flip is a discontinuity — trapezoidal
      // history restarts and the step shrinks to look closely.
      if (this._deviceStates.size > 0) {
        const remNs = BigInt(Math.max(0, Math.round((tEnd - atSec) * 1e9)));
        if (this._updateDevices(this.timeNs - remNs, r, false, true)) {
          trapReady = false;
          h = Math.max(H_MIN, h / 4);
        }
      }
      if (this._ledActionWatch) this._watchLedsAfterAction(atSec, r);
      // The radio's carrier phasors follow the accepted operating point
      // (src/radio.js: refreshed every few ms, or when a control moved).
      if (this._radio && r?.converged !== false) this._radio.onAccepted(this, atSec, r);
      // Junction noise follows the accepted breakdown current (src/fields.js).
      if (this._fields && r?.converged !== false) this._fields.onAccepted(this, atSec, r);
      // Optical links: the receivers' light follows this step's emitter
      // currents from the next step on (src/optics.js: no restart, no shrink).
      if (this._optics && r?.converged !== false) {
        this._optics.observe(r, this._opticalTempOf(), atSec);
        // An emitter that switched is a discontinuity at its receiver: restart
        // the trapezoidal history and look closely, as for a device flip.
        if (this._optics.lastEdge) {
          trapReady = false;
          lightJumped = true;
          h = Math.max(H_MIN, h / 4);
        }
      }
    };

    // No capacitor/inductor/device history and no scope grid means this is a
    // sequence of independent algebraic operating points. Adaptive stepping
    // used to solve every 100 us even when callers requested only 101 values
    // over six seconds (the measured 28-source Fourier case: at least 60,000
    // accepted steps and three MNA solves per step). One endpoint solve is
    // exact for this domain because no state is reused across time. This is
    // intentionally disabled by a scope: its intermediate buckets are
    // observable and still require the existing time grid.
    if (this._transientIntegrationMode() === 'algebraic-direct') {
      this._chargeBoundedAdvanceWork('attempts');
      attempts = 1;
      // Keep the established first-step diagnostic stage (`be`). With no
      // storage, BE and trapezoidal stamp the identical algebraic system.
      let direct = solveStep(t0, dtSec, 'be', cv, il, cc, lv);
      // Optical links read the emitters of the LAST solution: with no storage
      // the endpoint is algebraic, so iterate it until the light holds still.
      for (let k = 0; k < 6 && this._optics && validTransientSolution(direct)
        && this._optics.observe(direct, this._opticalTempOf()); k++) {
        const again = solveStep(t0, dtSec, 'be', cv, il, cc, lv);
        if (!validTransientSolution(again)) break;
        direct = again;
      }
      if (validTransientSolution(direct)) {
        t = tEnd;
        accept(direct, t, null, 'be', dtSec);
        trapReady = true;
      } else {
        // No operating point near the last one: a latch or flip-flop whose
        // trigger crossed its switching threshold inside this interval has
        // nowhere continuous to go in one algebraic jump. Integrate the
        // interval instead, through the device input capacitances
        // (`parasiticCaps` in mna.js), from the last accepted state. Only a
        // failed direct solve takes this path; every converging endpoint is
        // exactly what it was.
        trapReady = false;
        h = Math.min(H_SEED, dtSec);
      }
    }

    // Event localization (see the accepted-step branch below): resolve a
    // device change inside a step to EVENT_TOL instead of the step length.
    const localizeEvents = this._deviceStates.size > 0;
    const EVENT_TOL = Math.max(H_MIN, Math.min(1e-8, profile.maxStepSec * 1e-4));
    const MAX_LOCALIZATIONS = 256; // per chunk: a runaway backstop, not a rate
    let localizations = 0;
    let eventTarget = null;

    // THE BACKSTOP IS PER WINDOW OF SIMULATED TIME, NOT PER CALL. A runaway
    // is a controller that stops making progress, and 20,000 attempts inside
    // one 10 ms window is that. A long advance over a smooth fast source is
    // not: one 60 ms advance over a 3 kHz sine needs ~2,500 accepted steps
    // per 5 ms at the profile's 1 uV floor, and the per-call cap stopped it
    // at 47 ms although the same interval in 5 ms calls completed. Each
    // window now gets the profile's budget (and its own event localizations),
    // so an advance costs and answers the same however the caller chunks it,
    // and a stuck controller is still stopped within one window's budget.
    const ATTEMPT_WINDOW_SEC = 0.01;
    // Capacitors a device may put on backward Euler inside a trapezoidal
    // step (`dampedBy`); the local error estimate treats them as first order
    // while they are.
    const dampedCaps = (this._solveParts ?? []).filter(
      (p) => p.kind === 'capacitor' && p.params?.dampedBy);
    let windowAttempts = 0;
    let windowEnd = t + ATTEMPT_WINDOW_SEC;
    // Newton-failure memory: {h, until} after a trial Newton could not solve.
    let nfCap = null;
    let fatalTrialFailure = false;
    let trapFloorRestartAt = null;
    let trapAcceptedSinceRestart = false;
    while (t < tEnd - 1e-15 && windowAttempts < MAX_ATTEMPTS) {
      if (this._transientRunDeadlineMs !== null && Date.now() > this._transientRunDeadlineMs) {
        const timeoutError = new Error(`transient timeout guard exceeded at t=${t} s`);
        timeoutError.code = 'TRANSIENT_BUDGET_EXCEEDED';
        timeoutError.reason = 'timeout';
        this._transientAccuracyUnmet ||= {
          code: 'timeout-guard-exceeded', timeSec: t, stepSec: hEff ?? null,
        };
        this._invalidateLiveMeasurements(timeoutError);
        throw timeoutError;
      }
      if (t >= windowEnd) {
        windowAttempts = 0;
        localizations = 0;
        windowEnd = t + ATTEMPT_WINDOW_SEC;
      }
      this._chargeBoundedAdvanceWork('attempts');
      attempts++;
      windowAttempts++;
      // NEWTON-FAILURE MEMORY (see rejectTrial): a step size Newton could not
      // converge from here is not tried again until the time it spanned has
      // passed. The failure belongs to the edge that caused it: a
      // discontinuity (a reset, a switch, a device flip, a backward-Euler
      // restart) begins a new history, and a size that failed before it says
      // nothing about the steps after it.
      if (nfCap !== null && (t >= nfCap.until || !trapReady)) nfCap = null;
      if (nfCap !== null && h > nfCap.h) h = nfCap.h;
      let hEff = Math.min(h, tEnd - t, hMax);
      // A step that would end a rounding sliver short of the advance's end
      // takes the sliver with it. Left behind, the sliver (2e-15 s after
      // 0.716 + 0.0005 + 0.0005 + 0.001) is a step no stiff circuit can
      // solve: a 4.7 uF capacitor's companion conductance at 2e-15 s is
      // 2e9 S, Newton fails there, at the floor, and in the backward-Euler
      // restart, and the whole transient is refused at the end of an
      // advance that had converged everywhere else.
      if (tEnd - (t + hEff) < 1e-9 * hEff) hEff = tEnd - t;
      const requestedEnd = t + hEff;
      const barrier = this._transientStepBarrier(t, requestedEnd);
      if (barrier) hEff = barrier.atSec - t;
      const atEdge = barrier?.discontinuity === true;
      jumpEdgeEnd = atEdge && trapReady && this._sourceJumpsAt(barrier.atSec) ? barrier.atSec : null;

      // Only a genuine discontinuity takes the uncontrolled BE seed. A
      // floor-sized step goes through the trapezoidal controller like any
      // other — the old `hEff <= 2*H_MIN` shortcut was a self-trap: the
      // seed branch never grows h, so once the reject path drove h to
      // H_MIN every later step re-entered the seed at H_SEED and the
      // integrator marched 1 ns forever (measured: 5000 solves per 5 µs
      // on the charge-pump bench, 95 min for that one test file).
      if (!trapReady) {
        // Seed / floor step: single BE solve, no error control — kept tiny
        // (see H_SEED). When the discontinuity starts an authored finite
        // source segment, cap the seed at one tenth of that segment. A fixed
        // 1 ns seed spanning an entire 1 ns PULSE ramp integrates the ramp as
        // one endpoint-valued BE step and introduces millivolts of avoidable
        // error into a 1 us RC. BE's damping is still what a fresh
        // discontinuity needs; it simply cannot consume the whole feature.
        const nextCorner = this._nextSourceEdgeSec(t);
        const featureSeed = nextCorner !== null && nextCorner > t + 1e-15
          ? (nextCorner - t) / 10 : Infinity;
        let hSeed = Math.min(hEff, H_SEED, featureSeed);
        let r = solveStep(t, hSeed, 'be', cv, il, cc, lv);
        // A seed whose Newton fails is refined like any trial, down to the
        // floor, before its failure is recorded: right after an event that
        // leaves a regenerative pair balanced (an astable's keys pressed with
        // both bases at the knee), the 1 ns step was the one that could not
        // converge, and accepting it failed the whole transient.
        while (!validTransientSolution(r) && hSeed > H_MIN * 1.000001
          && windowAttempts < MAX_ATTEMPTS) {
          this._chargeBoundedAdvanceWork('attempts');
          attempts++;
          windowAttempts++;
          hSeed = Math.max(H_MIN, hSeed / 8);
          r = solveStep(t, hSeed, 'be', cv, il, cc, lv);
        }
        if (!validTransientSolution(r) && hSeed <= H_MIN * 1.000001) {
          r = solveStep(t, hSeed, 'be', cv, il, cc, lv, seed, true);
        }
        // An emitter that switched at this discontinuity switches its
        // receivers' light in the SAME seed: re-solve the seed with the light
        // it just produced (a short fixpoint, as for an algebraic endpoint).
        // Otherwise the light arrived one accepted step later, as a second
        // discontinuity with its own seed, collapse to tiny steps and slow
        // regrowth -- per edge of a 100 kHz optical link.
        if (this._optics && validTransientSolution(r)) {
          for (let k = 0; k < 4 && this._optics.observe(r, this._opticalTempOf(), t + hSeed); k++) {
            const again = solveStep(t, hSeed, 'be', cv, il, cc, lv);
            if (!validTransientSolution(again)) break;
            r = again;
          }
        }
        t += hSeed;
        accept(r, t, null, 'be', hSeed);
        // Only a seed that reached the edge crossed it.
        // A receiver whose light jumped at THIS accepted seed (its emitter
        // switched in it) starts the next step with a source step of its own:
        // that step is a seed too. Letting the trapezoidal rule take it, the
        // jump read as an error no step size could shrink, and the controller
        // halved its way down to ~10 ps on every edge of a 100 kHz optical
        // link (30 rejected solves per edge, then 20 doublings back up).
        trapReady = !(atEdge && hSeed >= hEff - 1e-18) && !lightJumped;
        lightJumped = false;
        continue;
      }

      // Newton failure belongs to a trial, not to accepted history. Refine
      // without publishing its state. A failure at the existing minimum step
      // is fatal; neither the controller's limits nor error scales change.
      const rejectTrial = r => {
        if (validTransientSolution(r)) return false;
        this._transientTrialFailures++;
        if (hEff > H_MIN * 1.000001) {
          h = Math.max(H_MIN, hEff / 2);
          this._recordRescue('step-reduction', {
            timeSec: t, fromStepSec: hEff, toStepSec: h,
            reason: 'newton-convergence-failure',
          });
          // Approaching a regenerative edge the largest step Newton can
          // converge shrinks with every accepted step. Growing the accepted
          // half straight back past the size that just failed cost two failed
          // solves (50 Newton iterations each, against ~3 for an accepted one)
          // per accepted step of the approach: a third of all Newton work of a
          // 60 kHz transistor astable.
          nfCap = { h, until: t + hEff };
          return true;
        }
        // At the floor the trapezoidal rule cannot converge here: restart
        // its history with the L-stable backward-Euler seed step (what any
        // discontinuity gets). A stiff winding edge (a motor switched on
        // again through its flyback diode) put the trap step at the floor
        // with Newton failing, or not, on the last bit of one exp(): fatal
        // on one CPU, fine on another. Only where the trapezoidal rule has
        // been working: once per instant, and not again until a trap step
        // has been accepted since — a circuit the trap rule cannot step at
        // all (a charge-free card past its edge) still fails, and fast.
        if (trapFloorRestartAt !== t && (trapFloorRestartAt === null || trapAcceptedSinceRestart)) {
          trapFloorRestartAt = t;
          trapAcceptedSinceRestart = false;
          trapReady = false;
          h = Math.max(H_MIN, h);
          return true;
        }
        markSolveFailure(r, 'trap', t + hEff);
        const error = new Error('transient Newton solve failed at minimum step');
        error.code = 'TRANSIENT_MINIMUM_STEP_SOLVE_FAILED';
        this._invalidateLiveMeasurements(error);
        fatalTrialFailure = true;
        trapReady = false;
        return true;
      };
      // A trial at the minimum step that Newton cannot solve gets one rescue
      // solve (pseudo-time continuation inside solveMNA) before it is fatal.
      const atMinStep = hEff <= H_MIN * 1.000001;
      const trial = (...args) => {
        const r = solveStep(...args);
        return validTransientSolution(r) || !atMinStep ? r
          : solveStep(...args.slice(0, 7), args[7] ?? seed, true);
      };
      const gearTrial = () => {
        if (!canonicalGearRescue()) return null;
        const prevCv = gearPrevCv, prevIl = gearPrevIl, prevDt = gearPrevDtSec;
        const gf = solveStep(t, hEff, 'gear2', cv, il, cc, lv, seed, false,
          { capVoltagesPrev: prevCv, inductorCurrentsPrev: prevIl, dtPrevSec: prevDt });
        if (!validTransientSolution(gf)) return null;
        const gh1 = solveStep(t, hEff / 2, 'gear2', cv, il, cc, lv, seed, false,
          { capVoltagesPrev: prevCv, inductorCurrentsPrev: prevIl, dtPrevSec: prevDt });
        if (!validTransientSolution(gh1)) return null;
        const gh2 = solveStep(t + hEff / 2, hEff / 2, 'gear2',
          gh1.capVoltagesNext ?? cv, gh1.inductorCurrentsNext ?? il,
          gh1.capCurrentsNext ?? cc, gh1.inductorVoltagesNext ?? lv,
          gh1.newtonState ?? seed, false,
          { capVoltagesPrev: cv, inductorCurrentsPrev: il, dtPrevSec: hEff / 2 });
        if (!validTransientSolution(gh2)) return null;
        return { full: gf, h1: gh1, h2: gh2 };
      };
      let usedGear = false;
      let full = trial(t, hEff, 'trap', cv, il, cc, lv);
      let h1;
      let h2;
      if (!validTransientSolution(full)) {
        const g = full?.rescue?.succeeded === true ? null : gearTrial();
        if (g) {
          full = g.full; h1 = g.h1; h2 = g.h2;
          usedGear = true;
          this._recordRescue('gear-2', { timeSec: t, stepSec: hEff, reason: 'newton-rescue' });
        }
      }
      if (!validTransientSolution(full)) { if (rejectTrial(full)) { if (fatalTrialFailure) break; continue; } }
      if (!usedGear) {
        h1 = trial(t, hEff / 2, 'trap', cv, il, cc, lv);
        if (!validTransientSolution(h1)) {
          const g = h1?.rescue?.succeeded === true ? null : gearTrial();
          if (g) {
            full = g.full; h1 = g.h1; h2 = g.h2;
            usedGear = true;
            this._recordRescue('gear-2', { timeSec: t, stepSec: hEff, reason: 'newton-rescue' });
          }
        }
      }
      if (!validTransientSolution(h1)) { if (rejectTrial(h1)) { if (fatalTrialFailure) break; continue; } }
      if (!usedGear) {
        h2 = trial(t + hEff / 2, hEff / 2, 'trap',
          h1.capVoltagesNext ?? cv, h1.inductorCurrentsNext ?? il,
          h1.capCurrentsNext ?? cc, h1.inductorVoltagesNext ?? lv, h1.newtonState ?? seed);
        if (!validTransientSolution(h2)) {
          const g = h2?.rescue?.succeeded === true ? null : gearTrial();
          if (g) {
            full = g.full; h1 = g.h1; h2 = g.h2;
            usedGear = true;
            this._recordRescue('gear-2', { timeSec: t, stepSec: hEff, reason: 'newton-rescue' });
          }
        }
      }
      if (!validTransientSolution(h2)) { if (rejectTrial(h2)) { if (fatalTrialFailure) break; continue; } }

      // LOCAL ERROR ESTIMATE: RICHARDSON, NOT THE RAW DIFFERENCE.
      //
      // A method of order p has a local error C*h^(p+1) per step. The full
      // step y_F carries C*h^(p+1); the two half steps y_H carry
      // 2*C*(h/2)^(p+1) = C*h^(p+1)/2^p. So
      //
      //     y_F - y_H = C*h^(p+1) * (1 - 2^-p)
      //     error(y_H) = C*h^(p+1)/2^p = (y_F - y_H) / (2^p - 1)
      //
      // y_H is the result accepted below, so its error is the difference
      // divided by 2^p - 1: 3 for the trapezoidal rule (p = 2), 1 for
      // backward Euler (p = 1). Comparing the raw difference against the
      // tolerance held every trapezoidal step to a third of it -- 3^(1/3) =
      // 1.44x shorter steps than the tolerance asks for. (No Gear/BDF2 here:
      // the controlled steps are trapezoidal; BE runs only as the
      // uncontrolled seed, and inside a trapezoidal step for a capacitor a
      // device marks `dampedBy` while its pole is clamped.)
      //
      // A BE capacitor inside the step is first order, so its own state takes
      // the factor 1 and the step-size exponent of a first-order error,
      // -1/2. The node voltages mix every state, so while a capacitor on BE
      // asks for it they take the conservative first-order estimate too (the
      // LM358 pole: its gallery benches were measured that way, and a
      // transistor divider clocked by one toggled at another instant without
      // it). A capacitor whose `dampedBy` says `nodesTrapezoidal` (the LM386
      // pole) leaves the nodes on the trapezoidal estimate: it is on BE only
      // while a stiff clamp pins its 0.1 ns mode, so its own truncation error
      // is nil, and judging every node first order cost an LM386 horn 30 %
      // more steps for the whole half period it rested on the clamp. The
      // flags change only on accepted steps, so the full step and both half
      // steps integrated the same way.
      let firstOrder = null;
      let nodesFirstOrder = false;
      if (profile.richardsonLte) for (const cap of dampedCaps) {
        const damp = cap.params.dampedBy;
        if (this._deviceStates.get(damp.part)?.poleClamped?.[damp.channel] === true) {
          (firstOrder ??= new Set()).add(cap.id);
          if (!damp.nodesTrapezoidal) nodesFirstOrder = true;
        }
      }
      const TRAP_RICHARDSON = profile.richardsonLte ? 3 : 1; // 2^2 - 1
      const BE_RICHARDSON = 1;                                // 2^1 - 1
      const nodeFactor = nodesFirstOrder ? BE_RICHARDSON : TRAP_RICHARDSON;
      let errTrap = 0;
      let errBe = 0;
      const note = (e, beState) => {
        if (beState) errBe = Math.max(errBe, e); else errTrap = Math.max(errTrap, e);
      };
      // The accepted public observables include node voltages, not only the
      // capacitor-voltage / inductor-current state.
      // A state-only estimate can look excellent while an inductor voltage
      // (a derivative of its current) remains measurably outside the requested
      // local scale. Compare the two endpoint solutions themselves as well as
      // their stored state so precision profiles control what callers read.
      for (const [id, vH] of h2.nodeVoltages ?? []) {
        const vF = full.nodeVoltages?.get(id) ?? 0;
        const sc = ABSTOL_V + RELTOL * Math.max(Math.abs(vH), Math.abs(vF));
        note(Math.abs(vF - vH) / (nodeFactor * sc), nodesFirstOrder);
      }
      for (const [id, vH] of h2.capVoltagesNext ?? []) {
        const vF = full.capVoltagesNext?.get(id) ?? 0;
        const sc = ABSTOL_V + RELTOL * Math.max(Math.abs(vH), Math.abs(vF));
        const be = firstOrder?.has(id) === true;
        note(Math.abs(vF - vH) / ((be ? BE_RICHARDSON : TRAP_RICHARDSON) * sc), be);
      }
      for (const [id, iH] of h2.inductorCurrentsNext ?? []) {
        const iF = full.inductorCurrentsNext?.get(id) ?? 0;
        const sc = ABSTOL_I + RELTOL * Math.max(Math.abs(iH), Math.abs(iF));
        note(Math.abs(iF - iH) / (TRAP_RICHARDSON * sc), false);
      }
      // Math.max keeps a NaN (a bailed solve), which is reported as non-finite.
      const err = Math.max(errTrap, errBe);
      // Step-size factor: a local error of order q = p + 1 scales as h^q, so
      // the step that meets the tolerance is h * err^(-1/q). Each class of
      // state proposes its own; the smaller wins.
      const stepFactor = () => Math.min(
        errTrap > 0 ? DMath.pow(errTrap, -1 / 3) : Infinity,
        errBe > 0 ? DMath.pow(errBe, -1 / 2) : Infinity);

      const atFloor = hEff <= H_MIN * 1.000001 && err > 1;
      // An error that does not shrink with the step is not truncation error:
      // the full step and the two half steps disagree by the same amount at
      // every h. That is the trapezoidal rule's undamped ringing on a history
      // that no longer fits the circuit -- an inductor voltage stored before a
      // device model moved its stamp (a motor's back-EMF follows its speed
      // between solves). Trapezoidal integration never damps that alternation
      // out, so refining further cannot help. Restart the history once at this
      // time with a damped BE seed, as at a discontinuity, before accepting a
      // floor step the controller knows to be inaccurate. Only the profiles
      // that opt in: the legacy policies keep their recorded behaviour.
      if (profile.floorHistoryRestart && atFloor && Number.isFinite(err)
        && floorRestartAt !== t) {
        floorRestartAt = t;
        const g = !usedGear ? gearTrial() : null;
        if (g) {
          // Local Gear-2 guard: BDF2 is L-stable and damps the trapezoidal
          // ringing that step refinement alone cannot remove at the floor.
          // Only accept it when its own step-doubling estimate meets tolerance;
          // otherwise fall through to the existing damped BE restart.
          let gearErr = 0;
          for (const [id, vH] of g.h2.nodeVoltages ?? []) {
            const vF = g.full.nodeVoltages?.get(id) ?? 0;
            const sc = ABSTOL_V + RELTOL * Math.max(Math.abs(vH), Math.abs(vF));
            gearErr = Math.max(gearErr, Math.abs(vF - vH) / (TRAP_RICHARDSON * sc));
          }
          for (const [id, vH] of g.h2.capVoltagesNext ?? []) {
            const vF = g.full.capVoltagesNext?.get(id) ?? 0;
            const sc = ABSTOL_V + RELTOL * Math.max(Math.abs(vH), Math.abs(vF));
            gearErr = Math.max(gearErr, Math.abs(vF - vH) / (TRAP_RICHARDSON * sc));
          }
          for (const [id, iH] of g.h2.inductorCurrentsNext ?? []) {
            const iF = g.full.inductorCurrentsNext?.get(id) ?? 0;
            const sc = ABSTOL_I + RELTOL * Math.max(Math.abs(iH), Math.abs(iF));
            gearErr = Math.max(gearErr, Math.abs(iF - iH) / (TRAP_RICHARDSON * sc));
          }
          if (gearErr <= 1 || !Number.isFinite(gearErr)) {
            publish(g.h1, t + hEff / 2, null);
            t += hEff;
            accept(g.h2, t, null, 'gear2', hEff);
            this._recordRescue('gear-2', {
              timeSec: t, stepSec: hEff, reason: 'trapezoidal-ringing-guard',
            });
            h = Math.min(Math.max(H_SEED, hEff * 2), hMax);
            continue;
          }
        }
        trapReady = false;
        h = H_SEED;
        continue;
      }
      const forcedAtFloor = atFloor;
      const nonFiniteError = !Number.isFinite(err);
      // EVENT LOCALIZATION. A device that changes state inside this step
      // (a 555 comparator crossing its threshold, a Schmitt input, a relay
      // pulling in) used to be noticed only at the step's END, so every
      // flip landed up to one whole step late -- a 6.9 kHz astable ran 8 %
      // slow with 18 % period jitter. Probe the devices against the step's
      // interpolated voltages; when one changes before the end, shorten the
      // step to the earliest instant it changes and take that step instead.
      if (err <= 1 && localizeEvents && localizations < MAX_LOCALIZATIONS
        && hEff > 2 * EVENT_TOL
        && !(eventTarget !== null && Math.abs(t + hEff - eventTarget) <= EVENT_TOL)) {
        const tau = this._locateDeviceEvent(t, hEff, this.nodeVoltages,
          h1.nodeVoltages, h2.nodeVoltages, tEnd, EVENT_TOL);
        if (tau !== null && tau < t + hEff - EVENT_TOL) {
          localizations++;
          eventTarget = tau;
          h = Math.max(H_MIN, tau - t);
          continue;
        }
      }
      if (err <= 1 || nonFiniteError || forcedAtFloor) {
        // Non-finite means a solve bailed (singular mid-step) — accept the
        // half-step result and let the convergence warning say so. An
        // at-floor step is accepted regardless of err: it cannot be
        // refined below H_MIN, and rejecting it would loop the controller
        // in place until MAX_ATTEMPTS.
        const quadratic=err<=1 ? this._acceptedMeterQuadrature(t,t+hEff/2,t+hEff,h1,h2) : null;
        publish(h1, t + hEff / 2,quadratic);
        t += hEff;
        accept(h2, t,quadratic, usedGear ? 'gear2' : 'trap', hEff);
        if ((forcedAtFloor || nonFiniteError) && !this._transientAccuracyUnmet) {
          this._transientAccuracyUnmet = {
            code: nonFiniteError ? 'non-finite-error-estimate' : 'minimum-step-accuracy-unmet',
            timeSec: t, stepSec: hEff, normalizedError: err,
          };
        }
        if (atEdge) trapReady = false;
        const grow = err > 0 ? Math.min(2, 0.9 * stepFactor()) : 2;
        h = Math.min(Math.max(hEff * grow, H_MIN), hMax);
      } else {
        h = Math.max(hEff * Math.max(0.2, 0.9 * stepFactor()), H_MIN);
      }
    }

    if (!fatalTrialFailure && t < tEnd - 1e-15) {
      // Backstop hit: finish with one BE step so board time and element
      // state agree (this.timeNs has already advanced), and say so.
      const finalStepSec = tEnd - t;
      const r = solveStep(t, finalStepSec, 'be', cv, il, cc, lv);
      accept(r, tEnd, null, 'be', finalStepSec);
      trapReady = false;
      this._transientAttemptOverflow = true;
      if (!this._transientAccuracyUnmet) {
        this._transientAccuracyUnmet = {
          code: 'step-attempt-budget-exceeded', timeSec: t,
          stepSec: tEnd - t, attempts: windowAttempts, maxAttempts: MAX_ATTEMPTS,
        };
      }
    }

    this.capVoltages = new Map(cv);
    this.inductorCurrents = new Map(il);
    this.capCurrents = new Map(cc);
    this.inductorVoltages = new Map(lv);
    this._capVoltagesPrev = gearPrevCv ? new Map(gearPrevCv) : new Map();
    this._inductorCurrentsPrev = gearPrevIl ? new Map(gearPrevIl) : new Map();
    this._gearPrevDtSec = gearPrevDtSec;
    this._trapValid = trapReady;
    this._newtonSeed = seed;
    this._transH = h;
    // Observable for the idle-advance solve-count oracle; costs nothing.
    this._lastTransientSolves = nSolves;
    this._transientAnalysisWork = {
      attempts: this._transientAnalysisWork.attempts + attempts,
      solves: this._transientAnalysisWork.solves + nSolves,
      advances: this._transientAnalysisWork.advances + 1,
    };
    if (res) {
      this.nodeVoltages = new Map(res.nodeVoltages);
      for (const part of this.parts) {
        if (part.kind !== 'led') continue;
        const c = res.branchCurrents.get(part.id);
        this.ledCurrents.set(part.id, Math.max(0, c ? -(c.get('anode') ?? 0) : 0));
      }
      this._mnaCache = res;
    }
  }

  /**
   * Find the earliest instant inside an accepted transient step at which a
   * device would change state, or null when none changes by the step's end.
   *
   * Devices are PROBED, not stepped: each eligible device's state is copied,
   * its update() is called against node voltages interpolated (piecewise
   * linearly through the step's mid-point solve) at a trial instant, and the
   * copy is put back. Bisection narrows the change to `tolSec`. Only devices
   * whose state is small plain data take part -- a model holding class
   * instances, functions or memory arrays (CPUs, bus peers, RAM) cannot be
   * rolled back faithfully and keeps the end-of-step update it always had.
   * Instruments (`measurement`), accepted-step models
   * (`transientUpdateContext`), MCU surfaces and models declaring
   * `eventLocalization: false` are never probed.
   *
   * @returns {number|null} seconds
   */
  _locateDeviceEvent(t0Sec, hSec, v0, vMid, v1, tEndSec, tolSec) {
    // Eligible devices, per netlist (the probe runs on every accepted step).
    if (!this._eventProbeCandidates) {
      this._eventProbeCandidates = [];
      for (const part of this.parts) {
        const model = getDevice(part.kind);
        if (!model || !model.update || model.eventLocalization === false || model.measurement
          || model.transientUpdateContext === true || model.gpioFollowsPinStates) continue;
        const read = (at) => {
          const r = (terminal) => {
            const n = this._netForTerminal(part.id, terminal);
            if (!n) return 0;
            const ov = this._digitalOverlay.get(n);
            return ov !== undefined ? ov : (at.get(n) ?? 0);
          };
          // The same question the accepted update can ask (`_updateDevices`).
          // Without it an open 555 CV read 0 V in the probe only: the upper
          // threshold sat at 0, every probe "found" a flip just past the step
          // start, and the integrator crawled (pc67 with CV open: 623,000
          // attempts for 30 ms against 1,900 with CV decoupled).
          r.connected = (terminal) => Boolean(this._netForTerminal(part.id, terminal));
          return r;
        };
        this._eventProbeCandidates.push({ part, model, read });
      }
    }
    const entries = [];
    for (const c of this._eventProbeCandidates) {
      if (this._eventProbeRefused?.has(c.part.id)) continue;
      const state = this._deviceStates.get(c.part.id);
      if (!state) continue;
      const copy = plainStateCopy(state, { left: EVENT_STATE_BUDGET });
      if (copy === NOT_PLAIN) {
        (this._eventProbeRefused ??= new Set()).add(c.part.id);
        continue;
      }
      entries.push({ ...c, state, copy });
    }
    if (!entries.length) return null;
    const saved = this.nodeVoltages;
    const tMid = t0Sec + hSec / 2;
    const tEnd = t0Sec + hSec;
    const probe = (tau) => {
      let at = v1;
      if (tau < tEnd) {
        at = new Map();
        const [va, vb, ta, tb] = tau <= tMid ? [v0, vMid, t0Sec, tMid] : [vMid, v1, tMid, tEnd];
        const f = tb > ta ? (tau - ta) / (tb - ta) : 1;
        for (const [id, b] of vb) {
          const a = va.get(id);
          at.set(id, a === undefined || !Number.isFinite(a) ? b : a + (b - a) * f);
        }
      }
      this.nodeVoltages = at;
      const atNs = this.timeNs - BigInt(Math.max(0, Math.round((tEndSec - tau) * 1e9)));
      let changed = false;
      for (const e of entries) {
        try {
          if (e.model.update(e.part, e.state, e.read(at), atNs)
            && discreteStateChange(e.copy, e.state, { left: EVENT_STATE_BUDGET })) changed = true;
        } catch {
          // A probe is a question, not a step: the accepted update owns
          // every refusal. Undo and leave this device to it.
        } finally {
          restorePlainState(e.state, e.copy);
        }
      }
      return changed;
    };
    try {
      if (!probe(tEnd)) return null;
      let lo = t0Sec, hi = tEnd;
      while (hi - lo > tolSec) {
        const mid = (lo + hi) / 2;
        if (probe(mid)) hi = mid; else lo = mid;
      }
      return hi;
    } finally {
      this.nodeVoltages = saved;
    }
  }

  /**
   * Earliest scheduled device wake strictly after `tSec`, in seconds —
   * or null. Scans `state._wakeNs` (the canonical field); cheap, a few
   * devices at most.
   * @param {number} tSec
   * @returns {number | null}
   */
  _nextDeviceWakeSec(tSec) {
    let next = null;
    for (const [, state] of this._deviceStates) {
      if (!state._wakeNs) continue;
      const wSec = Number(state._wakeNs) / 1e9;
      if (wSec > tSec + 1e-15 && (next === null || wSec < next)) next = wSec;
    }
    return next;
  }

  /**
   * Next corner of any square/native-pulse/SPICE-PULSE source strictly after
   * `tSec`, in seconds — or null. Sine/triangle/pcm are smooth and the LTE
   * controller handles them; authored PULSE ramp corners need exact alignment.
   * @param {number} tSec
   * @returns {number | null}
   */
  /**
   * The next 'sample'-capture grid instant after tSec, in seconds, or null.
   *
   * Used as a step barrier so the value a sample channel stores is the
   * solution AT its sample instant rather than an interpolation between the
   * solves either side. Unlike a source edge this is not a discontinuity: the
   * caller truncates the step and does NOT restart backward Euler.
   *
   * Voltage channels requesting `capture: 'sample'` and explicit simulation-
   * clock current channels are considered, so an
   * envelope channel — which is every channel any existing bench opens — adds
   * no barriers and costs nothing.
   *
   * @param {number} tSec
   * @returns {number | null}
   */
  _nextSampleGridSec(tSec) {
    if (this._scopeChannels.size === 0) return null;
    let next = null;
    for (const [, ch] of this._scopeChannels) {
      if (ch.capture !== 'sample' || (ch.type !== 'voltage' && ch.currentClock !== 'simulation')) continue;
      const at = Number(ch._nextSampleNs) / 1e9;
      if (at > tSec + 1e-15 && (next === null || at < next)) next = at;
    }
    return next;
  }

  /**
   * Choose the nearest transient step barrier in (tSec, requestedEndSec].
   * Source corners and device wakes restart integration history; a sample
   * grid only truncates the step. Coincident barriers inherit discontinuity.
   * Selection is centralized so a later source edge cannot leave a sticky
   * restart flag when an earlier sample point actually wins.
   *
   * @param {number} tSec
   * @param {number} requestedEndSec
   * @returns {{atSec:number, discontinuity:boolean}|null}
   */
  _transientStepBarrier(tSec, requestedEndSec) {
    const candidates = [
      { atSec: this._nextSourceEdgeSec(tSec), discontinuity: true },
      { atSec: this._nextDeviceWakeSec(tSec), discontinuity: true },
      { atSec: this._nextSampleGridSec(tSec), discontinuity: false },
    ].filter(candidate => candidate.atSec !== null
      && candidate.atSec > tSec + 1e-15
      && candidate.atSec <= requestedEndSec + 1e-15);
    if (!candidates.length) return null;
    const atSec = Math.min(...candidates.map(candidate => candidate.atSec));
    return {
      atSec: Math.min(atSec, requestedEndSec),
      discontinuity: candidates.some(candidate => candidate.discontinuity
        && Math.abs(candidate.atSec - atSec) <= 1e-15),
    };
  }

  /**
   * Whether a native square or pulse source jumps at `atSec` (an edge
   * _nextSourceEdgeSec found). SPICE PULSE/PWL corners are continuous and
   * keep their exact endpoint evaluation.
   */
  _sourceJumpsAt(atSec) {
    for (const part of (this._solveParts ?? this.parts)) {
      if (part.kind !== 'vsource' && part.kind !== 'isource') continue;
      const p = part.params ?? {};
      if (p.wave !== 'square' && p.wave !== 'pulse') continue;
      const freq = p.freq ?? 1000;
      if (!(freq > 0)) continue;
      const edge = this._nextSourceEdgeSec.call({ _solveParts: [part] }, atSec - 1e-12);
      if (edge !== null && Math.abs(edge - atSec) <= 1e-12) return true;
    }
    return false;
  }

  _nextSourceEdgeSec(tSec) {
    let next = null;
    for (const part of (this._solveParts ?? this.parts)) {
      if (part.kind !== 'vsource' && part.kind !== 'isource') continue;
      const p = part.params ?? {};
      if (p.wave === 'spice-pulse') {
        // The caller already uses a 1 fs strict-after threshold for source
        // edges. Asking past that same threshold prevents a rounded copy of
        // the current corner from hiding the next one; it is far below the
        // narrowest nanosecond corpus edge and does not move any solve point.
        const tEdge = nextSpicePulseCorner(p, tSec + 1e-15);
        if (next === null || tEdge < next) next = tEdge;
        continue;
      }
      if (p.wave === 'spice-pwl') {
        const tEdge = nextSpicePwlCorner(p, tSec + 1e-15);
        if (tEdge !== null && (next === null || tEdge < next)) next = tEdge;
        continue;
      }
      if (p.wave === 'spice-exp') {
        const tEdge = nextSpiceExpCorner(p, tSec + 1e-15);
        if (tEdge !== null && (next === null || tEdge < next)) next = tEdge;
        continue;
      }
      if (p.wave === 'spice-sine') {
        const tEdge = nextSpiceSineCorner(p, tSec + 1e-15);
        if (tEdge !== null && (next === null || tEdge < next)) next = tEdge;
        continue;
      }
      if (p.wave !== 'square' && p.wave !== 'pulse') continue;
      const freq = p.freq ?? 1000;
      if (!(freq > 0)) continue;
      const period = 1 / freq;
      const duty = Math.min(1, Math.max(0, p.duty ?? 0.5));
      const phase = (p.phase ?? 0) / 360;
      // Edges at cycle fractions 0 and duty.
      const cycles = tSec * freq + phase;
      const base = Math.floor(cycles);
      for (const fracEdge of [0, duty, 1, 1 + duty]) {
        const tEdge = (base + fracEdge - phase) * period;
        if (tEdge > tSec + 1e-15) {
          if (next === null || tEdge < next) next = tEdge;
          break;
        }
      }
    }
    return next;
  }

  // ─── Internal: capacitor RC integration ───────────────────────────────────

  /** Collect the drawn capacitors and rail terminals in netlist order. */
  _indexCapacitorTopology() {
    const railsByNet = new Map();
    for (const net of this.nets) {
      for (const terminal of net.terminals) {
        const part = this.partMap.get(terminal.part);
        if (part?.kind !== 'vcc' && part?.kind !== 'gnd') continue;
        if (!railsByNet.has(net.id)) railsByNet.set(net.id, []);
        railsByNet.get(net.id).push(part);
      }
    }
    return { railsByNet, capacitors: this.parts.filter(part => part.kind === 'capacitor') };
  }

  /**
   * Integrate capacitor voltages using closed-form RC step.
   * V += (Vt − V) · (1 − e^(−dt/RC))
   * where Vt is the target voltage from the driving source and RC is the
   * time constant.
   *
   * @param {number} dtSec - time step in seconds
   */
  _integrateCapacitors(dtSec) {
    // Temporarily strip cached voltages from non-ideal-source nets so
    // _gatherSources traces all the way to VCC/GND/pin Thévenins and
    // accumulates the real source impedance. Without this, a net like
    // "MCU quasi-high → 10kΩ pull-up net" gets cached as V=5V (correct)
    // but with implied R=0 (wrong — the quasi pin has 21.7kΩ behind it).
    const { railsByNet, capacitors } = this._capacitorTopology ??= this._indexCapacitorTopology();
    let savedVoltages;
    // Without capacitors, only the rail refresh and the voltage map's order
    // are observable. If all rails already lead the map, leave other entries
    // in place instead of deleting and restoring their unchanged voltages.
    let leadingRails = 0;
    if (capacitors.length === 0) {
      for (const netId of this.nodeVoltages.keys()) {
        if (!railsByNet.has(netId)) break;
        leadingRails++;
      }
    }
    if (capacitors.length > 0 || leadingRails !== railsByNet.size) {
      savedVoltages = new Map();
      for (const [netId, voltage] of this.nodeVoltages) {
        if (!railsByNet.has(netId)) {
          savedVoltages.set(netId, voltage);
          this.nodeVoltages.delete(netId);
        }
      }
    }
    for (const [netId, rails] of railsByNet) {
      for (const part of rails) {
        this.nodeVoltages.set(netId, part.kind === 'vcc' ? this._railVolts(part) : 0);
      }
    }

    for (const part of capacitors) {
      const farads = /** @type {number} */ (part.params.farads ?? 0.0001);
      const netA = this._netForTerminal(part.id, 'a');
      const netB = this._netForTerminal(part.id, 'b');
      if (!netA || !netB) continue;

      // Use _gatherSources to find ALL Thévenin sources reaching each
      // terminal, including their series resistance. This is critical:
      // _traceToSource stops at cached node voltages and loses the source
      // impedance behind them (e.g., a quasi pin's 21.7kΩ behind a net
      // that _resolveNet cached as "5V").
      const aSources = this._gatherSources(netA);
      const bSources = this._gatherSources(netB);

      // Remove any sources from the cap's own side (avoid self-reference)
      // gatherSources already skips the cap because it doesn't trace
      // through capacitors.

      if (aSources.length === 0 && bSources.length === 0) continue;

      // Combine each side into a single Thévenin equivalent via Norton.
      const aThev = combineThevenin(aSources);
      const bThev = combineThevenin(bSources);

      if (!aThev && !bThev) continue;

      const vTarget = (aThev ? aThev.vTh : 0) - (bThev ? bThev.vTh : 0);
      const rSource = (aThev ? aThev.rTh : 0) + (bThev ? bThev.rTh : 0);

      const vCap = this.capVoltages.get(part.id) ?? 0;
      let vNew;
      if (rSource <= 0 && aThev && bThev) {
        // Rail-parallel cap (no series R, sources on BOTH sides): ideal
        // sources charge the cap instantly (τ = RC → 0).
        vNew = vTarget;
      } else if (rSource <= 0) {
        // Only one side has a zero-impedance source, the other is
        // floating — the cap holds its existing charge.
        continue;
      } else {
        const rc = rSource * farads;
        vNew = vCap + (vTarget - vCap) * (1 - DMath.exp(-dtSec / rc));
      }

      this.capVoltages.set(part.id, vNew);

      // Update node voltages for the capacitor's terminals
      // The capacitor voltage determines the node voltage at its "a" terminal
      // relative to "b"
      const vB = this.nodeVoltages.get(netB) ?? 0;
      this.nodeVoltages.set(netA, vB + vNew);
    }

    // Restore cached voltages for non-cap nets.
    if (savedVoltages) {
      for (const [netId, voltage] of savedVoltages) {
        if (!this.nodeVoltages.has(netId)) this.nodeVoltages.set(netId, voltage);
      }
    }
  }

  // ─── Internal: closed-form solver ────────────────────────────────────────

  /**
   * Resolve node voltages for the current state. Closed-form only.
   *
   * Strategy: walk each net and determine its voltage from the sources
   * connected to it (VCC, GND, pin Thévenin equivalents, potentiometer wipers).
   * For simple series chains (pin → resistor → LED → net), solve the loop
   * analytically.
   */
  _solve() {
    // Any real solve materializes the pin states the fast path deferred —
    // pinStates is already current, so clearing the overlay IS the flush.
    this._solveDirty = false;
    this._digitalOverlay.clear();
    this.nodeVoltages.clear();
    this.ledCurrents.clear();
    // The present state, kept as the next Newton starting point: an event
    // continues from where the circuit IS (a latch stays latched), it does
    // not re-find an operating point from zero.
    const prevSolution = this._mnaCache?.converged !== false
      && !this._mnaCache?.deferredBjtChargeIds?.length ? this._mnaCache : null;
    this._mnaCache = null; // invalidate MNA cache
    // Every discrete event routes through here — it is a discontinuity for
    // the transient integrator: trapezoidal history is stale, the next
    // step re-seeds with backward Euler.
    this._trapValid = false;
    this._capVoltagesPrev = new Map();
    this._inductorCurrentsPrev = new Map();
    this._gearPrevDtSec = null;

    if (!this.powered) {
      this._liveSolveError = null;
      this._lastSolveConverged = true;
      this._nonConvergedAtNs = null; // power cycled: every remembered state is gone
      this._updateDevices(this.timeNs, null, true);
      return;
    }

    // Parts beyond the walker's vocabulary? One full MNA solve answers
    // everything coherently (and primes the instrument cache for free).
    if (this._needsMNA()) {
      this._solveViaMNA(prevSolution);
      return;
    }

    // Set known voltages: VCC and GND nets
    for (const net of this.nets) {
      for (const t of net.terminals) {
        const part = this.partMap.get(t.part);
        if (!part) continue;
        if (part.kind === 'vcc') {
          this.nodeVoltages.set(net.id, this._railVolts(part));
        } else if (part.kind === 'gnd') {
          this.nodeVoltages.set(net.id, 0);
        }
      }
    }

    // Resolve potentiometer wipers
    for (const part of this.parts) {
      if (part.kind === 'potentiometer') {
        this._solvePot(part);
      }
    }

    // Resolve LED chains: find LEDs and trace their series path
    for (const part of this.parts) {
      if (part.kind === 'led') {
        this._solveLedChain(part);
      }
    }

    // Resolve remaining unresolved nets (e.g. pull-up/pull-down to an input pin).
    // For each unresolved net, trace through resistors/buttons to find a voltage source.
    // If there's no load (only high-Z connections), voltage equals the source voltage.
    for (const net of this.nets) {
      if (this.nodeVoltages.has(net.id)) continue;
      this._resolveNet(net);
    }

    // Coverage: a net the walker could not resolve would read UNDEFINED
    // from nodeVoltage — absent-without-a-reason, a shape every consumer
    // has to guess about (a UI probe reads blank; a corpus instrument
    // mis-read the gaps as "not conducting" — 116 nets across the three
    // quasi-pin benches, while the same circuits under MNA assign every
    // node). The walker's own doctrine applies: beyond its vocabulary,
    // one full MNA solve answers everything coherently — a net behind an
    // off diode gets its gmin-defined floating level instead of a hole.
    for (const net of this.nets) {
      if (!this.nodeVoltages.has(net.id)) {
        this._solveViaMNA();
        return;
      }
    }

    // Override net voltages for capacitor nodes with their actual charge
    // state. The walker's answer above is the LONG-TERM one — it has no
    // vocabulary for a capacitor, so it solved the network as if the part
    // were an open circuit, which is the t = ∞ operating point. The stored
    // charge is what the bench is at NOW.
    //
    // Three rules, and defect D20's sibling D23 is the reason all three are
    // written out (docs/WAVE-OPEN-DEFECTS.md). Before, this loop skipped any
    // capacitor with no entry in capVoltages and only ever moved the `a`
    // side:
    //
    //  - An UNSEEDED capacitor is uncharged, not absent. `restore()` used to
    //    replace capVoltages wholesale with a snapshot that predated the
    //    part, and the walker then answered with the open-circuit operating
    //    point: `43-rc-timing` read 5.0000 V on a capacitor the engine's own
    //    getCapVoltage held at 0, on the very bench whose lesson asks for the
    //    reading "at t = 0".
    //  - An IDEAL source wins. A decoupling capacitor across VCC/GND has a
    //    zero-impedance source on both sides, so it charges in τ = RC = 0 —
    //    exactly the rule _integrateCapacitors already applies at every later
    //    step, and exactly what the MNA path answers on the same bench. The
    //    old blind override pinned the VCC RAIL ITSELF to the cap's 0 V at
    //    the first solve, while every net resolved FROM that rail kept 5 V.
    //  - The free side is the one that moves. If `a` is the rail and `b` is
    //    the floating plate, `b` is what the charge determines.
    const railHeld = (netId) => {
      if (!netId) return false;
      const net = this.netMap.get(netId);
      if (!net) return false;
      return net.terminals.some((t) => {
        const p = this.partMap.get(t.part);
        return p && (p.kind === 'vcc' || p.kind === 'gnd');
      });
    };
    for (const part of this.parts) {
      if (part.kind !== 'capacitor') continue;
      const netA = this._netForTerminal(part.id, 'a');
      const netB = this._netForTerminal(part.id, 'b');
      if (!netA && !netB) continue;
      const capV = this.capVoltages.get(part.id) ?? 0;
      const vA = netA ? (this.nodeVoltages.get(netA) ?? 0) : 0;
      const vB = netB ? (this.nodeVoltages.get(netB) ?? 0) : 0;
      const aPinned = railHeld(netA);
      const bPinned = railHeld(netB);
      if (aPinned && bPinned) {
        // Instant charge: the network decides, and the cap follows it.
        this.capVoltages.set(part.id, vA - vB);
      } else if (aPinned && netB) {
        this.nodeVoltages.set(netB, vA - capV);
      } else if (netA) {
        this.nodeVoltages.set(netA, vB + capV);
      }
    }

    // Settle built-in shift registers (clock edge → latch → output change → re-solve).
    if (this._shiftRegisters.size > 0) {
      for (let round = 0; round < 3; round++) {
        if (!this._updateShiftRegisters()) break;
        // Re-resolve affected output nets
        for (const part of this.parts) {
          if (part.kind !== 'shift_register') continue;
          for (let i = 0; i < 8; i++) {
            const netId = this._netForTerminal(part.id, `q${i}`);
            if (netId && !this.nodeVoltages.has(netId)) continue;
            if (netId) {
              // Clear and re-resolve this net
              this.nodeVoltages.delete(netId);
              const net = this.netMap.get(netId);
              if (net) this._resolveNet(net);
            }
          }
        }
      }
    }
    this._liveSolveError = null;
    this._lastSolveConverged = true;
  }

  /**
   * Resolve a net's voltage by finding all Thévenin sources connected to it
   * (through resistors, buttons, or directly). Combines parallel sources.
   * High-Z connections (input pins, open buttons) contribute nothing.
   *
   * @param {Net} net
   */
  _resolveNet(net) {
    // Gather all Thévenin sources reaching this net
    const sources = this._gatherSources(net.id);
    if (sources.length === 0) return;

    if (sources.length === 1) {
      // Single source: voltage is Vth (no current flows through the series R
      // because there's no other path — only high-Z loads)
      this.nodeVoltages.set(net.id, sources[0].vTh);
      return;
    }

    // Multiple sources: combine in parallel using Norton equivalent.
    // I_total = Σ(Vth_i / Rth_i), G_total = Σ(1 / Rth_i)
    // V_node = I_total / G_total
    let iTotal = 0;
    let gTotal = 0;
    for (const s of sources) {
      if (s.rTh <= 0) { s.rTh = 0.001; } // avoid division by zero
      gTotal += 1 / s.rTh;
      iTotal += s.vTh / s.rTh;
    }
    this.nodeVoltages.set(net.id, gTotal > 0 ? iTotal / gTotal : 0);
  }

  /**
   * Gather Thévenin sources that can reach a net (directly or through
   * resistors/closed buttons). Does not follow through LEDs or buzzers.
   *
   * @param {string} netId
   * @returns {Array<{vTh: number, rTh: number}>}
   */
  _gatherSources(netId) {
    /** @type {Array<{vTh: number, rTh: number}>} */
    const sources = [];
    this._gatherSourcesInner(netId, new Set(), 0, sources);
    return sources;
  }

  /**
   * @param {string} netId
   * @param {Set<string>} visited
   * @param {number} rAccum
   * @param {Array<{vTh: number, rTh: number}>} out
   */
  _gatherSourcesInner(netId, visited, rAccum, out) {
    // If this net has a known voltage, it's a terminal source —
    // return it without marking visited, so parallel paths to the
    // same known net (e.g. two resistors both to GND) are all found.
    const knownV = this.nodeVoltages.get(netId);
    if (knownV !== undefined) {
      out.push({ vTh: knownV, rTh: rAccum });
      return;
    }

    if (visited.has(netId)) return;
    visited.add(netId);

    const net = this.netMap.get(netId);
    if (!net) return;

    for (const t of net.terminals) {
      const part = this.partMap.get(t.part);
      if (!part) continue;

      switch (part.kind) {
        case 'vcc':
          // control > authored rail > board default, the same precedence the
          // MNA path uses. The two must agree or the closed-form seed lies
          // about the voltage the solver then finds.
          out.push({ vTh: this._railVolts(part), rTh: rAccum });
          break;
        case 'gnd':
          out.push({ vTh: 0, rTh: rAccum });
          break;
        case 'mcu': {
          const state = this._pinStateFor(part.id, t.terminal);
          if (!state) break;
          const thev = pinThevenin(state.mode, state.driveHigh, this.vcc);
          if (thev !== 'high-z') {
            out.push({ vTh: thev.vTh, rTh: rAccum + thev.rTh });
          }
          break;
        }
        case 'shift_register': {
          // Output terminals q0-q7 are Thévenin drivers from the latch register
          const sr = this._shiftRegisters.get(part.id);
          if (sr && t.terminal.startsWith('q')) {
            const bitIdx = parseInt(t.terminal.slice(1), 10);
            if (!isNaN(bitIdx) && sr.oeActive !== false) {
              const bitVal = (sr.latchReg >> bitIdx) & 1;
              const rOut = /** @type {number} */ (part.params?.rOut ?? 50);
              out.push({ vTh: bitVal ? this.vcc : 0, rTh: rAccum + rOut });
            }
            // If OE inactive: high-Z, don't push any source
          }
          // Input terminals (data, clock, latch, oe): high impedance, ignore
          break;
        }
        case 'resistor': {
          const ohms = /** @type {number} */ (part.params.ohms ?? 1000);
          const otherT = t.terminal === 'a' ? 'b' : 'a';
          const otherNet = this._netForTerminal(part.id, otherT);
          if (otherNet) {
            this._gatherSourcesInner(otherNet, visited, rAccum + ohms, out);
          }
          break;
        }
        case 'inductor': {
          // DC steady state: inductor is a wire (zero resistance)
          const otherT = t.terminal === 'a' ? 'b' : 'a';
          const otherNet = this._netForTerminal(part.id, otherT);
          if (otherNet) {
            this._gatherSourcesInner(otherNet, visited, rAccum, out);
          }
          break;
        }
        case 'buzzer': {
          // A BUZZER IS A RESISTANCE TO THE WALKER TOO, AND IT WAS NOT ONE.
          //
          // `stampBuzzerResistance` puts it in the MNA matrix, so branchCurrent
          // was right — but this walker had no case for it, so the walk STOPPED
          // at the buzzer and nodeVoltage never saw the load. The two answers
          // then described different circuits, which is the two-solvers-two-
          // truths trap mna.js warns about, in the one place nothing checked.
          //
          // Measured, identical topology, 5 V through 100 Ohm:
          //   resistor 100   nodeVoltage 2.500000   i 25.0000 mA   consistent
          //   buzzer         nodeVoltage 5.000000   i 25.0000 mA   DISAGREE
          //   ldr            nodeVoltage 4.999500   i  0.0050 mA   consistent
          //
          // 25 mA through 100 Ohm cannot leave the node at 5 V.
          const ohms = /** @type {number} */ (part.params.ohms ?? classDefaults('buzzer').ohms);
          const otherT = t.terminal === 'a' ? 'b' : 'a';
          const otherNet = this._netForTerminal(part.id, otherT);
          if (otherNet) {
            this._gatherSourcesInner(otherNet, visited, rAccum + ohms, out);
          }
          break;
        }
        case 'ldr': {
          // Photoresistor: control 0…1 maps to resistance range.
          // 0 = dark (high R, e.g. 1MΩ), 1 = bright (low R, e.g. 100Ω).
          const rDark = /** @type {number} */ (part.params.rDark ?? 1000000);
          const rLight = /** @type {number} */ (part.params.rLight ?? 100);
          const light = this.controls.get(part.id) ?? 0;
          const ohms = rDark * DMath.pow(rLight / rDark, light);
          const otherT = t.terminal === 'a' ? 'b' : 'a';
          const otherNet = this._netForTerminal(part.id, otherT);
          if (otherNet) {
            this._gatherSourcesInner(otherNet, visited, rAccum + ohms, out);
          }
          break;
        }
        case 'ntc': {
          // NTC thermistor: control 0…1 maps from cold (high R) to hot (low R).
          // Simplified: exponential interpolation between rCold and rHot.
          const rCold = /** @type {number} */ (part.params.rCold ?? 100000);
          const rHot = /** @type {number} */ (part.params.rHot ?? 1000);
          const temp = this.controls.get(part.id) ?? 0;
          const ohms = rCold * DMath.pow(rHot / rCold, temp);
          const otherT = t.terminal === 'a' ? 'b' : 'a';
          const otherNet = this._netForTerminal(part.id, otherT);
          if (otherNet) {
            this._gatherSourcesInner(otherNet, visited, rAccum + ohms, out);
          }
          break;
        }
        case 'button':
        case 'switch': {
          const pressed = (this.controls.get(part.id) ?? 0) === 1;
          if (!pressed) break;
          const otherT = t.terminal === 'a' ? 'b' : 'a';
          const otherNet = this._netForTerminal(part.id, otherT);
          if (otherNet) {
            this._gatherSourcesInner(otherNet, visited, rAccum, out);
          }
          break;
        }
        case 'potentiometer': {
          if (t.terminal === 'wiper') {
            const wiperNet = this._netForTerminal(part.id, 'wiper');
            if (wiperNet) {
              const wV = this.nodeVoltages.get(wiperNet);
              if (wV !== undefined) {
                out.push({ vTh: wV, rTh: rAccum });
              }
            }
          }
          break;
        }
        // LEDs, buzzers, capacitors: not followed through
      }
    }
  }

  /**
   * Solve a potentiometer: wiper voltage = VCC × position.
   * Assumes terminals are ["a", "b", "wiper"] with a→VCC, b→GND.
   * @param {Part} pot
   */
  _solvePot(pot) {
    // The authored `params.position` is the fallback, NOT a bare 0.5 — the
    // same rule stampPotentiometer states: "params.position is the AUTHORED
    // default — where the example's trimmer was left. The user's control
    // always wins once touched; mid-travel remains the fallback." The walker
    // ignored it, so a bench with an authored position and an untouched
    // control had TWO answers depending only on whether _needsMNA routed it
    // to the other solver: measured 2.5000 V here against MNA's 1.2500 V on
    // the same 0.25-position pot with an unloaded wiper.
    const authored = Number.isFinite(pot.params?.position) ? pot.params.position : 0.5;
    const position = this.controls.get(pot.id) ?? authored;
    // Find the nets connected to terminals a and b
    const netA = this._netForTerminal(pot.id, 'a');
    const netB = this._netForTerminal(pot.id, 'b');
    const netW = this._netForTerminal(pot.id, 'wiper');

    if (!netA || !netB || !netW) return;

    const vA = this.nodeVoltages.get(netA) ?? 0;
    const vB = this.nodeVoltages.get(netB) ?? 0;

    // Wiper voltage: linear interpolation from b to a
    const vWiper = vB + (vA - vB) * position;
    this.nodeVoltages.set(netW, vWiper);
  }

  /**
   * Solve an LED in a series chain. Traces from the LED's anode and cathode
   * back to voltage sources (VCC/GND/pin Thévenin) through resistors,
   * then solves the loop analytically.
   *
   * @param {Part} led
   */
  _solveLedChain(led) {
    const rd = LED_RD;
    // DATASHEET DROP -> PIECEWISE KNEE. `vf` is the total drop at the rated
    // 20 mA (LED_I_RATED, and what the exponential path calibrates to); this
    // closed form answers `vf + i*rd`, so it must be given the knee or the
    // part drops 0.2 V too much and the walker disagrees with the MNA about
    // the same LED. That disagreement is why nodeVoltage and branchCurrent
    // had to be corrected in one commit.
    const vf = kneeFromVf(
      /** @type {number} */ (ledVf(led)), rd);

    // LED terminals: "anode" and "cathode"
    const anodeNet = this._netForTerminal(led.id, 'anode');
    const cathodeNet = this._netForTerminal(led.id, 'cathode');
    if (!anodeNet || !cathodeNet) return;

    // Trace from anode side: find the Thévenin source looking outward
    const anodeSource = this._traceToSource(anodeNet, led.id);
    // Trace from cathode side
    const cathodeSource = this._traceToSource(cathodeNet, led.id);

    if (!anodeSource || !cathodeSource) return;

    // Both sides resolved: solve the loop.
    // Convention: current flows anode → cathode (positive = LED is forward-biased).
    // V_anode_source - I*R_anode - Vf - I*Rd - I*R_cathode - V_cathode_source = 0
    // (Vth_a - Vth_c - Vf) = I * (Rth_a + Rd + Rth_c)

    const vDiff = anodeSource.vTh - cathodeSource.vTh;
    const rTotal = anodeSource.rTh + rd + cathodeSource.rTh;

    // THE EXPONENTIAL LED (the default since round 3) is a scalar equation
    // on the same Thevenin loop, solved on the device the MNA stamps
    // (mna.js ledSeriesCurrent), so the walker keeps answering plain LED
    // chains -- a setPin on a blink bench stays a closed-form update rather
    // than a full Newton solve -- and gives the MNA's answer.
    const solved = this._solveParts?.find((p) => p.id === led.id) ?? led;
    const exponential = (solved._junctionModel ?? junctionModelOf(solved)) === 'shockley'
      ? ledSeriesCurrent(solved, vDiff, anodeSource.rTh + cathodeSource.rTh, this.temperatureC)
      : null;

    let current;
    if (exponential !== null) {
      current = exponential;
    } else if (vDiff >= vf) {
      // Forward biased, above threshold
      current = (vDiff - vf) / rTotal;
    } else {
      // Below threshold or reverse biased — no current
      current = 0;
    }

    this.ledCurrents.set(led.id, current);

    // Set node voltages at the LED terminals
    // V_anode_node = V_anode_source - I * R_anode_source
    this.nodeVoltages.set(anodeNet, anodeSource.vTh - current * anodeSource.rTh);
    this.nodeVoltages.set(cathodeNet, cathodeSource.vTh + current * cathodeSource.rTh);
  }

  /**
   * Trace from a net outward (excluding `excludePart`) to find a Thévenin
   * equivalent source. Follows through resistors, buttons (closed = wire),
   * to reach VCC, GND, or an MCU pin.
   *
   * Returns {vTh, rTh} accumulated along the path, or null if no source found.
   *
   * @param {string} netId
   * @param {string} excludePart - part to exclude (the LED we're tracing from)
   * @returns {{ vTh: number; rTh: number } | null}
   */
  _traceToSource(netId, excludePart) {
    return this._traceToSourceInner(netId, excludePart, new Set(), 0);
  }

  /**
   * @param {string} netId
   * @param {string} excludePart
   * @param {Set<string>} visited - nets already visited (cycle detection)
   * @param {number} rAccum - resistance accumulated so far
   * @returns {{ vTh: number; rTh: number } | null}
   */
  _traceToSourceInner(netId, excludePart, visited, rAccum) {
    if (visited.has(netId)) return null;
    visited.add(netId);

    const net = this.netMap.get(netId);
    if (!net) return null;

    // Check if this net has a known voltage source
    const knownV = this.nodeVoltages.get(netId);
    if (knownV !== undefined) {
      return { vTh: knownV, rTh: rAccum };
    }

    // Look at parts connected to this net (excluding the one we came from)
    for (const t of net.terminals) {
      if (t.part === excludePart) continue;

      const part = this.partMap.get(t.part);
      if (!part) continue;

      switch (part.kind) {
        case 'vcc':
          // Same precedence as the other two rail sites; see _gatherSourcesInner.
          return { vTh: this._railVolts(part), rTh: rAccum };

        case 'gnd':
          return { vTh: 0, rTh: rAccum };

        case 'mcu': {
          // The terminal name is the PinId
          const pinId = t.terminal;
          const state = this._pinStateFor(part.id, pinId);
          if (!state) continue;
          const thev = pinThevenin(state.mode, state.driveHigh, this.vcc);
          if (thev === 'high-z') continue;
          return { vTh: thev.vTh, rTh: rAccum + thev.rTh };
        }

        case 'resistor': {
          const ohms = /** @type {number} */ (part.params.ohms ?? 1000);
          const otherTerminal = t.terminal === 'a' ? 'b' : 'a';
          const otherNet = this._netForTerminal(part.id, otherTerminal);
          if (!otherNet) continue;
          const result = this._traceToSourceInner(
            otherNet, part.id, visited, rAccum + ohms
          );
          if (result) return result;
          break;
        }

        case 'inductor': {
          // DC: wire (zero resistance)
          const otherTerminal = t.terminal === 'a' ? 'b' : 'a';
          const otherNet = this._netForTerminal(part.id, otherTerminal);
          if (!otherNet) continue;
          const result = this._traceToSourceInner(otherNet, part.id, visited, rAccum);
          if (result) return result;
          break;
        }

        case 'buzzer': {
          // Same hole as in _gatherSourcesInner — see the note there.
          const ohms = /** @type {number} */ (part.params.ohms ?? classDefaults('buzzer').ohms);
          const otherTerminal = t.terminal === 'a' ? 'b' : 'a';
          const otherNet = this._netForTerminal(part.id, otherTerminal);
          if (!otherNet) continue;
          const result = this._traceToSourceInner(otherNet, part.id, visited, rAccum + ohms);
          if (result) return result;
          break;
        }

        case 'ldr': {
          const rDark = /** @type {number} */ (part.params.rDark ?? 1000000);
          const rLight = /** @type {number} */ (part.params.rLight ?? 100);
          const light = this.controls.get(part.id) ?? 0;
          const ohms = rDark * DMath.pow(rLight / rDark, light);
          const otherTerminal = t.terminal === 'a' ? 'b' : 'a';
          const otherNet = this._netForTerminal(part.id, otherTerminal);
          if (!otherNet) continue;
          const result = this._traceToSourceInner(otherNet, part.id, visited, rAccum + ohms);
          if (result) return result;
          break;
        }

        case 'ntc': {
          const rCold = /** @type {number} */ (part.params.rCold ?? 100000);
          const rHot = /** @type {number} */ (part.params.rHot ?? 1000);
          const temp = this.controls.get(part.id) ?? 0;
          const ohms = rCold * DMath.pow(rHot / rCold, temp);
          const otherTerminal = t.terminal === 'a' ? 'b' : 'a';
          const otherNet = this._netForTerminal(part.id, otherTerminal);
          if (!otherNet) continue;
          const result = this._traceToSourceInner(otherNet, part.id, visited, rAccum + ohms);
          if (result) return result;
          break;
        }

        case 'button':
        case 'switch': {
          const pressed = (this.controls.get(part.id) ?? 0) === 1;
          if (!pressed) continue; // open = no connection
          const otherTerminal = t.terminal === 'a' ? 'b' : 'a';
          const otherNet = this._netForTerminal(part.id, otherTerminal);
          if (!otherNet) continue;
          const result = this._traceToSourceInner(
            otherNet, part.id, visited, rAccum
          );
          if (result) return result;
          break;
        }

        case 'potentiometer': {
          // If connected to the wiper, return the wiper voltage
          if (t.terminal === 'wiper') {
            const wiperNet = this._netForTerminal(part.id, 'wiper');
            if (wiperNet) {
              const wV = this.nodeVoltages.get(wiperNet);
              if (wV !== undefined) {
                return { vTh: wV, rTh: rAccum };
              }
            }
          }
          break;
        }
      }
    }

    return null;
  }

  /**
   * Find the voltage at an MCU pin by looking at the net it's connected to.
   * @param {PinId} pin
   * @returns {number}
   */
  _pinVoltage(pin) {
    const key = String(pin).toLowerCase();
    // Overlay-first, no flush: the digital fast path's levels ARE the
    // electrically-settled values for their nets (a driven push-pull rail
    // or a pulled-up bus), and every net NOT in the overlay is unchanged
    // since the last real solve. Flushing here instead would put a full
    // MNA solve inside syncInputs — which the adapters run every advance
    // slice — and quietly resurrect the per-edge cost.
    const at = (netId) => {
      const ov = this._digitalOverlay.get(netId);
      return ov !== undefined ? ov : (this.nodeVoltages.get(netId) ?? 0);
    };
    // Per-netlist cache: the scan below is O(nets × terminals) with a
    // device-registry lookup per hit, and the emulator adapters call
    // _pinVoltage for EVERY pin on EVERY advance slice (syncInputs) —
    // ~30 pins × 60 slices/s on the calculator bench, all resolving to
    // the same nets every time. Cleared in setNetlist beside _qualCache.
    if (!this._pinNetCache) this._pinNetCache = new Map(); // pre-netlist call
    const cached = this._pinNetCache.get(key);
    if (cached !== undefined) return cached === null ? 0 : at(cached);
    // The pin namespace lives on the MCU-surface part: the STC12 body
    // (kind 'mcu') or any gpioFollowsPinStates device (dev boards, bare
    // chips). Only matching kind 'mcu' meant readPin() returned 0 for
    // every input on an Arduino body or a bare ATtiny — the pendant's
    // buttons pressed into the void while its outputs worked (the output
    // path goes through device drives, not through here).
    for (const net of this.nets) {
      for (const t of net.terminals) {
        const part = this.partMap.get(t.part);
        if (!part || String(t.terminal).toLowerCase() !== key) continue;
        if (part.kind === 'mcu') { this._pinNetCache.set(key, net.id); return at(net.id); }
        const model = getDevice(part.kind);
        if (model && model.gpioFollowsPinStates) {
          this._pinNetCache.set(key, net.id);
          return at(net.id);
        }
      }
    }
    // Chip-qualified id: read the net at that part's terminal, whatever the
    // part's kind — this is how a machine's VIA input pin sees a button.
    const q = this._resolveQualified(key);
    if (q) {
      const netId = this._netForTerminal(q.partId, q.terminal);
      if (netId !== undefined) { this._pinNetCache.set(key, netId); return at(netId); }
    }
    this._pinNetCache.set(key, null); // a miss is per-netlist too
    return 0;
  }

  /**
   * Find the net connected to a specific terminal of a part.
   * @param {string} partId
   * @param {string} terminal
   * @returns {string | undefined} net id
   */
  /**
   * A reverse-biased LED that is NOT wired backward:
   *  - used as a light sensor (params.photoSensitivity): photodiodes run
   *    reverse biased;
   *  - a diode or LED carries current the other way round it, directly
   *    anti-parallel (a bicolour pair, a polarity tester) or through
   *    resistors and closed switch throws (the charge/discharge steering of
   *    an oscillator): the LED is the one-way half of a pair by design.
   */
  _backwardLedExempt(part, anodeNet, cathodeNet) {
    if (Number(part.params?.photoSensitivity) > 0) return true;
    const nets = this._solveNets ?? this.nets;
    const byId = new Map(nets.map(n => [n.id, n]));
    // Nets joined by a resistive element or a closed slide-switch throw.
    const neighbours = id => {
      const out = [];
      for (const t of byId.get(id)?.terminals ?? []) {
        const p = this.partMap.get(t.part);
        if (!p || p.id === part.id) continue;
        let across = [];
        if (p.kind === 'resistor' || p.kind === 'inductor') across = [t.terminal === 'a' ? 'b' : 'a'];
        else if (p.kind === 'slide_switch') {
          const control = this.getControl(p.id);
          const pos = Number.isFinite(control) ? (control >= 0.5 ? 1 : 0) : (p.params?.position ?? 0);
          const thrown = pos === 0 ? 'a' : 'b';
          across = t.terminal === 'com' ? [thrown] : t.terminal === thrown ? ['com'] : [];
        }
        for (const term of across) {
          const n = this._netForTerminal(p.id, term);
          if (n) out.push(n);
        }
      }
      return out;
    };
    const reach = new Set([anodeNet]);
    let frontier = [anodeNet];
    for (let hop = 0; hop < 3 && frontier.length; hop++) {
      const next = [];
      for (const id of frontier) for (const n of neighbours(id)) if (!reach.has(n)) { reach.add(n); next.push(n); }
      frontier = next;
    }
    return (byId.get(cathodeNet)?.terminals ?? []).some(t => {
      if (t.part === part.id || t.terminal !== 'anode') return false;
      const k = this.partMap.get(t.part)?.kind;
      return (k === 'led' || k === 'diode') && reach.has(this._netForTerminal(t.part, 'cathode'));
    });
  }

  _netForTerminal(partId, terminal) {
    // The SOLVER view: identical to the drawn netlist except that an
    // expanded motor's 'a' resolves to its hidden winding net, so device
    // reads and instrument taps see the node its model actually sits on.
    const nets = this._solveNets ?? this.nets;
    if (this._solverNetIndexSource !== nets) {
      const index = new Map();
      for (const net of nets) {
        for (const t of net.terminals) {
          let terminals = index.get(t.part);
          if (!terminals) {
            terminals = new Map();
            index.set(t.part, terminals);
          }
          if (!terminals.has(t.terminal)) terminals.set(t.terminal, net.id);
        }
      }
      // Both netlist installation and scope-load changes replace this view.
      this._solverNetByTerminal = index;
      this._solverNetIndexSource = nets;
    }
    return this._solverNetByTerminal.get(partId)?.get(terminal);
  }

  /**
   * Record current LED current values as samples for brightness integration.
   */
  _recordLedSamples() {
    if (this._meterWatches.size > 0) this._recordMeterSamples();
    for (const [partId, history] of this.ledHistory) {
      const current = this.ledCurrents.get(partId) ?? 0;

      const last = history.length > 0 ? history[history.length - 1] : null;

      // Skip if nothing changed (same time and current)
      if (last && last.tNs === this.timeNs && last.current === current) continue;

      // If time hasn't changed but current has, update in place
      if (last && last.tNs === this.timeNs) {
        last.current = current;
        continue;
      }

      // Skip recording if the current hasn't changed since the last sample
      // (steady state — no need to record the same value repeatedly)
      if (last && last.current === current) continue;

      history.push({ tNs: this.timeNs, current });

      // Prune only when the history is large (amortized O(1))
      if (history.length > 200) {
        const windowStart = this.timeNs > BRIGHTNESS_WINDOW_NS
          ? this.timeNs - BRIGHTNESS_WINDOW_NS
          : 0n;

        let keepIdx = -1;
        for (let i = history.length - 1; i >= 0; i--) {
          if (history[i].tNs <= windowStart) {
            keepIdx = i;
            break;
          }
        }
        if (keepIdx > 0) {
          history.splice(0, keepIdx);
        }
      }
    }
  }

  /**
   * Check if a pin change affects a buzzer and record the edge.
   * @param {PinId} pin
   */
  _recordBuzzerEdges(pin) {
    const part = this._buzzerOnPin(pin);
    if (!part) return;
    const edges = this.buzzerEdges.get(part.id);
    if (edges) {
      edges.push(this.timeNs);
      while (edges.length > 100) edges.shift();
    }
  }

  /**
   * The sounder (buzzer, speaker or earphone) an MCU pin drives, either way
   * round (VCC→a, MCU→b or MCU→a, GND→b), directly or through series
   * resistors (see `_findSounderOnPin`), or null.
   *
   * THE PIN NAMESPACE DOES NOT LIVE ONLY ON `kind: 'mcu'`. It lives on the
   * MCU-surface part: the bare body (kind 'mcu') OR any device model that
   * declares `gpioFollowsPinStates` — the dev boards and bare chips
   * (`arduino_uno`, `stc15_mcu`, `attiny85`, `stm32f030`, …). Matching only
   * 'mcu' here made `setTone()` return false and do nothing on every one of
   * those, so a correct program was silent with no error — which is the same
   * defect `readPin()` had (see `_pinNetForTerminal`: "Only matching kind 'mcu'
   * meant readPin() returned 0 for every input on an Arduino body"). Measured
   * against the shipped corpus before this change: of 17 bench files that
   * declare a TONE pin and carry a buzzer, `setTone()` reached a buzzer on 8
   * and found NOTHING on 9, and every one of the 9 drove the buzzer from an
   * `arduino_uno` or `stc15_mcu` surface.
   *
   * @param {PinId} pin
   * @returns {object|null}
   */
  _buzzerOnPin(pin) {
    const wanted = String(pin).toLowerCase();
    const index = this._sounderIndex();
    if (!index.has(wanted)) index.set(wanted, this._findSounderOnPin(wanted));
    return index.get(wanted);
  }

  /**
   * Per-netlist memo of `_buzzerOnPin` answers: a pin edge asks on every
   * toggle, and the walk below is not free. Keyed on the drawn netlist's
   * identity, which every netlist installation replaces.
   */
  _sounderIndex() {
    if (this._sounderIndexSource !== this.nets || this._sounderIndexParts !== this.parts) {
      this._sounderByPin = new Map();
      this._sounderIndexSource = this.nets;
      this._sounderIndexParts = this.parts;
    }
    return this._sounderByPin;
  }

  /**
   * THE SOUNDER MAY SIT BEHIND A SERIES RESISTOR. An 8 ohm loudspeaker cannot
   * hang straight on a GPIO (it would draw 600 mA), so it is drawn the honest
   * way: pin -> 220 ohm -> speaker -> GND. Matching only a buzzer wired
   * straight to the pin left that speaker silent: setTone() returned false and
   * buzzerTone() read {hz: 0} (cw-board#885). So the walk starts at each
   * sounder (buzzer, speaker, earphone) terminal and follows the DRAWN net
   * through series resistors until it meets the pin on an MCU surface. Only
   * resistors are crossed, and only from a node that joins exactly two
   * terminals: a transistor or a gate is a driver with its own behaviour, not
   * a wire, and a resistor hanging off a rail or a shared node is a pull-up or
   * a divider, not the series path. A supply rail is never a tone pin. When
   * more than one sounder reaches the pin, the one fewest resistors away
   * wins, so a buzzer wired straight to the pin is still the answer it always
   * was.
   *
   * @param {string} wanted lower-cased pin name
   * @returns {object|null}
   */
  _findSounderOnPin(wanted) {
    const byTerminal = new Map();
    for (const net of this.nets) {
      for (const t of net.terminals) {
        let m = byTerminal.get(t.part);
        if (!m) byTerminal.set(t.part, m = new Map());
        if (!m.has(t.terminal)) m.set(t.terminal, net);
      }
    }
    const isPinOnSurface = t => {
      const p = this.partMap.get(t.part);
      if (!p || String(t.terminal).toLowerCase() !== wanted) return false;
      if (p.kind === 'mcu') return true;
      const model = getDevice(p.kind);
      return Boolean(model && model.gpioFollowsPinStates);
    };
    // A supply rail is not a tone pin. A speaker's return lead sits on GND,
    // and so does the MCU's own `gnd` terminal: without this, setTone('gnd')
    // would "find" the speaker.
    const isRail = net => net.terminals.some(t => {
      const p = this.partMap.get(t.part);
      return p && (RAIL_KINDS.has(p.kind) || SUPPLY_PIN.test(String(t.terminal)));
    });
    const reachesPin = net => !isRail(net) && net.terminals.some(isPinOnSurface);
    let best = null;
    let bestHops = Infinity;
    for (const part of this.parts) {
      if (!SOUNDER_KINDS.has(part.kind)) continue;
      const own = byTerminal.get(part.id);
      if (!own) continue;
      // Breadth-first over nets, one hop per resistor crossed.
      const seen = new Set();
      let frontier = [];
      for (const term of ['a', 'b']) {
        const net = own.get(term);
        if (net && !seen.has(net)) { seen.add(net); frontier.push(net); }
      }
      for (let hops = 0; frontier.length && hops < bestHops && hops <= MAX_SERIES_HOPS; hops++) {
        if (frontier.some(reachesPin)) {
          best = part;
          bestHops = hops;
          break;
        }
        const next = [];
        for (const net of frontier) {
          // Only a SERIES node is crossed: the sounder (or the previous
          // resistor) and one resistor, nothing else. A rail or a node with a
          // pull-down on it is not a series path: crossing the ground net's
          // pull-downs would hand a speaker to every button pin on the bench.
          if (net.terminals.length !== 2) continue;
          for (const t of net.terminals) {
            const r = this.partMap.get(t.part);
            if (!r || r.kind !== 'resistor') continue;
            for (const [, other] of byTerminal.get(r.id) ?? []) {
              if (!seen.has(other)) { seen.add(other); next.push(other); }
            }
          }
        }
        frontier = next;
      }
    }
    return best;
  }

  /**
   * Drive a TONE pin, the way an MCU's timer does: a standing oscillation on
   * the pin until it is stopped or the pin is written directly.
   *
   * This is the method the generated stc12 driver has always called
   * (`_board().setTone(pin, hz)`) and that no board implemented, which is why a
   * two-tone siren was silent with no error while its program was correct. The
   * audio path was already complete: `buzzerTone()` is read every frame by the
   * circuit designer and fed to a real oscillator. Only the source was missing.
   *
   * @param {PinId} pin the MCU pin the buzzer is wired to
   * @param {number} hz frequency; 0, negative or non-finite stops the tone
   * @returns {boolean} whether a buzzer was found on that pin
   */
  setTone(pin, hz) {
    const part = this._buzzerOnPin(pin);
    if (!part) return false;
    const frequency = Number(hz);
    if (!Number.isFinite(frequency) || frequency <= 0) {
      this.drivenTones.delete(part.id);
    } else {
      this.drivenTones.set(part.id, {hz: frequency, sinceNs: this.timeNs});
    }
    // A tone is an electrical event like any other: the caches that a pin edge
    // invalidates are invalidated here too, so a reader in the same instant
    // does not answer from a stale solve.
    this._trapValid = false;
    return true;
  }
}

/** Parts setTone() can sound: anything that turns a pin's oscillation into sound. */
const SOUNDER_KINDS = new Set(['buzzer', 'speaker', 'earphone']);
/** Series resistors followed from a pin to a sounder (pin -> R -> speaker is one). */
const MAX_SERIES_HOPS = 2;
/** Parts that make a net a supply rail. */
const RAIL_KINDS = new Set(['gnd', 'vcc']);
/** MCU-surface terminal names that are supply pins, never a GPIO (gnd, gnd_1, 5v, 3v3, vdd, ...). */
const SUPPLY_PIN = /^(gnd|vss|agnd|vcc|vdd|avcc|vin|vbus|vsys|5v|3v3|3\.3v)[_\d]*$/i;

/**
 * The value a 'sample'-capture scope channel records at its sample instant.
 *
 * The channel's `_nextSampleNs` is the instant being written; `tNs`/`val` are
 * the solve point that has just been reached, and `ch._prevTNs`/`ch._prevVal`
 * the one before it. The sample instant lies in between, so the honest answer
 * is the straight line between the two solves evaluated there — the same
 * assumption the trapezoidal integrator already makes about the interval it
 * just crossed.
 *
 * Falls back to the current value when there is no previous solve to work
 * from (the first sample of a channel), which is the only case where a hold
 * is all the information that exists.
 *
 * @param {{_nextSampleNs: bigint, _prevTNs: bigint|null, _prevVal: number|null, _prevExactTimeSec?: number|null}} ch
 * @param {bigint} tNs
 * @param {number} val
 * @param {number|null} exactTimeSec
 * @returns {number}
 */
function sampleAtInstant(ch, tNs, val, exactTimeSec = null) {
  const tPrev = ch._prevTNs;
  const vPrev = ch._prevVal;
  // Precision solves can be between integer nanoseconds. Their voltage belongs
  // to that actual instant, not its rounded label; preserve the bracketing times.
  if (exactTimeSec !== null || ch._prevExactTimeSec != null) {
    if (tPrev === null || vPrev === null) return val;
    const now = exactTimeSec ?? Number(tNs) / 1e9;
    const previous = ch._prevExactTimeSec ?? Number(tPrev) / 1e9;
    const sample = Number(ch._nextSampleNs) / 1e9;
    if (now <= previous || sample >= now) return val;
    if (sample <= previous) return vPrev;
    return vPrev + (val - vPrev) * ((sample - previous) / (now - previous));
  }
  if (tPrev === null || vPrev === null || tNs <= tPrev) return val;
  const ts = ch._nextSampleNs;
  if (ts <= tPrev) return vPrev;
  if (ts >= tNs) return val;
  const f = Number(ts - tPrev) / Number(tNs - tPrev);
  return vPrev + (val - vPrev) * f;
}
