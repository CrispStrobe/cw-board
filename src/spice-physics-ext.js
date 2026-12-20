// SPDX-License-Identifier: MPL-2.0
/**
 * SPICE Physics Extensions (`SPICE-PHYSICS-EXT`).
 *
 * Zero-dependency, browser- and Node-safe module (no `node:` imports) providing:
 *   1. Piecewise-linear datasheet curves (`evalPwlCurve`, `evalCapDCBias`,
 *      `evalInductorSaturation`, `evalBatterySocVoltage`)
 *   2. Coupled electro-thermal junction model (`stepJunctionThermal`)
 *   3. Protective devices (`createI2tFuse`, `createPptcBreaker`)
 *   4. Non-destructive Open/Short part bypass (`applyPartBypass`,
 *      `restorePartBypass`, `applyPartBypassToNetlist`)
 *   5. Voltage-annotated power-rail flag synthesis (`parseRailVoltage`,
 *      `synthesizeRailSources`) and per-library `.subckt` namespacing
 *      (`namespaceLibrarySubckts`, `namespaceLibrarySubcktsWithMap`)
 *   6. Multi-winding gapped transformer reluctance/inductance model
 *      (`computeGappedTransformer`)
 *
 * @module
 */

// ─── Constants & Default Reference Curves ───────────────────────────────────

/** Default high resistance (ohms) for non-destructive open bypass. */
export const DEFAULT_OPEN_BYPASS_OHMS = 1e12;

/** Default low resistance (ohms) for non-destructive short bypass. */
export const DEFAULT_SHORT_BYPASS_OHMS = 1e-4;

/** Vacuum permeability mu_0 in H/m. */
const MU_0 = 4 * Math.PI * 1e-7;

/**
 * Typical Class-II MLCC (X5R/X7R) normalized C(V_DC)/C0 rolloff curve.
 * Points are `[voltsDC, cRatio]`.
 */
export const DEFAULT_MLCC_DC_BIAS_CURVE = Object.freeze([
  [0, 1.0],
  [2, 0.96],
  [5, 0.82],
  [10, 0.55],
  [16, 0.35],
  [25, 0.22],
]);

/**
 * Typical ferrite power inductor normalized L(I)/L0 saturation curve.
 * Points are `[amps, lRatio]`.
 */
export const DEFAULT_INDUCTOR_SAT_CURVE = Object.freeze([
  [0, 1.0],
  [1, 0.98],
  [2, 0.90],
  [3, 0.70],
  [4, 0.42],
  [6, 0.20],
]);

/**
 * Typical single-cell Li-Ion open-circuit V(SoC) discharge curve.
 * Points are `[socFraction, volts]`.
 */
export const DEFAULT_BATTERY_SOC_CURVE = Object.freeze([
  [0.0, 3.00],
  [0.05, 3.30],
  [0.10, 3.55],
  [0.20, 3.68],
  [0.50, 3.75],
  [0.80, 3.95],
  [0.90, 4.08],
  [1.00, 4.20],
]);

// ─── 1. Piecewise-Linear Datasheet Curves ───────────────────────────────────

/**
 * Normalize an array of PWL curve points into sorted `[x, y]` pairs.
 * Accepts `[x, y]` tuples or `{ x, y }` objects (plus common domain aliases).
 *
 * @param {Array<[number, number] | Record<string, number>>} curvePoints
 * @returns {Array<[number, number]>}
 */
function normalizePwlPoints(curvePoints) {
  if (!Array.isArray(curvePoints) || curvePoints.length === 0) {
    throw new RangeError('PWL curve requires a non-empty array of points');
  }
  /** @type {Array<[number, number]>} */
  const pts = [];
  for (let i = 0; i < curvePoints.length; i++) {
    const p = curvePoints[i];
    let x;
    let y;
    if (Array.isArray(p) && p.length >= 2) {
      x = Number(p[0]);
      y = Number(p[1]);
    } else if (p && typeof p === 'object') {
      x = Number(p.x ?? p.v ?? p.vBias ?? p.i ?? p.iCurrent ?? p.soc);
      y = Number(p.y ?? p.factor ?? p.ratio ?? p.c ?? p.l ?? p.volts ?? p.voltage);
    } else {
      throw new TypeError(`Invalid PWL curve point at index ${i}`);
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new RangeError(`Non-finite PWL curve point at index ${i}: (${x}, ${y})`);
    }
    pts.push([x, y]);
  }
  pts.sort((a, b) => a[0] - b[0]);
  return pts;
}

/**
 * Enforce monotonicity across sorted `[x, y]` curve points without mutating caller input.
 *
 * @param {Array<[number, number]>} pts
 * @param {'none' | 'nonincreasing' | 'nondecreasing'} mode
 * @returns {Array<[number, number]>}
 */
function applyMonotonicity(pts, mode) {
  if (mode === 'none' || pts.length <= 1) return pts;
  /** @type {Array<[number, number]>} */
  const out = [[pts[0][0], pts[0][1]]];
  for (let i = 1; i < pts.length; i++) {
    const prevY = out[i - 1][1];
    const curY = pts[i][1];
    const clampedY = mode === 'nonincreasing'
      ? Math.min(prevY, curY)
      : Math.max(prevY, curY);
    out.push([pts[i][0], clampedY]);
  }
  return out;
}

/**
 * Evaluate a piecewise-linear (PWL) curve at `x`.
 *
 * Points are sorted ascending by `x` (without mutating `curvePoints`).
 * Values outside `[x_min, x_max]` are clamped by default (`clamp: true`).
 *
 * @param {number} x
 * @param {Array<[number, number] | Record<string, number>>} curvePoints
 * @param {object} [opts]
 * @param {boolean} [opts.clamp=true] - Clamp to endpoint y-values outside curve bounds.
 * @param {'none' | 'nonincreasing' | 'nondecreasing'} [opts.monotonic='none']
 * @returns {number}
 */
export function evalPwlCurve(x, curvePoints, opts = {}) {
  const xNum = Number(x);
  if (!Number.isFinite(xNum)) {
    throw new RangeError(`evalPwlCurve requires a finite x value, got ${x}`);
  }
  const clamp = opts.clamp ?? true;
  const monotonic = opts.monotonic ?? 'none';

  const rawPts = normalizePwlPoints(curvePoints);
  const pts = applyMonotonicity(rawPts, monotonic);

  if (pts.length === 1) return pts[0][1];

  const first = pts[0];
  const last = pts[pts.length - 1];

  if (xNum <= first[0]) {
    if (clamp || pts[1][0] === first[0]) return first[1];
    const slope = (pts[1][1] - first[1]) / (pts[1][0] - first[0]);
    return first[1] + slope * (xNum - first[0]);
  }

  if (xNum >= last[0]) {
    if (clamp || last[0] === pts[pts.length - 2][0]) return last[1];
    const prev = pts[pts.length - 2];
    const slope = (last[1] - prev[1]) / (last[0] - prev[0]);
    return last[1] + slope * (xNum - last[0]);
  }

  // Binary search for bracketing interval [lo, hi] with pts[lo][0] <= xNum <= pts[hi][0]
  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid][0] <= xNum) lo = mid;
    else hi = mid;
  }

  const [x0, y0] = pts[lo];
  const [x1, y1] = pts[hi];
  if (x1 === x0) return y1;
  const t = (xNum - x0) / (x1 - x0);
  return y0 + t * (y1 - y0);
}

