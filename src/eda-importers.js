// SPDX-License-Identifier: MPL-2.0
/**
 * EDA Schematic Importers (`EDA-IMPORTERS`).
 *
 * Clean-room, zero-dependency, browser- and Node-safe schematic importers for:
 *   1. KiCad `.kicad_sch` S-expression schematics (`importKicadSchematic`)
 *   2. Standard SPICE `.asc` schematics (`importAscSchematic`)
 *   3. Unified auto-detecting entry point (`importEdaSchematic`)
 *
 * Every importer emits cw-board `{ parts, nets }` alongside a deterministic
 * per-part audit report:
 *   `{ format, parts, nets, report: { matched, approximated, unsupported } }`
 *
 * No symbol is ever silently dropped: every instantiated symbol is recorded in
 * exactly one of `report.matched`, `report.approximated`, or `report.unsupported`.
 *
 * Runtime-agnostic (no `node:` imports) so it works in both browser and Node.
 *
 * @module
 */

// ─── Shared utilities ──────────────────────────────────────────────────────

/**
 * Parse an engineering/SI numeric value string such as `"10k"`, `"4k7"`,
 * `"100n"`, `"10u"`, `"4.7uF"`, `"330R"`, `"1Meg"`, `"5V"`, `"3.3V"`.
 *
 * @param {string | number | undefined | null} raw
 * @param {number} [fallback=NaN]
 * @returns {number}
 */
function parseEngineeringValue(raw, fallback = NaN) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : fallback;
  if (raw === undefined || raw === null) return fallback;
  let s = String(raw).trim();
  if (!s) return fallback;

  // Strip surrounding quotes if present
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }

  // Handle "DC 5V" / "DC=5" style SPICE source values
  const dcMatch = s.match(/^dc\s*=?\s*([+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?\s*[a-zµΩ]*)/i);
  if (dcMatch) s = dcMatch[1].trim();

  // European / RKM notation: 4k7 -> 4.7k, 2R2 -> 2.2, 1M5 -> 1.5M, 4u7 -> 4.7u
  const rkmMatch = s.match(/^([+-]?\d+)([pnumkMGR])(\d+)(?:[Ωa-zA-Z]*)$/);
  if (rkmMatch) {
    const [, whole, multChar, frac] = rkmMatch;
    const base = Number(`${whole}.${frac}`);
    const mult = multiplierFor(multChar);
    if (Number.isFinite(base) && mult !== null) return base * mult;
  }

  // Standard number + optional SI prefix + optional unit (Ohm, Ω, F, H, V, A, Hz)
  const stdMatch = s.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(meg|mohm|[fpnumµukMGT])?(?:ohms?|ohm|Ω|r|f|h|v|a|hz)?$/i);
  if (stdMatch) {
    const base = Number(stdMatch[1]);
    const prefix = stdMatch[2] || '';
    if (!prefix) return Number.isFinite(base) ? base : fallback;
    const mult = multiplierFor(prefix);
    if (Number.isFinite(base) && mult !== null) return base * mult;
  }

  const plain = Number(s);
  return Number.isFinite(plain) ? plain : fallback;
}

/**
 * @param {string} prefix
 * @returns {number | null}
 */
function multiplierFor(prefix) {
  if (!prefix) return 1;
  const lower = prefix.toLowerCase();
  if (lower === 'meg') return 1e6;
  if (lower === 'mohm') return 1e-3;
  switch (prefix) {
    case 'f': return 1e-15;
    case 'p': return 1e-12;
    case 'n': return 1e-9;
    case 'u':
    case 'µ':
    case 'U': return 1e-6;
    case 'm': return 1e-3;
    case 'R':
    case 'r': return 1;
    case 'k':
    case 'K': return 1e3;
    case 'M': return 1e6;
    case 'G':
    case 'g': return 1e9;
    case 'T':
    case 't': return 1e12;
    default: return null;
  }
}

/**
 * Parse a rail voltage from a power net/symbol name such as `"+5V"`, `"+3V3"`,
 * `"+3.3V"`, `"-12V"`, `"VCC_3V3"`, `"VBUS"`.
 *
 * @param {string} name
 * @param {number} [fallback=5.0]
 * @returns {number}
 */
function parsePowerRailVoltage(name, fallback = 5.0) {
  const s = String(name || '').trim();
  // Match +3V3, 3V3, -12V5
  const rkmV = s.match(/([+-]?\d+)V(\d+)/i);
  if (rkmV) {
    const val = Number(`${rkmV[1]}.${rkmV[2]}`);
    if (Number.isFinite(val)) return val;
  }
  // Match +5V, +3.3V, 12V, -5V
  const stdV = s.match(/([+-]?\d+(?:\.\d+)?)\s*V\b/i);
  if (stdV) {
    const val = Number(stdV[1]);
    if (Number.isFinite(val)) return val;
  }
  return fallback;
}

/**
 * Parse a SPICE behavioral waveform string like `SINE(0 1 1k)` or `PULSE(0 5 0 1n 1n 500u 1m)`.
 *
 * @param {string} raw
 * @returns {{ waveform: string, dc: number, amplitude?: number, frequency?: number, raw: string } | null}
 */
function parseSpiceWaveform(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^(SINE|SIN|PULSE|PWL|EXP|SFFM)\s*\(([^)]*)\)/i);
  if (!m) return null;
  const kind = m[1].toUpperCase();
  const args = m[2].trim().split(/[\s,]+/).filter(Boolean).map(tok => parseEngineeringValue(tok));
  if (kind === 'SINE' || kind === 'SIN') {
    return {
      waveform: 'sine',
      dc: Number.isFinite(args[0]) ? args[0] : 0,
      amplitude: Number.isFinite(args[1]) ? args[1] : 1,
      frequency: Number.isFinite(args[2]) ? args[2] : 1000,
      raw: s,
    };
  }
  if (kind === 'PULSE') {
    return {
      waveform: 'pulse',
      dc: Number.isFinite(args[0]) ? args[0] : 0,
      amplitude: Number.isFinite(args[1]) ? args[1] : 5,
      raw: s,
    };
  }
  return {
    waveform: kind.toLowerCase(),
    dc: Number.isFinite(args[0]) ? args[0] : 0,
    raw: s,
  };
}

/**
 * Disjoint-set (Union-Find) for net connectivity merging.
 */
class DisjointSet {
  constructor() {
    /** @type {Map<string, string>} */
    this.parent = new Map();
  }

  add(x) {
    if (!this.parent.has(x)) this.parent.set(x, x);
    return x;
  }

  find(x) {
    if (!this.parent.has(x)) {
      this.parent.set(x, x);
      return x;
    }
    let root = x;
    while (this.parent.get(root) !== root) {
      root = this.parent.get(root);
    }
    let cur = x;
    while (cur !== root) {
      const next = this.parent.get(cur);
      this.parent.set(cur, root);
      cur = next;
    }
    return root;
  }

