// SPDX-License-Identifier: MPL-2.0
/**
 * Full SPICE3 Netlist Parser, Subcircuit Expander & Programmatic Circuit Builder
 * (`SPICE-DECK-PARSER`).
 *
 * Zero-dependency, CSP-safe (no `eval`/`Function`), browser- and Node-safe
 * (imports nothing from `node:`).
 *
 * Supports:
 *   - Continuation lines (`+`), comments (`*` full-line, `;` inline), title line
 *   - SI suffixes (`T`, `G`, `MEG`, `K`, `MIL`, `M`, `U`, `N`, `P`, `F`, `A`)
 *   - `{expr}` math evaluator (`+ - * / ^`, `sin/cos/tan/exp/log/ln/log10/sqrt/abs/min/max/pow/pi/e`)
 *   - Elements: `R`, `C`, `L`, `V` (`DC`, `AC`, `SIN`, `PULSE`, `EXP`, `PWL`), `I`,
 *     `D`, `Q` (NPN/PNP), `M` (NMOS/PMOS), `E` (VCVS), `G` (VCCS), `H` (CCVS),
 *     `F` (CCCS), and `X` (subcircuit instance)
 *   - Directives: `.op`, `.dc`, `.tran`, `.ac` (`dec`/`oct`/`lin`), `.noise`, `.pz`, `.tf`, `.sens`, `.four`, `.stb`/`.loopgain`/`.stability`, `.model`,
 *     `.subckt`/`.ends` (nested + parameterized `params:` expansion with scoped
 *     node renaming), `.param`, `.include`, `.lib`/`.endl` (section selection),
 *     `.measure` / `.meas`, `.options`, `.end`
 *   - Programmatic `SpiceCircuit` fluent builder
 *   - Typed errors: `SpiceError`, `SpiceParseError`, `SpiceCycleError`,
 *     `SpiceConvergenceError`, `SpiceSingularMatrixError`
 *
 * @module
 */

// ─── Typed Error Hierarchy ──────────────────────────────────────────────────

import { namespaceLibrarySubckts } from './spice-physics-ext.js';

/**
 * Base class for all structured SPICE errors.
 */
export class SpiceError extends Error {
  /**
   * @param {string} message
   * @param {object} [info]
   * @param {string} [info.code='SPICE_ERROR']
   * @param {number|null} [info.line=null]
   * @param {string[]} [info.nodeIds=[]]
   * @param {string[]} [info.elementIds=[]]
   * @param {Record<string, unknown>} [info.details]
   */
  constructor(message, info = {}) {
    super(message);
    this.name = 'SpiceError';
    this.code = info.code ?? 'SPICE_ERROR';
    this.line = info.line ?? null;
    this.nodeIds = Array.isArray(info.nodeIds) ? [...info.nodeIds] : [];
    this.elementIds = Array.isArray(info.elementIds) ? [...info.elementIds] : [];
    if (info.details !== undefined) this.details = info.details;
  }
}

export class SpiceParseError extends SpiceError {
  constructor(message, info = {}) {
    super(message, { ...info, code: info.code ?? 'PARSE_ERROR' });
    this.name = 'SpiceParseError';
  }
}

export class SpiceCycleError extends SpiceError {
  constructor(message, info = {}) {
    super(message, { ...info, code: info.code ?? 'CYCLE_ERROR' });
    this.name = 'SpiceCycleError';
    this.cycle = Array.isArray(info.cycle) ? [...info.cycle] : [];
  }
}

export class SpiceConvergenceError extends SpiceError {
  constructor(message, info = {}) {
    super(message, { ...info, code: info.code ?? 'CONVERGENCE_ERROR' });
    this.name = 'SpiceConvergenceError';
  }
}

export class SpiceSingularMatrixError extends SpiceError {
  constructor(message, info = {}) {
    super(message, { ...info, code: info.code ?? 'SINGULAR_MATRIX' });
    this.name = 'SpiceSingularMatrixError';
  }
}

// ─── SI Suffixes & Math Expression Evaluator ────────────────────────────────

const SI_EXPONENTS = [
  ['meg', 6],
  ['t', 12],
  ['g', 9],
  ['k', 3],
  ['m', -3],
  ['u', -6],
  ['n', -9],
  ['p', -12],
  ['f', -15],
  ['a', -18],
];

const MATH_CONSTANTS = Object.freeze({
  pi: Math.PI,
  e: Math.E,
});

const MATH_FUNCTIONS = Object.freeze({
  sin: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  tan: (x) => Math.tan(x),
  asin: (x) => Math.asin(x),
  acos: (x) => Math.acos(x),
  atan: (x) => Math.atan(x),
  atan2: (y, x) => Math.atan2(y, x),
  sinh: (x) => Math.sinh(x),
  cosh: (x) => Math.cosh(x),
  tanh: (x) => Math.tanh(x),
  exp: (x) => Math.exp(x),
  log: (x) => Math.log(x),
  ln: (x) => Math.log(x),
  log10: (x) => Math.log10(x),
  sqrt: (x) => Math.sqrt(x),
  abs: (x) => Math.abs(x),
  floor: (x) => Math.floor(x),
  ceil: (x) => Math.ceil(x),
  round: (x) => Math.round(x),
  sgn: (x) => (x > 0 ? 1 : x < 0 ? -1 : 0),
  pow: (a, b) => Math.pow(a, b),
  min: (...xs) => Math.min(...xs),
  max: (...xs) => Math.max(...xs),
});

/**
 * Parse a SPICE numeric literal with optional SI suffix (e.g. `10k`, `4.7uF`,
 * `1meg`, `2.5mV`, `1e-6`). Returns `NaN` if `raw` is not a plain numeric literal.
 *
 * @param {string|number} raw
 * @returns {number}
 */
export function parseSpiceLiteral(raw) {
  if (typeof raw === 'number') return raw;
  if (typeof raw !== 'string') return NaN;
  const s = raw.trim();
  if (!s) return NaN;
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:[eE]([+-]?\d+))?([a-zA-Z_]*)$/.exec(s);
  if (!m) return NaN;
  const mantissa = m[1];
  const baseExp = m[2] ? Number(m[2]) : 0;
  const num = Number(m[2] ? `${mantissa}e${baseExp}` : mantissa);
  if (!Number.isFinite(num)) return NaN;
  const suffix = m[3].toLowerCase();
  if (!suffix) return num;
  if (suffix.startsWith('mil')) return num * 25.4e-6;
  for (const [prefix, exp] of SI_EXPONENTS) {
    if (suffix.startsWith(prefix)) {
      return Number(`${mantissa}e${baseExp + exp}`);
    }
  }
  // Trailing unit letters without SI prefix (e.g. `5V`, `100Hz`, `10ohm`, `1s`)
  if (/^(v|a|hz|s|ohm|ohms|f|h|w|deg|rad)?$/.test(suffix)) return num;
  return NaN;
}

/**
 * Tokenize a SPICE math expression (inside `{...}` or `.param` RHS).
 * @param {string} expr
 * @param {number|null} line
 */