/**
 * Evaluate MLCC capacitance under DC bias voltage: C(V_DC).
 *
 * Uses symmetric bias magnitude `|vBias|`, monotonic non-increasing rolloff
 * interpolation, and endpoint clamping.
 *
 * @param {number} cNominal - Nominal zero-bias capacitance in Farads.
 * @param {number} vBias - DC bias voltage across the capacitor in Volts.
 * @param {Array<[number, number] | Record<string, number>>} [curvePoints] - `[vDC, cRatio]` table.
 * @param {object} [opts]
 * @param {'ratio' | 'absolute' | 'percent'} [opts.mode='ratio']
 * @param {boolean} [opts.enforceMonotonic=true]
 * @returns {number} Effective capacitance in Farads (>= 0).
 */
export function evalCapDCBias(cNominal, vBias, curvePoints, opts = {}) {
  const c0 = Number(cNominal);
  const vAbs = Math.abs(Number(vBias));
  if (!Number.isFinite(c0) || c0 < 0) {
    throw new RangeError(`evalCapDCBias requires a finite non-negative cNominal, got ${cNominal}`);
  }
  if (!Number.isFinite(vAbs)) {
    throw new RangeError(`evalCapDCBias requires a finite vBias, got ${vBias}`);
  }
  if (!curvePoints || curvePoints.length === 0) return c0;

  const mode = opts.mode ?? 'ratio';
  const monotonic = (opts.enforceMonotonic ?? true) ? 'nonincreasing' : 'none';
  const val = evalPwlCurve(vAbs, curvePoints, { clamp: true, monotonic });

  if (mode === 'absolute') return Math.max(0, val);
  if (mode === 'percent') return Math.max(0, c0 * (val / 100));
  return Math.max(0, c0 * val);
}

/**
 * Evaluate inductor effective inductance under DC/peak current saturation: L(I).
 *
 * Uses symmetric current magnitude `|iCurrent|`, monotonic non-increasing
 * saturation rolloff interpolation, and endpoint clamping.
 *
 * @param {number} lNominal - Nominal zero-current inductance in Henrys.
 * @param {number} iCurrent - Inductor current in Amperes.
 * @param {Array<[number, number] | Record<string, number>>} [curvePoints] - `[amps, lRatio]` table.
 * @param {object} [opts]
 * @param {'ratio' | 'absolute' | 'percent'} [opts.mode='ratio']
 * @param {boolean} [opts.enforceMonotonic=true]
 * @returns {number} Effective inductance in Henrys (>= 0).
 */
export function evalInductorSaturation(lNominal, iCurrent, curvePoints, opts = {}) {
  const l0 = Number(lNominal);
  const iAbs = Math.abs(Number(iCurrent));
  if (!Number.isFinite(l0) || l0 < 0) {
    throw new RangeError(`evalInductorSaturation requires a finite non-negative lNominal, got ${lNominal}`);
  }
  if (!Number.isFinite(iAbs)) {
    throw new RangeError(`evalInductorSaturation requires a finite iCurrent, got ${iCurrent}`);
  }
  if (!curvePoints || curvePoints.length === 0) return l0;

  const mode = opts.mode ?? 'ratio';
  const monotonic = (opts.enforceMonotonic ?? true) ? 'nonincreasing' : 'none';
  const val = evalPwlCurve(iAbs, curvePoints, { clamp: true, monotonic });

  if (mode === 'absolute') return Math.max(0, val);
  if (mode === 'percent') return Math.max(0, l0 * (val / 100));
  return Math.max(0, l0 * val);
}

/**
 * Evaluate battery open-circuit voltage as a function of State of Charge: V(SoC).
 *
 * Clamps SoC to the curve's defined domain (e.g. `[0, 1]` or `[0, 100]`) and
 * interpolates monotonically non-decreasing by default.
 *
 * @param {number} soc - State of charge (fraction 0..1 or percent matching curvePoints).
 * @param {Array<[number, number] | Record<string, number>>} [curvePoints=DEFAULT_BATTERY_SOC_CURVE]
 * @param {object} [opts]
 * @param {boolean} [opts.enforceMonotonic=true]
 * @returns {number} Open-circuit voltage in Volts.
 */
export function evalBatterySocVoltage(soc, curvePoints = DEFAULT_BATTERY_SOC_CURVE, opts = {}) {
  const socNum = Number(soc);
  if (!Number.isFinite(socNum)) {
    throw new RangeError(`evalBatterySocVoltage requires a finite soc, got ${soc}`);
  }
  const monotonic = (opts.enforceMonotonic ?? true) ? 'nondecreasing' : 'none';
  return evalPwlCurve(socNum, curvePoints, { clamp: true, monotonic });
}

// ─── 2. Coupled Electro-Thermal Junction Model ──────────────────────────────

/**
 * Advance a first-order electro-thermal RC junction model by timestep `dt`:
 *
 *   C_th * dT_j/dt + (T_j - T_a) / R_th = P_d
 *
 * Supports both exact exponential integration (unconditionally stable, zero
 * ringing for any `dt`) and trapezoidal integration (`method: 'trapezoidal'`).
 *
 * Also detects over-temperature (`T_j >= tjMaxC`) and electro-thermal runaway
 * (`R_th * dP_d/dT_j >= 1` while heating).
 *
 * Calling conventions:
 *   - `stepJunctionThermal({ tjC, taC, powerW, rTh, cTh, dt, ... })`
 *   - `stepJunctionThermal(prevState, { powerW, dt, ... })`
 *   - `stepJunctionThermal(prevState, dt)`
 *
 * @param {object} stateOrParams
 * @param {object|number} [stepInput]
 */