  union(a, b) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

/**
 * Quantized 2D point key for deterministic coordinate matching.
 *
 * @param {number} x
 * @param {number} y
 * @param {number} [precision=100]
 * @returns {string}
 */
function coordKey(x, y, precision = 100) {
  const qx = Math.round(x * precision);
  const qy = Math.round(y * precision);
  return `${qx},${qy}`;
}

/**
 * Check if point `(px, py)` lies on the closed line segment `(x1, y1)-(x2, y2)`
 * within tolerance `eps`.
 *
 * @param {number} px
 * @param {number} py
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @param {number} [eps=1e-3]
 * @returns {boolean}
 */
function pointOnSegment(px, py, x1, y1, x2, y2, eps = 1e-3) {
  const minX = Math.min(x1, x2) - eps;
  const maxX = Math.max(x1, x2) + eps;
  const minY = Math.min(y1, y2) - eps;
  const maxY = Math.max(y1, y2) + eps;
  if (px < minX || px > maxX || py < minY || py > maxY) return false;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < eps * eps) {
    return Math.hypot(px - x1, py - y1) <= eps;
  }
  const cross = Math.abs((px - x1) * dy - (py - y1) * dx);
  return cross / Math.sqrt(lenSq) <= eps;
}

/**
 * Build deterministic cw-board `Net[]` from union-find clusters, named labels,
 * and terminal bindings.
 *
 * @param {DisjointSet} uf
 * @param {Array<{ key: string, part: string, terminal: string }>} terminalBindings
 * @param {Map<string, string[]>} namesByKey
 * @returns {import('./types.js').Net[]}
 */
function buildNetsFromClusters(uf, terminalBindings, namesByKey) {
  /** @type {Map<string, Array<{ part: string, terminal: string }>>} */
  const termsByRoot = new Map();
  /** @type {Map<string, Set<string>>} */
  const namesByRoot = new Map();

  for (const [key, names] of namesByKey.entries()) {
    const root = uf.find(key);
    if (!namesByRoot.has(root)) namesByRoot.set(root, new Set());
    for (const n of names) namesByRoot.get(root).add(n);
  }

  for (const b of terminalBindings) {
    const root = uf.find(b.key);
    if (!termsByRoot.has(root)) termsByRoot.set(root, []);
    const list = termsByRoot.get(root);
    if (!list.some(t => t.part === b.part && t.terminal === b.terminal)) {
      list.push({ part: b.part, terminal: b.terminal });
    }
  }

  // Deterministic net naming: prefer explicit label (GND/0 first if present), else net_N.
  const roots = [...termsByRoot.keys()].sort();
  const usedNames = new Set();
  let autoIdx = 0;
  /** @type {import('./types.js').Net[]} */
  const nets = [];

  for (const root of roots) {
    const terminals = termsByRoot.get(root);
    if (!terminals || terminals.length === 0) continue;
    terminals.sort((a, b) => (a.part < b.part ? -1 : a.part > b.part ? 1 : a.terminal.localeCompare(b.terminal)));

    const candidateNames = namesByRoot.has(root) ? [...namesByRoot.get(root)].sort() : [];
    let chosenName = null;
    if (candidateNames.length > 0) {
      const gndName = candidateNames.find(n => /^(gnd|0)$/i.test(n));
      chosenName = gndName || candidateNames[0];
      if (usedNames.has(chosenName)) {
        let suffix = 2;
        while (usedNames.has(`${chosenName}_${suffix}`)) suffix++;
        chosenName = `${chosenName}_${suffix}`;
      }
    } else {
      while (usedNames.has(`net_${autoIdx}`)) autoIdx++;
      chosenName = `net_${autoIdx++}`;
    }
    usedNames.add(chosenName);
    nets.push({ id: chosenName, terminals });
  }

  return nets;
}

// ─── S-Expression Tokenizer & Parser (for KiCad .kicad_sch) ───────────────

/**
 * Clean-room S-expression parser for KiCad `.kicad_sch` files.
 * Returns an array of nested lists and string/atom tokens.
 *
 * @param {string} text
 * @returns {Array<any>}
 */
export function parseSExpr(text) {
  const src = String(text || '');
  const len = src.length;
  let pos = 0;

  function skipWhitespace() {
    while (pos < len) {
      const ch = src[pos];
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
        pos++;
      } else if (ch === ';') {
        // Line comment if present
        while (pos < len && src[pos] !== '\n') pos++;
      } else {
        break;
      }
    }
  }

  function readString() {
    pos++; // skip opening '"'
    let out = '';
    while (pos < len) {
      const ch = src[pos++];
      if (ch === '\\' && pos < len) {
        const next = src[pos++];
        if (next === 'n') out += '\n';
        else if (next === 'r') out += '\r';
        else if (next === 't') out += '\t';
        else out += next;
      } else if (ch === '"') {
        return out;
      } else {
        out += ch;
      }
    }
    throw new Error('Unterminated string literal in S-expression');
  }

  function readAtom() {
    const start = pos;
    while (pos < len) {
      const ch = src[pos];
      if (ch === '(' || ch === ')' || ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') break;
      pos++;
    }
    return src.slice(start, pos);
  }

  function readForm() {
    skipWhitespace();
    if (pos >= len) return undefined;
    const ch = src[pos];
    if (ch === '(') {
      pos++; // skip '('
      const list = [];
      while (true) {
        skipWhitespace();
        if (pos >= len) throw new Error('Unterminated list in S-expression');
        if (src[pos] === ')') {
          pos++; // skip ')'
          return list;
        }
        list.push(readForm());
      }
    }
    if (ch === ')') {
      throw new Error(`Unexpected ')' at position ${pos} in S-expression`);
    }
    if (ch === '"') {
      return readString();
    }
    return readAtom();
  }

  const forms = [];
  while (true) {
    skipWhitespace();
    if (pos >= len) break;
    forms.push(readForm());
  }
  return forms;
}

/**
 * Find first child list with tag `name` inside an S-expression list.
 * @param {any[]} list
 * @param {string} tag
 * @returns {any[] | null}
 */
function findChild(list, tag) {
  if (!Array.isArray(list)) return null;
  for (let i = 1; i < list.length; i++) {
    if (Array.isArray(list[i]) && list[i][0] === tag) return list[i];
  }
  return null;
}

/**
 * Find all child lists with tag `name` inside an S-expression list.
 * @param {any[]} list
 * @param {string} tag
 * @returns {any[][]}
 */
function findChildren(list, tag) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (let i = 1; i < list.length; i++) {
    if (Array.isArray(list[i]) && list[i][0] === tag) out.push(list[i]);
  }
  return out;
}