function tokenizeExpr(expr, line = null) {
  const tokens = [];
  let i = 0;
  const n = expr.length;
  while (i < n) {
    const ch = expr[i];
    if (/\s/.test(ch)) { i++; continue; }
    // Number with optional exponent and SI suffix
    if (/\d/.test(ch) || (ch === '.' && i + 1 < n && /\d/.test(expr[i + 1]))) {
      const start = i;
      while (i < n && /[\d.]/.test(expr[i])) i++;
      if (i < n && (expr[i] === 'e' || expr[i] === 'E')) {
        const expStart = i;
        i++;
        if (i < n && (expr[i] === '+' || expr[i] === '-')) i++;
        if (i < n && /\d/.test(expr[i])) {
          while (i < n && /\d/.test(expr[i])) i++;
        } else {
          i = expStart;
        }
      }
      while (i < n && /[a-zA-Z_]/.test(expr[i])) i++;
      const text = expr.slice(start, i);
      const val = parseSpiceLiteral(text);
      if (!Number.isFinite(val)) {
        throw new SpiceParseError(`Invalid numeric literal "${text}" in expression "${expr}"`, { line });
      }
      tokens.push({ type: 'num', value: val });
      continue;
    }
    // Identifier
    if (/[a-zA-Z_]/.test(ch)) {
      const start = i;
      while (i < n && /[a-zA-Z0-9_.]/.test(expr[i])) i++;
      tokens.push({ type: 'id', value: expr.slice(start, i) });
      continue;
    }
    // Two-char operators
    if (expr.slice(i, i + 2) === '**') {
      tokens.push({ type: 'op', value: '^' });
      i += 2;
      continue;
    }
    if (['<=', '>=', '==', '!=', '&&', '||'].includes(expr.slice(i, i + 2))) {
      tokens.push({ type: 'op', value: expr.slice(i, i + 2) });
      i += 2;
      continue;
    }
    if ('+-*/^(),?:<>'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    throw new SpiceParseError(`Unexpected character "${ch}" in expression "${expr}"`, { line });
  }
  return tokens;
}

/**
 * Evaluate a SPICE numeric value or `{expr}` against a parameter table.
 *
 * @param {string|number} raw
 * @param {Map<string, number>|Record<string, number>} [params]
 * @param {number|null} [line=null]
 * @returns {number}
 */
export function evaluateSpiceExpr(raw, params = new Map(), line = null) {
  if (typeof raw === 'number') return raw;
  const trimmed = String(raw).trim();
  if (!trimmed) {
    throw new SpiceParseError('Empty numeric expression', { line });
  }
  // Unwrap outer braces `{...}` or quotes `'...'`
  const inner = (trimmed.startsWith('{') && trimmed.endsWith('}'))
    || (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ? trimmed.slice(1, -1).trim()
    : trimmed;

  const lit = parseSpiceLiteral(inner);
  if (Number.isFinite(lit)) return lit;

  const lookupParam = (name) => {
    const key = name.toLowerCase();
    if (params instanceof Map) {
      if (params.has(key)) return params.get(key);
      if (params.has(name)) return params.get(name);
    } else if (params && typeof params === 'object') {
      if (key in params) return params[key];
      if (name in params) return params[name];
    }
    if (key in MATH_CONSTANTS) return MATH_CONSTANTS[key];
    return undefined;
  };

  const tokens = tokenizeExpr(inner, line);
  let pos = 0;
  const peek = () => tokens[pos];
  const consume = (expected) => {
    const t = tokens[pos];
    if (expected && (!t || t.value !== expected)) {
      throw new SpiceParseError(`Expected "${expected}" in expression "${inner}"`, { line });
    }
    pos++;
    return t;
  };

  const parseTernary = () => {
    let val = parseComparison();
    if (peek()?.type === 'op' && peek().value === '?') {
      consume('?');
      const a = parseTernary();
      consume(':');
      const b = parseTernary();
      return val ? a : b;
    }
    return val;
  };

  const parseComparison = () => {
    let left = parseAddSub();
    while (peek()?.type === 'op' && ['<', '>', '<=', '>=', '==', '!='].includes(peek().value)) {
      const op = consume().value;
      const right = parseAddSub();
      if (op === '<') left = left < right ? 1 : 0;
      else if (op === '>') left = left > right ? 1 : 0;
      else if (op === '<=') left = left <= right ? 1 : 0;
      else if (op === '>=') left = left >= right ? 1 : 0;
      else if (op === '==') left = left === right ? 1 : 0;
      else if (op === '!=') left = left !== right ? 1 : 0;
    }
    return left;
  };

  const parseAddSub = () => {
    let left = parseMulDiv();
    while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseMulDiv();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };

  const parseMulDiv = () => {
    let left = parseUnary();
    while (peek()?.type === 'op' && (peek().value === '*' || peek().value === '/')) {
      const op = consume().value;
      const right = parseUnary();
      left = op === '*' ? left * right : left / right;
    }
    return left;
  };

  const parseUnary = () => {
    if (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const v = parseUnary();
      return op === '-' ? -v : v;
    }
    return parsePower();
  };

  const parsePower = () => {
    let base = parsePrimary();
    if (peek()?.type === 'op' && peek().value === '^') {
      consume('^');
      const exp = parseUnary();
      base = Math.pow(base, exp);
    }
    return base;
  };

  const parsePrimary = () => {
    const t = peek();
    if (!t) {
      throw new SpiceParseError(`Unexpected end of expression "${inner}"`, { line });
    }
    if (t.type === 'num') {
      consume();
      return t.value;
    }
    if (t.type === 'op' && t.value === '(') {
      consume('(');
      const val = parseTernary();
      consume(')');
      return val;
    }
    if (t.type === 'id') {
      const name = consume().value;
      if (peek()?.type === 'op' && peek().value === '(') {
        const fn = MATH_FUNCTIONS[name.toLowerCase()];
        if (!fn) {
          throw new SpiceParseError(`Unknown function "${name}" in expression "${inner}"`, { line });
        }
        consume('(');
        const args = [];
        if (!(peek()?.type === 'op' && peek().value === ')')) {
          args.push(parseTernary());
          while (peek()?.type === 'op' && peek().value === ',') {
            consume(',');
            args.push(parseTernary());
          }
        }
        consume(')');
        return fn(...args);
      }
      const val = lookupParam(name);
      if (val === undefined) {
        throw new SpiceParseError(`Undefined parameter "${name}" in expression "${inner}"`, { line });
      }
      return val;
    }
    throw new SpiceParseError(`Unexpected token "${t.value}" in expression "${inner}"`, { line });
  };

  const result = parseTernary();
  if (pos < tokens.length) {
    throw new SpiceParseError(`Unexpected trailing token "${tokens[pos].value}" in expression "${inner}"`, { line });
  }
  if (!Number.isFinite(result)) {
    throw new SpiceParseError(`Expression "${inner}" evaluated to non-finite value`, { line });
  }
  return result;
}

/**
 * Convenience alias: parse a SPICE number or `{expr}` with optional params.
 */
export function parseSpiceNumber(raw, params = new Map(), line = null) {
  return evaluateSpiceExpr(raw, params, line);
}

// ─── Line Folding & Tokenization ────────────────────────────────────────────

/**
 * Strip inline `;` comments while respecting `{...}` and quotes.
 */
function stripInlineComment(line) {
  let braceDepth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === '{') braceDepth++;
      else if (ch === '}' && braceDepth > 0) braceDepth--;
      else if (ch === ';' && braceDepth === 0) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

/**
 * Fold continuation lines (`+`) and strip comments, preserving 1-based line numbers.
 * @param {string} text
 * @param {{ hasTitle?: boolean }} [opts]
 * @returns {{ title: string, lines: Array<{ line: number, text: string }> }}
 */
function preprocessLines(text, opts = {}) {
  const rawLines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  let title = '';
  let startIdx = 0;

  // Determine title line (standard SPICE3: line 1 is title unless it starts with `.`
  // or caller explicitly sets opts.hasTitle = false).
  if (opts.hasTitle !== false && rawLines.length > 0) {
    const first = rawLines[0].trim();
    if (opts.hasTitle === true || (first.length > 0 && !first.startsWith('.'))) {
      title = rawLines[0].trim();
      startIdx = 1;
    }
  }

  /** @type {Array<{ line: number, text: string }>} */
  const logical = [];
  for (let i = startIdx; i < rawLines.length; i++) {
    const lineNo = i + 1;
    const raw = rawLines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('*')) continue;

    if (trimmed.startsWith('+')) {
      const cont = stripInlineComment(trimmed.slice(1)).trim();
      if (!cont) continue;
      if (logical.length === 0) {
        throw new SpiceParseError('Continuation line "+" has no preceding statement', { line: lineNo });
      }
      logical[logical.length - 1].text += ' ' + cont;
      continue;
    }

    const cleaned = stripInlineComment(trimmed).trim();
    if (!cleaned) continue;
    if (/^\.end\b/i.test(cleaned) && !/^\.ends\b/i.test(cleaned) && !/^\.endl\b/i.test(cleaned)) {
      break;
    }
    logical.push({ line: lineNo, text: cleaned });
  }
  return { title, lines: logical };
}

/**
 * Tokenize a logical SPICE statement into whitespace/comma-separated tokens,
 * keeping `{...}`, `'...'`, `"..."`, and `FUNC(...)` intact where helpful.
 * Splits `key=val` only when requested by callers.
 *
 * @param {string} line
 * @returns {string[]}
 */
function splitSpiceTokens(line) {
  const tokens = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(line[i])) i++;
    if (i >= n) break;
    let tok = '';
    let braceDepth = 0;
    let parenDepth = 0;
    let inSingle = false;
    let inDouble = false;
    while (i < n) {
      const ch = line[i];
      if (ch === "'" && !inDouble) {
        inSingle = !inSingle;
        tok += ch;
        i++;
      } else if (ch === '"' && !inSingle) {
        inDouble = !inDouble;
        tok += ch;
        i++;
      } else if (!inSingle && !inDouble) {
        if (ch === '{') {
          braceDepth++;
          tok += ch;
          i++;
        } else if (ch === '}') {
          if (braceDepth > 0) braceDepth--;
          tok += ch;
          i++;
        } else if (ch === '(') {
          parenDepth++;
          tok += ch;
          i++;
        } else if (ch === ')') {
          if (parenDepth > 0) parenDepth--;
          tok += ch;
          i++;
        } else if (braceDepth === 0 && parenDepth === 0 && /[\s,]/.test(ch)) {
          break;
        } else {
          tok += ch;
          i++;
        }
      } else {
        tok += ch;
        i++;
      }
    }
    if (tok) tokens.push(tok);
  }
  return tokens;
}

/**
 * Parse `key=value` assignments from a token list (skipping optional `params:` marker).
 * Handles both `k=v` and `k = v` forms.
 */
function parseKeyValueTokens(tokens) {
  /** @type {Map<string, string>} */
  const kv = new Map();
  const positional = [];
  for (let i = 0; i < tokens.length; i++) {
    let tok = tokens[i];
    if (/^params:$/i.test(tok)) continue;
    // Strip outer parens on `.model ... (IS=1e-14 N=1)`
    if (tok.startsWith('(') && tok.endsWith(')')) {
      const inner = splitSpiceTokens(tok.slice(1, -1));
      const sub = parseKeyValueTokens(inner);
      for (const [k, v] of sub.kv) kv.set(k, v);
      for (const p of sub.positional) positional.push(p);
      continue;
    }
    const eqIdx = tok.indexOf('=');
    if (eqIdx > 0) {
      const key = tok.slice(0, eqIdx).trim().toLowerCase();
      let val = tok.slice(eqIdx + 1).trim();
      if (!val && i + 1 < tokens.length) {
        val = tokens[++i];
      }
      kv.set(key, val);
    } else if (i + 2 < tokens.length && tokens[i + 1] === '=') {
      kv.set(tok.toLowerCase(), tokens[i + 2]);
      i += 2;
    } else {
      positional.push(tok);
    }
  }
  return { kv, positional };
}

/**
 * Normalize ground node names (`0`, `gnd`) to `'0'`, preserving other node names
 * in lowercase for SPICE3 case-insensitivity.
 */
export function normalizeNodeName(name) {
  const s = String(name).trim().toLowerCase();
  return (s === '0' || s === 'gnd') ? '0' : s;
}

/**
 * Parse a SPICE output variable expression such as `V(out)`, `V(out,in)` or
 * `I(Vsense)` into a directive-level descriptor. Node/source names are
 * normalized later in `finalizeParsedNetlist` once params/subcircuits resolve.
 */
function parseOutputVariable(raw, line, context = 'output') {
  const text = String(raw).trim();
  const vm = text.match(/^v\(\s*([^(),]+?)\s*(?:,\s*([^(),]*?)\s*)?\)$/i);
  if (vm) {
    return {
      kind: 'v',
      posRaw: vm[1],
      negRaw: vm[2] !== undefined && vm[2] !== '' ? vm[2] : '0',
    };
  }
  const im = text.match(/^i\(\s*([^()]+?)\s*\)$/i);
  if (im) {
    return { kind: 'i', sourceRaw: im[1] };
  }
  throw new SpiceParseError(
    `Unsupported ${context} "${raw}" (expected V(node[,ref]) or I(source))`,
    { line },
  );
}

function finalizeOutputVariable(ref, params, line, context = 'output') {
  if (ref.kind === 'v') {
    const pos = normalizeNodeName(ref.posRaw);
    const neg = normalizeNodeName(ref.negRaw ?? '0');
    return {
      kind: 'v',
      pos,
      neg,
      label: neg === '0' ? `v(${pos})` : `v(${pos},${neg})`,
    };
  }
  return {
    kind: 'i',
    source: ref.sourceRaw,
    label: `i(${ref.sourceRaw})`,
  };
}

// ─── Parameter Resolution (with cycle detection) ────────────────────────────