export function stepJunctionThermal(stateOrParams, stepInput) {
  const base = stateOrParams && typeof stateOrParams === 'object' ? stateOrParams : {};
  const extra = typeof stepInput === 'number'
    ? { dt: stepInput }
    : (stepInput && typeof stepInput === 'object' ? stepInput : {});

  const taC = Number(extra.taC ?? extra.ta ?? base.taC ?? base.ta ?? 25);
  const tjPrev = Number(extra.tjC ?? extra.tj ?? base.tjC ?? base.tj ?? taC);
  const powerW = Number(extra.powerW ?? extra.pDiss ?? extra.pd ?? base.powerW ?? base.pDiss ?? base.pd ?? 0);
  const rTh = Number(extra.rTh ?? base.rTh ?? 50);
  const cTh = Number(extra.cTh ?? base.cTh ?? 0);
  const dt = Number(extra.dt ?? base.dt ?? 0);
  const tjMaxC = Number(extra.tjMaxC ?? extra.tjMax ?? base.tjMaxC ?? base.tjMax ?? 150);
  const method = extra.method ?? base.method ?? 'exact';
  const prevTimeS = Number(base.timeS ?? 0);
  const prevPowerW = base.prevPowerW !== undefined ? Number(base.prevPowerW) : null;
  const prevTjC = base.prevTjC !== undefined ? Number(base.prevTjC) : null;

  if (!Number.isFinite(taC) || !Number.isFinite(tjPrev) || !Number.isFinite(powerW)) {
    throw new RangeError('stepJunctionThermal requires finite taC, tjC, and powerW');
  }
  if (!Number.isFinite(rTh) || rTh < 0) {
    throw new RangeError(`stepJunctionThermal requires finite rTh >= 0, got ${rTh}`);
  }
  if (!Number.isFinite(cTh) || cTh < 0) {
    throw new RangeError(`stepJunctionThermal requires finite cTh >= 0, got ${cTh}`);
  }
  if (!Number.isFinite(dt) || dt < 0) {
    throw new RangeError(`stepJunctionThermal requires finite dt >= 0, got ${dt}`);
  }

  const tSteadyC = taC + powerW * rTh;
  const tauS = rTh * cTh;

  let tjNext = tjPrev;
  if (dt > 0) {
    if (cTh === 0 || tauS === 0) {
      tjNext = tSteadyC;
    } else if (method === 'trapezoidal') {
      const pPrev = prevPowerW !== null && Number.isFinite(prevPowerW) ? prevPowerW : powerW;
      const gTh = rTh > 0 ? 1 / rTh : 0;
      const a = cTh / dt + 0.5 * gTh;
      const b = cTh / dt - 0.5 * gTh;
      tjNext = (b * tjPrev + gTh * taC + 0.5 * (powerW + pPrev)) / a;
    } else {
      // Exact exponential update for piecewise-constant power over dt
      const decay = Math.exp(-dt / tauS);
      tjNext = tSteadyC + (tjPrev - tSteadyC) * decay;
    }
  }

  const dTdt = dt > 0 ? (tjNext - tjPrev) / dt : 0;
  const overTemp = tjNext >= tjMaxC;

  // Electro-thermal stability criterion: loopGain = R_th * (dP_d / dT_j) >= 1
  let dPdT = null;
  if (extra.dPdT !== undefined && Number.isFinite(Number(extra.dPdT))) {
    dPdT = Number(extra.dPdT);
  } else if (base.dPdT !== undefined && Number.isFinite(Number(base.dPdT))) {
    dPdT = Number(base.dPdT);
  } else if (prevPowerW !== null && prevTjC !== null) {
    const deltaT = tjPrev - prevTjC;
    if (deltaT > 1e-9 && powerW > prevPowerW) {
      dPdT = (powerW - prevPowerW) / deltaT;
    }
  }

  const loopGain = dPdT !== null ? dPdT * rTh : 0;
  const thermalRunaway = Boolean(
    (loopGain >= 1 && powerW > 0 && dTdt >= 0)
    || (extra.runawayTempC !== undefined && tjNext >= Number(extra.runawayTempC) && dTdt > 0),
  );

  return {
    tjC: tjNext,
    tj: tjNext,
    taC,
    tSteadyC,
    deltaTC: tjNext - taC,
    powerW,
    rTh,
    cTh,
    tauS,
    dTdt,
    overTemp,
    thermalRunaway,
    loopGain,
    tjMaxC,
    method,
    timeS: prevTimeS + dt,
    prevPowerW: powerW,
    prevTjC: tjPrev,
  };
}

// ─── 3. Protective Devices: I^2*t Fuse & Resettable PPTC Breaker ────────────

/**
 * Create a non-resettable I^2*t melting fuse model.
 *
 * Accumulates `integral(I^2 dt)` against `i2tRating`. Once reached, transitions
 * permanently from `'intact'` to `'blown'` (`rOpen`) until `replace()` is called.
 *
 * @param {object} [opts]
 * @param {number} [opts.i2tRating=1.0] - Melting I^2*t threshold in A^2*s.
 * @param {number} [opts.rClosed=0.05] - Intact series resistance in ohms.
 * @param {number} [opts.rOpen=1e12] - Blown open-circuit resistance in ohms.
 * @param {number} [opts.minCurrentA=0] - Optional current below which I^2*t does not accumulate.
 */
export function createI2tFuse(opts = {}) {
  const i2tRating = Number(opts.i2tRating ?? opts.meltingI2t ?? 1.0);
  const rClosed = Number(opts.rClosed ?? opts.rIntact ?? opts.rCold ?? 0.05);
  const rOpen = Number(opts.rOpen ?? opts.rBlown ?? DEFAULT_OPEN_BYPASS_OHMS);
  const minCurrentA = Math.max(0, Number(opts.minCurrentA ?? 0));

  if (!Number.isFinite(i2tRating) || i2tRating <= 0) {
    throw new RangeError(`createI2tFuse requires i2tRating > 0, got ${i2tRating}`);
  }
  if (!Number.isFinite(rClosed) || rClosed < 0 || !Number.isFinite(rOpen) || rOpen <= 0) {
    throw new RangeError('createI2tFuse requires valid finite resistances');
  }

  let state = 'intact';
  let accumulatedI2t = 0;
  let timeS = 0;
  let blownAtS = null;
  let replaceCount = 0;

  const snapshot = () => ({
    kind: 'fuse',
    state,
    intact: state === 'intact',
    blown: state === 'blown',
    tripped: state === 'blown',
    resistance: state === 'blown' ? rOpen : rClosed,
    accumulatedI2t,
    i2tRating,
    i2tRatio: Math.min(1, accumulatedI2t / i2tRating),
    timeS,
    blownAtS,
    replaceCount,
  });

  return {
    /**
     * Advance fuse state by `dt` seconds at current `currentA`.
     * @param {number} currentA
     * @param {number} dt
     */
    step(currentA, dt) {
      const iAbs = Math.abs(Number(currentA));
      const dtNum = Number(dt);
      if (!Number.isFinite(iAbs) || !Number.isFinite(dtNum) || dtNum < 0) {
        throw new RangeError(`Invalid fuse step arguments: currentA=${currentA}, dt=${dt}`);
      }
      if (dtNum === 0) return snapshot();
      timeS += dtNum;
      if (state === 'intact' && iAbs > minCurrentA) {
        accumulatedI2t += iAbs * iAbs * dtNum;
        if (accumulatedI2t >= i2tRating) {
          state = 'blown';
          blownAtS = timeS;
        }
      }
      return snapshot();
    },

    /**
     * Replace a blown fuse with a fresh intact element.
     */
    replace() {
      state = 'intact';
      accumulatedI2t = 0;
      blownAtS = null;
      replaceCount += 1;
      return snapshot();
    },

    getState: snapshot,
    getResistance: () => (state === 'blown' ? rOpen : rClosed),
  };
}