/**
 * Parse `(at x y [angle])` child from an S-expression node.
 * @param {any[]} node
 * @returns {{ x: number, y: number, angle: number } | null}
 */
function parseKicadAt(node) {
  const at = findChild(node, 'at');
  if (!at || at.length < 3) return null;
  const x = Number(at[1]);
  const y = Number(at[2]);
  const angle = at.length >= 4 ? Number(at[3]) : 0;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y, angle: Number.isFinite(angle) ? angle : 0 };
}

/**
 * Transform a KiCad library-local pin coordinate `(lx, ly)` into schematic sheet
 * coordinates given symbol placement `(sx, sy, angle)` and optional mirror.
 *
 * In KiCad `.kicad_sch`, library symbols use Y-up while the schematic sheet uses
 * Y-down, so local `ly` is negated before/after rotation.
 *
 * @param {number} lx
 * @param {number} ly
 * @param {number} sx
 * @param {number} sy
 * @param {number} angleDeg
 * @param {string | null} mirrorAxis
 * @returns {{ x: number, y: number }}
 */
function transformKicadPin(lx, ly, sx, sy, angleDeg, mirrorAxis) {
  let x = lx;
  let y = ly;
  if (mirrorAxis === 'x') y = -y;
  else if (mirrorAxis === 'y') x = -x;

  const rad = ((angleDeg || 0) * Math.PI) / 180;
  const cos = Math.round(Math.cos(rad) * 1e6) / 1e6;
  const sin = Math.round(Math.sin(rad) * 1e6) / 1e6;
  const rx = x * cos - y * sin;
  const ry = x * sin + y * cos;

  return {
    x: sx + rx,
    y: sy - ry,
  };
}

/**
 * Extract library symbol pin definitions from `(lib_symbols ...)`.
 * @param {any[]} root
 * @returns {Map<string, Array<{ number: string, name: string, x: number, y: number }>>}
 */
function extractKicadLibPins(root) {
  /** @type {Map<string, Array<{ number: string, name: string, x: number, y: number }>>} */
  const map = new Map();
  const libSymbols = findChild(root, 'lib_symbols');
  if (!libSymbols) return map;

  function collectPins(node, out) {
    if (!Array.isArray(node)) return;
    for (let i = 1; i < node.length; i++) {
      const child = node[i];
      if (!Array.isArray(child)) continue;
      if (child[0] === 'pin') {
        const at = parseKicadAt(child);
        const numNode = findChild(child, 'number');
        const nameNode = findChild(child, 'name');
        const number = numNode && numNode[1] !== undefined ? String(numNode[1]) : String(out.length + 1);
        const name = nameNode && nameNode[1] !== undefined ? String(nameNode[1]) : '';
        if (at) out.push({ number, name, x: at.x, y: at.y });
      } else if (child[0] === 'symbol') {
        collectPins(child, out);
      }
    }
  }

  for (const sym of findChildren(libSymbols, 'symbol')) {
    const libId = String(sym[1] || '');
    if (!libId) continue;
    const pins = [];
    collectPins(sym, pins);
    if (pins.length > 0) map.set(libId, pins);
  }
  return map;
}

/**
 * Fallback local pin coordinates (in KiCad library Y-up mm) for standard symbols
 * when `(lib_symbols ...)` is omitted from a compact `.kicad_sch` snippet.
 *
 * @param {string} kind
 * @param {Record<string, string>} pinNumToTerminal
 * @returns {Array<{ number: string, x: number, y: number }>}
 */
function defaultKicadLocalPins(kind, pinNumToTerminal) {
  if (kind === 'gnd' || kind === 'vcc') {
    return [{ number: '1', x: 0, y: 0 }];
  }
  if (kind === 'resistor' || kind === 'capacitor' || kind === 'inductor' || kind === 'vsource' || kind === 'isource') {
    return [
      { number: '1', x: 0, y: 3.81 },
      { number: '2', x: 0, y: -3.81 },
    ];
  }
  if (kind === 'diode' || kind === 'led' || kind === 'zener') {
    return [
      { number: '1', x: -3.81, y: 0 },
      { number: '2', x: 3.81, y: 0 },
    ];
  }
  if (kind === 'npn' || kind === 'pnp') {
    // Standard KiCad Q_NPN/Q_PNP pin coordinates by terminal role
    const rolePos = { base: { x: -5.08, y: 0 }, collector: { x: 2.54, y: 5.08 }, emitter: { x: 2.54, y: -5.08 } };
    return Object.entries(pinNumToTerminal).map(([num, term]) => ({
      number: num,
      ...(rolePos[term] || { x: 0, y: 0 }),
    }));
  }
  if (kind === 'nmos' || kind === 'pmos') {
    const rolePos = { gate: { x: -5.08, y: 0 }, drain: { x: 2.54, y: 5.08 }, source: { x: 2.54, y: -5.08 } };
    return Object.entries(pinNumToTerminal).map(([num, term]) => ({
      number: num,
      ...(rolePos[term] || { x: 0, y: 0 }),
    }));
  }
  if (kind === 'opamp') {
    return [
      { number: '1', x: 5.08, y: 0 },
      { number: '2', x: -5.08, y: -2.54 },
      { number: '3', x: -5.08, y: 2.54 },
    ];
  }
  return [];
}

/**
 * Decode 3-letter BJT pin order suffix (e.g. `Q_NPN_BCE`, `Q_PNP_CBE`).
 * @param {string} suffix
 * @returns {Record<string, string>}
 */
function decodeBjtPinOrder(suffix) {
  const letters = (suffix || 'BCE').toUpperCase();
  const map = { B: 'base', C: 'collector', E: 'emitter' };
  const result = {};
  for (let i = 0; i < 3; i++) {
    const ch = letters[i];
    if (map[ch]) result[String(i + 1)] = map[ch];
  }
  if (Object.keys(result).length < 3) {
    return { '1': 'base', '2': 'collector', '3': 'emitter' };
  }
  return result;
}

/**
 * Decode 3-letter MOSFET pin order suffix (e.g. `Q_NMOS_GSD`, `Q_PMOS_GDS`).
 * @param {string} suffix
 * @returns {Record<string, string>}
 */
function decodeMosPinOrder(suffix) {
  const letters = (suffix || 'GSD').toUpperCase();
  const map = { G: 'gate', D: 'drain', S: 'source' };
  const result = {};
  for (let i = 0; i < 3; i++) {
    const ch = letters[i];
    if (map[ch]) result[String(i + 1)] = map[ch];
  }
  if (Object.keys(result).length < 3) {
    return { '1': 'gate', '2': 'drain', '3': 'source' };
  }
  return result;
}

