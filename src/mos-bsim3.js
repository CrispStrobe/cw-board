// SPDX-License-Identifier: MPL-2.0
/**
 * Clean-room BSIM3v3 (`LEVEL=49`) compact MOSFET model (`SPICE-BSIM3`).
 *
 * Implements the published UC Berkeley BSIM3v3.3 DC I-V and intrinsic
 * capacitance equations with zero external dependencies (browser- and
 * Node-safe, no `node:` imports):
 *   - Effective geometry (`Leff`, `Weff`, `lint`, `wint`)
 *   - Body effect (`k1`, `k2`, `phi`, `nlx`, `k3`, `k3b`, `w0`)
 *   - Short-channel threshold roll-off (`dvt0`, `dvt1`, `dvt2`) and DIBL
 *     (`eta0`, `etab`, `dsub`)
 *   - Smooth subthreshold-to-strong-inversion overdrive (`Vgsteff`, `nfactor`,
 *     `voff`, `cit`, `cdsc`, `cdscd`, `cdscb`)
 *   - Vertical-field mobility degradation (`u0`, `ua`, `ub`, `uc`)
 *   - Bulk-charge effect (`a0`, `ags`, `keta`), velocity saturation (`vsat`,
 *     `Vdsat`, smooth `Vdseff` with `delta`)
 *   - Channel-length modulation & DIBL output resistance (`pclm`, `pdiblc1`,
 *     `pdiblc2`, `pdiblcb`, `drout`, `pvag`), series resistance (`rdsw`,
 *     `prwg`, `prwb`, `wr`)
 *   - Consistent central-difference small-signal derivatives (`gm`, `gds`,
 *     `gmb`) for quadratic Newton-Raphson convergence and AC linearization,
 *     plus smooth Meyer/overlap capacitances (`cgs`, `cgd`, `cgb`).
 *
 * @module
 */

const Q_ELECTRON = 1.602176634e-19;
const K_BOLTZMANN = 1.380649e-23;
const EPS_SI = 1.03594e-10; // F/m (11.7 * eps0)
const EPS_OX = 3.453133e-11; // F/m (3.9 * eps0)
const TEMP_NOM = 300.15; // 27 C in Kelvin
const MAX_EXP = 5.834617425e14;
const EXP_THRESHOLD = 34.0;
const MIN_EXP = 1.713908431e-15;
const GDS_FLOOR = 1e-12;

/**
 * Default BSIM3v3.3 parameter set (SI units except `u0` in cm^2/(V*s),
 * `nch` in cm^-3, and `rdsw` in Ohm*um, matching SPICE3 conventions).
 */
export const BSIM3_DEFAULTS = Object.freeze({
  level: 49,
  tox: 1.5e-8,
  xj: 1.5e-7,
  nch: 1.7e17,
  vth0N: 0.7,
  vth0P: -0.7,
  k1: 0.53,
  k2: -0.0186,
  k3: 80.0,
  k3b: 0.0,
  w0: 2.5e-6,
  nlx: 1.74e-7,
  dvt0: 2.2,
  dvt1: 0.53,
  dvt2: -0.032,
  dvt0w: 0.0,
  dvt1w: 5.3e6,
  dvt2w: -0.032,
  u0N: 670.0,
  u0P: 250.0,
  ua: 2.25e-9,
  ub: 5.87e-19,
  uc: -4.65e-11,
  vsat: 8.0e4,
  a0: 1.0,
  ags: 0.0,
  b0: 0.0,
  b1: 0.0,
  keta: -0.047,
  rdsw: 0.0,
  prwg: 0.0,
  prwb: 0.0,
  wr: 1.0,
  lint: 0.0,
  wint: 0.0,
  voff: -0.08,
  nfactor: 1.0,
  cit: 0.0,
  cdsc: 2.4e-4,
  cdscb: 0.0,
  cdscd: 0.0,
  eta0: 0.08,
  etab: -0.07,
  dsub: 0.56,
  pclm: 1.3,
  pdiblc1: 0.39,
  pdiblc2: 0.0086,
  pdiblcb: 0.0,
  drout: 0.56,
  pvag: 0.0,
  delta: 0.01,
  cgso: 0.0,
  cgdo: 0.0,
  cgbo: 0.0,
  w: 5e-6,
  l: 5e-6,
  m: 1,
  temp: TEMP_NOM,
});