/**
 * Create a resettable PPTC / thermal circuit breaker model with heat-dissipation bleed.
 *
 * Thermal energy proxy `E` (in A^2*s) evolves via exact exponential integration:
 *
 *   dE/dt = I^2 - E / tau_cool
 *
 * When `E >= i2tTrip`, the device transitions `'intact'` -> `'tripped'` (`rTripped`).
 * Calling `reset()` restores `'intact'` and clears thermal energy.
 *
 * @param {object} [opts]
 * @param {number} [opts.i2tTrip=1.0] - Trip energy threshold in A^2*s.
 * @param {number} [opts.holdCurrentA=0.5] - Maximum steady-state hold current (never trips).
 * @param {number} [opts.coolTauS] - Thermal cooling time constant in seconds.
 * @param {number} [opts.rClosed=0.1] - Intact cold resistance in ohms.
 * @param {number} [opts.rTripped=1e12] - Tripped high-resistance state in ohms.
 * @param {boolean} [opts.autoReset=false] - Auto-return to intact once cooled below resetFraction.
 * @param {number} [opts.resetFraction=0.2] - Normalized energy threshold for autoReset.
 */
export function createPptcBreaker(opts = {}) {
  const i2tTrip = Number(opts.i2tTrip ?? opts.i2tRating ?? 1.0);
  const holdCurrentA = Math.max(0, Number(opts.holdCurrentA ?? 0.5));
  const rClosed = Number(opts.rClosed ?? opts.rCold ?? 0.1);
  const rTripped = Number(opts.rTripped ?? opts.rOpen ?? DEFAULT_OPEN_BYPASS_OHMS);
  const autoReset = Boolean(opts.autoReset ?? false);
  const resetFraction = Math.min(0.95, Math.max(0, Number(opts.resetFraction ?? 0.2)));

  if (!Number.isFinite(i2tTrip) || i2tTrip <= 0) {
    throw new RangeError(`createPptcBreaker requires i2tTrip > 0, got ${i2tTrip}`);
  }
  if (!Number.isFinite(rClosed) || rClosed < 0 || !Number.isFinite(rTripped) || rTripped <= 0) {
    throw new RangeError('createPptcBreaker requires valid finite resistances');
  }

  // Choose default cooling tau so steady-state energy at holdCurrentA stays strictly below i2tTrip.
  let coolTauS;
  if (opts.coolTauS !== undefined) {
    coolTauS = Number(opts.coolTauS);
  } else if (holdCurrentA > 0) {
    // At I = holdCurrentA, E_inf = I_hold^2 * tau = 0.8 * i2tTrip < i2tTrip.
    coolTauS = (0.8 * i2tTrip) / (holdCurrentA * holdCurrentA);
  } else {
    coolTauS = 1.0;
  }
  if (!Number.isFinite(coolTauS) || coolTauS <= 0) {
    throw new RangeError(`createPptcBreaker requires coolTauS > 0, got ${coolTauS}`);
  }

  let state = 'intact';
  let accumulatedI2t = 0;
  let timeS = 0;
  let trippedAtS = null;
  let resetCount = 0;

  const snapshot = () => ({
    kind: 'pptc',
    state,
    intact: state === 'intact',
    tripped: state === 'tripped',
    blown: false,
    resistance: state === 'tripped' ? rTripped : rClosed,
    accumulatedI2t,
    i2tTrip,
    i2tRatio: Math.min(1, accumulatedI2t / i2tTrip),
    coolTauS,
    holdCurrentA,
    timeS,
    trippedAtS,
    resetCount,
  });

  return {
    /**
     * Advance PPTC thermal state by `dt` seconds at current `currentA`.
     * @param {number} currentA
     * @param {number} dt
     */
    step(currentA, dt) {
      const iAbs = Math.abs(Number(currentA));
      const dtNum = Number(dt);
      if (!Number.isFinite(iAbs) || !Number.isFinite(dtNum) || dtNum < 0) {
        throw new RangeError(`Invalid PPTC step arguments: currentA=${currentA}, dt=${dt}`);
      }
      if (dtNum === 0) return snapshot();
      timeS += dtNum;

      const eInf = iAbs * iAbs * coolTauS;
      const decay = Math.exp(-dtNum / coolTauS);
      accumulatedI2t = Math.max(0, eInf + (accumulatedI2t - eInf) * decay);

      if (state === 'intact' && accumulatedI2t >= i2tTrip) {
        state = 'tripped';
        trippedAtS = timeS;
      } else if (state === 'tripped' && autoReset && accumulatedI2t <= resetFraction * i2tTrip) {
        state = 'intact';
        trippedAtS = null;
        resetCount += 1;
      }
      return snapshot();
    },

    /**
     * Manually reset the PPTC breaker back to `'intact'`.
     */
    reset() {
      state = 'intact';
      accumulatedI2t = 0;
      trippedAtS = null;
      resetCount += 1;
      return snapshot();
    },

    getState: snapshot,
    getResistance: () => (state === 'tripped' ? rTripped : rClosed),
  };
}

// ─── 4. Non-Destructive Open/Short Part Bypass ──────────────────────────────

function clonePlain(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(clonePlain);
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = clonePlain(v);
  }
  return out;
}

function lookupBypassEntry(bypassMap, partId) {
  if (!bypassMap) return null;
  if (bypassMap instanceof Map) {
    return bypassMap.has(partId) ? bypassMap.get(partId) : null;
  }
  if (typeof bypassMap === 'object' && Object.prototype.hasOwnProperty.call(bypassMap, partId)) {
    return bypassMap[partId];
  }
  return null;
}

/**
 * Pure netlist transform that replaces bypassed parts with a very high-R open
 * (`1e12` ohms) or low-R short (`1e-4` ohms) resistor without deleting the part
 * or losing its original kind, parameters, terminals, or metadata.
 *
 * @param {Array<object>} parts
 * @param {Map<string, string|object>|Record<string, string|object>} bypassMap
 * @param {object} [opts]
 * @param {number} [opts.openOhms=1e12]
 * @param {number} [opts.shortOhms=1e-4]
 * @returns {Array<object>}
 */