/**
 * Map a KiCad `lib_id` and `value` to a cw-board part specification + audit status.
 *
 * @param {string} libId
 * @param {string} value
 * @returns {{
 *   status: 'matched' | 'approximated' | 'unsupported',
 *   kind?: string,
 *   terminals?: string[],
 *   params?: Record<string, any>,
 *   pinMap?: Record<string, string>,
 *   powerNetName?: string,
 *   reason?: string,
 * }}
 */
function mapKicadSymbol(libId, value) {
  const id = String(libId || '').trim();
  const lower = id.toLowerCase();
  const shortName = id.includes(':') ? id.slice(id.indexOf(':') + 1) : id;
  const shortLower = shortName.toLowerCase();

  // Power symbols (`power:GND`, `power:+5V`, `power:+3V3`, `power:VCC`, ...)
  if (lower.startsWith('power:')) {
    if (/^(gnd|gnda|gndd|gndpwr|gndref|vss|earth|com)$/i.test(shortName)) {
      return {
        status: 'matched',
        kind: 'gnd',
        terminals: ['gnd'],
        params: {},
        pinMap: { '1': 'gnd' },
        powerNetName: 'GND',
      };
    }
    const volts = parsePowerRailVoltage(shortName, parsePowerRailVoltage(value, 5.0));
    return {
      status: 'matched',
      kind: 'vcc',
      terminals: ['vcc'],
      params: { volts },
      pinMap: { '1': 'vcc' },
      powerNetName: shortName,
    };
  }

  // Resistors
  if (lower === 'device:r' || lower === 'device:r_small' || lower === 'device:r_us' || lower === 'pspice:r') {
    const ohms = parseEngineeringValue(value, 1000);
    return {
      status: 'matched',
      kind: 'resistor',
      terminals: ['a', 'b'],
      params: { ohms },
      pinMap: { '1': 'a', '2': 'b' },
    };
  }

  // Capacitors
  if (
    lower === 'device:c' || lower === 'device:c_small' ||
    lower === 'device:c_polarized' || lower === 'device:cp' || lower === 'device:cp1' ||
    lower === 'pspice:c'
  ) {
    const farads = parseEngineeringValue(value, 1e-6);
    return {
      status: 'matched',
      kind: 'capacitor',
      terminals: ['a', 'b'],
      params: { farads },
      pinMap: { '1': 'a', '2': 'b' },
    };
  }

  // Inductors
  if (lower === 'device:l' || lower === 'device:l_small' || lower === 'pspice:l') {
    const henrys = parseEngineeringValue(value, 1e-3);
    return {
      status: 'matched',
      kind: 'inductor',
      terminals: ['a', 'b'],
      params: { henrys },
      pinMap: { '1': 'a', '2': 'b' },
    };
  }

  // LEDs (KiCad standard: pin 1 = K/cathode, pin 2 = A/anode)
  if (lower === 'device:led' || lower === 'device:led_small') {
    return {
      status: 'matched',
      kind: 'led',
      terminals: ['anode', 'cathode'],
      params: { vf: 2.0, color: 'red' },
      pinMap: { '1': 'cathode', '2': 'anode' },
    };
  }

  // Diodes (KiCad standard: pin 1 = K/cathode, pin 2 = A/anode)
  if (lower === 'device:d' || lower === 'device:d_small') {
    return {
      status: 'matched',
      kind: 'diode',
      terminals: ['anode', 'cathode'],
      params: { vf: 0.7 },
      pinMap: { '1': 'cathode', '2': 'anode' },
    };
  }
  if (lower === 'device:d_zener' || lower === 'device:d_zener_small') {
    const vz = parseEngineeringValue(value, 5.1);
    return {
      status: 'matched',
      kind: 'zener',
      terminals: ['anode', 'cathode'],
      params: { vf: 0.7, vz },
      pinMap: { '1': 'cathode', '2': 'anode' },
    };
  }
  if (lower === 'device:d_schottky' || lower === 'device:d_schottky_small') {
    return {
      status: 'approximated',
      kind: 'diode',
      terminals: ['anode', 'cathode'],
      params: { vf: 0.3 },
      pinMap: { '1': 'cathode', '2': 'anode' },
      reason: 'Mapped Schottky diode to generic cw-board diode with vf=0.3V.',
    };
  }

  // BJTs (`Device:Q_NPN_*`, `Device:Q_PNP_*`)
  const npnMatch = shortName.match(/^Q_NPN(?:_([BCE]{3}))?/i);
  if (npnMatch) {
    return {
      status: 'matched',
      kind: 'npn',
      terminals: ['base', 'collector', 'emitter'],
      params: { beta: 100, vbe: 0.7 },
      pinMap: decodeBjtPinOrder(npnMatch[1]),
    };
  }
  const pnpMatch = shortName.match(/^Q_PNP(?:_([BCE]{3}))?/i);
  if (pnpMatch) {
    return {
      status: 'matched',
      kind: 'pnp',
      terminals: ['base', 'collector', 'emitter'],
      params: { beta: 100, vbe: 0.7 },
      pinMap: decodeBjtPinOrder(pnpMatch[1]),
    };
  }

  // MOSFETs (`Device:Q_NMOS_*`, `Device:Q_PMOS_*`)
  const nmosMatch = shortName.match(/^Q_NMOS(?:_([GDS]{3}))?/i);
  if (nmosMatch) {
    return {
      status: 'matched',
      kind: 'nmos',
      terminals: ['gate', 'drain', 'source'],
      params: { vth: 2.0, k: 0.5 },
      pinMap: decodeMosPinOrder(nmosMatch[1]),
    };
  }
  const pmosMatch = shortName.match(/^Q_PMOS(?:_([GDS]{3}))?/i);
  if (pmosMatch) {
    return {
      status: 'matched',
      kind: 'pmos',
      terminals: ['gate', 'drain', 'source'],
      params: { vth: -2.0, k: 0.5 },
      pinMap: decodeMosPinOrder(pmosMatch[1]),
    };
  }

  // SPICE sources (`Simulation_SPICE:VDC`, `Simulation_SPICE:VSIN`, `Simulation_SPICE:IDC`)
  if (lower === 'simulation_spice:vdc' || lower === 'pspice:vsource') {
    const volts = parseEngineeringValue(value, 5.0);
    return {
      status: 'matched',
      kind: 'vsource',
      terminals: ['pos', 'neg'],
      params: { volts },
      pinMap: { '1': 'pos', '2': 'neg' },
    };
  }
  if (lower === 'simulation_spice:vsin') {
    const wf = parseSpiceWaveform(value);
    const volts = wf ? wf.dc : parseEngineeringValue(value, 0);
    return {
      status: 'approximated',
      kind: 'vsource',
      terminals: ['pos', 'neg'],
      params: {
        volts,
        waveform: 'sine',
        ...(wf?.amplitude !== undefined ? { amplitude: wf.amplitude } : {}),
        ...(wf?.frequency !== undefined ? { frequency: wf.frequency } : {}),
      },
      pinMap: { '1': 'pos', '2': 'neg' },
      reason: 'Mapped Simulation_SPICE:VSIN to cw-board vsource with sine waveform parameters.',
    };
  }
  if (lower === 'simulation_spice:idc' || lower === 'pspice:isource') {
    const amps = parseEngineeringValue(value, 1e-3);
    return {
      status: 'matched',
      kind: 'isource',
      terminals: ['pos', 'neg'],
      params: { amps },
      pinMap: { '1': 'pos', '2': 'neg' },
    };
  }

  // Op-amps
  if (lower.startsWith('amplifier_operational:') || shortLower === 'opamp') {
    return {
      status: 'approximated',
      kind: 'opamp',
      terminals: ['inp', 'inn', 'out'],
      params: { gain: 1e6 },
      pinMap: { '1': 'out', '2': 'inn', '3': 'inp' },
      reason: `Mapped operational amplifier "${id}" to ideal cw-board opamp macromodel.`,
    };
  }

  // Unsupported symbol — never silently dropped
  return {
    status: 'unsupported',
    reason: `No cw-board device mapping for KiCad symbol "${id || '(unknown)'}".`,
  };
}