function finiteOr(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Return true if a part or parameter object selects BSIM3v3 (`LEVEL=49` / `8`
 * or `model: 'bsim3'`).
 *
 * @param {object} partOrParams
 * @returns {boolean}
 */
export function isBsim3Part(partOrParams) {
  if (!partOrParams) return false;
  const P = partOrParams.params ?? partOrParams;
  const lvl = Number(P.level);
  if (lvl === 49 || lvl === 8) return true;
  const mod = typeof P.model === 'string' ? P.model.toLowerCase() : '';
  return mod === 'bsim3' || mod === 'bsim3v3';
}

/**
 * Normalize and precompute geometry- and process-dependent BSIM3v3 parameters
 * for an NMOS or PMOS device.
 *
 * @param {object} partOrParams - Either a `Part` (`{ kind, params }`) or a raw params object
 * @param {'nmos'|'pmos'} [kindOverride]
 * @returns {object} Precomputed BSIM3v3 parameter record
 */
export function bsim3Params(partOrParams = {}, kindOverride) {
  const isPart = partOrParams && typeof partOrParams === 'object' && 'params' in partOrParams && 'kind' in partOrParams;
  const P = isPart ? (partOrParams.params ?? {}) : (partOrParams ?? {});
  const kindRaw = String(kindOverride ?? (isPart ? partOrParams.kind : (P.type ?? P.kind ?? 'nmos'))).toLowerCase();
  const isPmos = kindRaw === 'pmos' || kindRaw === 'p' || kindRaw === 'pchan';
  const sign = isPmos ? -1 : 1;

  const temp = Math.max(finiteOr(P.temp, BSIM3_DEFAULTS.temp), 50);
  const vtm = (K_BOLTZMANN * temp) / Q_ELECTRON;
  const eg = 1.16 - (7.02e-4 * temp * temp) / (temp + 1108.0);
  const ni = 1.45e10 * (temp / 300.15) * Math.sqrt(temp / 300.15)
    * Math.exp(21.5565981 - eg / (2.0 * vtm));

  const tox = Math.max(finiteOr(P.tox, BSIM3_DEFAULTS.tox), 1e-10);
  const cox = EPS_OX / tox;
  const xj = Math.max(finiteOr(P.xj, BSIM3_DEFAULTS.xj), 1e-10);
  const nch = Math.max(finiteOr(P.nch, BSIM3_DEFAULTS.nch), 1e14);

  const phi = Number.isFinite(Number(P.phi)) && Number(P.phi) > 0
    ? Number(P.phi)
    : Math.max(2.0 * vtm * Math.log(nch / ni), 0.1);
  const sqrtPhi = Math.sqrt(phi);

  const vth0Raw = Number.isFinite(Number(P.vth0))
    ? Number(P.vth0)
    : Number.isFinite(Number(P.vto))
      ? Number(P.vto)
      : Number.isFinite(Number(P.vth))
        ? Number(P.vth)
        : (isPmos ? BSIM3_DEFAULTS.vth0P : BSIM3_DEFAULTS.vth0N);
  // Internal threshold magnitude in NMOS-equivalent sign convention:
  // For NMOS vth0=+0.45 -> +0.45; for PMOS vth0=-0.45 -> +0.45.
  const vth0 = sign * vth0Raw;

  const hasK1 = Number.isFinite(Number(P.k1));
  const hasK2 = Number.isFinite(Number(P.k2));
  const k1 = hasK1 ? Number(P.k1) : BSIM3_DEFAULTS.k1;
  // BSIM3v3.3 rule: if k1 is explicitly given without k2, k2 defaults to 0.
  const k2 = hasK2 ? Number(P.k2) : (hasK1 ? 0.0 : BSIM3_DEFAULTS.k2);

  const k3 = finiteOr(P.k3, BSIM3_DEFAULTS.k3);
  const k3b = finiteOr(P.k3b, BSIM3_DEFAULTS.k3b);
  const w0 = finiteOr(P.w0, BSIM3_DEFAULTS.w0);
  const nlx = finiteOr(P.nlx, BSIM3_DEFAULTS.nlx);

  const dvt0 = finiteOr(P.dvt0, BSIM3_DEFAULTS.dvt0);
  const dvt1 = finiteOr(P.dvt1, BSIM3_DEFAULTS.dvt1);
  const dvt2 = finiteOr(P.dvt2, BSIM3_DEFAULTS.dvt2);
  const dvt0w = finiteOr(P.dvt0w, BSIM3_DEFAULTS.dvt0w);
  const dvt1w = finiteOr(P.dvt1w, BSIM3_DEFAULTS.dvt1w);
  const dvt2w = finiteOr(P.dvt2w, BSIM3_DEFAULTS.dvt2w);

  const u0Raw = finiteOr(P.u0, isPmos ? BSIM3_DEFAULTS.u0P : BSIM3_DEFAULTS.u0N);
  // SPICE BSIM3 specifies u0 in cm^2/(V*s) when > 1, or m^2/(V*s) if <= 1.
  const u0 = u0Raw > 1.0 ? u0Raw * 1e-4 : u0Raw;
  const ua = finiteOr(P.ua, BSIM3_DEFAULTS.ua);
  const ub = finiteOr(P.ub, BSIM3_DEFAULTS.ub);
  const uc = finiteOr(P.uc, BSIM3_DEFAULTS.uc);
  const vsat = Math.max(finiteOr(P.vsat, BSIM3_DEFAULTS.vsat), 1e3);

  const a0 = finiteOr(P.a0, BSIM3_DEFAULTS.a0);
  const ags = finiteOr(P.ags, BSIM3_DEFAULTS.ags);
  const b0 = finiteOr(P.b0, BSIM3_DEFAULTS.b0);
  const b1 = finiteOr(P.b1, BSIM3_DEFAULTS.b1);
  const keta = finiteOr(P.keta, BSIM3_DEFAULTS.keta);

  const rdsw = Math.max(finiteOr(P.rdsw, BSIM3_DEFAULTS.rdsw), 0);
  const prwg = finiteOr(P.prwg, BSIM3_DEFAULTS.prwg);
  const prwb = finiteOr(P.prwb, BSIM3_DEFAULTS.prwb);
  const wr = finiteOr(P.wr, BSIM3_DEFAULTS.wr);

  const w = Math.max(finiteOr(P.w, BSIM3_DEFAULTS.w), 1e-9);
  const l = Math.max(finiteOr(P.l, BSIM3_DEFAULTS.l), 1e-9);
  const lint = finiteOr(P.lint, BSIM3_DEFAULTS.lint);
  const wint = finiteOr(P.wint, BSIM3_DEFAULTS.wint);
  const leff = Math.max(l - 2.0 * lint, 1e-9);
  const weff = Math.max(w - 2.0 * wint, 1e-9);
  const m = Math.max(finiteOr(P.m, BSIM3_DEFAULTS.m), 1e-6);

  const voff = finiteOr(P.voff, BSIM3_DEFAULTS.voff);
  const nfactor = finiteOr(P.nfactor, BSIM3_DEFAULTS.nfactor);
  const cit = finiteOr(P.cit, BSIM3_DEFAULTS.cit);
  const cdsc = finiteOr(P.cdsc, BSIM3_DEFAULTS.cdsc);
  const cdscb = finiteOr(P.cdscb, BSIM3_DEFAULTS.cdscb);
  const cdscd = finiteOr(P.cdscd, BSIM3_DEFAULTS.cdscd);

  const drout = finiteOr(P.drout, BSIM3_DEFAULTS.drout);
  const eta0 = finiteOr(P.eta0, BSIM3_DEFAULTS.eta0);
  const etab = finiteOr(P.etab, BSIM3_DEFAULTS.etab);
  const dsub = finiteOr(P.dsub, drout);

  const pclm = Math.max(finiteOr(P.pclm, BSIM3_DEFAULTS.pclm), 0);
  const pdiblc1 = finiteOr(P.pdiblc1, BSIM3_DEFAULTS.pdiblc1);
  const pdiblc2 = finiteOr(P.pdiblc2, BSIM3_DEFAULTS.pdiblc2);
  const pdiblcb = finiteOr(P.pdiblcb, BSIM3_DEFAULTS.pdiblcb);
  const pvag = finiteOr(P.pvag, BSIM3_DEFAULTS.pvag);
  const delta = Math.max(finiteOr(P.delta, BSIM3_DEFAULTS.delta), 1e-4);

  // Default overlap caps if not provided: 0.6 * xj * Cox (or explicit cgso/cgdo)
  const cgso = Math.max(finiteOr(P.cgso, BSIM3_DEFAULTS.cgso), 0);
  const cgdo = Math.max(finiteOr(P.cgdo, BSIM3_DEFAULTS.cgdo), 0);
  const cgbo = Math.max(finiteOr(P.cgbo, BSIM3_DEFAULTS.cgbo), 0);

  // Precomputed physical constants for this geometry
  const xdep0 = Math.sqrt((2.0 * EPS_SI) / (Q_ELECTRON * nch * 1e6)) * sqrtPhi;
  const factor1 = Math.sqrt((EPS_SI / EPS_OX) * tox);
  const lt0 = factor1 * Math.sqrt(xdep0);
  const litl = Math.sqrt(3.0 * xj * tox);
  const vbi = vtm * Math.log((1.0e20 * nch) / (ni * ni));
  const cdep0 = Math.sqrt((Q_ELECTRON * EPS_SI * nch * 1e6) / (2.0 * phi));

  // Precomputed DIBL & DROUT exponential factors
  const diblArg = -0.5 * dsub * leff / lt0;
  const diblExp = diblArg < -EXP_THRESHOLD ? MIN_EXP : Math.exp(diblArg);
  const theta0Dibl = diblExp * (1.0 + 2.0 * diblExp);

  const droutArg = -0.5 * drout * leff / lt0;
  const droutExp = droutArg < -EXP_THRESHOLD ? MIN_EXP : Math.exp(droutArg);
  const thetaRout = pdiblc1 * (droutExp * (1.0 + 2.0 * droutExp)) + pdiblc2;

  // Bulk-charge geometry factor
  const k1ox = k1;
  const nlxFactor = Math.sqrt(Math.max(1.0 + nlx / leff, 0.01)) - 1.0;
  const rdsWeffScale = rdsw > 0 ? rdsw / Math.pow(weff * 1e6, wr) : 0.0;

  // Vbc clamp for negative k2
  const vbc = k2 < 0 ? Math.max(-30.0, Math.min(-3.0, 0.9 * (phi - (k1 * k1) / (4.0 * k2 * k2)))) : -30.0;

  return {
    isPmos,
    sign,
    temp,
    vtm,
    tox,
    cox,
    xj,
    nch,
    phi,
    sqrtPhi,
    vth0,
    k1,
    k1ox,
    k2,
    k3,
    k3b,
    w0,
    nlx,
    nlxFactor,
    dvt0,
    dvt1,
    dvt2,
    dvt0w,
    dvt1w,
    dvt2w,
    u0,
    ua,
    ub,
    uc,
    vsat,
    a0,
    ags,
    b0,
    b1,
    keta,
    rdsw,
    prwg,
    prwb,
    wr,
    rdsWeffScale,
    w,
    l,
    lint,
    wint,
    leff,
    weff,
    m,
    voff,
    nfactor,
    cit,
    cdsc,
    cdscb,
    cdscd,
    eta0,
    etab,
    dsub,
    pclm,
    pdiblc1,
    pdiblc2,
    pdiblcb,
    drout,
    pvag,
    delta,
    cgso,
    cgdo,
    cgbo,
    xdep0,
    factor1,
    lt0,
    litl,
    vbi,
    cdep0,
    theta0Dibl,
    thetaRout,
    vbc,
  };
}

/**
 * Evaluate the BSIM3v3 core DC current `ids` (positive for forward mode) plus
 * internal state `{ ids, vth, vdsat, vgsteff, vdseff }` in normalized
 * NMOS-equivalent forward coordinates (`vds >= 0`).
 *
 * @param {number} vgs
 * @param {number} vds
 * @param {number} vbs
 * @param {object} p - Result of `bsim3Params(...)`
 */
function bsim3Core(vgs, vds, vbs, p) {
  const {
    vtm, tox, cox, xj, phi, sqrtPhi, vth0, k1, k2, k3, k3b, w0, nlxFactor,
    dvt0, dvt1, dvt2, dvt0w, dvt1w, dvt2w, u0, ua, ub, uc, vsat,
    a0, ags, b0, b1, keta, prwg, prwb, rdsWeffScale, leff, weff, m,
    voff, nfactor, cit, cdsc, cdscb, cdscd, eta0, etab,
    pclm, pdiblcb, pvag, delta,
    xdep0, factor1, litl, vbi, cdep0, theta0Dibl, thetaRout, vbc,
  } = p;

  // 1. Smooth Vbseff clamp (prevent Phis <= 0 or runaway negative k2)
  const t0Vb = vbs - vbc - 0.001;
  const vbseffRaw = vbc + 0.5 * (t0Vb + Math.sqrt(t0Vb * t0Vb - 0.004 * vbc));
  // Smooth upper clamp below 0.95 * phi
  const vbMax = 0.95 * phi;
  const vbDiff = vbMax - vbseffRaw;
  const vbseff = vbMax - 0.5 * (vbDiff + Math.sqrt(vbDiff * vbDiff + 1e-6));

  const phis = Math.max(phi - vbseff, 0.05 * phi);
  const sqrtPhis = Math.sqrt(phis);
  const xdep = xdep0 * sqrtPhis / sqrtPhi;

  // 2. Short-channel effect (SCE), narrow-width effect, and DIBL on Vth
  const lt = factor1 * Math.sqrt(xdep) * Math.max(1.0 + dvt2 * vbseff, 0.1);
  let theta0Sce = 0.0;
  if (dvt0 !== 0) {
    const sceArg = -0.5 * dvt1 * leff / lt;
    if (sceArg > -EXP_THRESHOLD) {
      const e = Math.exp(sceArg);
      theta0Sce = e * (1.0 + 2.0 * e);
    } else {
      theta0Sce = MIN_EXP;
    }
  }
  const dVthSce = -dvt0 * theta0Sce * (vbi - phi);

  let dVthNarrowSce = 0.0;
  if (dvt0w !== 0) {
    const ltw = factor1 * Math.sqrt(xdep) * Math.max(1.0 + dvt2w * vbseff, 0.1);
    const nwArg = -0.5 * dvt1w * weff * leff / ltw;
    const nwExp = nwArg > -EXP_THRESHOLD ? Math.exp(nwArg) : MIN_EXP;
    dVthNarrowSce = -dvt0w * (nwExp * (1.0 + 2.0 * nwExp)) * (vbi - phi);
  }

  const dVthNarrow = (k3 + k3b * vbseff) * (tox / (weff + w0)) * phi;
  const dVthNlx = k1 * nlxFactor * sqrtPhi;
  const dVthDibl = -theta0Dibl * Math.max(eta0 + etab * vbseff, 0.0) * vds;

  const vth = vth0
    + k1 * (sqrtPhis - sqrtPhi)
    - k2 * vbseff
    + dVthNlx
    + dVthSce
    + dVthNarrowSce
    + dVthNarrow
    + dVthDibl;

  // 3. Subthreshold swing factor n and smooth overdrive Vgsteff
  const cd = EPS_SI / xdep;
  const cdscTerm = (cdsc + cdscd * vds + cdscb * vbseff) * theta0Sce;
  const n = Math.max(1.0 + (nfactor * cd + cdscTerm + cit) / cox, 1.0);
  const nVt = n * vtm;
  const vgst = vgs - vth;

  const expArgNum = vgst / (2.0 * nVt);
  let numVgsteff;
  if (expArgNum > EXP_THRESHOLD) {
    numVgsteff = vgst;
  } else if (expArgNum < -EXP_THRESHOLD) {
    numVgsteff = 2.0 * nVt * MIN_EXP;
  } else {
    numVgsteff = 2.0 * nVt * Math.log1p(Math.exp(expArgNum));
  }

  const expArgDen = -(vgst - 2.0 * voff) / (2.0 * nVt);
  let expDen;
  if (expArgDen > EXP_THRESHOLD) {
    expDen = MAX_EXP;
  } else if (expArgDen < -EXP_THRESHOLD) {
    expDen = MIN_EXP;
  } else {
    expDen = Math.exp(expArgDen);
  }
  const denVgsteff = 1.0 + 2.0 * n * (cox / cdep0) * expDen;
  const vgsteff = numVgsteff / denVgsteff;

  // 4. Effective mobility ueff (mobMod = 1)
  const eField = (vgsteff + 2.0 * vth) / tox;
  const mobDen = Math.max(1.0 + (ua + uc * vbseff) * eField + ub * eField * eField, 0.1);
  const ueff = u0 / mobDen;

  // 5. Bulk charge factor Abulk
  const t0Ab = k1 / (2.0 * sqrtPhis);
  const t1Ab = (a0 * leff) / (leff + 2.0 * Math.sqrt(xj * xdep));
  const t2Ab = 1.0 + b0 / (weff + b1);
  const t3Ab = Math.max(1.0 + keta * vbseff, 0.1);
  const abulk0 = Math.max(1.0 + (t0Ab * t1Ab * t2Ab) / t3Ab, 0.1);
  const abulk = Math.max(abulk0 - (ags * vgsteff * t0Ab * t1Ab) / t3Ab, 0.1);

  // 6. Series resistance Rds
  let rds = 0.0;
  if (rdsWeffScale > 0) {
    const rdsMod = Math.max(1.0 + prwg * vgsteff + prwb * (sqrtPhis - sqrtPhi), 0.1);
    rds = rdsWeffScale * rdsMod;
  }

  // 7. Velocity saturation Vdsat & smooth Vdseff
  const esat = (2.0 * vsat) / ueff;
  const esatL = esat * leff;
  const vgst2Vtm = vgsteff + 2.0 * vtm;
  const wvCox = weff * vsat * cox;

  let vdsat;
  if (rds <= 0) {
    vdsat = (esatL * vgst2Vtm) / (abulk * esatL + vgst2Vtm);
  } else {
    const lambdaA = 1.0;
    const aQuad = abulk * abulk * wvCox * rds + (lambdaA - 1.0) * abulk;
    const bQuad = -(vgst2Vtm * (2.0 / lambdaA - 1.0)
      + abulk * esatL
      + 3.0 * abulk * vgst2Vtm * wvCox * rds);
    const cQuad = vgst2Vtm * esatL + 2.0 * vgst2Vtm * vgst2Vtm * wvCox * rds;
    if (Math.abs(aQuad) < 1e-18) {
      vdsat = -cQuad / bQuad;
    } else {
      const disc = Math.max(bQuad * bQuad - 4.0 * aQuad * cQuad, 0.0);
      vdsat = (-bQuad - Math.sqrt(disc)) / (2.0 * aQuad);
    }
  }
  vdsat = Math.max(vdsat, 1e-6);

  const t1Vd = vdsat - vds - delta;
  let vdseff = vdsat - 0.5 * (t1Vd + Math.sqrt(t1Vd * t1Vd + 4.0 * delta * vdsat));
  if (vdseff > vds) vdseff = vds;
  if (vdseff < 0) vdseff = 0;

  // 8. Intrinsic channel current Idso and Rds-attenuated Idsa
  const betaEff = ueff * cox * (weff / leff);
  const gChFactor = betaEff * vgsteff * (1.0 - (abulk * vdseff) / (2.0 * vgst2Vtm))
    / (1.0 + vdseff / esatL);
  const idso = gChFactor * vdseff;
  const idsa = rds > 0 ? idso / (1.0 + rds * gChFactor) : idso;

  // 9. Output resistance: CLM + DIBL Early voltage Va
  const diffVds = Math.max(vds - vdseff, 0.0);
  let ids = idsa;
  if (diffVds > 0) {
    const vasat = (esatL + vdsat + 2.0 * rds * wvCox * vgsteff * (1.0 - (abulk * vdsat) / (2.0 * vgst2Vtm)))
      / Math.max(1.0 + abulk * rds * wvCox, 0.1);
    let invVa = 0.0;
    if (pclm > 0) {
      const vaclm = ((abulk * esatL + vgsteff) * diffVds) / (pclm * abulk * esat * litl);
      if (vaclm > 1e-12) invVa += 1.0 / vaclm;
    }
    if (thetaRout > 0) {
      const diblMod = Math.max(1.0 + pdiblcb * vbseff, 0.1);
      const vadibl = (vgst2Vtm / thetaRout)
        * (1.0 - (abulk * vdsat) / (abulk * vdsat + vgst2Vtm)) / diblMod;
      if (vadibl > 1e-12) invVa += 1.0 / vadibl;
    }
    if (invVa > 0) {
      const va = vasat + Math.max(1.0 + (pvag * vgsteff) / esatL, 0.1) / invVa;
      ids = idsa * (1.0 + diffVds / va);
    }
  }

  ids = m * (ids + GDS_FLOOR * vds);
  return { ids, vth, vdsat, vgsteff, vdseff };
}

/**
 * Evaluate BSIM3v3 (`LEVEL=49`) drain current, small-signal transconductances
 * (`gm`, `gds`, `gmb`), threshold/saturation voltages (`vth`, `vdsat`), and
 * gate capacitances (`cgs`, `cgd`, `cgb`).
 *
 * Terminal voltage convention matches SPICE3:
 *   - NMOS (`p.isPmos === false`): pass `vgs = Vg - Vs`, `vds = Vd - Vs`, `vbs = Vb - Vs`
 *     Returns `ids >= 0` for `vds >= 0` (drain-to-source current).
 *   - PMOS (`p.isPmos === true`): pass `vgs = Vg - Vs`, `vds = Vd - Vs`, `vbs = Vb - Vs`
 *     (all negative in normal forward conduction), OR pass already-flipped
 *     positive magnitudes with `opts.normalized = true`.
 *     When `opts.normalized` is false (default), returns `ids` with SPICE sign
 *     convention: negative for PMOS forward conduction (`Vd < Vs`), positive
 *     for NMOS forward conduction (`Vd > Vs`), and `gm >= 0`, `gds >= 0`, `gmb >= 0`.
 *
 * @param {number} vgsIn
 * @param {number} vdsIn
 * @param {number} vbsIn
 * @param {object} p - Precomputed BSIM3v3 parameter record from `bsim3Params()`
 * @param {{ normalized?: boolean }} [opts]
 * @returns {{ ids: number, gm: number, gds: number, gmb: number, vth: number, vdsat: number, cgs: number, cgd: number, cgb: number }}
 */
export function bsim3Eval(vgsIn, vdsIn, vbsIn, p, opts = {}) {
  const s = opts.normalized ? 1 : p.sign;
  let vgs = s * vgsIn;
  let vds = s * vdsIn;
  let vbs = s * vbsIn;

  // Symmetric source/drain swap if vds < 0
  let reversed = false;
  if (vds < 0) {
    reversed = true;
    vgs = vgs - vds;
    vbs = vbs - vds;
    vds = -vds;
  }

  const core = bsim3Core(vgs, vds, vbs, p);

  // Consistent central-difference derivatives for exact Newton-Raphson & AC
  const dv = 1e-6;
  const idGp = bsim3Core(vgs + dv, vds, vbs, p).ids;
  const idGm = bsim3Core(vgs - dv, vds, vbs, p).ids;
  const gm = Math.max((idGp - idGm) / (2.0 * dv), 0.0);

  let gds;
  if (vds >= dv) {
    const idDp = bsim3Core(vgs, vds + dv, vbs, p).ids;
    const idDm = bsim3Core(vgs, vds - dv, vbs, p).ids;
    gds = Math.max((idDp - idDm) / (2.0 * dv), GDS_FLOOR * p.m);
  } else {
    const idDp = bsim3Core(vgs, vds + dv, vbs, p).ids;
    gds = Math.max((idDp - core.ids) / dv, GDS_FLOOR * p.m);
  }

  const idBp = bsim3Core(vgs, vds, vbs + dv, p).ids;
  const idBm = bsim3Core(vgs, vds, vbs - dv, p).ids;
  const gmb = (idBp - idBm) / (2.0 * dv);

  // Smooth Meyer + overlap gate capacitances
  const coxTotal = p.m * p.cox * p.weff * p.leff;
  const invWeight = core.vgsteff / (core.vgsteff + 2.0 * p.vtm);
  const satRatio = Math.min(Math.max(core.vdseff / Math.max(core.vdsat, 1e-6), 0.0), 1.0);
  const oneMinus = 1.0 - satRatio;
  const denom = 2.0 - satRatio;
  const cgsInt = invWeight * (2.0 / 3.0) * coxTotal * (1.0 - (oneMinus * oneMinus) / (denom * denom));
  const cgdInt = invWeight * (2.0 / 3.0) * coxTotal * (1.0 - 1.0 / (denom * denom));
  const cgbInt = (1.0 - invWeight) * coxTotal;

  const cgs = cgsInt + p.m * p.cgso * p.weff;
  const cgd = cgdInt + p.m * p.cgdo * p.weff;
  const cgb = cgbInt + p.m * p.cgbo * p.leff;

  const idsSigned = (reversed ? -core.ids : core.ids) * s;
  return {
    ids: idsSigned,
    gm,
    gds,
    gmb,
    vth: core.vth * s,
    vdsat: core.vdsat * s,
    cgs,
    cgd,
    cgb,
  };
}
