// SPDX-License-Identifier: MPL-2.0
/**
 * SPICE-MC-FMEA — deterministic tolerance, corner, fault and derating analysis.
 *
 * This module runs SPICE decks through the real `simulateSpice` engine (DC,
 * transient, AC, `.measure`, `.noise`, `.pz`).  All randomness comes from an
 * explicit deterministic PRNG so a seeded run reproduces bit-identically.
 *
 * Exports:
 *   - `runMonteCarlo` / `monteCarlo` — seeded tolerance Monte Carlo, yield,
 *     statistics, sensitivities against `.measure` limits.
 *   - `runWorstCase` / `worstCaseTolerance` — extreme-corner tolerance.
 *   - `runTemperatureSupplyCorners` / `runCorners` — temperature × supply
 *     matrix.
 *   - `runFmea` / `runSingleFaultFmea` — automated single-fault open/short
 *     FMEA over deck elements.
 *   - `runDerating` — per-part voltage/current/power stress vs ratings.
 *   - `runSpiceMcFmea` — orchestrator.
 *
 * Runtime-agnostic: no `node:` imports.
 */

import { parseSpiceNetlist, normalizeNodeName } from './spice-parser.js';
import { simulateSpice, compileSpiceToBoard } from './spice-sim.js';
import { solveMNA } from './mna.js';

const ELEMENT_VALUE_KINDS = new Set(['R', 'C', 'L', 'E', 'G', 'H', 'F']);
const SOURCE_KINDS = new Set(['V', 'I']);
const PASSIVE_TWO_TERMINAL = new Set(['R', 'C', 'L', 'D']);

export const DEFAULT_DERATING_RATINGS = Object.freeze({
  resistor: Object.freeze({ maxPower: 0.25, maxVoltage: 200 }),
  capacitor: Object.freeze({ maxVoltage: 50 }),
  inductor: Object.freeze({ maxCurrent: 1 }),
  diode: Object.freeze({ maxCurrent: 0.2, maxVoltage: 100, maxPower: 0.5 }),
  led: Object.freeze({ maxCurrent: 0.02, maxPower: 0.1 }),
  npn: Object.freeze({ maxPower: 0.5, maxCurrent: 0.2, maxVoltage: 40 }),
  pnp: Object.freeze({ maxPower: 0.5, maxCurrent: 0.2, maxVoltage: 40 }),
  nmos: Object.freeze({ maxPower: 1.0, maxCurrent: 1.0, maxVoltage: 60 }),
  pmos: Object.freeze({ maxPower: 1.0, maxCurrent: 1.0, maxVoltage: 60 }),
  zener: Object.freeze({ maxPower: 0.5, maxCurrent: 0.2, maxVoltage: 50 }),
  vsource: Object.freeze({ maxCurrent: 5 }),
  isource: Object.freeze({ maxVoltage: 100 }),
});

function deepClone(value, seen = new Map()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);
  if (Array.isArray(value)) {
    const out = [];
    seen.set(value, out);
    for (const item of value) out.push(deepClone(item, seen));
    return out;
  }
  if (value instanceof Map) {
    const out = new Map();
    seen.set(value, out);
    for (const [k, v] of value) out.set(deepClone(k, seen), deepClone(v, seen));
    return out;
  }
  if (value instanceof Set) {
    const out = new Set();
    seen.set(value, out);
    for (const v of value) out.add(deepClone(v, seen));
    return out;
  }
  if (ArrayBuffer.isView(value) && typeof value.slice === 'function') return value.slice();
  const out = {};
  seen.set(value, out);
  for (const [k, v] of Object.entries(value)) out[k] = deepClone(v, seen);
  return out;
}

function asParsed(netlist) {
  if (typeof netlist === 'string') return parseSpiceNetlist(netlist);
  if (netlist && Array.isArray(netlist.elements) && Array.isArray(netlist.analyses)) {
    return deepClone(netlist);
  }
  throw new TypeError('Expected a SPICE netlist string or parsed netlist object');
}

function hashSeed(seed) {
  const text = String(seed);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 1;
}

/** Deterministic PRNG + normal generator (Mulberry32 + Box-Muller). */
export function createSeededRng(seed = 1) {
  let state = (typeof seed === 'number' && Number.isFinite(seed)
    ? (Math.trunc(seed) >>> 0) : hashSeed(seed)) || 1;
  let spare = null;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => {
    if (spare !== null) { const z = spare; spare = null; return z; }
    let u1 = next();
    if (u1 < 1e-15) u1 = 1e-15;
    const u2 = next();
    const mag = Math.sqrt(-2 * Math.log(u1));
    spare = mag * Math.sin(2 * Math.PI * u2);
    return mag * Math.cos(2 * Math.PI * u2);
  };
  return { next, normal, uniform: (a, b) => a + (b - a) * next() };
}