/**
 * Import a KiCad `.kicad_sch` S-expression schematic into cw-board `{ parts, nets }`
 * and a per-part audit report.
 *
 * @param {string} text
 * @returns {{
 *   format: 'kicad',
 *   parts: import('./types.js').Part[],
 *   nets: import('./types.js').Net[],
 *   report: {
 *     matched: Array<Record<string, any>>,
 *     approximated: Array<Record<string, any>>,
 *     unsupported: Array<Record<string, any>>,
 *   },
 * }}
 */
export function importKicadSchematic(text) {
  const forms = parseSExpr(text);
  const root = forms.find(f => Array.isArray(f) && f[0] === 'kicad_sch');
  if (!root) {
    throw new Error('Invalid KiCad schematic: missing top-level (kicad_sch ...) form.');
  }

  const libPinsById = extractKicadLibPins(root);
  const uf = new DisjointSet();
  /** @type {Array<{ x1: number, y1: number, x2: number, y2: number, k1: string, k2: string }>} */
  const wires = [];
  /** @type {Array<{ x: number, y: number, key: string }>} */
  const junctions = [];
  /** @type {Map<string, string[]>} coordKey -> label names */
  const namesByKey = new Map();
  /** @type {Map<string, string>} labelName -> first coordKey */
  const firstKeyByLabel = new Map();

  function registerLabel(name, x, y) {
    const clean = String(name || '').trim();
    if (!clean) return;
    const key = coordKey(x, y);
    uf.add(key);
    if (!namesByKey.has(key)) namesByKey.set(key, []);
    if (!namesByKey.get(key).includes(clean)) namesByKey.get(key).push(clean);
    if (firstKeyByLabel.has(clean)) {
      uf.union(firstKeyByLabel.get(clean), key);
    } else {
      firstKeyByLabel.set(clean, key);
    }
  }

  // 1. Collect wires
  for (const w of findChildren(root, 'wire')) {
    const pts = findChild(w, 'pts');
    if (!pts) continue;
    const xyList = findChildren(pts, 'xy');
    for (let i = 0; i + 1 < xyList.length; i++) {
      const x1 = Number(xyList[i][1]);
      const y1 = Number(xyList[i][2]);
      const x2 = Number(xyList[i + 1][1]);
      const y2 = Number(xyList[i + 1][2]);
      if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
      const k1 = coordKey(x1, y1);
      const k2 = coordKey(x2, y2);
      uf.union(k1, k2);
      wires.push({ x1, y1, x2, y2, k1, k2 });
    }
  }

  // 2. Collect junctions
  for (const j of findChildren(root, 'junction')) {
    const at = parseKicadAt(j);
    if (!at) continue;
    const key = coordKey(at.x, at.y);
    uf.add(key);
    junctions.push({ x: at.x, y: at.y, key });
  }

  // 3. Collect labels, global_labels, hierarchical_labels, and power annotations
  /** @type {Array<{ x: number, y: number, key: string }>} */
  const labelPoints = [];
  for (const tag of ['label', 'global_label', 'hierarchical_label', 'power']) {
    for (const lbl of findChildren(root, tag)) {
      const name = String(lbl[1] || '').trim();
      const at = parseKicadAt(lbl);
      if (!name || !at) continue;
      registerLabel(name, at.x, at.y);
      labelPoints.push({ x: at.x, y: at.y, key: coordKey(at.x, at.y) });
    }
  }

  // 4. Collect symbol instances
  /** @type {import('./types.js').Part[]} */
  const parts = [];
  const report = { matched: [], approximated: [], unsupported: [] };
  /** @type {Array<{ key: string, x: number, y: number, part: string, terminal: string }>} */
  const terminalBindings = [];
  const usedIds = new Set();
  let fallbackIdx = 1;

  for (const sym of findChildren(root, 'symbol')) {
    const libIdNode = findChild(sym, 'lib_id');
    const libId = libIdNode && libIdNode[1] !== undefined ? String(libIdNode[1]) : '';
    const at = parseKicadAt(sym) || { x: 0, y: 0, angle: 0 };
    const mirrorNode = findChild(sym, 'mirror');
    const mirrorAxis = mirrorNode && mirrorNode[1] ? String(mirrorNode[1]) : null;

    let ref = '';
    let value = '';
    for (const prop of findChildren(sym, 'property')) {
      const pName = String(prop[1] || '');
      const pVal = prop[2] !== undefined ? String(prop[2]) : '';
      if (pName === 'Reference') ref = pVal;
      else if (pName === 'Value') value = pVal;
    }

    if (!ref) ref = `U${fallbackIdx++}`;
    let partId = ref;
    if (usedIds.has(partId)) {
      let n = 2;
      while (usedIds.has(`${partId}_${n}`)) n++;
      partId = `${partId}_${n}`;
    }
    usedIds.add(partId);

    const mapped = mapKicadSymbol(libId, value);
    const coords = { x: at.x, y: at.y };

    if (mapped.status === 'unsupported') {
      report.unsupported.push({
        ref: partId,
        sourceSymbol: libId,
        value,
        reason: mapped.reason,
        coords,
      });
      continue;
    }

    /** @type {import('./types.js').Part} */
    const part = {
      id: partId,
      kind: /** @type {any} */ (mapped.kind),
      params: mapped.params || {},
      terminals: [...(mapped.terminals || [])],
      coords,
    };
    parts.push(part);

    const auditEntry = {
      ref: partId,
      sourceSymbol: libId,
      value,
      kind: part.kind,
      params: { ...part.params },
      coords,
      ...(mapped.reason ? { reason: mapped.reason } : {}),
    };
    if (mapped.status === 'matched') report.matched.push(auditEntry);
    else report.approximated.push(auditEntry);

    // Resolve pin coordinates:
    // Priority 1: explicit (pin "1" (at x y)) on the instance itself
    // Priority 2: (lib_symbols ...) pin coordinates transformed by instance (at x y angle)
    // Priority 3: standard default KiCad local pin offsets
    const pinMap = mapped.pinMap || {};
    const instancePins = findChildren(sym, 'pin')
      .map(p => ({ number: String(p[1] || ''), at: parseKicadAt(p) }))
      .filter(p => p.at !== null);

    /** @type {Array<{ number: string, x: number, y: number }>} */
    let resolvedPins = [];
    if (instancePins.length > 0) {
      resolvedPins = instancePins.map(p => ({ number: p.number, x: p.at.x, y: p.at.y }));
    } else if (libPinsById.has(libId)) {
      resolvedPins = libPinsById.get(libId).map(lp => {
        const pt = transformKicadPin(lp.x, lp.y, at.x, at.y, at.angle, mirrorAxis);
        return { number: lp.number, x: pt.x, y: pt.y };
      });
    } else {
      resolvedPins = defaultKicadLocalPins(part.kind, pinMap).map(lp => {
        const pt = transformKicadPin(lp.x, lp.y, at.x, at.y, at.angle, mirrorAxis);
        return { number: lp.number, x: pt.x, y: pt.y };
      });
    }

    for (const rp of resolvedPins) {
      const terminal = pinMap[rp.number];
      if (!terminal) continue;
      const key = coordKey(rp.x, rp.y);
      uf.add(key);
      terminalBindings.push({ key, x: rp.x, y: rp.y, part: partId, terminal });
      if (mapped.powerNetName) {
        registerLabel(mapped.powerNetName, rp.x, rp.y);
      }
    }
  }

  // 5. Connect junctions, labels, and pin endpoints that sit collinearly on wire segments
  const pointsToSnap = [...junctions, ...labelPoints, ...terminalBindings];
  for (const pt of pointsToSnap) {
    for (const w of wires) {
      if (pointOnSegment(pt.x, pt.y, w.x1, w.y1, w.x2, w.y2, 0.05)) {
        uf.union(pt.key, w.k1);
      }
    }
  }

  const nets = buildNetsFromClusters(uf, terminalBindings, namesByKey);
  return { format: 'kicad', parts, nets, report };
}