export function applyPartBypass(parts, bypassMap, opts = {}) {
  if (!Array.isArray(parts)) {
    throw new TypeError('applyPartBypass requires an array of parts');
  }
  const openOhms = Number(opts.openOhms ?? DEFAULT_OPEN_BYPASS_OHMS);
  const shortOhms = Number(opts.shortOhms ?? DEFAULT_SHORT_BYPASS_OHMS);

  return parts.map((part) => {
    const cloned = clonePlain(part);
    const entry = lookupBypassEntry(bypassMap, part.id);
    if (!entry || entry === 'none') return cloned;

    const rawMode = typeof entry === 'string' ? entry : entry.mode;
    const mode = String(rawMode ?? '').toLowerCase();
    if (mode !== 'open' && mode !== 'short') {
      throw new RangeError(`Unsupported bypass mode "${rawMode}" for part "${part.id}" (expected "open" or "short")`);
    }

    const customOhms = typeof entry === 'object' && entry.ohms !== undefined ? Number(entry.ohms) : null;
    const ohms = customOhms !== null && Number.isFinite(customOhms) && customOhms > 0
      ? customOhms
      : (mode === 'open' ? openOhms : shortOhms);

    // Preserve the true original even if applyPartBypass is re-applied to an already bypassed part.
    const orig = part.bypass
      ? {
          originalKind: part.bypass.originalKind,
          originalParams: clonePlain(part.bypass.originalParams ?? {}),
          originalTerminals: Array.isArray(part.bypass.originalTerminals)
            ? [...part.bypass.originalTerminals]
            : undefined,
        }
      : {
          originalKind: part.kind,
          originalParams: clonePlain(part.params ?? {}),
          originalTerminals: Array.isArray(part.terminals) ? [...part.terminals] : undefined,
        };

    return {
      ...cloned,
      kind: 'resistor',
      params: { ohms },
      terminals: Array.isArray(cloned.terminals) ? [...cloned.terminals] : ['a', 'b'],
      bypass: {
        mode,
        ohms,
        ...orig,
      },
    };
  });
}

/**
 * Restore bypassed parts produced by `applyPartBypass` back to their original
 * `kind`, `params`, and `terminals`. Pure (does not mutate input).
 *
 * @param {Array<object>} parts
 * @param {string[]|Set<string>} [partIds] - Optional subset of IDs to restore; defaults to all.
 * @returns {Array<object>}
 */
export function restorePartBypass(parts, partIds = null) {
  if (!Array.isArray(parts)) {
    throw new TypeError('restorePartBypass requires an array of parts');
  }
  const filter = partIds ? new Set(partIds) : null;
  return parts.map((part) => {
    const cloned = clonePlain(part);
    if (!cloned.bypass) return cloned;
    if (filter && !filter.has(cloned.id)) return cloned;

    const { originalKind, originalParams, originalTerminals } = cloned.bypass;
    delete cloned.bypass;
    cloned.kind = originalKind;
    cloned.params = clonePlain(originalParams ?? {});
    if (originalTerminals !== undefined) {
      cloned.terminals = [...originalTerminals];
    }
    return cloned;
  });
}

/**
 * Apply `applyPartBypass` to both `parts` and `nets`, mapping the first two
 * terminal names of any bypassed non-`a`/`b` part (e.g. `diode` `anode`/`cathode`
 * or `vsource` `pos`/`neg`) to `'a'`/`'b'` so `BoardImpl` and `solveMNA` stamp
 * the bypass resistor directly.
 *
 * @param {Array<object>} parts
 * @param {Array<object>} nets
 * @param {Map<string, string|object>|Record<string, string|object>} bypassMap
 * @param {object} [opts]
 * @returns {{ parts: Array<object>, nets: Array<object> }}
 */
export function applyPartBypassToNetlist(parts, nets, bypassMap, opts = {}) {
  const nextParts = applyPartBypass(parts, bypassMap, opts);
  /** @type {Map<string, Map<string, string>>} */
  const terminalRename = new Map();

  for (const part of nextParts) {
    if (!part.bypass) continue;
    const origTerms = part.bypass.originalTerminals ?? part.terminals ?? ['a', 'b'];
    if (origTerms.length >= 2 && (origTerms[0] !== 'a' || origTerms[1] !== 'b')) {
      const map = new Map();
      map.set(origTerms[0], 'a');
      map.set(origTerms[1], 'b');
      terminalRename.set(part.id, map);
      part.terminals = ['a', 'b'];
    }
  }

  const nextNets = (nets ?? []).map((net) => ({
    ...clonePlain(net),
    terminals: (net.terminals ?? []).map((t) => {
      const rename = terminalRename.get(t.part);
      if (!rename) return { ...t };
      const mapped = rename.get(t.terminal);
      return mapped ? { ...t, terminal: mapped } : { ...t };
    }),
  }));

  return { parts: nextParts, nets: nextNets };
}

// ─── 5a. Voltage-Annotated Power-Rail Flags ─────────────────────────────────

/**
 * Parse a voltage-annotated power-rail flag label into a numeric DC voltage.
 *
 * Supported formats (case-insensitive):
 *   - `"+5V"`, `"-12V"`, `"5V"`, `"+3.3V"`, `"-3.3V"`
 *   - `"+3V3"`, `"3V3"`, `"+1V8"`, `"-2V5"` (IEC-style decimal `V`)
 *   - `"+500mV"`, `"-250mV"`
 *   - Prefixed/suffixed rail names like `"VCC_5V"`, `"VDD_3V3"`, `"+3V3_DIG"`
 *   - Ground labels `"GND"`, `"0V"`, `"AGND"`, `"DGND"` -> `0`
 *
 * Returns `null` if the label does not encode a voltage.
 *
 * @param {string|number} label
 * @returns {number|null}
 */
export function parseRailVoltage(label) {
  if (typeof label === 'number') {
    return Number.isFinite(label) ? label : null;
  }
  if (typeof label !== 'string') return null;
  const s = label.trim();
  if (!s) return null;

  if (/^(?:A|D|P)?GND$/i.test(s) || /^[+-]?0(?:\.0+)?m?V$/i.test(s)) {
    return 0;
  }

  // Strip optional leading rail prefix (e.g. VCC_, VDD_, PWR_, RAIL_) and trailing domain suffix (_DIG, _ANA)
  const core = s
    .replace(/^(?:VCC|VDD|VEE|VSS|PWR|RAIL|VBUS|VIN|VOUT)[_-]+/i, '')
    .replace(/[_-][A-Za-z][A-Za-z0-9]*$/, '');

  // IEC style: +3V3, -1V8, 3V3
  const iec = /^([+-]?)(\d+)[Vv](\d+)$/.exec(core);
  if (iec) {
    const sign = iec[1] === '-' ? -1 : 1;
    return sign * Number(`${iec[2]}.${iec[3]}`);
  }

  // Millivolt style: +500mV, -250mV
  const mv = /^([+-]?(?:\d+\.?\d*|\.\d+))mV$/i.exec(core);
  if (mv) {
    return Number(mv[1]) * 1e-3;
  }

  // Standard volt style: +5V, -12V, 3.3V
  const std = /^([+-]?(?:\d+\.?\d*|\.\d+))V$/i.exec(core);
  if (std) {
    return Number(std[1]);
  }

  return null;
}