/**
 * Resolve a map of raw parameter expressions (possibly referencing each other)
 * on top of a parent resolved parameter map.
 *
 * @param {Map<string, string|number>} rawParams
 * @param {Map<string, number>} parentParams
 * @param {Map<string, number|null>} [lineMap]
 * @returns {Map<string, number>}
 */
function resolveParamMap(rawParams, parentParams = new Map(), lineMap = new Map()) {
  const resolved = new Map(parentParams);
  const state = new Map(); // key -> 'visiting' | 'done'

  const evalKey = (key, stack) => {
    if (state.get(key) === 'done') return resolved.get(key);
    if (state.get(key) === 'visiting') {
      const idx = stack.indexOf(key);
      const cycle = [...stack.slice(idx), key];
      throw new SpiceCycleError(`Circular .param dependency: ${cycle.join(' -> ')}`, {
        line: lineMap.get(key) ?? null,
        cycle,
      });
    }
    state.set(key, 'visiting');
    stack.push(key);
    const expr = rawParams.get(key);
    const line = lineMap.get(key) ?? null;

    if (typeof expr === 'number') {
      resolved.set(key, expr);
    } else {
      // Pre-resolve any referenced identifiers that exist in rawParams
      const inner = String(expr).trim().replace(/^\{|\}$/g, '');
      const ids = inner.match(/[a-zA-Z_][a-zA-Z0-9_.]*/g) ?? [];
      for (const id of ids) {
        const lk = id.toLowerCase();
        if (rawParams.has(lk) && !(lk in MATH_FUNCTIONS)) {
          evalKey(lk, stack);
        }
      }
      const val = evaluateSpiceExpr(expr, resolved, line);
      resolved.set(key, val);
    }

    stack.pop();
    state.set(key, 'done');
    return resolved.get(key);
  };

  for (const key of rawParams.keys()) {
    evalKey(key, []);
  }
  return resolved;
}

// ─── Independent Source Specification Parser ────────────────────────────────

/**
 * Parse a `V` or `I` source's value/AC/waveform specification tokens.
 * Supports:
 *   - `5` / `DC 5`
 *   - `AC 1 [0]`
 *   - `SIN(vo va freq [td [theta [phase]]])`
 *   - `PULSE(v1 v2 [td [tr [tf [pw [per]]]]])`
 *   - `EXP(v1 v2 [td1 [tau1 [td2 [tau2]]]])`
 *   - `PWL(t1 v1 t2 v2 ...)`
 */
function parseSourceSpec(tokens, params, line) {
  let dc = null;
  let ac = null;
  let waveform = null;

  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    const upper = tok.toUpperCase();

    if (upper === 'DC') {
      if (i + 1 >= tokens.length) {
        throw new SpiceParseError('Missing value after DC keyword', { line });
      }
      dc = evaluateSpiceExpr(tokens[i + 1], params, line);
      i += 2;
      continue;
    }

    if (upper === 'AC') {
      if (i + 1 >= tokens.length) {
        throw new SpiceParseError('Missing magnitude after AC keyword', { line });
      }
      const mag = evaluateSpiceExpr(tokens[i + 1], params, line);
      let phase = 0;
      i += 2;
      if (i < tokens.length && !/^(DC|AC|SIN|PULSE|EXP|PWL)\b/i.test(tokens[i])) {
        const maybePhase = tryEvalExpr(tokens[i], params);
        if (maybePhase !== null) {
          phase = maybePhase;
          i++;
        }
      }
      ac = { mag, phase };
      continue;
    }

    const wfMatch = /^(SIN|PULSE|EXP|PWL)(?:\((.*)\))?$/i.exec(tok);
    if (wfMatch) {
      const kind = wfMatch[1].toUpperCase();
      let argStr = wfMatch[2];
      i++;
      if (argStr === undefined) {
        // Arguments may follow as `SIN ( ... )` or bare tokens until next keyword
        if (i < tokens.length && tokens[i].startsWith('(') && tokens[i].endsWith(')')) {
          argStr = tokens[i].slice(1, -1);
          i++;
        } else {
          const collected = [];
          while (i < tokens.length && !/^(DC|AC|SIN|PULSE|EXP|PWL)\b/i.test(tokens[i])) {
            collected.push(tokens[i]);
            i++;
          }
          argStr = collected.join(' ');
        }
      }
      const argTokens = splitSpiceTokens(argStr);
      const args = argTokens.map((a) => evaluateSpiceExpr(a, params, line));
      if (kind === 'SIN') {
        if (args.length < 3) {
          throw new SpiceParseError('SIN() requires at least (vo va freq)', { line });
        }
        waveform = {
          type: 'sin',
          offset: args[0],
          amplitude: args[1],
          freq: args[2],
          td: args[3] ?? 0,
          theta: args[4] ?? 0,
          phase: args[5] ?? 0,
        };
      } else if (kind === 'PULSE') {
        if (args.length < 2) {
          throw new SpiceParseError('PULSE() requires at least (v1 v2)', { line });
        }
        waveform = {
          type: 'pulse',
          v1: args[0],
          v2: args[1],
          td: args[2] ?? 0,
          tr: args[3] ?? null,
          tf: args[4] ?? null,
          pw: args[5] ?? null,
          per: args[6] ?? null,
        };
      } else if (kind === 'EXP') {
        if (args.length < 2) {
          throw new SpiceParseError('EXP() requires at least (v1 v2)', { line });
        }
        waveform = {
          type: 'exp',
          v1: args[0],
          v2: args[1],
          td1: args[2] ?? 0,
          tau1: args[3] ?? null,
          td2: args[4] ?? null,
          tau2: args[5] ?? null,
        };
      } else if (kind === 'PWL') {
        if (args.length < 4 || args.length % 2 !== 0) {
          throw new SpiceParseError('PWL() requires an even number of >= 4 arguments (t1 v1 t2 v2 ...)', { line });
        }
        const points = [];
        for (let k = 0; k < args.length; k += 2) {
          points.push([args[k], args[k + 1]]);
        }
        waveform = { type: 'pwl', points };
      }
      continue;
    }

    // Plain numeric DC value (if not yet set)
    if (dc === null) {
      dc = evaluateSpiceExpr(tok, params, line);
      i++;
      continue;
    }

    throw new SpiceParseError(`Unexpected token "${tok}" in source specification`, { line });
  }

  return {
    dc: dc ?? 0,
    hasExplicitDc: dc !== null,
    ac,
    waveform,
  };
}

function tryEvalExpr(tok, params) {
  try {
    return evaluateSpiceExpr(tok, params, null);
  } catch {
    return null;
  }
}

// ─── .measure Directive Parser ──────────────────────────────────────────────

/**
 * Parse a `.measure` / `.meas` statement into a structured descriptor.
 *
 * Examples:
 *   .meas tran trise TRIG V(out) VAL=0.5 RISE=1 TARG V(out) VAL=4.5 RISE=1
 *   .meas tran vmax MAX V(out) FROM=0 TO=5m
 *   .meas tran vavg AVG V(out)
 *   .meas tran vrms RMS V(out)
 *   .meas tran vpp PP V(out)
 *   .meas tran tcross WHEN V(out)=2.5 RISE=1
 *   .meas ac f3db WHEN VDB(out)=-3 FALL=1
 *   .meas tran v_at FIND V(out) AT=1m
 *   .meas tran v_when FIND V(out) WHEN V(in)=2.5 RISE=1
 *   .meas tran gain PARAM='vmax/5'
 */