// ─── Standard SPICE .asc Schematic Importer ────────────────────────────────

/**
 * Transform a local `.asc` pin offset `(lx, ly)` by `.asc` orientation code
 * (`R0`, `R90`, `R180`, `R270`, `M0`, `M90`, `M180`, `M270`).
 *
 * @param {number} lx
 * @param {number} ly
 * @param {number} sx
 * @param {number} sy
 * @param {string} rot
 * @returns {{ x: number, y: number }}
 */
function transformAscPin(lx, ly, sx, sy, rot) {
  let dx = lx;
  let dy = ly;
  switch (String(rot || 'R0').toUpperCase()) {
    case 'R0': dx = lx; dy = ly; break;
    case 'R90': dx = -ly; dy = lx; break;
    case 'R180': dx = -lx; dy = -ly; break;
    case 'R270': dx = ly; dy = -lx; break;
    case 'M0': dx = -lx; dy = ly; break;
    case 'M90': dx = -ly; dy = -lx; break;
    case 'M180': dx = lx; dy = -ly; break;
    case 'M270': dx = ly; dy = lx; break;
    default: dx = lx; dy = ly; break;
  }
  return { x: sx + dx, y: sy + dy };
}

/**
 * Standard `.asc` symbol pin geometries (16-unit grid convention) and cw-board mappings.
 *
 * @param {string} rawType
 * @param {string} value
 * @returns {{
 *   status: 'matched' | 'approximated' | 'unsupported',
 *   kind?: string,
 *   terminals?: string[],
 *   params?: Record<string, any>,
 *   pins?: Array<{ terminal: string, x: number, y: number }>,
 *   reason?: string,
 * }}
 */