/**
 * Normalize `railFlags` input (array, Map, or plain object) into an array of
 * `{ net, label, volts }` entries.
 */
function normalizeRailFlags(railFlags) {
  /** @type {Array<{ net: string, label: string, volts: number }>} */
  const entries = [];
  if (!railFlags) return entries;

  const pushFlag = (net, item) => {
    if (item === null || item === undefined) return;
    if (Array.isArray(item)) {
      for (const sub of item) pushFlag(net, sub);
      return;
    }
    if (typeof item === 'object') {
      const n = String(item.net ?? item.netId ?? net ?? '').trim();
      const label = String(item.label ?? item.flag ?? item.name ?? (item.volts !== undefined ? `${item.volts}V` : '')).trim();
      const volts = item.volts !== undefined && Number.isFinite(Number(item.volts))
        ? Number(item.volts)
        : parseRailVoltage(label);
      if (n && volts !== null) {
        entries.push({ net: n, label: label || `${volts}V`, volts });
      }
      return;
    }
    const n = String(net ?? '').trim();
    const label = String(item).trim();
    const volts = parseRailVoltage(label);
    if (n && volts !== null) {
      entries.push({ net: n, label, volts });
    }
  };

  if (Array.isArray(railFlags)) {
    for (const item of railFlags) {
      if (typeof item === 'string') {
        pushFlag(item, item);
      } else {
        pushFlag(item?.net ?? item?.netId ?? item?.label, item);
      }
    }
  } else if (railFlags instanceof Map) {
    for (const [net, val] of railFlags.entries()) {
      pushFlag(net, val);
    }
  } else if (typeof railFlags === 'object') {
    for (const [net, val] of Object.entries(railFlags)) {
      pushFlag(net, val);
    }
  }

  return entries;
}

/**
 * Synthesize shared ground-referenced DC voltage sources (`vsource`) for
 * voltage-annotated power-rail flags (e.g. `+5V`, `+3V3`, `-12V`).
 *
 * - Multiple identical flags on the same net share a single synthesized `vsource`.
 * - Conflicting voltages driving the same net are reported in `conflicts`
 *   (`code: 'RAIL_VOLTAGE_CONFLICT'`) without creating a shorted voltage loop.
 * - Pure function: does not mutate input `parts` or `nets`.
 *
 * @param {Array<object>} parts
 * @param {Array<object>} nets
 * @param {Array<object|string>|Map<string, unknown>|Record<string, unknown>} railFlags
 * @param {object} [opts]
 * @param {string} [opts.groundNetId] - Explicit ground net ID (auto-detected if omitted).
 * @param {number} [opts.voltageTolerance=1e-6] - Tolerance for considering two voltages equal.
 * @param {boolean} [opts.throwOnConflict=false] - Throw an Error if conflicts are detected.
 * @returns {{ parts: Array<object>, nets: Array<object>, sources: Array<object>, conflicts: Array<object>, ok: boolean }}
 */
export function synthesizeRailSources(parts, nets, railFlags, opts = {}) {
  const nextParts = (parts ?? []).map(clonePlain);
  const nextNets = (nets ?? []).map((n) => ({
    ...clonePlain(n),
    terminals: Array.isArray(n.terminals) ? n.terminals.map((t) => ({ ...t })) : [],
  }));
  const tol = Number(opts.voltageTolerance ?? 1e-6);

  // Locate or create the ground net
  let groundNetId = opts.groundNetId ?? null;
  if (!groundNetId) {
    const gndPartIds = new Set(nextParts.filter((p) => p.kind === 'gnd').map((p) => p.id));
    for (const net of nextNets) {
      if (net.terminals.some((t) => gndPartIds.has(t.part))) {
        groundNetId = net.id;
        break;
      }
    }
  }
  if (!groundNetId) {
    const namedGnd = nextNets.find((n) => /^(0|gnd)$/i.test(n.id));
    groundNetId = namedGnd ? namedGnd.id : '0';
  }

  const getOrCreateNet = (netId) => {
    let net = nextNets.find((n) => n.id === netId);
    if (!net) {
      net = { id: netId, terminals: [] };
      nextNets.push(net);
    }
    return net;
  };

  // Ensure a ground symbol exists on groundNetId
  const hasGndPart = nextParts.some((p) => p.kind === 'gnd');
  if (!hasGndPart) {
    const gndId = nextParts.some((p) => p.id === '__GND__') ? '__RAIL_GND__' : '__GND__';
    nextParts.push({ id: gndId, kind: 'gnd', params: {}, terminals: ['gnd'] });
    getOrCreateNet(groundNetId).terminals.push({ part: gndId, terminal: 'gnd' });
  }

  // Detect any pre-existing ground-referenced vsource/vcc driving a net so conflicts are caught
  /** @type {Map<string, Array<{ volts: number, label: string, existing: boolean }>>} */
  const netDrivers = new Map();
  const recordDriver = (netId, volts, label, existing = false) => {
    if (!netDrivers.has(netId)) netDrivers.set(netId, []);
    netDrivers.get(netId).push({ volts, label, existing });
  };

  const findPartNet = (partId, terminal) => {
    for (const net of nextNets) {
      if (net.terminals.some((t) => t.part === partId && t.terminal === terminal)) {
        return net.id;
      }
    }
    return null;
  };

  for (const p of nextParts) {
    if (p.kind === 'vsource' && Number.isFinite(Number(p.params?.volts))) {
      const posNet = findPartNet(p.id, 'pos');
      const negNet = findPartNet(p.id, 'neg');
      if (posNet && negNet === groundNetId) {
        recordDriver(posNet, Number(p.params.volts), p.id, true);
      } else if (negNet && posNet === groundNetId) {
        recordDriver(negNet, -Number(p.params.volts), p.id, true);
      }
    } else if (p.kind === 'vcc' && Number.isFinite(Number(p.params?.volts))) {
      const outNet = findPartNet(p.id, 'out') ?? findPartNet(p.id, 'vcc');
      if (outNet) recordDriver(outNet, Number(p.params.volts), p.id, true);
    }
  }

  const normalized = normalizeRailFlags(railFlags);
  for (const entry of normalized) {
    recordDriver(entry.net, entry.volts, entry.label, false);
  }

  const conflicts = [];
  const sources = [];
  const existingPartIds = new Set(nextParts.map((p) => p.id));

  for (const [netId, drivers] of netDrivers.entries()) {
    const flagDrivers = drivers.filter((d) => !d.existing);
    if (flagDrivers.length === 0) continue;

    // Check if all drivers (including pre-existing sources) agree on voltage
    const distinctVoltages = [];
    for (const d of drivers) {
      if (!distinctVoltages.some((v) => Math.abs(v - d.volts) <= tol)) {
        distinctVoltages.push(d.volts);
      }
    }

    if (distinctVoltages.length > 1) {
      conflicts.push({
        code: 'RAIL_VOLTAGE_CONFLICT',
        severity: 'error',
        net: netId,
        voltages: distinctVoltages,
        labels: drivers.map((d) => d.label),
        message: `Conflicting power-rail voltages on net "${netId}": ${drivers.map((d) => `${d.label} (${d.volts}V)`).join(' vs ')}`,
      });
      continue;
    }

    const volts = distinctVoltages[0];
    // Ground rail (0V) on the ground net needs no voltage source
    if (netId === groundNetId) {
      if (Math.abs(volts) > tol) {
        conflicts.push({
          code: 'RAIL_VOLTAGE_CONFLICT',
          severity: 'error',
          net: netId,
          voltages: [0, volts],
          labels: ['GND', ...flagDrivers.map((d) => d.label)],
          message: `Non-zero rail voltage ${volts}V annotated on ground net "${netId}"`,
        });
      }
      continue;
    }

    // If an existing source already drives this net at the same voltage, reuse it
    if (drivers.some((d) => d.existing)) continue;

    const safeName = netId.replace(/[^A-Za-z0-9_]/g, '_');
    let sourceId = `__rail_${safeName}`;
    let suffix = 1;
    while (existingPartIds.has(sourceId)) {
      sourceId = `__rail_${safeName}_${suffix++}`;
    }
    existingPartIds.add(sourceId);

    const sourcePart = {
      id: sourceId,
      kind: 'vsource',
      params: { volts },
      terminals: ['pos', 'neg'],
      meta: {
        synthesizedRail: true,
        railNet: netId,
        labels: [...new Set(flagDrivers.map((d) => d.label))],
      },
    };
    nextParts.push(sourcePart);
    getOrCreateNet(netId).terminals.push({ part: sourceId, terminal: 'pos' });
    getOrCreateNet(groundNetId).terminals.push({ part: sourceId, terminal: 'neg' });
    sources.push({
      id: sourceId,
      net: netId,
      groundNet: groundNetId,
      volts,
      labels: sourcePart.meta.labels,
    });
  }

  if (conflicts.length > 0 && opts.throwOnConflict) {
    throw new Error(conflicts.map((c) => c.message).join('; '));
  }

  return {
    parts: nextParts,
    nets: nextNets,
    sources,
    conflicts,
    ok: conflicts.length === 0,
  };
}