function finiteNumber(name, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number`);
  }
  return value;
}

function normalizeTolerance(spec) {
  if (typeof spec === 'number') {
    finiteNumber('tolerance', spec);
    return { relative: Math.abs(spec), distribution: 'uniform' };
  }
  if (!spec || typeof spec !== 'object') {
    throw new TypeError('Tolerance spec must be a number or object');
  }
  const relative = spec.relative ?? spec.tolerance ?? spec.rel ?? null;
  const absolute = spec.absolute ?? spec.abs ?? null;
  const min = spec.min ?? null;
  const max = spec.max ?? null;
  const sigma = spec.sigma ?? null;
  const distribution = String(spec.distribution ?? 'uniform').toLowerCase();
  if (!['uniform', 'normal'].includes(distribution)) {
    throw new RangeError(`Unsupported distribution "${spec.distribution}" (expected uniform or normal)`);
  }
  if (relative !== null) finiteNumber('relative tolerance', relative);
  if (absolute !== null) finiteNumber('absolute tolerance', absolute);
  if (min !== null) finiteNumber('min', min);
  if (max !== null) finiteNumber('max', max);
  if (sigma !== null) finiteNumber('sigma', sigma);
  return {
    relative, absolute, min, max, sigma, distribution,
    nominal: spec.nominal,
    name: spec.name,
  };
}

function elementPrimaryValue(el) {
  if (ELEMENT_VALUE_KINDS.has(el.kind)) return el.value;
  if (el.kind === 'V' || el.kind === 'I') return el.spec?.dc;
  return undefined;
}

function setElementPrimaryValue(el, value) {
  if (ELEMENT_VALUE_KINDS.has(el.kind)) { el.value = value; return; }
  if (el.kind === 'V' || el.kind === 'I') {
    if (!el.spec) el.spec = { dc: value, hasExplicitDc: true, ac: null, waveform: null };
    el.spec.dc = value;
    el.spec.hasExplicitDc = true;
    // A DC source's waveform/AC amplitude, if present, stays; the DC value is
    // the tolerance target.
    return;
  }
  throw new RangeError(`Element "${el.name}" does not have a toleranced scalar value`);
}

function descriptorFromParams({
  kind, targetId, param = null, spec, parsed,
}) {
  const tol = normalizeTolerance(spec);
  let nominal;
  if (kind === 'element') {
    const el = parsed.elements.find((e) => e.name.toLowerCase() === String(targetId).toLowerCase());
    if (!el) throw new RangeError(`Unknown element "${targetId}" in tolerance spec`);
    nominal = tol.nominal !== undefined ? finiteNumber('nominal', tol.nominal) : elementPrimaryValue(el);
    if (nominal === undefined || !Number.isFinite(nominal)) {
      throw new RangeError(`Element "${targetId}" has no scalar nominal value to tolerance (use model parameter form)`);
    }
    return {
      key: `${el.name}`,
      kind: 'element', targetId: el.name, param: null,
      nominal, low: computeLow(nominal, tol), high: computeHigh(nominal, tol),
      tol, apply(parsedClone, value) {
        const target = parsedClone.elements.find((e) => e.name === el.name);
        if (!target) throw new Error(`Element "${el.name}" missing from clone`);
        setElementPrimaryValue(target, value);
      },
    };
  }
  if (kind === 'model') {
    const model = parsed.models?.get(String(targetId).toLowerCase());
    if (!model) throw new RangeError(`Unknown model "${targetId}" in tolerance spec`);
    const pKey = Object.keys(model.params ?? {}).find((k) => k.toLowerCase() === String(param).toLowerCase()) ?? param;
    nominal = tol.nominal !== undefined ? finiteNumber('nominal', tol.nominal) : model.params?.[pKey];
    if (nominal === undefined || !Number.isFinite(nominal)) {
      throw new RangeError(`Model "${targetId}" has no finite parameter "${param}" to tolerance`);
    }
    return {
      key: `${model.name}.${param}`,
      kind: 'model', targetId: model.name, param: pKey,
      nominal, low: computeLow(nominal, tol), high: computeHigh(nominal, tol),
      tol, apply(parsedClone, value) {
        const m = parsedClone.models?.get(model.name.toLowerCase());
        if (!m) throw new Error(`Model "${model.name}" missing from clone`);
        m.params[pKey] = value;
      },
    };
  }
  throw new RangeError(`Unknown tolerance target kind "${kind}"`);
}

function computeLow(nominal, tol) {
  if (tol.min !== null) return tol.min;
  if (tol.max !== null && tol.relative === null && tol.absolute === null) return Math.min(nominal, tol.max);
  const delta = tol.absolute !== null ? tol.absolute
    : (tol.relative !== null ? Math.abs(nominal) * tol.relative : 0);
  return Math.min(nominal - delta, nominal + delta);
}
function computeHigh(nominal, tol) {
  if (tol.max !== null) return tol.max;
  if (tol.min !== null && tol.relative === null && tol.absolute === null) return Math.max(nominal, tol.min);
  const delta = tol.absolute !== null ? tol.absolute
    : (tol.relative !== null ? Math.abs(nominal) * tol.relative : 0);
  return Math.max(nominal - delta, nominal + delta);
}

function buildDescriptors(parsed, options = {}) {
  const descriptions = [];
  const tolerances = options.tolerances ?? options.variations ?? options.parameters ?? {};
  if (tolerances && typeof tolerances === 'object') {
    for (const [key, rawSpec] of Object.entries(tolerances)) {
      const el = parsed.elements.find((e) => e.name.toLowerCase() === key.toLowerCase());
      const [head, tail] = key.split(/[:.]/, 2);
      const modelPrefix = parsed.models?.has(head.toLowerCase());
      if (el) {
        if (rawSpec && typeof rawSpec === 'object' && rawSpec.params && typeof rawSpec.params === 'object') {
          const modelName = el.model;
          if (modelName && parsed.models?.has(modelName.toLowerCase())) {
            for (const [p, pspec] of Object.entries(rawSpec.params)) {
              descriptions.push(descriptorFromParams({
                kind: 'model', targetId: modelName, param: p, spec: pspec, parsed,
              }));
            }
          } else {
            throw new RangeError(`Element "${el.name}" has no .model for params tolerance`);
          }
        } else {
          descriptions.push(descriptorFromParams({
            kind: 'element', targetId: el.name, spec: rawSpec, parsed,
          }));
        }
      } else if (modelPrefix && tail) {
        descriptions.push(descriptorFromParams({
          kind: 'model', targetId: head, param: tail, spec: rawSpec, parsed,
        }));
      } else {
        throw new RangeError(`Tolerance target "${key}" does not match an element or model.param`);
      }
    }
  }
  const modelTols = options.modelTolerances ?? options.datasheetTolerances ?? options.datasheetParameters ?? {};
  if (modelTols && typeof modelTols === 'object') {
    for (const [modelName, params] of Object.entries(modelTols)) {
      if (!params || typeof params !== 'object') throw new TypeError(`modelTolerances.${modelName} must be an object`);
      for (const [param, spec] of Object.entries(params)) {
        descriptions.push(descriptorFromParams({
          kind: 'model', targetId: modelName, param, spec, parsed,
        }));
      }
    }
  }
  const ep = options.elementParams ?? options.parametersTolerances ?? null;
  if (ep && typeof ep === 'object') {
    for (const [elName, params] of Object.entries(ep)) {
      const el = parsed.elements.find((e) => e.name.toLowerCase() === elName.toLowerCase());
      if (!el) throw new RangeError(`Unknown element "${elName}" in elementParams`);
      const modelName = el.model;
      if (!modelName || !parsed.models?.has(modelName.toLowerCase())) {
        throw new RangeError(`Element "${elName}" has no .model for elementParams`);
      }
      for (const [param, spec] of Object.entries(params)) {
        descriptions.push(descriptorFromParams({ kind: 'model', targetId: modelName, param, spec, parsed }));
      }
    }
  }
  return descriptions;
}

function sampleDescriptor(desc, rng) {
  const { nominal, low, high, tol } = desc;
  if (tol.distribution === 'normal') {
    let sigma;
    if (tol.sigma !== null) sigma = tol.sigma;
    else if (tol.absolute !== null) sigma = tol.absolute / 2;
    else sigma = Math.abs(nominal) * (tol.relative ?? 0) / 2;
    if (!(sigma > 0)) return nominal;
    const z = rng.normal();
    let value = nominal + z * sigma;
    // Keep sampled values inside the tolerance envelope (explicit min/max or
    // the relative/absolute band) so deterministic Monte Carlo never emits
    // unphysical out-of-tolerance parts.
    if (tol.min !== null) value = Math.max(tol.min, value);
    else if (Number.isFinite(high) && low < high) value = Math.max(low, value);
    if (tol.max !== null) value = Math.min(tol.max, value);
    else if (Number.isFinite(high) && low < high) value = Math.min(high, value);
    return value;
  }
  return rng.uniform(desc.low, desc.high);
}

function applyValues(parsed, descriptions, values) {
  for (let i = 0; i < descriptions.length; i++) descriptions[i].apply(parsed, values[i]);
}

function normalizeLimits(limits) {
  if (!limits) return null;
  const out = {};
  for (const [key, raw] of Object.entries(limits)) {
    if (typeof raw === 'number') {
      out[key] = { min: raw, max: raw };
    } else if (Array.isArray(raw)) {
      out[key] = { min: raw[0] ?? -Infinity, max: raw[1] ?? Infinity };
    } else if (raw && typeof raw === 'object') {
      out[key] = {
        min: raw.min !== undefined ? raw.min : (raw.low !== undefined ? raw.low : -Infinity),
        max: raw.max !== undefined ? raw.max : (raw.high !== undefined ? raw.high : Infinity),
      };
    } else {
      throw new TypeError(`Limit "${key}" must be a number, [min,max] or {min,max}`);
    }
  }
  return out;
}

function metricValue(key, result, parsed, options) {
  const fn = options.metrics?.[key];
  if (typeof fn === 'function') return fn(result, parsed);
  const measure = result.measures?.[key];
  if (measure && measure.ok !== false && Number.isFinite(measure.value)) return measure.value;
  const expr = String(key).trim();
  const m = expr.match(/^v\(([^(),]+)(?:,([^()]+))?\)$/i);
  if (m && result.op?.nodeVoltages) {
    const n = normalizeNodeName(m[1]);
    const ref = m[2] ? normalizeNodeName(m[2]) : '0';
    if (n !== '0' && !Object.prototype.hasOwnProperty.call(result.op.nodeVoltages, n)) return null;
    if (ref !== '0' && !Object.prototype.hasOwnProperty.call(result.op.nodeVoltages, ref)) return null;
    const v = result.op.nodeVoltages[n] ?? 0;
    const vr = ref === '0' ? 0 : (result.op.nodeVoltages[ref] ?? 0);
    return v - vr;
  }
  if (result.op?.nodeVoltages) {
    const n = normalizeNodeName(expr);
    if (Object.prototype.hasOwnProperty.call(result.op.nodeVoltages, n)) return result.op.nodeVoltages[n];
  }
  const im = expr.match(/^i\(([^()]+)\)$/i);
  if (im && result.op?.branchCurrents) {
    const srcName = im[1].toLowerCase();
    const found = Object.entries(result.op.branchCurrents)
      .find(([k]) => k.toLowerCase() === srcName);
    if (found) {
      const val = found[1];
      return typeof val === 'number' ? val : val?.pos ?? val?.a ?? 0;
    }
  }
  return null;
}

function extractMetrics(result, parsed, options) {
  const limits = normalizeLimits(options.limits);
  const names = new Set();
  if (limits) for (const k of Object.keys(limits)) names.add(k);
  if (options.metricNames) for (const k of options.metricNames) names.add(k);
  for (const [k, v] of Object.entries(result.measures ?? {})) {
    if (v?.ok !== false && Number.isFinite(v.value)) names.add(k);
  }
  if (names.size === 0) {
    for (const m of parsed.measures ?? []) names.add(m.name);
    if (names.size === 0 && result.op?.nodeVoltages) {
      for (const k of Object.keys(result.op.nodeVoltages)) {
        if (k !== '0' && !k.startsWith('__')) names.add(`v(${k})`);
      }
    }
  }
  const metrics = {};
  for (const name of names) {
    const value = metricValue(name, result, parsed, options);
    metrics[name] = Number.isFinite(value) ? value : null;
  }
  return { metrics, metricNames: [...names] };
}

function evaluateLimits(metrics, limits) {
  if (!limits) return { passed: true, violations: [] };
  const violations = [];
  for (const [name, lim] of Object.entries(limits)) {
    const value = metrics[name];
    if (value === null || value === undefined) {
      violations.push({ metric: name, reason: 'missing', value: null, min: lim.min, max: lim.max });
      continue;
    }
    if (Number.isFinite(lim.min) && value < lim.min) {
      violations.push({ metric: name, reason: 'below-min', value, min: lim.min, max: lim.max });
    }
    if (Number.isFinite(lim.max) && value > lim.max) {
      violations.push({ metric: name, reason: 'above-max', value, min: lim.min, max: lim.max });
    }
  }
  return { passed: violations.length === 0, violations };
}

function summarize(values) {
  const finite = values.filter((v) => Number.isFinite(v));
  if (!finite.length) return { mean: null, min: null, max: null, stddev: null, p50: null, p95: null };
  const sorted = [...finite].sort((a, b) => a - b);
  const mean = finite.reduce((a, b) => a + b, 0) / finite.length;
  const variance = finite.reduce((a, b) => a + (b - mean) ** 2, 0) / finite.length;
  const percentile = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))))];
  return {
    mean, min: sorted[0], max: sorted[sorted.length - 1],
    stddev: Math.sqrt(Math.max(0, variance)),
    p50: percentile(0.5), p95: percentile(0.95),
  };
}

function computeSensitivity(runs, descriptions, metricNames) {
  const sensitivity = {};
  const detail = {};
  for (const metric of metricNames) {
    sensitivity[metric] = {};
    detail[metric] = {};
    for (let di = 0; di < descriptions.length; di++) {
      const d = descriptions[di];
      const xs = runs.map((r) => r.parameters[d.key]);
      const ys = runs.map((r) => r.metrics[metric]);
      const pairs = xs.map((x, i) => [x, ys[i]]).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
      if (pairs.length < 2) { sensitivity[metric][d.key] = 0; continue; }
      const mx = pairs.reduce((a, p) => a + p[0], 0) / pairs.length;
      const my = pairs.reduce((a, p) => a + p[1], 0) / pairs.length;
      let sxx = 0, syy = 0, sxy = 0;
      for (const [x, y] of pairs) {
        const dx = x - mx, dy = y - my;
        sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
      }
      const slope = sxx > 0 ? sxy / sxx : 0;
      const corr = sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
      const relScale = Math.abs(d.nominal) > 1e-30 ? Math.abs(d.nominal) : 1;
      const normalizedSlope = slope * relScale;
      sensitivity[metric][d.key] = normalizedSlope;
      detail[metric][d.key] = { slope, normalizedSlope, correlation: corr };
    }
  }
  return { sensitivity, detail };
}

async function simulateParsed(parsed, options = {}) {
  return simulateSpice(parsed, options.simOpts ?? {});
}

async function evaluateParsed(parsed, options) {
  const result = await simulateParsed(parsed, options);
  const { metrics, metricNames } = extractMetrics(result, parsed, options);
  const limits = normalizeLimits(options.limits);
  const pass = evaluateLimits(metrics, limits);
  return { result, metrics, metricNames, limits, passed: pass.passed, violations: pass.violations };
}

/**
 * Seeded Monte Carlo tolerance run.
 *
 * @param {string|object} netlist
 * @param {object} [options]
 * @param {number|string} [options.seed=1]
 * @param {number} [options.runs=50] number of random samples
 * @param {object} [options.tolerances] element/value tolerances
 * @param {object} [options.modelTolerances] model datasheet-parameter tolerances
 * @param {object} [options.limits] metric limits `{name:{min,max}}`
 */
export async function runMonteCarlo(netlist, options = {}) {
  const parsed = asParsed(netlist);
  const seed = options.seed ?? 1;
  const runCount = options.runs ?? options.samples ?? options.iterations ?? 50;
  if (!Number.isSafeInteger(runCount) || runCount < 1) {
    throw new RangeError('Monte Carlo runs must be a positive integer');
  }
  const descriptions = buildDescriptors(parsed, options);
  const limits = normalizeLimits(options.limits);
  const baselineEval = await evaluateParsed(deepClone(parsed), options);
  const metricNames = baselineEval.metricNames;
  const rng = createSeededRng(seed);
  const runs = [];
  for (let i = 0; i < runCount; i++) {
    const values = descriptions.map((d) => sampleDescriptor(d, rng));
    const parameters = {};
    for (let j = 0; j < descriptions.length; j++) parameters[descriptions[j].key] = values[j];
    const clone = deepClone(parsed);
    applyValues(clone, descriptions, values);
    let evaluated;
    try {
      evaluated = await evaluateParsed(clone, options);
    } catch (error) {
      runs.push({
        index: i, parameters,
        metrics: Object.fromEntries(metricNames.map((m) => [m, null])),
        passed: false, violations: [{ metric: null, reason: 'simulation-error', message: String(error?.message ?? error) }],
        error: String(error?.message ?? error),
      });
      continue;
    }
    runs.push({
      index: i, parameters,
      metrics: evaluated.metrics,
      passed: evaluated.passed,
      violations: evaluated.violations,
    });
  }
  const statistics = {};
  for (const metric of metricNames) {
    statistics[metric] = summarize(runs.map((r) => r.metrics[metric]));
  }
  const passedCount = runs.filter((r) => r.passed).length;
  const { sensitivity, detail } = computeSensitivity(runs, descriptions, metricNames);
  return {
    seed,
    count: runs.length,
    runs,
    samples: runs,
    baseline: {
      metrics: baselineEval.metrics,
      passed: baselineEval.passed,
      violations: baselineEval.violations,
    },
    variations: descriptions.map((d) => ({
      key: d.key, kind: d.kind, targetId: d.targetId, param: d.param,
      nominal: d.nominal, low: d.low, high: d.high,
      distribution: d.tol.distribution, relative: d.tol.relative,
      absolute: d.tol.absolute, sigma: d.tol.sigma,
    })),
    metricNames,
    limits,
    statistics,
    yield: runs.length ? passedCount / runs.length : 0,
    yieldFraction: runs.length ? passedCount / runs.length : 0,
    yieldPercent: runs.length ? (100 * passedCount) / runs.length : 0,
    passed: passedCount,
    failed: runs.length - passedCount,
    TOTAL: runs.length,
    sensitivity,
    sensitivityDetail: detail,
  };
}

/**
 * Worst-case tolerance sweep: drives each varied parameter to the corner that
 * maximizes or minimizes each metric, then evaluates the combined corner.
 */
export async function runWorstCase(netlist, options = {}) {
  const parsed = asParsed(netlist);
  const descriptions = buildDescriptors(parsed, options);
  const baseline = await evaluateParsed(deepClone(parsed), options);
  const metricNames = baseline.metricNames;
  if (descriptions.length === 0) {
    return {
      variations: [], metricNames, baseline: { metrics: baseline.metrics, passed: baseline.passed },
      metrics: Object.fromEntries(metricNames.map((m) => [m, {
        max: { value: baseline.metrics[m], parameters: {}, passed: baseline.passed },
        min: { value: baseline.metrics[m], parameters: {}, passed: baseline.passed },
      }])),
    };
  }
  // Single-parameter extreme evaluations drive the sign for every metric.
  const lowEval = [];
  const highEval = [];
  for (const d of descriptions) {
    const lo = deepClone(parsed);
    d.apply(lo, d.low);
    lowEval.push(await evaluateParsed(lo, options));
    const hi = deepClone(parsed);
    d.apply(hi, d.high);
    highEval.push(await evaluateParsed(hi, options));
  }
  const metricOut = {};
  const corners = [];
  for (const metric of metricNames) {
    const chooseMax = {};
    const chooseMin = {};
    for (let i = 0; i < descriptions.length; i++) {
      const d = descriptions[i];
      const lo = lowEval[i].metrics[metric];
      const hi = highEval[i].metrics[metric];
      const loFinite = Number.isFinite(lo);
      const hiFinite = Number.isFinite(hi);
      const hiBigger = !loFinite || !hiFinite ? true : hi >= lo;
      chooseMax[d.key] = hiBigger ? d.high : d.low;
      chooseMin[d.key] = hiBigger ? d.low : d.high;
    }
    const maxClone = deepClone(parsed);
    const minClone = deepClone(parsed);
    for (let i = 0; i < descriptions.length; i++) {
      const d = descriptions[i];
      d.apply(maxClone, chooseMax[d.key]);
      d.apply(minClone, chooseMin[d.key]);
    }
    const maxEval = await evaluateParsed(maxClone, options);
    const minEval = await evaluateParsed(minClone, options);
    metricOut[metric] = {
      max: {
        value: maxEval.metrics[metric], metrics: maxEval.metrics,
        parameters: chooseMax, passed: maxEval.passed, violations: maxEval.violations,
      },
      min: {
        value: minEval.metrics[metric], metrics: minEval.metrics,
        parameters: chooseMin, passed: minEval.passed, violations: minEval.violations,
      },
    };
    corners.push({ goal: 'max', metric, parameters: chooseMax, metrics: maxEval.metrics, passed: maxEval.passed });
    corners.push({ goal: 'min', metric, parameters: chooseMin, metrics: minEval.metrics, passed: minEval.passed });
  }
  return {
    variations: descriptions.map((d) => ({
      key: d.key, nominal: d.nominal, low: d.low, high: d.high,
    })),
    metricNames,
    baseline: { metrics: baseline.metrics, passed: baseline.passed, violations: baseline.violations },
    metrics: metricOut,
    corners,
  };
}

/**
 * Temperature × supply corner matrix.
 */
export async function runTemperatureSupplyCorners(netlist, options = {}) {
  const parsed = asParsed(netlist);
  const temperatures = options.temperatures ?? [options.temperature ?? 25];
  const rawSupplies = options.supplies ?? options.supplyVoltages ?? [null];
  if (!Array.isArray(temperatures) || temperatures.length === 0) {
    throw new RangeError('temperatures must be a non-empty array');
  }
  if (!Array.isArray(rawSupplies) || rawSupplies.length === 0) {
    throw new RangeError('supplies must be a non-empty array');
  }
  for (const t of temperatures) finiteNumber('temperature', t);

  const sourceElements = parsed.elements.filter((e) => e.kind === 'V' && !e.spec?.waveform);
  const autoSupply = sourceElements.find((e) => /^(vcc|vdd|vsup|vsupply|vin|v1)$/i.test(e.name))
    ?? sourceElements[0] ?? null;
  const supplyEntries = rawSupplies.map((entry) => {
    if (entry === null || entry === undefined) {
      const src = options.supplySource ? sourceElements.find((e) => e.name.toLowerCase() === String(options.supplySource).toLowerCase()) : autoSupply;
      if (options.supplySource && !src) throw new RangeError(`Unknown supply source "${options.supplySource}"`);
      return { source: src?.name ?? null, value: src ? elementPrimaryValue(src) : null };
    }
    if (typeof entry === 'number') {
      finiteNumber('supply', entry);
      const src = options.supplySource
        ? sourceElements.find((e) => e.name.toLowerCase() === String(options.supplySource).toLowerCase())
        : autoSupply;
      if (!src) throw new RangeError('No DC voltage source found for supply corner');
      return { source: src.name, value: entry };
    }
    if (entry && typeof entry === 'object') {
      if (entry.value !== undefined) finiteNumber('supply value', entry.value);
      const src = entry.source
        ? sourceElements.find((e) => e.name.toLowerCase() === String(entry.source).toLowerCase())
        : autoSupply;
      if (entry.source && !src) throw new RangeError(`Unknown supply source "${entry.source}"`);
      if (!src) throw new RangeError('No DC voltage source found for supply corner');
      return { source: src.name, value: entry.value };
    }
    throw new TypeError('Supplies must be numbers or {source,value} objects');
  });
  const corners = [];
  for (const tempC of temperatures) {
    for (const supply of supplyEntries) {
      const clone = deepClone(parsed);
      if (!clone.options) clone.options = {};
      clone.options.temp = tempC;
      if (supply.source && supply.value !== undefined) {
        const el = clone.elements.find((e) => e.name === supply.source);
        setElementPrimaryValue(el, supply.value);
      }
      const evaluated = await evaluateParsed(clone, options);
      corners.push({
        temperatureC: tempC,
        supplySource: supply.source,
        supplyVoltage: supply.value,
        metrics: evaluated.metrics,
        passed: evaluated.passed,
        violations: evaluated.violations,
      });
    }
  }
  return {
    temperatures,
    supplies: supplyEntries,
    corners,
    rows: temperatures.length,
    columns: supplyEntries.length,
    passed: corners.filter((c) => c.passed).length,
    failed: corners.filter((c) => !c.passed).length,
    total: corners.length,
  };
}

function applyOpenFault(parsed, elName, openOhms = 1e12) {
  const el = parsed.elements.find((e) => e.name === elName);
  if (!el) return false;
  // A two-terminal element becomes a very large resistor between the same
  // nodes: the circuit stays topologically valid (no floating-node validation
  // failure) while behaving as an open at the simulated currents.
  if ((el.nodes?.length ?? 0) === 2) {
    el.kind = 'R';
    el.value = openOhms;
    el.valueRaw = String(openOhms);
    el.params = {};
    el.spec = undefined;
    el.model = undefined;
    el.vctrl = undefined;
    el.waveform = undefined;
    return true;
  }
  // Multi-terminal devices cannot be represented by one resistor; remove them.
  parsed.elements = parsed.elements.filter((e) => e.name !== elName);
  return true;
}

function replaceElementWithShort(parsed, elName, shortOhms = 1e-3) {
  const el = parsed.elements.find((e) => e.name === elName);
  if (!el) return;
  const a = el.nodes?.[0];
  const b = el.nodes?.[1];
  el.kind = 'R';
  el.value = shortOhms;
  el.nodes = [a, b];
  el.params = {};
  el.spec = undefined;
  el.model = undefined;
  el.vctrl = undefined;
  el.waveform = undefined;
}

/**
 * Automated single-fault open/short FMEA over deck elements.
 */
export async function runFmea(netlist, options = {}) {
  const parsed = asParsed(netlist);
  const baseline = await evaluateParsed(deepClone(parsed), options);
  const limits = baseline.limits;
  const faultTypes = options.faultTypes ?? ['open', 'short'];
  const shortOhms = options.shortOhms ?? 1e-3;
  const openOhms = options.openOhms ?? 1e12;
  const tolerance = options.faultTolerance ?? 1e-6;
  const absoluteTolerance = options.faultAbsoluteTolerance ?? 1e-9;
  const elementFilter = options.elements ? new Set(options.elements.map((s) => String(s).toLowerCase())) : null;
  const elements = parsed.elements.filter((e) =>
    (!elementFilter || elementFilter.has(e.name.toLowerCase()))
    && (options.includeSources !== false || !SOURCE_KINDS.has(e.kind))
    && (e.nodes?.length ?? 0) >= 2);
  const faults = [];
  for (const el of elements) {
    for (const fault of faultTypes) {
      if (fault !== 'open' && fault !== 'short') throw new RangeError(`Unknown fault type "${fault}"`);
      const clone = deepClone(parsed);
      if (fault === 'open') applyOpenFault(clone, el.name, openOhms);
      else replaceElementWithShort(clone, el.name, shortOhms);
      let evaluated;
      try {
        evaluated = await evaluateParsed(clone, options);
      } catch (error) {
        faults.push({
          element: el.name, kind: el.kind, fault,
          status: 'error', severity: 'error', effect: 'simulation-error', failed: true,
          metrics: {}, violations: [], deltaMetrics: {},
          error: String(error?.message ?? error),
        });
        continue;
      }
      const deltaMetrics = {};
      const changedMetrics = [];
      for (const m of baseline.metricNames) {
        const base = baseline.metrics[m];
        const val = evaluated.metrics[m];
        if (base === null || val === null) {
          if (base !== val) changedMetrics.push(m);
          deltaMetrics[m] = (val ?? 0) - (base ?? 0);
        } else {
          const diff = val - base;
          deltaMetrics[m] = diff;
          if (Math.abs(diff) > Math.max(absoluteTolerance, tolerance * Math.max(Math.abs(base), Math.abs(val)))) {
            changedMetrics.push(m);
          }
        }
      }
      const failed = limits ? !evaluated.passed : changedMetrics.length > 0;
      const status = failed ? 'fail' : 'pass';
      const effect = failed
        ? (evaluated.violations.length ? 'limit-violation' : 'metric-shift')
        : 'none';
      faults.push({
        element: el.name, kind: el.kind, fault,
        status, severity: failed ? 'critical' : 'none', effect, failed,
        metrics: evaluated.metrics,
        violations: evaluated.violations,
        deltaMetrics, changedMetrics,
      });
    }
  }
  const summary = {
    total: faults.length,
    pass: faults.filter((f) => f.status === 'pass').length,
    fail: faults.filter((f) => f.status === 'fail').length,
    error: faults.filter((f) => f.status === 'error').length,
    failed: faults.filter((f) => f.failed).length,
  };
  return {
    baseline: {
      metrics: baseline.metrics, passed: baseline.passed, violations: baseline.violations,
    },
    faults,
    failures: faults.filter((f) => f.failed),
    summary,
  };
}

function ratingFor(part, options) {
  const user = options.ratings ?? options.ratingsByPart ?? {};
  const explicit = user[part.id] ?? user[part.kind] ?? null;
  const base = DEFAULT_DERATING_RATINGS[part.kind] ?? {};
  const r = { ...base, ...(explicit ?? {}) };
  const maxVoltage = r.maxVoltage ?? r.vMax ?? r.voltageMax ?? r.voltage
    ?? r.maxV ?? r.voltageRating ?? r.vRating ?? null;
  const maxCurrent = r.maxCurrent ?? r.iMax ?? r.currentMax ?? r.current
    ?? r.maxI ?? r.currentRating ?? r.iRating ?? null;
  const maxPower = r.maxPower ?? r.pMax ?? r.powerMax ?? r.power ?? r.watts
    ?? r.maxP ?? r.powerRating ?? r.pRating ?? null;
  const derate = r.deratingFactor ?? r.derate ?? r.derating ?? options.deratingFactor ?? options.derate ?? 0.8;
  const finiteOrNull = (x) => (x !== null && x !== undefined && Number.isFinite(Number(x)) ? Number(x) : null);
  return {
    maxVoltage: finiteOrNull(maxVoltage),
    maxCurrent: finiteOrNull(maxCurrent),
    maxPower: finiteOrNull(maxPower),
    deratingFactor: Number.isFinite(Number(derate)) && Number(derate) > 0 ? Number(derate) : 0.8,
    explicit: !!explicit,
  };
}

/**
 * Per-part voltage/current/power derating table from the DC operating point.
 */
export async function runDerating(netlist, options = {}) {
  const parsed = asParsed(netlist);
  const compiled = compileSpiceToBoard(parsed, {});
  const tempC = Number.isFinite(Number(options.temperatureC))
    ? Number(options.temperatureC)
    : (Number.isFinite(Number(parsed.options?.temp)) ? Number(parsed.options.temp) : 25);
  const result = solveMNA(compiled.parts, compiled.nets, new Map(), new Map(), 5, {
    tSeconds: 0, dcSources: true, temperatureC: tempC,
  });
  if (result.converged === false) {
    throw new Error('derating analysis: DC operating point did not converge');
  }
  const termNet = new Map();
  for (const n of compiled.nets) {
    for (const t of n.terminals) termNet.set(`${t.part}\0${t.terminal}`, n.id);
  }
  const rows = [];
  for (const part of compiled.parts) {
    if (part.kind === 'gnd' || part.kind === 'vcc') continue;
    const rating = ratingFor(part, options);
    const hasRating = rating.maxVoltage !== null || rating.maxCurrent !== null || rating.maxPower !== null;
    const currents = result.branchCurrents.get(part.id) ?? new Map();
    const terminals = [...part.terminals];
    const values = terminals.map((t) => {
      const net = termNet.get(`${part.id}\0${t}`);
      const v = net ? (result.nodeVoltages.get(net) ?? 0) : 0;
      const i = currents.get(t) ?? 0;
      return { terminal: t, net, v, i };
    });
    let voltage = 0;
    for (let i = 0; i < values.length; i++) {
      for (let j = i + 1; j < values.length; j++) {
        voltage = Math.max(voltage, Math.abs(values[i].v - values[j].v));
      }
    }
    let current = 0;
    let powerSum = 0;
    for (const x of values) {
      current = Math.max(current, Math.abs(x.i));
      powerSum += x.v * x.i;
    }
    const power = Math.abs(powerSum);
    const factor = rating.deratingFactor;
    const flags = [];
    const check = (metric, actual, max) => {
      if (max === null || !(max > 0)) return null;
      const derated = max * factor;
      const ratio = actual / max;
      const deratedRatio = actual / derated;
      if (actual > max + 1e-12) {
        flags.push({ metric, kind: 'overstress', actual, rating: max, ratio, deratedLimit: derated });
      } else if (actual > derated + 1e-12) {
        flags.push({ metric, kind: 'derating', actual, limit: derated, rating: max, ratio, deratedRatio });
      }
      return { actual, rating: max, deratedLimit: derated, ratio, deratedRatio };
    };
    const stress = {
      voltage: check('voltage', voltage, rating.maxVoltage),
      current: check('current', current, rating.maxCurrent),
      power: check('power', power, rating.maxPower),
    };
    const hasOver = flags.some((f) => f.kind === 'overstress');
    const hasDerate = flags.some((f) => f.kind === 'derating');
    rows.push({
      partId: part.id, kind: part.kind,
      voltage, current, power,
      ratings: { maxVoltage: rating.maxVoltage, maxCurrent: rating.maxCurrent, maxPower: rating.maxPower },
      rated: hasRating,
      deratingFactor: factor,
      stress,
      flags,
      violations: flags,
      status: hasOver ? 'overstress' : hasDerate ? 'derated' : hasRating ? 'ok' : 'unrated',
      overStress: hasOver,
      deratingViolation: hasDerate,
    });
  }
  return {
    rows,
    table: rows,
    parts: rows,
    violations: rows.flatMap((r) => r.flags.map((f) => ({ partId: r.partId, ...f }))),
    overstressed: rows.filter((r) => r.overStress),
    derated: rows.filter((r) => r.deratingViolation && !r.overStress),
    summary: {
      total: rows.length,
      ok: rows.filter((r) => r.status === 'ok').length,
      derated: rows.filter((r) => r.status === 'derated').length,
      overstress: rows.filter((r) => r.status === 'overstress').length,
      unrated: rows.filter((r) => r.status === 'unrated').length,
    },
    operatingPoint: {
      nodeVoltages: Object.fromEntries(result.nodeVoltages),
    },
  };
}

/**
 * Run selected SPICE-MC-FMEA analyses from one options object.  Preserves the
 * original deck and returns deterministic results under the same options.
 */
export async function runSpiceMcFmea(netlist, options = {}) {
  const parsed = asParsed(netlist);
  const out = {};
  if (options.monteCarlo !== false && (options.runs !== undefined || options.monteCarlo)) {
    out.monteCarlo = await runMonteCarlo(deepClone(parsed), options);
  }
  if (options.worstCase || options.worstCaseTolerance) {
    out.worstCase = await runWorstCase(deepClone(parsed), options);
  }
  if (options.corners || options.temperatureSupplyCorners || options.temperatures || options.supplies) {
    out.corners = await runTemperatureSupplyCorners(deepClone(parsed), options);
  }
  if (options.fmea) out.fmea = await runFmea(deepClone(parsed), options);
  if (options.derating !== false) out.derating = await runDerating(deepClone(parsed), options);
  return out;
}

export const monteCarlo = runMonteCarlo;
export const worstCaseTolerance = runWorstCase;
export const runCorners = runTemperatureSupplyCorners;
export const runSingleFaultFmea = runFmea;
export const analyzeFmea = runFmea;
export const derating = runDerating;
export const runMcFmea = runSpiceMcFmea;