function mapAscSymbol(rawType, value) {
  const normalized = String(rawType || '').replace(/\\/g, '/').trim();
  const base = (normalized.includes('/') ? normalized.slice(normalized.lastIndexOf('/') + 1) : normalized).toLowerCase();

  if (base === 'res' || base === 'res2') {
    return {
      status: 'matched',
      kind: 'resistor',
      terminals: ['a', 'b'],
      params: { ohms: parseEngineeringValue(value, 1000) },
      pins: [{ terminal: 'a', x: 16, y: 16 }, { terminal: 'b', x: 16, y: 96 }],
    };
  }

  if (base === 'cap' || base === 'polcap') {
    return {
      status: 'matched',
      kind: 'capacitor',
      terminals: ['a', 'b'],
      params: { farads: parseEngineeringValue(value, 1e-6) },
      pins: [{ terminal: 'a', x: 16, y: 0 }, { terminal: 'b', x: 16, y: 64 }],
    };
  }

  if (base === 'ind' || base === 'ind2') {
    return {
      status: 'matched',
      kind: 'inductor',
      terminals: ['a', 'b'],
      params: { henrys: parseEngineeringValue(value, 1e-3) },
      pins: [{ terminal: 'a', x: 16, y: 16 }, { terminal: 'b', x: 16, y: 96 }],
    };
  }

  if (base === 'voltage') {
    const wf = parseSpiceWaveform(value);
    if (wf) {
      return {
        status: 'approximated',
        kind: 'vsource',
        terminals: ['pos', 'neg'],
        params: {
          volts: wf.dc,
          waveform: wf.waveform,
          ...(wf.amplitude !== undefined ? { amplitude: wf.amplitude } : {}),
          ...(wf.frequency !== undefined ? { frequency: wf.frequency } : {}),
        },
        pins: [{ terminal: 'pos', x: 0, y: 16 }, { terminal: 'neg', x: 0, y: 96 }],
        reason: `Mapped behavioral voltage source "${wf.raw}" to cw-board vsource with waveform metadata.`,
      };
    }
    return {
      status: 'matched',
      kind: 'vsource',
      terminals: ['pos', 'neg'],
      params: { volts: parseEngineeringValue(value, 5.0) },
      pins: [{ terminal: 'pos', x: 0, y: 16 }, { terminal: 'neg', x: 0, y: 96 }],
    };
  }

  if (base === 'current') {
    const wf = parseSpiceWaveform(value);
    if (wf) {
      return {
        status: 'approximated',
        kind: 'isource',
        terminals: ['pos', 'neg'],
        params: {
          amps: wf.dc,
          waveform: wf.waveform,
          ...(wf.amplitude !== undefined ? { amplitude: wf.amplitude } : {}),
          ...(wf.frequency !== undefined ? { frequency: wf.frequency } : {}),
        },
        pins: [{ terminal: 'pos', x: 0, y: 0 }, { terminal: 'neg', x: 0, y: 80 }],
        reason: `Mapped behavioral current source "${wf.raw}" to cw-board isource with waveform metadata.`,
      };
    }
    return {
      status: 'matched',
      kind: 'isource',
      terminals: ['pos', 'neg'],
      params: { amps: parseEngineeringValue(value, 1e-3) },
      pins: [{ terminal: 'pos', x: 0, y: 0 }, { terminal: 'neg', x: 0, y: 80 }],
    };
  }

  if (base === 'diode') {
    return {
      status: 'matched',
      kind: 'diode',
      terminals: ['anode', 'cathode'],
      params: { vf: 0.7 },
      pins: [{ terminal: 'anode', x: 16, y: 0 }, { terminal: 'cathode', x: 16, y: 64 }],
    };
  }
  if (base === 'schottky') {
    return {
      status: 'approximated',
      kind: 'diode',
      terminals: ['anode', 'cathode'],
      params: { vf: 0.3 },
      pins: [{ terminal: 'anode', x: 16, y: 0 }, { terminal: 'cathode', x: 16, y: 64 }],
      reason: 'Mapped Schottky diode to generic cw-board diode with vf=0.3V.',
    };
  }
  if (base === 'zener') {
    return {
      status: 'matched',
      kind: 'zener',
      terminals: ['anode', 'cathode'],
      params: { vf: 0.7, vz: parseEngineeringValue(value, 5.1) },
      pins: [{ terminal: 'anode', x: 16, y: 0 }, { terminal: 'cathode', x: 16, y: 64 }],
    };
  }
  if (base === 'led') {
    return {
      status: 'matched',
      kind: 'led',
      terminals: ['anode', 'cathode'],
      params: { vf: 2.0, color: 'red' },
      pins: [{ terminal: 'anode', x: 16, y: 0 }, { terminal: 'cathode', x: 16, y: 64 }],
    };
  }

  if (base === 'npn' || base === 'npn2' || base === 'npn3') {
    return {
      status: 'matched',
      kind: 'npn',
      terminals: ['base', 'collector', 'emitter'],
      params: { beta: 100, vbe: 0.7 },
      pins: [
        { terminal: 'collector', x: 64, y: 0 },
        { terminal: 'base', x: 0, y: 48 },
        { terminal: 'emitter', x: 64, y: 96 },
      ],
    };
  }

  if (base === 'pnp' || base === 'pnp2') {
    return {
      status: 'matched',
      kind: 'pnp',
      terminals: ['base', 'collector', 'emitter'],
      params: { beta: 100, vbe: 0.7 },
      pins: [
        { terminal: 'emitter', x: 64, y: 0 },
        { terminal: 'base', x: 0, y: 48 },
        { terminal: 'collector', x: 64, y: 96 },
      ],
    };
  }

  if (base === 'nmos' || base === 'nmos4') {
    return {
      status: 'matched',
      kind: 'nmos',
      terminals: ['gate', 'drain', 'source'],
      params: { vth: 2.0, k: 0.5 },
      pins: [
        { terminal: 'drain', x: 48, y: 0 },
        { terminal: 'gate', x: 0, y: 80 },
        { terminal: 'source', x: 48, y: 96 },
      ],
    };
  }

  if (base === 'pmos' || base === 'pmos4') {
    return {
      status: 'matched',
      kind: 'pmos',
      terminals: ['gate', 'drain', 'source'],
      params: { vth: -2.0, k: 0.5 },
      pins: [
        { terminal: 'source', x: 48, y: 0 },
        { terminal: 'gate', x: 0, y: 80 },
        { terminal: 'drain', x: 48, y: 96 },
      ],
    };
  }

  if (base === 'opamp' || base === 'opamp2' || base === 'universalopamp2') {
    return {
      status: 'approximated',
      kind: 'opamp',
      terminals: ['inp', 'inn', 'out'],
      params: { gain: 1e6 },
      pins: [
        { terminal: 'inn', x: -32, y: 48 },
        { terminal: 'inp', x: -32, y: 80 },
        { terminal: 'out', x: 32, y: 64 },
      ],
      reason: `Mapped "${rawType}" to ideal cw-board opamp macromodel.`,
    };
  }

  if (base === 'gnd') {
    return {
      status: 'matched',
      kind: 'gnd',
      terminals: ['gnd'],
      params: {},
      pins: [{ terminal: 'gnd', x: 0, y: 0 }],
    };
  }

  return {
    status: 'unsupported',
    reason: `No cw-board device mapping for .asc symbol "${rawType || '(unknown)'}".`,
  };
}

/**
 * Import a standard SPICE `.asc` schematic into cw-board `{ parts, nets }`
 * and a per-part audit report.
 *
 * @param {string} text
 * @returns {{
 *   format: 'asc',
 *   parts: import('./types.js').Part[],
 *   nets: import('./types.js').Net[],
 *   report: {
 *     matched: Array<Record<string, any>>,
 *     approximated: Array<Record<string, any>>,
 *     unsupported: Array<Record<string, any>>,
 *   },
 * }}
 */