// ─── 5b. Per-Library `.subckt` Namespacing ──────────────────────────────────

function sanitizeNamespacePrefix(libNamespace) {
  const raw = String(libNamespace ?? '').trim();
  if (!raw) {
    throw new RangeError('namespaceLibrarySubckts requires a non-empty libNamespace');
  }
  const clean = raw
    .replace(/[^A-Za-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!clean) {
    throw new RangeError(`libNamespace "${libNamespace}" contains no valid identifier characters`);
  }
  return `${clean}__`;
}

/**
 * Split a SPICE line into tokens with exact character offsets so we can rewrite
 * a single token in-place while preserving formatting and inline comments.
 *
 * @param {string} line
 * @returns {Array<{ text: string, start: number, end: number }>}
 */
function scanLineTokens(line) {
  const tokens = [];
  let i = 0;
  const n = line.length;
  let inBrace = 0;
  let inQuote = null;

  while (i < n) {
    while (i < n && /\s/.test(line[i])) i++;
    if (i >= n) break;
    // Inline comment `;` outside quotes/braces stops tokenization
    if (line[i] === ';' && !inQuote && inBrace === 0) break;

    const start = i;
    while (i < n) {
      const ch = line[i];
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
        i++;
      } else {
        if (ch === '"' || ch === "'") { inQuote = ch; i++; }
        else if (ch === '{') { inBrace++; i++; }
        else if (ch === '}') { inBrace = Math.max(0, inBrace - 1); i++; }
        else if (ch === ';' && inBrace === 0) break;
        else if (/\s/.test(ch) && inBrace === 0) break;
        else i++;
      }
    }
    tokens.push({ text: line.slice(start, i), start, end: i });
  }
  return tokens;
}

/**
 * Identify the subcircuit name token index on an `X...` instance line.
 * In SPICE3, `Xname n1 n2 ... subcktName [params:] [k=v ...]`, so the subckt
 * name is the last token before `params:` or any `key=val` token.
 *
 * @param {Array<{ text: string, start: number, end: number }>} tokens
 * @returns {number} Token index, or -1 if malformed.
 */
function findXCallSubcktTokenIndex(tokens) {
  if (tokens.length < 3) return -1;
  let paramStart = tokens.length;
  for (let k = 1; k < tokens.length; k++) {
    if (/^params:$/i.test(tokens[k].text) || tokens[k].text.includes('=')) {
      paramStart = k;
      break;
    }
  }
  // Need at least 1 node + subckt name before params
  if (paramStart < 3) return -1;
  return paramStart - 1;
}

/**
 * Rewrite internal helper `.subckt` definitions and `X` calls inside a `.lib`
 * block with a deterministic namespace prefix, returning both the rewritten
 * text and the rename metadata.
 *
 * By default (`mode: 'helpers'`), any `.subckt` defined in `libText` that is
 * called internally by an `X` instance inside `libText` (or nested inside
 * another `.subckt`) is treated as an internal helper and prefixed with
 * `${sanitizedNamespace}__`. Top-level entry subcircuits (not called internally)
 * keep their public names unless `opts.all === true`.
 *
 * @param {string} libText
 * @param {string} libNamespace
 * @param {object} [opts]
 * @param {boolean} [opts.all=false] - Prefix every `.subckt` in `libText`, not just internal helpers.
 * @param {string[]|Set<string>} [opts.publicSubckts] - Explicit list of public subcircuit names to keep unprefixed.
 * @returns {{ text: string, prefix: string, renamed: Record<string, string>, publicSubckts: string[] }}
 */