function parseMeasureDirective(tokens, line) {
  if (tokens.length < 3) {
    throw new SpiceParseError('Invalid .measure directive: too few tokens', { line });
  }
  let idx = 1;
  let analysis = 'tran';
  const maybeDomain = tokens[idx].toLowerCase();
  if (['tran', 'dc', 'ac', 'op'].includes(maybeDomain)) {
    analysis = maybeDomain;
    idx++;
  }
  if (idx >= tokens.length) {
    throw new SpiceParseError('Missing measurement name in .measure directive', { line });
  }
  const name = tokens[idx++];
  const rest = tokens.slice(idx);

  // PARAM=...
  const paramTok = rest.find((t) => /^param\s*=/i.test(t));
  if (paramTok) {
    const expr = paramTok.slice(paramTok.indexOf('=') + 1).replace(/^['"{]|['"}]$/g, '').trim();
    return { line, analysis, name, kind: 'param', expr };
  }

  const upperRest = rest.map((t) => t.toUpperCase());

  // TRIG ... TARG ...
  const trigIdx = upperRest.indexOf('TRIG');
  const targIdx = upperRest.indexOf('TARG');
  if (trigIdx !== -1 && targIdx !== -1) {
    const trigSpec = parseCrossSpec(rest.slice(trigIdx + 1, targIdx), line);
    const targSpec = parseCrossSpec(rest.slice(targIdx + 1), line);
    return { line, analysis, name, kind: 'trig_targ', trig: trigSpec, targ: targSpec };
  }

  // FIND <expr> WHEN/AT ...
  const findIdx = upperRest.indexOf('FIND');
  if (findIdx !== -1) {
    const targetExpr = rest[findIdx + 1];
    const afterFind = rest.slice(findIdx + 2);
    const whenIdx = afterFind.findIndex((t) => t.toUpperCase() === 'WHEN');
    if (whenIdx !== -1) {
      const whenSpec = parseWhenSpec(afterFind.slice(whenIdx + 1), line);
      return { line, analysis, name, kind: 'find_when', expr: targetExpr, when: whenSpec };
    }
    const atTok = afterFind.find((t) => /^at=/i.test(t));
    if (atTok) {
      const atExpr = atTok.slice(3);
      return { line, analysis, name, kind: 'find_at', expr: targetExpr, at: atExpr };
    }
    throw new SpiceParseError(`.measure "${name}" FIND requires WHEN or AT`, { line });
  }

  // Standalone WHEN <expr>=<val>
  const whenIdx = upperRest.indexOf('WHEN');
  if (whenIdx !== -1) {
    const whenSpec = parseWhenSpec(rest.slice(whenIdx + 1), line);
    return { line, analysis, name, kind: 'when', when: whenSpec };
  }

  // Aggregate: MIN | MAX | AVG | RMS | PP | INTEG
  const aggKinds = ['MIN', 'MAX', 'AVG', 'RMS', 'PP', 'INTEG'];
  const aggPos = upperRest.findIndex((t) => aggKinds.includes(t));
  if (aggPos !== -1) {
    const op = upperRest[aggPos].toLowerCase();
    const expr = rest[aggPos + 1];
    if (!expr) {
      throw new SpiceParseError(`.measure "${name}" ${op.toUpperCase()} missing target expression`, { line });
    }
    const { kv } = parseKeyValueTokens(rest.slice(aggPos + 2));
    return {
      line,
      analysis,
      name,
      kind: op,
      expr,
      from: kv.get('from') ?? null,
      to: kv.get('to') ?? null,
    };
  }

  throw new SpiceParseError(`Unsupported .measure syntax for "${name}"`, { line });
}

function parseCrossSpec(tokens, line) {
  if (tokens.length === 0) {
    throw new SpiceParseError('Empty TRIG/TARG specification in .measure', { line });
  }
  let expr = null;
  let val = null;
  let edge = 'cross';
  let count = 1;
  let td = null;
  const kvTokens = [];

  for (const tok of tokens) {
    const eq = tok.indexOf('=');
    if (eq > 0 && !/^(val|rise|fall|cross|td)$/i.test(tok.slice(0, eq))) {
      // Form: V(out)=2.5
      expr = tok.slice(0, eq);
      val = tok.slice(eq + 1);
    } else if (eq > 0) {
      kvTokens.push(tok);
    } else if (!expr) {
      expr = tok;
    } else {
      kvTokens.push(tok);
    }
  }
  const { kv } = parseKeyValueTokens(kvTokens);
  if (kv.has('val')) val = kv.get('val');
  if (kv.has('rise')) { edge = 'rise'; count = kv.get('rise').toLowerCase() === 'last' ? -1 : Number(kv.get('rise')); }
  else if (kv.has('fall')) { edge = 'fall'; count = kv.get('fall').toLowerCase() === 'last' ? -1 : Number(kv.get('fall')); }
  else if (kv.has('cross')) { edge = 'cross'; count = kv.get('cross').toLowerCase() === 'last' ? -1 : Number(kv.get('cross')); }
  if (kv.has('td')) td = kv.get('td');

  if (!expr || val === null) {
    throw new SpiceParseError('TRIG/TARG requires signal expression and VAL', { line });
  }
  return { expr, val, edge, count, td };
}

function parseWhenSpec(tokens, line) {
  return parseCrossSpec(tokens, line);
}

// ─── Element Line Parser ────────────────────────────────────────────────────

function parseElementLine(tokens, line, params) {
  const rawName = tokens[0];
  const typeChar = rawName[0].toUpperCase();

  switch (typeChar) {
    case 'R':
    case 'C':
    case 'L': {
      if (tokens.length < 4) {
        throw new SpiceParseError(`Element "${rawName}" requires 2 nodes and a value`, {
          line, elementIds: [rawName],
        });
      }
      const n1 = normalizeNodeName(tokens[1]);
      const n2 = normalizeNodeName(tokens[2]);
      const valRaw = tokens[3];
      const { kv } = parseKeyValueTokens(tokens.slice(4));
      const extra = {};
      for (const [k, v] of kv) {
        extra[k] = tryEvalExpr(v, params) ?? v;
      }
      return {
        kind: typeChar,
        name: rawName,
        nodes: [n1, n2],
        valueRaw: valRaw,
        value: params ? evaluateSpiceExpr(valRaw, params, line) : null,
        params: extra,
        line,
      };
    }

    case 'V':
    case 'I': {
      if (tokens.length < 3) {
        throw new SpiceParseError(`Source "${rawName}" requires 2 nodes`, {
          line, elementIds: [rawName],
        });
      }
      const np = normalizeNodeName(tokens[1]);
      const nn = normalizeNodeName(tokens[2]);
      const specTokens = tokens.slice(3);
      return {
        kind: typeChar,
        name: rawName,
        nodes: [np, nn],
        specTokens,
        spec: params ? parseSourceSpec(specTokens, params, line) : null,
        line,
      };
    }

    case 'D': {
      if (tokens.length < 4) {
        throw new SpiceParseError(`Diode "${rawName}" requires anode, cathode, and model name`, {
          line, elementIds: [rawName],
        });
      }
      const na = normalizeNodeName(tokens[1]);
      const nk = normalizeNodeName(tokens[2]);
      const model = tokens[3];
      const { kv } = parseKeyValueTokens(tokens.slice(4));
      return {
        kind: 'D',
        name: rawName,
        nodes: [na, nk],
        model,
        rawParams: kv,
        line,
      };
    }

    case 'Q': {
      if (tokens.length < 5) {
        throw new SpiceParseError(`BJT "${rawName}" requires collector, base, emitter, and model name`, {
          line, elementIds: [rawName],
        });
      }
      const nc = normalizeNodeName(tokens[1]);
      const nb = normalizeNodeName(tokens[2]);
      const ne = normalizeNodeName(tokens[3]);
      // Optional substrate node if token 5 is not key=val and there are >= 6 tokens?
      // Standard 3-terminal Q: Q1 nc nb ne model [AREA=...]
      // 4-terminal Q: Q1 nc nb ne ns model [AREA=...]
      let ns = null;
      let model = tokens[4];
      let restStart = 5;
      if (tokens.length >= 6 && !tokens[5].includes('=')) {
        // Heuristic: if token 5 looks like a model name and token 4 is a node (like 0/gnd/sub)
        // Wait: in `Q1 c b e 2N2222 1.0`, token 5 is area! If token 5 is numeric, it's area, not model.
        if (Number.isNaN(parseSpiceLiteral(tokens[5]))) {
          ns = normalizeNodeName(tokens[4]);
          model = tokens[5];
          restStart = 6;
        }
      }
      const { kv } = parseKeyValueTokens(tokens.slice(restStart));
      return {
        kind: 'Q',
        name: rawName,
        nodes: ns !== null ? [nc, nb, ne, ns] : [nc, nb, ne],
        model,
        rawParams: kv,
        line,
      };
    }

    case 'M': {
      // Support both 4-terminal SPICE MOSFET (`M1 d g s b model [k=v ...]`)
      // and 3-terminal power VDMOS (`M1 d g s model [k=v ...]`, where bulk = source).
      let kvStart = tokens.length;
      for (let i = 1; i < tokens.length; i++) {
        if (tokens[i].includes('=')) {
          kvStart = i;
          break;
        }
      }
      const head = tokens.slice(1, kvStart);
      if (head.length < 4) {
        throw new SpiceParseError(`MOSFET "${rawName}" requires drain, gate, source, [bulk], and model name`, {
          line, elementIds: [rawName],
        });
      }
      const nd = normalizeNodeName(head[0]);
      const ng = normalizeNodeName(head[1]);
      const ns = normalizeNodeName(head[2]);
      const isThreeTerminal = head.length === 4;
      const nb = isThreeTerminal ? ns : normalizeNodeName(head[3]);
      const model = isThreeTerminal ? head[3] : head[4];
      const { kv } = parseKeyValueTokens(tokens.slice(isThreeTerminal ? 5 : 6));
      return {
        kind: 'M',
        name: rawName,
        nodes: isThreeTerminal ? [nd, ng, ns] : [nd, ng, ns, nb],
        model,
        rawParams: kv,
        line,
      };
    }

    case 'E':
    case 'G': {
      if (tokens.length < 6) {
        throw new SpiceParseError(`Controlled source "${rawName}" requires 4 nodes and gain`, {
          line, elementIds: [rawName],
        });
      }
      const np = normalizeNodeName(tokens[1]);
      const nn = normalizeNodeName(tokens[2]);
      const ncp = normalizeNodeName(tokens[3]);
      const ncn = normalizeNodeName(tokens[4]);
      const gainRaw = tokens[5];
      return {
        kind: typeChar,
        name: rawName,
        nodes: [np, nn, ncp, ncn],
        valueRaw: gainRaw,
        value: params ? evaluateSpiceExpr(gainRaw, params, line) : null,
        line,
      };
    }

    case 'H':
    case 'F': {
      if (tokens.length < 5) {
        throw new SpiceParseError(`Current-controlled source "${rawName}" requires 2 output nodes, controlling V-source, and gain`, {
          line, elementIds: [rawName],
        });
      }
      const np = normalizeNodeName(tokens[1]);
      const nn = normalizeNodeName(tokens[2]);
      const vctrl = tokens[3];
      const gainRaw = tokens[4];
      return {
        kind: typeChar,
        name: rawName,
        nodes: [np, nn],
        vctrl,
        valueRaw: gainRaw,
        value: params ? evaluateSpiceExpr(gainRaw, params, line) : null,
        line,
      };
    }

    case 'X': {
      if (tokens.length < 3) {
        throw new SpiceParseError(`Subcircuit instance "${rawName}" requires nodes and subcircuit name`, {
          line, elementIds: [rawName],
        });
      }
      // Split out key=value params (and optional `params:` keyword) from the tail
      let paramStart = tokens.length;
      for (let i = 1; i < tokens.length; i++) {
        if (/^params:$/i.test(tokens[i]) || tokens[i].includes('=')) {
          paramStart = i;
          break;
        }
      }
      const head = tokens.slice(1, paramStart);
      if (head.length < 2) {
        throw new SpiceParseError(`Subcircuit instance "${rawName}" must specify at least 1 node and subcircuit name`, {
          line, elementIds: [rawName],
        });
      }
      const subcktName = head[head.length - 1];
      const nodes = head.slice(0, -1).map(normalizeNodeName);
      const { kv } = parseKeyValueTokens(tokens.slice(paramStart));
      return {
        kind: 'X',
        name: rawName,
        nodes,
        subcktName,
        rawParams: kv,
        line,
      };
    }

    default:
      throw new SpiceParseError(`Unsupported SPICE element "${rawName}"`, {
        line, elementIds: [rawName],
      });
  }
}

// ─── Library Section Extractor ──────────────────────────────────────────────

/**
 * Extract a named `.lib <section>` ... `.endl` block from library file text.
 * @param {string} libText
 * @param {string} section
 * @param {string} path
 */
function extractLibSection(libText, section, path) {
  const rawLines = String(libText).replace(/\r\n?/g, '\n').split('\n');
  const target = section.toLowerCase();
  let inside = false;
  const out = [];
  for (const raw of rawLines) {
    const t = raw.trim();
    const libM = /^\.lib\s+([^\s]+)\s*$/i.exec(t);
    if (libM) {
      if (libM[1].toLowerCase() === target) {
        inside = true;
      }
      continue;
    }
    if (/^\.endl\b/i.test(t)) {
      if (inside) {
        inside = false;
        break;
      }
      continue;
    }
    if (inside) out.push(raw);
  }
  if (out.length === 0) {
    throw new SpiceParseError(`Library section "${section}" not found in "${path}"`);
  }
  return out.join('\n');
}

// ─── Include / Library Expansion ────────────────────────────────────────────

/**
 * Resolve `.include` and `.lib` directives asynchronously via `includeResolver`.
 */
async function expandIncludesAsync(text, includeResolver, stack = [], from = '<root>', isRoot = true, namespaceLibraries = false) {
  const rawLines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const trimmed = raw.trim();
    if (i === 0 && isRoot && trimmed && !trimmed.startsWith('.')) {
      out.push(raw);
      continue;
    }
    if (/^\.include\b/i.test(trimmed) || /^\.inc\b/i.test(trimmed)) {
      const toks = splitSpiceTokens(stripInlineComment(trimmed));
      if (toks.length < 2) {
        throw new SpiceParseError('Missing path in .include directive', { line: i + 1 });
      }
      const incPath = toks[1].replace(/^['"]|['"]$/g, '');
      const key = `include:${incPath}`;
      if (stack.includes(key)) {
        const cycle = [...stack.slice(stack.indexOf(key)), key];
        throw new SpiceCycleError(`Circular .include detected: ${cycle.join(' -> ')}`, {
          line: i + 1,
          cycle,
        });
      }
      if (!includeResolver) {
        throw new SpiceParseError(`Cannot resolve .include "${incPath}" without includeResolver`, { line: i + 1 });
      }
      const content = await includeResolver(incPath, { kind: 'include', from });
      if (typeof content !== 'string') {
        throw new SpiceParseError(`includeResolver returned non-string for "${incPath}"`, { line: i + 1 });
      }
      const expanded = await expandIncludesAsync(content, includeResolver, [...stack, key], incPath, false, namespaceLibraries);
      out.push(expanded);
      continue;
    }

    if (/^\.lib\b/i.test(trimmed)) {
      const toks = splitSpiceTokens(stripInlineComment(trimmed));
      // `.lib <path> <section>` imports a section from an external file.
      // `.lib <section>` (1 arg) is a section definition inside a library file.
      if (toks.length >= 3) {
        const libPath = toks[1].replace(/^['"]|['"]$/g, '');
        const section = toks[2].replace(/^['"]|['"]$/g, '');
        const key = `lib:${libPath}#${section.toLowerCase()}`;
        if (stack.includes(key)) {
          const cycle = [...stack.slice(stack.indexOf(key)), key];
          throw new SpiceCycleError(`Circular .lib detected: ${cycle.join(' -> ')}`, {
            line: i + 1,
            cycle,
          });
        }
        if (!includeResolver) {
          throw new SpiceParseError(`Cannot resolve .lib "${libPath}" "${section}" without includeResolver`, { line: i + 1 });
        }
        const content = await includeResolver(libPath, { kind: 'lib', section, from });
        if (typeof content !== 'string') {
          throw new SpiceParseError(`includeResolver returned non-string for .lib "${libPath}"`, { line: i + 1 });
        }
        let sectionText = extractLibSection(content, section, libPath);
        if (namespaceLibraries) {
          sectionText = namespaceLibrarySubckts(sectionText, `${libPath}_${section}`);
        }
        const expanded = await expandIncludesAsync(sectionText, includeResolver, [...stack, key], libPath, false, namespaceLibraries);
        out.push(expanded);
        continue;
      }
    }

    out.push(raw);
  }
  return out.join('\n');
}

/**
 * Synchronous include expansion when `opts.includes` (Map/Record) or sync `opts.includeResolver` is given.
 */
function expandIncludesSync(text, syncResolver, stack = [], from = '<root>', isRoot = true, namespaceLibraries = false) {
  const rawLines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const trimmed = raw.trim();
    if (i === 0 && isRoot && trimmed && !trimmed.startsWith('.')) {
      out.push(raw);
      continue;
    }
    if (/^\.include\b/i.test(trimmed) || /^\.inc\b/i.test(trimmed)) {
      const toks = splitSpiceTokens(stripInlineComment(trimmed));
      if (toks.length < 2) {
        throw new SpiceParseError('Missing path in .include directive', { line: i + 1 });
      }
      const incPath = toks[1].replace(/^['"]|['"]$/g, '');
      const key = `include:${incPath}`;
      if (stack.includes(key)) {
        const cycle = [...stack.slice(stack.indexOf(key)), key];
        throw new SpiceCycleError(`Circular .include detected: ${cycle.join(' -> ')}`, {
          line: i + 1,
          cycle,
        });
      }
      if (!syncResolver) {
        throw new SpiceParseError(`Cannot resolve .include "${incPath}" without includes or includeResolver`, { line: i + 1 });
      }
      const content = syncResolver(incPath, { kind: 'include', from });
      if (typeof content !== 'string') {
        throw new SpiceParseError(`Unresolved .include "${incPath}"`, { line: i + 1 });
      }
      out.push(expandIncludesSync(content, syncResolver, [...stack, key], incPath, false, namespaceLibraries));
      continue;
    }
    if (/^\.lib\b/i.test(trimmed)) {
      const toks = splitSpiceTokens(stripInlineComment(trimmed));
      if (toks.length >= 3) {
        const libPath = toks[1].replace(/^['"]|['"]$/g, '');
        const section = toks[2].replace(/^['"]|['"]$/g, '');
        const key = `lib:${libPath}#${section.toLowerCase()}`;
        if (stack.includes(key)) {
          const cycle = [...stack.slice(stack.indexOf(key)), key];
          throw new SpiceCycleError(`Circular .lib detected: ${cycle.join(' -> ')}`, {
            line: i + 1,
            cycle,
          });
        }
        if (!syncResolver) {
          throw new SpiceParseError(`Cannot resolve .lib "${libPath}" "${section}" without includes or includeResolver`, { line: i + 1 });
        }
        const content = syncResolver(libPath, { kind: 'lib', section, from });
        if (typeof content !== 'string') {
          throw new SpiceParseError(`Unresolved .lib "${libPath}"`, { line: i + 1 });
        }
        let sectionText = extractLibSection(content, section, libPath);
        if (namespaceLibraries) {
          sectionText = namespaceLibrarySubckts(sectionText, `${libPath}_${section}`);
        }
        out.push(expandIncludesSync(sectionText, syncResolver, [...stack, key], libPath, false, namespaceLibraries));
        continue;
      }
    }
    out.push(raw);
  }
  return out.join('\n');
}

// ─── Core Block / Netlist Parser ────────────────────────────────────────────

/**
 * Parse a block of preprocessed lines (either top-level or inside a `.subckt`).
 */
function parseBlock(lines, startIdx = 0, isSubckt = false) {
  /** @type {Array<object>} */
  const rawElements = [];
  /** @type {Map<string, string>} */
  const rawParams = new Map();
  /** @type {Map<string, number>} */
  const paramLines = new Map();
  /** @type {Map<string, object>} */
  const models = new Map();
  /** @type {Map<string, object>} */
  const subckts = new Map();
  /** @type {Array<object>} */
  const analyses = [];
  /** @type {Array<object>} */
  const measures = [];
  /** @type {Record<string, string|number>} */
  const options = {};

  let i = startIdx;
  while (i < lines.length) {
    const { line, text } = lines[i];
    const tokens = splitSpiceTokens(text);
    if (tokens.length === 0) { i++; continue; }

    const head = tokens[0];
    if (head.startsWith('.')) {
      const cmd = head.toLowerCase();

      if (cmd === '.ends') {
        if (!isSubckt) {
          throw new SpiceParseError('Unexpected .ends outside .subckt', { line });
        }
        return {
          nextIdx: i + 1,
          rawElements,
          rawParams,
          paramLines,
          models,
          subckts,
          analyses,
          measures,
          options,
        };
      }

      if (cmd === '.subckt') {
        if (tokens.length < 3) {
          throw new SpiceParseError('.subckt requires a name and at least one port', { line });
        }
        const subName = tokens[1];
        let paramStart = tokens.length;
        for (let k = 2; k < tokens.length; k++) {
          if (/^params:$/i.test(tokens[k]) || tokens[k].includes('=')) {
            paramStart = k;
            break;
          }
        }
        const ports = tokens.slice(2, paramStart).map(normalizeNodeName);
        const { kv: defaultParams } = parseKeyValueTokens(tokens.slice(paramStart));
        const body = parseBlock(lines, i + 1, true);
        subckts.set(subName.toLowerCase(), {
          name: subName,
          ports,
          defaultParams,
          body,
          line,
        });
        i = body.nextIdx;
        continue;
      }

      if (cmd === '.param') {
        const { kv } = parseKeyValueTokens(tokens.slice(1));
        for (const [k, v] of kv) {
          rawParams.set(k, v);
          paramLines.set(k, line);
        }
        i++;
        continue;
      }

      if (cmd === '.model') {
        if (tokens.length < 3) {
          throw new SpiceParseError('.model requires name and type', { line });
        }
        const name = tokens[1];
        // Handle `.model DMOD D(IS=1e-14 N=1)` where type and `(` are glued together
        let typeTok = tokens[2];
        let restTokens = tokens.slice(3);
        const parenIdx = typeTok.indexOf('(');
        if (parenIdx > 0) {
          const glued = typeTok.slice(parenIdx);
          typeTok = typeTok.slice(0, parenIdx);
          restTokens = [glued, ...restTokens];
        }
        const { kv, positional } = parseKeyValueTokens(restTokens);
        models.set(name.toLowerCase(), {
          name,
          type: typeTok.toUpperCase(),
          flags: positional.map((p) => p.toLowerCase()),
          rawParams: kv,
          params: {},
          line,
        });
        i++;
        continue;
      }

      if (cmd === '.op') {
        analyses.push({ type: 'op', line });
        i++;
        continue;
      }

      if (cmd === '.dc') {
        if (tokens.length < 5) {
          throw new SpiceParseError('.dc requires source, start, stop, step', { line });
        }
        analyses.push({
          type: 'dc',
          source: tokens[1],
          startRaw: tokens[2],
          stopRaw: tokens[3],
          stepRaw: tokens[4],
          line,
        });
        i++;
        continue;
      }

      if (cmd === '.tran') {
        if (tokens.length < 3) {
          throw new SpiceParseError('.tran requires tstep and tstop', { line });
        }
        const uic = tokens.some((t) => t.toLowerCase() === 'uic');
        const numeric = tokens.slice(1).filter((t) => t.toLowerCase() !== 'uic');
        analyses.push({
          type: 'tran',
          tstepRaw: numeric[0],
          tstopRaw: numeric[1],
          tstartRaw: numeric[2] ?? '0',
          tmaxRaw: numeric[3] ?? null,
          uic,
          line,
        });
        i++;
        continue;
      }

      if (cmd === '.ac') {
        if (tokens.length < 5) {
          throw new SpiceParseError('.ac requires sweep type (dec|oct|lin), npoints, fstart, fstop', { line });
        }
        const sweepType = tokens[1].toLowerCase();
        if (!['dec', 'oct', 'lin'].includes(sweepType)) {
          throw new SpiceParseError(`Unsupported .ac sweep type "${tokens[1]}" (expected dec, oct, or lin)`, { line });
        }
        analyses.push({
          type: 'ac',
          sweepType,
          pointsRaw: tokens[2],
          fstartRaw: tokens[3],
          fstopRaw: tokens[4],
          line,
        });
        i++;
        continue;
      }

      if (cmd === '.noise') {
        if (tokens.length < 7) {
          throw new SpiceParseError('.noise requires output, source, sweep type (dec|oct|lin), npoints, fstart, fstop', { line });
        }
        const match = tokens[1].match(/^v\(([^(),]+)(?:,([^()]+))?\)$/i);
        if (!match) {
          throw new SpiceParseError(`Unsupported .noise output "${tokens[1]}" (expected V(node[,ref]))`, { line });
        }
        const sweepType = tokens[3].toLowerCase();
        if (!['dec', 'oct', 'lin'].includes(sweepType)) {
          throw new SpiceParseError(`Unsupported .noise sweep type "${tokens[3]}" (expected dec, oct, or lin)`, { line });
        }
        analyses.push({
          type: 'noise',
          outputRaw: match[1],
          refRaw: match[2] ?? '0',
          source: tokens[2],
          sweepType,
          pointsRaw: tokens[4],
          fstartRaw: tokens[5],
          fstopRaw: tokens[6],
          ptsPerSummaryRaw: tokens[7] ?? null,
          line,
        });
        i++;
        continue;
      }

      if (cmd === '.pz') {
        if (tokens.length < 7) {
          throw new SpiceParseError('.pz requires in+, in-, out+, out-, vol|cur and pol|zer|pz', { line });
        }
        const outputMode = tokens[5].toLowerCase();
        if (outputMode !== 'vol' && outputMode !== 'cur') {
          throw new SpiceParseError(`Unsupported .pz output mode "${tokens[5]}" (expected vol or cur)`, { line });
        }
        const mode = tokens[6].toLowerCase();
        if (!['pol', 'zer', 'pz'].includes(mode)) {
          throw new SpiceParseError(`Unsupported .pz analysis type "${tokens[6]}" (expected pol, zer, or pz)`, { line });
        }
        analyses.push({
          type: 'pz',
          inputPosRaw: tokens[1],
          inputNegRaw: tokens[2],
          outputPosRaw: tokens[3],
          outputNegRaw: tokens[4],
          outputMode,
          mode,
          line,
        });
        i++;
        continue;
      }

      if (cmd === '.tf') {
        if (tokens.length < 3) {
          throw new SpiceParseError('.tf requires an output variable and an input source', { line });
        }
        const output = parseOutputVariable(tokens[1], line, '.tf output');
        analyses.push({
          type: 'tf',
          output,
          source: tokens[2],
          line,
        });
        i++;
        continue;
      }

      if (cmd === '.sens') {
        if (tokens.length < 2) {
          throw new SpiceParseError('.sens requires an output variable', { line });
        }
        const mode = (tokens[2] ?? 'dc').toLowerCase();
        if (mode === 'ac') {
          throw new SpiceParseError('.sens AC sensitivity is not supported (only DC sensitivity)', { line });
        }
        if (mode !== 'dc') {
          throw new SpiceParseError(`Unsupported .sens mode "${tokens[2]}" (expected dc)`, { line });
        }
        if (tokens.length > 3) {
          throw new SpiceParseError('.sens accepts a single output variable and optional dc mode', { line });
        }
        const output = parseOutputVariable(tokens[1], line, '.sens output');
        analyses.push({
          type: 'sens',
          output,
          mode: 'dc',
          line,
        });
        i++;
        continue;
      }

      if (cmd === '.four') {
        if (tokens.length < 3) {
          throw new SpiceParseError('.four requires a frequency and at least one output variable', { line });
        }
        const outputs = tokens.slice(2).map((t, idx) => parseOutputVariable(t, line, `.four output ${idx + 1}`));
        analyses.push({
          type: 'four',
          frequencyRaw: tokens[1],
          outputs,
          line,
        });
        i++;
        continue;
      }

      if (cmd === '.stb' || cmd === '.loopgain' || cmd === '.stability') {
        const { kv, positional } = parseKeyValueTokens(tokens.slice(1));
        const rawOpts = Object.fromEntries(kv);
        let element = rawOpts.element ?? rawOpts.probe ?? rawOpts.probeelement ?? null;
        let terminal = rawOpts.terminal ?? rawOpts.probeterminal ?? null;
        let method = rawOpts.method ?? rawOpts.analysis ?? null;
        let sweepType = rawOpts.sweeptype ?? rawOpts.sweep ?? null;
        const numbers = [];
        for (const tok of positional) {
          const low = tok.toLowerCase();
          if (['dec', 'oct', 'lin'].includes(low) && sweepType === null) {
            sweepType = low;
            continue;
          }
          if (element === null && !/^[+-]?(?:\d|\.\d|\{)/.test(tok)) {
            element = tok;
            continue;
          }
          numbers.push(tok);
        }
        let pointsRaw = rawOpts.points ?? rawOpts.npoints ?? null;
        let fstartRaw = rawOpts.fstart ?? rawOpts.start ?? null;
        let fstopRaw = rawOpts.fstop ?? rawOpts.stop ?? null;
        if (numbers.length >= 3) {
          if (pointsRaw === null) pointsRaw = numbers[0];
          if (fstartRaw === null) fstartRaw = numbers[1];
          if (fstopRaw === null) fstopRaw = numbers[2];
        } else if (numbers.length === 2) {
          if (fstartRaw === null) fstartRaw = numbers[0];
          if (fstopRaw === null) fstopRaw = numbers[1];
        } else if (numbers.length === 1 && pointsRaw === null) {
          pointsRaw = numbers[0];
        }
        analyses.push({
          type: 'stability',
          directive: cmd.slice(1),
          element,
          terminal,
          method: method === null ? null : String(method).toLowerCase(),
          sweepType: sweepType === null ? 'dec' : String(sweepType).toLowerCase(),
          pointsRaw,
          fstartRaw,
          fstopRaw,
          line,
        });
        i++;
        continue;
      }

      if (cmd === '.measure' || cmd === '.meas') {
        measures.push(parseMeasureDirective(tokens, line));
        i++;
        continue;
      }

      if (cmd === '.options' || cmd === '.option') {
        const { kv, positional } = parseKeyValueTokens(tokens.slice(1));
        for (const [k, v] of kv) options[k] = v;
        for (const p of positional) options[p.toLowerCase()] = true;
        i++;
        continue;
      }

      if (cmd === '.print' || cmd === '.plot' || cmd === '.probe' || cmd === '.save'
          || cmd === '.ic' || cmd === '.nodeset' || cmd === '.temp' || cmd === '.title'
          || cmd === '.global' || cmd === '.control' || cmd === '.endc') {
        // Recognized non-fatal SPICE directives (stored or ignored safely)
        i++;
        continue;
      }

      throw new SpiceParseError(`Unsupported SPICE directive "${head}"`, { line });
    }

    // Element line (defer parameter evaluation until block params are resolved)
    rawElements.push({ tokens, line });
    i++;
  }

  if (isSubckt) {
    throw new SpiceParseError('Unterminated .subckt block (missing .ends)', {
      line: lines[startIdx - 1]?.line ?? null,
    });
  }

  return {
    nextIdx: i,
    rawElements,
    rawParams,
    paramLines,
    models,
    subckts,
    analyses,
    measures,
    options,
  };
}

// ─── Subcircuit Flattening & Evaluation ─────────────────────────────────────

function evaluateModels(modelMap, resolvedParams) {
  const out = new Map();
  for (const [key, m] of modelMap) {
    const evalParams = {};
    for (const [pk, pv] of m.rawParams) {
      const v = tryEvalExpr(pv, resolvedParams);
      evalParams[pk] = v !== null ? v : pv;
    }
    const flags = m.flags ?? [];
    if (m.type === 'VDMOS') {
      if (flags.includes('pchan') || evalParams.pchan === true || String(evalParams.channel ?? '').toLowerCase() === 'pchan') {
        evalParams.channel = 'pchan';
      } else if (!evalParams.channel) {
        evalParams.channel = 'nchan';
      }
    }
    out.set(key, {
      name: m.name,
      type: m.type,
      flags,
      params: evalParams,
      line: m.line,
    });
  }
  return out;
}

function resolveElementParams(el, resolvedParams) {
  if (el.rawParams instanceof Map) {
    const evaluated = {};
    for (const [k, v] of el.rawParams) {
      evaluated[k] = evaluateSpiceExpr(v, resolvedParams, el.line);
    }
    return { ...el, params: evaluated };
  }
  return el;
}

/**
 * Flatten all `X` subcircuit instances recursively into a flat list of primitive
 * elements, preserving scoped node names and checking for recursive `.subckt` cycles.
 */
function flattenBlock(block, scopeParams, scopeSubckts, scopeModels, opts = {}) {
  const {
    prefix = '',
    portMap = null,
    activeSubckts = [],
    allowUnknownSubckt = false,
  } = opts;

  const resolvedParams = resolveParamMap(block.rawParams, scopeParams, block.paramLines);
  const localModels = evaluateModels(block.models, resolvedParams);
  const mergedModels = new Map([...scopeModels, ...localModels]);
  const mergedSubckts = new Map([...scopeSubckts, ...block.subckts]);

  const mapNode = (node) => {
    if (node === '0') return '0';
    if (portMap && portMap.has(node)) return portMap.get(node);
    return prefix ? `${prefix}.${node}` : node;
  };

  const mapName = (name) => (prefix ? `${prefix}.${name}` : name);

  /** @type {Array<object>} */
  const elements = [];
  /** @type {Array<object>} */
  const rawInstances = [];
  /** @type {Array<{ name: string, subcktName: string, line: number }>} */
  const unknownSubckts = [];

  for (const { tokens, line } of block.rawElements) {
    const parsed = parseElementLine(tokens, line, resolvedParams);

    if (parsed.kind === 'X') {
      const subKey = parsed.subcktName.toLowerCase();
      const subDef = mergedSubckts.get(subKey);
      const instName = mapName(parsed.name);
      const mappedNodes = parsed.nodes.map(mapNode);
      rawInstances.push({ ...parsed, name: instName, nodes: mappedNodes });

      if (!subDef) {
        if (allowUnknownSubckt) {
          unknownSubckts.push({ name: instName, subcktName: parsed.subcktName, line });
          continue;
        }
        throw new SpiceParseError(
          `Unknown subcircuit "${parsed.subcktName}" referenced by "${instName}"`,
          { line, elementIds: [instName] },
        );
      }
      if (activeSubckts.includes(subKey)) {
        const cycle = [...activeSubckts.slice(activeSubckts.indexOf(subKey)), subKey];
        throw new SpiceCycleError(
          `Recursive .subckt instantiation detected: ${cycle.join(' -> ')}`,
          { line, elementIds: [instName], cycle },
        );
      }
      if (mappedNodes.length !== subDef.ports.length) {
        throw new SpiceParseError(
          `Subcircuit "${subDef.name}" expects ${subDef.ports.length} ports, got ${mappedNodes.length} in "${instName}"`,
          { line, elementIds: [instName], nodeIds: mappedNodes },
        );
      }

      const childPortMap = new Map();
      for (let p = 0; p < subDef.ports.length; p++) {
        childPortMap.set(subDef.ports[p], mappedNodes[p]);
      }

      // Evaluate subcircuit defaults + instance overrides in caller scope
      const subParamRaw = new Map(subDef.defaultParams);
      for (const [k, v] of parsed.rawParams) {
        subParamRaw.set(k, v);
      }
      const childScopeParams = resolveParamMap(subParamRaw, resolvedParams);

      const child = flattenBlock(subDef.body, childScopeParams, mergedSubckts, mergedModels, {
        prefix: instName,
        portMap: childPortMap,
        activeSubckts: [...activeSubckts, subKey],
        allowUnknownSubckt,
      });
      elements.push(...child.elements);
      unknownSubckts.push(...child.unknownSubckts);
      for (const [mk, mv] of child.models) {
        if (!mergedModels.has(mk)) mergedModels.set(mk, mv);
      }
      continue;
    }

    const mapped = resolveElementParams(parsed, resolvedParams);
    mapped.name = mapName(mapped.name);
    mapped.nodes = mapped.nodes.map(mapNode);
    if (mapped.vctrl) {
      mapped.vctrl = mapName(mapped.vctrl);
    }
    elements.push(mapped);
  }

  return {
    elements,
    rawInstances,
    unknownSubckts,
    params: resolvedParams,
    models: mergedModels,
    subckts: mergedSubckts,
  };
}

function finalizeParsedNetlist(title, topBlock, opts = {}) {
  const flat = flattenBlock(topBlock, new Map(), new Map(), new Map(), {
    allowUnknownSubckt: Boolean(opts.allowUnknownSubckt),
  });

  // Evaluate analysis numeric parameters against top-level params
  const analyses = topBlock.analyses.map((a) => {
    if (a.type === 'op') return a;
    if (a.type === 'dc') {
      return {
        type: 'dc',
        source: a.source,
        start: evaluateSpiceExpr(a.startRaw, flat.params, a.line),
        stop: evaluateSpiceExpr(a.stopRaw, flat.params, a.line),
        step: evaluateSpiceExpr(a.stepRaw, flat.params, a.line),
        line: a.line,
      };
    }
    if (a.type === 'tran') {
      return {
        type: 'tran',
        tstep: evaluateSpiceExpr(a.tstepRaw, flat.params, a.line),
        tstop: evaluateSpiceExpr(a.tstopRaw, flat.params, a.line),
        tstart: evaluateSpiceExpr(a.tstartRaw, flat.params, a.line),
        tmax: a.tmaxRaw !== null ? evaluateSpiceExpr(a.tmaxRaw, flat.params, a.line) : null,
        uic: a.uic,
        line: a.line,
      };
    }
    if (a.type === 'ac') {
      return {
        type: 'ac',
        sweepType: a.sweepType,
        points: Math.round(evaluateSpiceExpr(a.pointsRaw, flat.params, a.line)),
        fstart: evaluateSpiceExpr(a.fstartRaw, flat.params, a.line),
        fstop: evaluateSpiceExpr(a.fstopRaw, flat.params, a.line),
        line: a.line,
      };
    }
    if (a.type === 'noise') {
      return {
        type: 'noise',
        output: normalizeNodeName(a.outputRaw),
        reference: normalizeNodeName(a.refRaw),
        source: a.source,
        sweepType: a.sweepType,
        points: Math.round(evaluateSpiceExpr(a.pointsRaw, flat.params, a.line)),
        fstart: evaluateSpiceExpr(a.fstartRaw, flat.params, a.line),
        fstop: evaluateSpiceExpr(a.fstopRaw, flat.params, a.line),
        ptsPerSummary: a.ptsPerSummaryRaw !== null
          ? Math.round(evaluateSpiceExpr(a.ptsPerSummaryRaw, flat.params, a.line))
          : null,
        line: a.line,
      };
    }
    if (a.type === 'pz') {
      return {
        type: 'pz',
        inputPos: normalizeNodeName(a.inputPosRaw),
        inputNeg: normalizeNodeName(a.inputNegRaw),
        outputPos: normalizeNodeName(a.outputPosRaw),
        outputNeg: normalizeNodeName(a.outputNegRaw),
        outputMode: a.outputMode,
        mode: a.mode,
        line: a.line,
      };
    }
    if (a.type === 'tf') {
      const output = finalizeOutputVariable(a.output, flat.params, a.line, '.tf output');
      return {
        type: 'tf',
        output,
        outputLabel: output.label,
        source: a.source,
        line: a.line,
      };
    }
    if (a.type === 'sens') {
      const output = finalizeOutputVariable(a.output, flat.params, a.line, '.sens output');
      return {
        type: 'sens',
        output,
        outputLabel: output.label,
        mode: a.mode,
        line: a.line,
      };
    }
    if (a.type === 'four') {
      const outputs = a.outputs.map((o) => finalizeOutputVariable(o, flat.params, a.line, '.four output'));
      return {
        type: 'four',
        frequency: evaluateSpiceExpr(a.frequencyRaw, flat.params, a.line),
        outputs,
        line: a.line,
      };
    }
    if (a.type === 'stability') {
      const sweepType = String(a.sweepType ?? 'dec').toLowerCase();
      if (!['dec', 'oct', 'lin'].includes(sweepType)) {
        throw new SpiceParseError(`Unsupported .${a.directive} sweep type "${a.sweepType}" (expected dec, oct, or lin)`, { line: a.line });
      }
      const method = a.method === null ? 'tian' : String(a.method).toLowerCase();
      if (!['tian', 'middlebrook', 'mb'].includes(method)) {
        throw new SpiceParseError(`Unsupported stability method "${a.method}" (expected tian or middlebrook)`, { line: a.line });
      }
      const points = a.pointsRaw === null ? 100 : Math.round(evaluateSpiceExpr(a.pointsRaw, flat.params, a.line));
      const fstart = a.fstartRaw === null ? 1 : evaluateSpiceExpr(a.fstartRaw, flat.params, a.line);
      const fstop = a.fstopRaw === null ? 1e7 : evaluateSpiceExpr(a.fstopRaw, flat.params, a.line);
      return {
        type: 'stability',
        directive: a.directive,
        element: a.element,
        terminal: a.terminal,
        method: method === 'mb' ? 'middlebrook' : method,
        sweepType,
        points,
        fstart,
        fstop,
        line: a.line,
      };
    }
    return a;
  });

  // Evaluate options that look numeric
  const options = {};
  for (const [k, v] of Object.entries(topBlock.options)) {
    if (typeof v === 'string') {
      const n = tryEvalExpr(v, flat.params);
      options[k] = n !== null ? n : v;
    } else {
      options[k] = v;
    }
  }

  // Collect all unique node names
  const nodeSet = new Set();
  for (const el of flat.elements) {
    for (const n of el.nodes) nodeSet.add(n);
  }

  return {
    title,
    elements: flat.elements,
    nodes: [...nodeSet],
    params: Object.fromEntries(flat.params),
    models: flat.models,
    subckts: flat.subckts,
    analyses,
    measures: topBlock.measures,
    options,
    unknownSubckts: flat.unknownSubckts,
  };
}

// ─── Public Parse Entrypoints ───────────────────────────────────────────────

/**
 * Parse a SPICE3 netlist synchronously.
 *
 * @param {string} text
 * @param {object} [opts]
 * @param {boolean} [opts.hasTitle]
 * @param {boolean} [opts.allowUnknownSubckt=false]
 * @param {Map<string, string>|Record<string, string>} [opts.includes]
 * @param {(path: string, ctx: { kind: 'include'|'lib', section?: string, from: string }) => string} [opts.includeResolver]
 */
export function parseSpiceNetlist(text, opts = {}) {
  let syncResolver = opts.includeResolver ?? null;
  if (!syncResolver && opts.includes) {
    const map = opts.includes instanceof Map ? opts.includes : new Map(Object.entries(opts.includes));
    syncResolver = (p) => map.get(p);
  }
  const expanded = expandIncludesSync(text, syncResolver, [], '<root>', true, Boolean(opts.namespaceLibraries));
  const { title, lines } = preprocessLines(expanded, opts);
  const topBlock = parseBlock(lines, 0, false);
  return finalizeParsedNetlist(title, topBlock, opts);
}

/**
 * Parse a SPICE3 netlist asynchronously with `.include` and `.lib`/`.endl`
 * resolution via a platform-agnostic `includeResolver` callback.
 *
 * @param {string} text
 * @param {object} [opts]
 * @param {(path: string, ctx: { kind: 'include'|'lib', section?: string, from: string }) => Promise<string>|string} [opts.includeResolver]
 * @param {boolean} [opts.hasTitle]
 * @param {boolean} [opts.allowUnknownSubckt=false]
 */
export async function parseSpiceNetlistAsync(text, opts = {}) {
  const expanded = await expandIncludesAsync(text, opts.includeResolver ?? null, [], '<root>', true, Boolean(opts.namespaceLibraries));
  const { title, lines } = preprocessLines(expanded, opts);
  const topBlock = parseBlock(lines, 0, false);
  return finalizeParsedNetlist(title, topBlock, opts);
}

// ─── Programmatic SpiceCircuit Builder ──────────────────────────────────────

function formatParamsObj(obj) {
  if (!obj) return '';
  const parts = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    parts.push(`${k}=${v}`);
  }
  return parts.length ? ' ' + parts.join(' ') : '';
}

function formatSourceValue(spec) {
  if (typeof spec === 'number' || typeof spec === 'string') return String(spec);
  if (!spec || typeof spec !== 'object') return '0';
  const chunks = [];
  if (spec.dc !== undefined) chunks.push(`DC ${spec.dc}`);
  if (spec.ac !== undefined) {
    if (typeof spec.ac === 'number') chunks.push(`AC ${spec.ac}`);
    else chunks.push(`AC ${spec.ac.mag ?? 1} ${spec.ac.phase ?? 0}`);
  }
  if (spec.sin) {
    const s = spec.sin;
    chunks.push(`SIN(${s.offset ?? 0} ${s.amplitude ?? 1} ${s.freq ?? 1000} ${s.td ?? 0} ${s.theta ?? 0} ${s.phase ?? 0})`);
  } else if (spec.pulse) {
    const p = spec.pulse;
    chunks.push(`PULSE(${p.v1 ?? 0} ${p.v2 ?? 5} ${p.td ?? 0} ${p.tr ?? '1n'} ${p.tf ?? '1n'} ${p.pw ?? '1m'} ${p.per ?? '2m'})`);
  } else if (spec.exp) {
    const e = spec.exp;
    chunks.push(`EXP(${e.v1 ?? 0} ${e.v2 ?? 5} ${e.td1 ?? 0} ${e.tau1 ?? '1m'} ${e.td2 ?? '5m'} ${e.tau2 ?? '1m'})`);
  } else if (spec.pwl) {
    const flat = spec.pwl.map(([t, v]) => `${t} ${v}`).join(' ');
    chunks.push(`PWL(${flat})`);
  }
  return chunks.join(' ') || '0';
}

/**
 * Fluent programmatic SPICE3 circuit builder.
 *
 * Example:
 * ```js
 * const deck = new SpiceCircuit('RC Lowpass')
 *   .vsource('V1', 'in', '0', { dc: 5, ac: 1 })
 *   .resistor('R1', 'in', 'out', '1k')
 *   .capacitor('C1', 'out', '0', '100n')
 *   .ac('dec', 10, 10, '100k')
 *   .toNetlist();
 * ```
 */
export class SpiceCircuit {
  constructor(title = 'cw-board SPICE circuit') {
    this.title = title;
    /** @type {string[]} */
    this._lines = [];
  }

  raw(line) {
    this._lines.push(String(line));
    return this;
  }

  param(name, value) {
    this._lines.push(`.param ${name}=${value}`);
    return this;
  }

  include(path) {
    this._lines.push(`.include "${path}"`);
    return this;
  }

  lib(path, section) {
    this._lines.push(section ? `.lib "${path}" ${section}` : `.lib "${path}"`);
    return this;
  }

  model(name, type, params = {}) {
    this._lines.push(`.model ${name} ${type}(${formatParamsObj(params).trim()})`);
    return this;
  }

  resistor(id, n1, n2, value) {
    const name = /^r/i.test(id) ? id : `R${id}`;
    this._lines.push(`${name} ${n1} ${n2} ${value}`);
    return this;
  }

  capacitor(id, n1, n2, value, opts = {}) {
    const name = /^c/i.test(id) ? id : `C${id}`;
    const ic = opts.ic !== undefined ? ` IC=${opts.ic}` : '';
    this._lines.push(`${name} ${n1} ${n2} ${value}${ic}`);
    return this;
  }

  inductor(id, n1, n2, value, opts = {}) {
    const name = /^l/i.test(id) ? id : `L${id}`;
    const ic = opts.ic !== undefined ? ` IC=${opts.ic}` : '';
    this._lines.push(`${name} ${n1} ${n2} ${value}${ic}`);
    return this;
  }

  vsource(id, np, nn, spec = 0) {
    const name = /^v/i.test(id) ? id : `V${id}`;
    this._lines.push(`${name} ${np} ${nn} ${formatSourceValue(spec)}`);
    return this;
  }

  isource(id, np, nn, spec = 0) {
    const name = /^i/i.test(id) ? id : `I${id}`;
    this._lines.push(`${name} ${np} ${nn} ${formatSourceValue(spec)}`);
    return this;
  }

  diode(id, anode, cathode, model, opts = {}) {
    const name = /^d/i.test(id) ? id : `D${id}`;
    this._lines.push(`${name} ${anode} ${cathode} ${model}${formatParamsObj(opts)}`);
    return this;
  }

  bjt(id, collector, base, emitter, model, opts = {}) {
    const name = /^q/i.test(id) ? id : `Q${id}`;
    this._lines.push(`${name} ${collector} ${base} ${emitter} ${model}${formatParamsObj(opts)}`);
    return this;
  }

  mosfet(id, drain, gate, source, bulk, model, opts = {}) {
    const name = /^m/i.test(id) ? id : `M${id}`;
    this._lines.push(`${name} ${drain} ${gate} ${source} ${bulk} ${model}${formatParamsObj(opts)}`);
    return this;
  }

  vcvs(id, np, nn, ncp, ncn, gain) {
    const name = /^e/i.test(id) ? id : `E${id}`;
    this._lines.push(`${name} ${np} ${nn} ${ncp} ${ncn} ${gain}`);
    return this;
  }

  vccs(id, np, nn, ncp, ncn, gm) {
    const name = /^g/i.test(id) ? id : `G${id}`;
    this._lines.push(`${name} ${np} ${nn} ${ncp} ${ncn} ${gm}`);
    return this;
  }

  ccvs(id, np, nn, vctrl, rm) {
    const name = /^h/i.test(id) ? id : `H${id}`;
    this._lines.push(`${name} ${np} ${nn} ${vctrl} ${rm}`);
    return this;
  }

  cccs(id, np, nn, vctrl, gain) {
    const name = /^f/i.test(id) ? id : `F${id}`;
    this._lines.push(`${name} ${np} ${nn} ${vctrl} ${gain}`);
    return this;
  }

  subckt(name, ports, bodyFn, defaults = {}) {
    const sub = new SpiceCircuit('');
    bodyFn(sub);
    const defs = Object.keys(defaults).length ? ` params:${formatParamsObj(defaults)}` : '';
    this._lines.push(`.subckt ${name} ${ports.join(' ')}${defs}`);
    this._lines.push(...sub._lines);
    this._lines.push(`.ends ${name}`);
    return this;
  }

  instance(id, nodes, subcktName, params = {}) {
    const name = /^x/i.test(id) ? id : `X${id}`;
    this._lines.push(`${name} ${nodes.join(' ')} ${subcktName}${formatParamsObj(params)}`);
    return this;
  }

  op() {
    this._lines.push('.op');
    return this;
  }

  dc(source, start, stop, step) {
    this._lines.push(`.dc ${source} ${start} ${stop} ${step}`);
    return this;
  }

  tran(tstep, tstop, opts = {}) {
    const parts = ['.tran', tstep, tstop];
    if (opts.tstart !== undefined) parts.push(opts.tstart);
    if (opts.tmax !== undefined) parts.push(opts.tmax);
    if (opts.uic) parts.push('uic');
    this._lines.push(parts.join(' '));
    return this;
  }

  ac(sweepType, points, fstart, fstop) {
    this._lines.push(`.ac ${sweepType} ${points} ${fstart} ${fstop}`);
    return this;
  }

  noise(output, source, sweepType, points, fstart, fstop, ptsPerSummary = null) {
    const out = String(output).trim().toLowerCase().startsWith('v(')
      ? output
      : `V(${output})`;
    const extra = ptsPerSummary === null ? '' : ` ${ptsPerSummary}`;
    this._lines.push(`.noise ${out} ${source} ${sweepType} ${points} ${fstart} ${fstop}${extra}`);
    return this;
  }

  pz(inputPos, inputNeg, outputPos, outputNeg, outputMode = 'vol', mode = 'pz') {
    this._lines.push(`.pz ${inputPos} ${inputNeg} ${outputPos} ${outputNeg} ${outputMode} ${mode}`);
    return this;
  }

  tf(output, inputSource) {
    const out = String(output).trim();
    const outSpec = /^[vi]\(/i.test(out) ? out : `V(${out})`;
    this._lines.push(`.tf ${outSpec} ${inputSource}`);
    return this;
  }

  sens(output, mode = 'dc') {
    const out = String(output).trim();
    const outSpec = /^[vi]\(/i.test(out) ? out : `V(${out})`;
    const suffix = mode === undefined || mode === null || String(mode).toLowerCase() === 'dc'
      ? ' dc' : ` ${mode}`;
    this._lines.push(`.sens ${outSpec}${suffix}`);
    return this;
  }

  four(frequency, ...outputs) {
    const list = outputs.length === 1 && Array.isArray(outputs[0]) ? outputs[0] : outputs;
    const specs = list.map((o) => {
      const out = String(o).trim();
      return /^[vi]\(/i.test(out) ? out : `V(${out})`;
    });
    if (specs.length === 0) throw new Error('.four requires at least one output variable');
    this._lines.push(`.four ${frequency} ${specs.join(' ')}`);
    return this;
  }

  stability(spec = {}) {
    if (typeof spec === 'string') spec = { element: spec };
    const sweepType = spec.sweepType ?? spec.sweep ?? 'dec';
    const points = spec.points ?? spec.npoints ?? 100;
    const fstart = spec.fstart ?? 1;
    const fstop = spec.fstop ?? 1e7;
    const opts = [];
    if (spec.element) opts.push(`element=${spec.element}`);
    if (spec.terminal) opts.push(`terminal=${spec.terminal}`);
    if (spec.method) opts.push(`method=${spec.method}`);
    this._lines.push(`.stb ${sweepType} ${points} ${fstart} ${fstop}${opts.length ? ` ${opts.join(' ')}` : ''}`);
    return this;
  }

  loopGain(spec = {}) {
    return this.stability(spec);
  }

  loopgain(spec = {}) {
    return this.stability(spec);
  }

  stb(spec = {}) {
    return this.stability(spec);
  }

  measure(spec) {
    this._lines.push(`.meas ${spec}`);
    return this;
  }

  option(key, value) {
    this._lines.push(value === true ? `.options ${key}` : `.options ${key}=${value}`);
    return this;
  }

  toNetlist() {
    return [this.title, ...this._lines, '.end'].join('\n');
  }

  parse(opts = {}) {
    return parseSpiceNetlist(this.toNetlist(), opts);
  }
}