export function importAscSchematic(text) {
  const lines = String(text || '').split(/\r?\n/);
  const uf = new DisjointSet();
  /** @type {Array<{ x1: number, y1: number, x2: number, y2: number, k1: string, k2: string }>} */
  const wires = [];
  /** @type {Array<{ x: number, y: number, name: string, key: string }>} */
  const flags = [];
  /** @type {Array<{ type: string, x: number, y: number, rot: string, instName: string, value: string }>} */
  const rawSymbols = [];

  let currentSym = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('WIRE ')) {
      currentSym = null;
      const tok = line.split(/\s+/);
      if (tok.length >= 5) {
        const x1 = Number(tok[1]);
        const y1 = Number(tok[2]);
        const x2 = Number(tok[3]);
        const y2 = Number(tok[4]);
        if ([x1, y1, x2, y2].every(Number.isFinite)) {
          const k1 = coordKey(x1, y1, 1);
          const k2 = coordKey(x2, y2, 1);
          uf.union(k1, k2);
          wires.push({ x1, y1, x2, y2, k1, k2 });
        }
      }
      continue;
    }

    if (line.startsWith('FLAG ')) {
      currentSym = null;
      const m = line.match(/^FLAG\s+([+-]?\d+)\s+([+-]?\d+)\s+(.+)$/);
      if (m) {
        const x = Number(m[1]);
        const y = Number(m[2]);
        const name = m[3].trim();
        const key = coordKey(x, y, 1);
        uf.add(key);
        flags.push({ x, y, name, key });
      }
      continue;
    }

    if (line.startsWith('SYMBOL ')) {
      const tok = line.split(/\s+/);
      if (tok.length >= 5) {
        const type = tok[1];
        const x = Number(tok[2]);
        const y = Number(tok[3]);
        const rot = tok[4];
        currentSym = {
          type,
          x: Number.isFinite(x) ? x : 0,
          y: Number.isFinite(y) ? y : 0,
          rot,
          instName: '',
          value: '',
        };
        rawSymbols.push(currentSym);
      }
      continue;
    }

    if (line.startsWith('SYMATTR ') && currentSym) {
      const m = line.match(/^SYMATTR\s+(\S+)\s+(.*)$/);
      if (m) {
        const attr = m[1];
        const val = m[2].trim();
        if (attr === 'InstName') currentSym.instName = val;
        else if (attr === 'Value') currentSym.value = val;
      }
      continue;
    }

    if (line.startsWith('SHEET ') || line.startsWith('Version ') || line.startsWith('TEXT ')) {
      currentSym = null;
    }
  }

  /** @type {Map<string, string[]>} */
  const namesByKey = new Map();
  /** @type {Map<string, string>} */
  const firstKeyByFlag = new Map();
  /** @type {import('./types.js').Part[]} */
  const parts = [];
  const report = { matched: [], approximated: [], unsupported: [] };
  /** @type {Array<{ key: string, x: number, y: number, part: string, terminal: string }>} */
  const terminalBindings = [];
  const usedIds = new Set();

  function registerFlagName(rawName, key) {
    const clean = rawName === '0' ? 'GND' : rawName;
    if (!namesByKey.has(key)) namesByKey.set(key, []);
    if (!namesByKey.get(key).includes(clean)) namesByKey.get(key).push(clean);
    if (firstKeyByFlag.has(clean)) {
      uf.union(firstKeyByFlag.get(clean), key);
    } else {
      firstKeyByFlag.set(clean, key);
    }
  }

  let hasGndFlag = false;
  let firstGndFlag = null;
  for (const f of flags) {
    registerFlagName(f.name, f.key);
    if (f.name === '0' || /^gnd$/i.test(f.name)) {
      hasGndFlag = true;
      if (!firstGndFlag) firstGndFlag = f;
    }
  }

  // Synthesize a cw-board `gnd` reference part when the schematic uses `FLAG x y 0`
  let hasExplicitGndSymbol = false;
  let fallbackIdx = 1;

  for (const sym of rawSymbols) {
    let partId = sym.instName || `U${fallbackIdx++}`;
    if (usedIds.has(partId)) {
      let n = 2;
      while (usedIds.has(`${partId}_${n}`)) n++;
      partId = `${partId}_${n}`;
    }
    usedIds.add(partId);

    const mapped = mapAscSymbol(sym.type, sym.value);
    const coords = { x: sym.x, y: sym.y };

    if (mapped.status === 'unsupported') {
      report.unsupported.push({
        ref: partId,
        sourceSymbol: sym.type,
        value: sym.value,
        reason: mapped.reason,
        coords,
      });
      continue;
    }

    if (mapped.kind === 'gnd') hasExplicitGndSymbol = true;

    /** @type {import('./types.js').Part} */
    const part = {
      id: partId,
      kind: /** @type {any} */ (mapped.kind),
      params: mapped.params || {},
      terminals: [...(mapped.terminals || [])],
      coords,
    };
    parts.push(part);

    const auditEntry = {
      ref: partId,
      sourceSymbol: sym.type,
      value: sym.value,
      kind: part.kind,
      params: { ...part.params },
      coords,
      ...(mapped.reason ? { reason: mapped.reason } : {}),
    };
    if (mapped.status === 'matched') report.matched.push(auditEntry);
    else report.approximated.push(auditEntry);

    for (const p of mapped.pins || []) {
      const pt = transformAscPin(p.x, p.y, sym.x, sym.y, sym.rot);
      const key = coordKey(pt.x, pt.y, 1);
      uf.add(key);
      terminalBindings.push({ key, x: pt.x, y: pt.y, part: partId, terminal: p.terminal });
      if (mapped.kind === 'gnd') {
        registerFlagName('GND', key);
      }
    }
  }

  if (hasGndFlag && !hasExplicitGndSymbol && firstGndFlag) {
    let gndId = 'GND';
    if (usedIds.has(gndId)) {
      let n = 1;
      while (usedIds.has(`GND_${n}`)) n++;
      gndId = `GND_${n}`;
    }
    usedIds.add(gndId);
    parts.push({
      id: gndId,
      kind: 'gnd',
      params: {},
      terminals: ['gnd'],
      coords: { x: firstGndFlag.x, y: firstGndFlag.y },
    });
    terminalBindings.push({
      key: firstGndFlag.key,
      x: firstGndFlag.x,
      y: firstGndFlag.y,
      part: gndId,
      terminal: 'gnd',
    });
  }

  // Snap T-junctions: any flag or pin coordinate lying collinearly on a wire segment
  const pointsToSnap = [...flags, ...terminalBindings];
  for (const pt of pointsToSnap) {
    for (const w of wires) {
      if (pointOnSegment(pt.x, pt.y, w.x1, w.y1, w.x2, w.y2, 0.5)) {
        uf.union(pt.key, w.k1);
      }
    }
  }

  const nets = buildNetsFromClusters(uf, terminalBindings, namesByKey);
  return { format: 'asc', parts, nets, report };
}

// ─── Unified Auto-Detecting Entry Point ────────────────────────────────────

/**
 * Import an EDA schematic in either KiCad `.kicad_sch` or standard SPICE `.asc`
 * format, auto-detecting the format when `options.format` is omitted or `'auto'`.
 *
 * @param {string} text
 * @param {{ format?: 'auto' | 'kicad' | 'asc' }} [options]
 */
export function importEdaSchematic(text, options = {}) {
  const src = String(text || '');
  const requested = (options.format || 'auto').toLowerCase();

  if (requested === 'kicad' || requested === 'kicad_sch') {
    return importKicadSchematic(src);
  }
  if (requested === 'asc') {
    return importAscSchematic(src);
  }
  if (requested !== 'auto') {
    throw new Error(`Unsupported EDA schematic format "${options.format}". Expected "kicad", "asc", or "auto".`);
  }

  const trimmed = src.trimStart();
  if (trimmed.startsWith('(kicad_sch') || /\(\s*kicad_sch\b/.test(trimmed)) {
    return importKicadSchematic(src);
  }
  if (/^(?:Version\s+\d+|SHEET\s+\d+|WIRE\s+|FLAG\s+|SYMBOL\s+)/m.test(trimmed)) {
    return importAscSchematic(src);
  }

  throw new Error('Unable to auto-detect EDA schematic format: expected a KiCad (.kicad_sch) or SPICE (.asc) schematic.');
}