export function namespaceLibrarySubcktsWithMap(libText, libNamespace, opts = {}) {
  const prefix = sanitizeNamespacePrefix(libNamespace);
  const rawLines = String(libText ?? '').replace(/\r\n?/g, '\n').split('\n');
  const publicOverride = opts.publicSubckts
    ? new Set([...opts.publicSubckts].map((s) => String(s).toLowerCase()))
    : null;
  const renameAll = Boolean(opts.all ?? false);

  // Pass 1: discover all `.subckt` definitions, nested subckts, and internal `X` calls
  /** @type {Map<string, string>} lower -> originalName */
  const defined = new Map();
  /** @type {Set<string>} lower names nested inside another subckt */
  const nested = new Set();
  /** @type {Set<string>} lower names called via X inside libText */
  const calledInternally = new Set();

  let depth = 0;
  for (let i = 0; i < rawLines.length; i++) {
    const trimmed = rawLines[i].trim();
    if (!trimmed || trimmed.startsWith('*')) continue;
    const tokens = scanLineTokens(rawLines[i]);
    if (tokens.length === 0) continue;
    const head = tokens[0].text.toLowerCase();

    if (head === '.subckt' && tokens.length >= 2) {
      const name = tokens[1].text;
      const lower = name.toLowerCase();
      if (!defined.has(lower)) defined.set(lower, name);
      if (depth > 0) nested.add(lower);
      depth += 1;
    } else if (head === '.ends') {
      depth = Math.max(0, depth - 1);
    } else if (head.startsWith('x')) {
      const subIdx = findXCallSubcktTokenIndex(tokens);
      if (subIdx > 0) {
        calledInternally.add(tokens[subIdx].text.toLowerCase());
      }
    }
  }

  // Decide which defined subcircuits to rename
  /** @type {Map<string, string>} lower -> newName */
  const renameMap = new Map();
  const renamed = {};
  const publicSubckts = [];

  for (const [lower, origName] of defined.entries()) {
    const isExplicitPublic = publicOverride ? publicOverride.has(lower) : false;
    let shouldRename;
    if (publicOverride) {
      shouldRename = !isExplicitPublic;
    } else if (renameAll) {
      shouldRename = true;
    } else {
      shouldRename = nested.has(lower) || calledInternally.has(lower);
    }

    if (shouldRename) {
      const newName = origName.toLowerCase().startsWith(prefix.toLowerCase())
        ? origName
        : `${prefix}${origName}`;
      renameMap.set(lower, newName);
      renamed[origName] = newName;
    } else {
      publicSubckts.push(origName);
    }
  }

  if (renameMap.size === 0) {
    return { text: rawLines.join('\n'), prefix, renamed, publicSubckts };
  }

  // Pass 2: rewrite `.subckt`, `.ends <name>`, and `X... <subcktName>` tokens in place
  const outLines = rawLines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('*')) return line;
    const tokens = scanLineTokens(line);
    if (tokens.length === 0) return line;
    const head = tokens[0].text.toLowerCase();

    let targetIdx = -1;
    if (head === '.subckt' && tokens.length >= 2) {
      targetIdx = 1;
    } else if (head === '.ends' && tokens.length >= 2) {
      targetIdx = 1;
    } else if (head.startsWith('x')) {
      targetIdx = findXCallSubcktTokenIndex(tokens);
    }

    if (targetIdx < 0) return line;
    const tok = tokens[targetIdx];
    const replacement = renameMap.get(tok.text.toLowerCase());
    if (!replacement) return line;

    return line.slice(0, tok.start) + replacement + line.slice(tok.end);
  });

  return {
    text: outLines.join('\n'),
    prefix,
    renamed,
    publicSubckts,
  };
}

/**
 * Rewrite internal helper `.subckt` definitions and `X` calls inside a `.lib`
 * block with a deterministic namespace prefix so two vendor libraries defining
 * the same helper subcircuit name never collide.
 *
 * @param {string} libText
 * @param {string} libNamespace
 * @param {object} [opts]
 * @returns {string}
 */
export function namespaceLibrarySubckts(libText, libNamespace, opts = {}) {
  return namespaceLibrarySubcktsWithMap(libText, libNamespace, opts).text;
}

// ─── 6. Multi-Winding Gapped Transformer Model ──────────────────────────────

/**
 * Compute magnetic reluctance, per-winding self-inductances, mutual-inductance
 * matrix, and peak core flux density for a multi-winding gapped transformer.
 *
 * @param {object} spec
 * @param {number[]} spec.turns - Turns count for each winding `[N1, N2, ...]`.
 * @param {number} spec.coreAreaM2 - Effective core cross-sectional area A_e (m^2).
 * @param {number} spec.coreLengthM - Effective magnetic path length l_e (m).
 * @param {number} spec.muR - Relative permeability of the core material.
 * @param {number} [spec.gapLengthM=0] - Air-gap length l_g (m).
 * @param {number} [spec.coupling=0.99] - Winding coupling coefficient k in (0, 1].
 * @param {number} [spec.bSatT=0.35] - Core saturation flux density B_sat (Tesla).
 * @param {number[]} [spec.currentsA] - Optional per-winding currents to check core flux density.
 */
export function computeGappedTransformer(spec) {
  const turns = spec?.turns;
  if (!Array.isArray(turns) || turns.length < 2) {
    throw new RangeError('computeGappedTransformer requires at least 2 winding turns counts');
  }
  const ae = Number(spec.coreAreaM2);
  const le = Number(spec.coreLengthM);
  const muR = Number(spec.muR);
  const lg = Number(spec.gapLengthM ?? 0);
  const coupling = Number(spec.coupling ?? 0.99);
  const bSatT = Number(spec.bSatT ?? 0.35);

  if (!(ae > 0) || !(le > 0) || !(muR > 0) || lg < 0) {
    throw new RangeError('computeGappedTransformer requires positive coreAreaM2, coreLengthM, muR and gapLengthM >= 0');
  }
  if (!(coupling > 0 && coupling <= 1)) {
    throw new RangeError(`computeGappedTransformer requires coupling in (0, 1], got ${coupling}`);
  }

  const reluctanceCore = le / (MU_0 * muR * ae);
  const reluctanceGap = lg / (MU_0 * ae);
  const totalReluctance = reluctanceCore + reluctanceGap;
  const al = 1 / totalReluctance; // Inductance factor A_L (H / turn^2)

  const inductancesH = turns.map((n) => {
    const nn = Number(n);
    if (!(nn > 0)) throw new RangeError(`Winding turns must be > 0, got ${n}`);
    return al * nn * nn;
  });

  const mutualH = inductancesH.map((li, i) =>
    inductancesH.map((lj, j) => (i === j ? li : coupling * Math.sqrt(li * lj))),
  );

  let mmfAt = 0;
  let fluxWb = 0;
  let fluxDensityT = 0;
  if (Array.isArray(spec.currentsA)) {
    for (let i = 0; i < Math.min(turns.length, spec.currentsA.length); i++) {
      mmfAt += Number(turns[i]) * Number(spec.currentsA[i]);
    }
    fluxWb = mmfAt / totalReluctance;
    fluxDensityT = fluxWb / ae;
  }

  return {
    reluctanceCore,
    reluctanceGap,
    totalReluctance,
    al,
    inductancesH,
    mutualH,
    mmfAt,
    fluxWb,
    fluxDensityT,
    saturated: Math.abs(fluxDensityT) >= bSatT,
    bSatT,
  };
}
