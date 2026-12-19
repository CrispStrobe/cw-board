// SPDX-License-Identifier: MPL-2.0
/**
 * Circuit Preflight Analyzer (`CIRCUIT-PREFLIGHT`).
 *
 * Pure static + netlist pre-simulation analyzer that detects common beginner
 * and bench wiring mistakes before (or during) simulation and returns
 * structured plain-language diagnostics:
 *   `{ severity, code, message, fix, hint, partIds, coords, time }`
 *
 * Checks implemented:
 *   - LED_NO_CURRENT_LIMIT: LED connected between power/GPIO and GND (or
 *     another stiff rail/GPIO) without a series current-limiting resistor.
 *   - I2C_MISSING_PULLUP: I2C bus line (`SDA`/`SCL`) missing a pull-up
 *     resistor to `VCC`.
 *   - UNPOWERED_RAIL: Supply rail net with consumer power pins but no power
 *     source, or board powered off.
 *   - MISSING_COMMON_GND: Missing ground reference or split ground between
 *     MCU and peripherals.
 *   - VCC_GND_SHORT: Direct short circuit between a power rail and ground.
 *   - OUTPUT_CONFLICT: Conflicting push-pull output-to-output pin drive or
 *     mismatched voltage rails tied together on the same net.
 *   - FLOATING_POWER_PIN: Unconnected `VCC`/`VDD`/`GND`/`VSS` power pins on
 *     active ICs (e.g. `mcp23017`, `sht3x`, `nrf24l01`, `eeprom`, etc.).
 *   - FLOATING_INPUT_PIN: Unconnected high-impedance input pins on logic gates,
 *     comparators/op-amps, flip-flops, or MCU pins configured as `input`.
 *   - TYPO_SIMILAR_NET_LABEL: Single-endpoint net label within edit distance ≤ 1
 *     of another net label (e.g. `VCC_3V3` vs `VCC_3V`, `SDA` vs `SDA1`).
 *
 * Also exports `buildSolverBlameDiagnostic(solverError, context)` for
 * structured `E_NEWTON` / `E_NUMERIC` solver culprit diagnostics.
 *
 * Runtime-agnostic (no `node:` imports) so it works in both browser and Node.
 *
 * @module
 */

import { getDevice } from './devices.js';

/**
 * @typedef {'error' | 'warning' | 'info'} PreflightSeverity
 *
 * @typedef {object} DiagnosticCoord
 * @property {string} [partId]
 * @property {number} x
 * @property {number} y
 *
 * @typedef {object} PreflightDiagnostic
 * @property {PreflightSeverity} severity
 * @property {string} code
 * @property {string} message
 * @property {string} fix
 * @property {string} hint
 * @property {string[]} partIds
 * @property {DiagnosticCoord[]} coords
 * @property {number | null} time
 */

const POSITIVE_POWER_PIN_RE = /^(vcc\d*|vdd\d*|avcc|avdd|v\+|vp|vpos|vin|3v3|5v)$/i;
const GROUND_POWER_PIN_RE = /^(gnd\d*|vss\d*|agnd|avss|v-|vn|vneg)$/i;
const I2C_SDA_RE = /^(i2c\d*_)?sda\d*$/i;
const I2C_SCL_RE = /^(i2c\d*_)?scl\d*$/i;

const SUPPLY_ONLY_KINDS = new Set([
  'vcc', 'gnd', 'earth', 'vsource', 'isource', 'battery', 'power_supply',
]);

const REGULATOR_KINDS = new Set([
  'vreg', 'lm7805', 'ld1117v33',
]);

const PASSIVE_KINDS = new Set([
  'resistor', 'capacitor', 'inductor', 'diode', 'led', 'rgb_led', 'zener',
  'potentiometer', 'button', 'switch', 'buzzer', 'ldr', 'ntc', 'fuse',
  'transformer', 'speaker', 'earphone', 'antenna', 'tuning_cap',
  'ferrite_coil', 'light_path', 'vcc', 'gnd', 'earth', 'vsource', 'isource',
  'battery', 'power_supply',
]);

/**
 * Fallback expected power terminals for common active ICs so preflight catches
 * missing power pins even when `registerAllDevices()` has not been invoked or
 * a hand-built netlist omitted `vcc`/`gnd` from `part.terminals`.
 */
const KNOWN_ACTIVE_IC_POWER_PINS = Object.freeze({
  mcp23017: ['vcc', 'gnd'],
  mcp23s17: ['vcc', 'gnd'],
  sht3x: ['vcc', 'gnd'],
  nrf24l01: ['vcc', 'gnd'],
  nrf24: ['vcc', 'gnd'],
  eeprom: ['vcc', 'gnd'],
  mpu6050: ['vcc', 'gnd'],
  ssd1306: ['vcc', 'gnd'],
  char_lcd: ['vcc', 'gnd'],
  ir_receiver: ['vcc', 'gnd'],
  temp_sensor: ['vcc', 'gnd'],
  bmp280: ['vcc', 'gnd'],
  pcf8574: ['vcc', 'gnd'],
  ads1115: ['vcc', 'gnd'],
  ina219: ['vcc', 'gnd'],
  vl53l0x: ['vcc', 'gnd'],
  max30102: ['vcc', 'gnd'],
  adxl345: ['vcc', 'gnd'],
  ds1621: ['vcc', 'gnd'],
  w5500: ['vcc', 'gnd'],
  pcd8544: ['vcc', 'gnd'],
  timer_555: ['vcc', 'gnd'],
  lm386: ['vcc', 'gnd'],
  h_bridge: ['vcc', 'gnd'],
  l293d: ['vcc', 'gnd'],
  l298n: ['vcc', 'gnd'],
  max232: ['vcc', 'gnd'],
});

/**
 * Known static push-pull output terminals by part kind.
 * Open-drain / bus lines (e.g. `sda`, `scl`) are intentionally excluded.
 */
const STATIC_PUSHPULL_OUTPUTS = Object.freeze({
  gate_and: new Set(['out', 'y']),
  gate_or: new Set(['out', 'y']),
  gate_not: new Set(['out', 'y']),
  gate_nand: new Set(['out', 'y']),
  gate_nor: new Set(['out', 'y']),
  gate_xor: new Set(['out', 'y']),
  gate_xnor: new Set(['out', 'y']),
  shift_register: new Set(['q0', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7']),
  dff: new Set(['q', 'qbar', 'qn']),
  jkff: new Set(['q', 'qbar', 'qn']),
  decade_counter: new Set(['q0', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9']),
  timer_555: new Set(['out']),
  opamp: new Set(['out']),
  vreg: new Set(['out', 'vout']),
  lm7805: new Set(['out', 'vout']),
  ld1117v33: new Set(['out', 'vout']),
});

/**
 * Known high-impedance input terminals by part kind for `FLOATING_INPUT_PIN`.
 */
const STATIC_INPUT_PINS = Object.freeze({
  gate_and: ['a', 'b'],
  gate_or: ['a', 'b'],
  gate_nand: ['a', 'b'],
  gate_nor: ['a', 'b'],
  gate_xor: ['a', 'b'],
  gate_xnor: ['a', 'b'],
  gate_not: ['a', 'in'],
  opamp: ['inp', 'inn'],
  lm393: ['inp', 'inn', 'in+', 'in-', 'in1+', 'in1-', 'in2+', 'in2-'],
  lm339: ['inp', 'inn', 'in+', 'in-', 'in1+', 'in1-', 'in2+', 'in2-'],
  comparator: ['inp', 'inn', 'in+', 'in-'],
  dff: ['d', 'clk'],
  jkff: ['j', 'k', 'clk'],
  shift_register: ['ser', 'ds', 'srclk', 'rclk', 'clk'],
  decade_counter: ['clk'],
});

const AUTO_NET_NAME_RE = /^(?:net[_-]?\d+|n\d+|node[_-]?\d+|_\d+)$/i;

const NONLINEAR_CULPRIT_KINDS = new Set([
  'diode', 'led', 'zener', 'npn', 'pnp', 'nmos', 'pmos', 'opamp', 'lm393', 'lm339', 'comparator',
  'vsource', 'isource',
]);

function isPositivePowerPin(terminal) {
  return POSITIVE_POWER_PIN_RE.test(String(terminal || ''));
}

function isGroundPowerPin(terminal) {
  return GROUND_POWER_PIN_RE.test(String(terminal || ''));
}

function isPushPullOutputTerminal(part, terminal) {
  if (!part) return false;
  const set = STATIC_PUSHPULL_OUTPUTS[part.kind];
  if (!set) return false;
  return set.has(String(terminal || '').toLowerCase());
}

/**
 * Normalize circuit input into `{ parts, nets, pinStates, vcc, powered }`.
 * Accepts a `BoardImpl` instance, a `{ parts, nets, ... }` object, or `(parts, nets)`.
 */
function normalizeCircuit(circuit, maybeNets) {
  if (Array.isArray(circuit) && Array.isArray(maybeNets)) {
    return {
      parts: circuit,
      nets: maybeNets,
      pinStates: new Map(),
      vcc: 5.0,
      powered: true,
    };
  }
  if (!circuit || typeof circuit !== 'object') {
    return {
      parts: [],
      nets: [],
      pinStates: new Map(),
      vcc: 5.0,
      powered: true,
    };
  }
  const pinStates = circuit.pinStates instanceof Map
    ? circuit.pinStates
    : new Map(
      circuit.pinStates && typeof circuit.pinStates === 'object'
        ? Object.entries(circuit.pinStates)
        : [],
    );
  return {
    parts: Array.isArray(circuit.parts) ? circuit.parts : [],
    nets: Array.isArray(circuit.nets) ? circuit.nets : [],
    pinStates,
    vcc: Number.isFinite(circuit.vcc) ? circuit.vcc : 5.0,
    powered: circuit.powered !== undefined ? Boolean(circuit.powered) : true,
  };
}

function getPinState(pinStates, terminal) {
  if (!pinStates || pinStates.size === 0) return null;
  return pinStates.get(terminal) ?? pinStates.get(String(terminal).toLowerCase()) ?? null;
}

function expectedPowerPinsFor(part) {
  if (!part || SUPPLY_ONLY_KINDS.has(part.kind)) return [];
  const pins = new Set();
  const listed = Array.isArray(part.terminals) ? part.terminals : [];
  for (const t of listed) {
    if (isPositivePowerPin(t) || isGroundPowerPin(t)) pins.add(String(t));
  }
  // MCU parts in cw-board often omit explicit vcc/gnd terminals because the
  // board supplies the MCU implicitly; only check MCU power pins if declared.
  if (part.kind === 'mcu') return [...pins];

  const deviceModel = getDevice(part.kind);
  const modelTerminals = deviceModel
    ? (typeof deviceModel.terminalsFor === 'function'
      ? deviceModel.terminalsFor(part)
      : deviceModel.terminals)
    : null;
  if (Array.isArray(modelTerminals)) {
    for (const t of modelTerminals) {
      if (isPositivePowerPin(t) || isGroundPowerPin(t)) pins.add(String(t));
    }
  }
  const fallback = KNOWN_ACTIVE_IC_POWER_PINS[part.kind];
  if (fallback) {
    for (const t of fallback) pins.add(t);
  }
  return [...pins];
}

function uniq(arr) {
  return [...new Set(arr.filter(Boolean))];
}

/**
 * Compute Levenshtein edit distance between two strings.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function levenshteinDistance(a, b) {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (la === 0) return lb;
  if (lb === 0) return la;

  let prev = new Array(lb + 1);
  let curr = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;

  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + cost,
      );
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[lb];
}

/**
 * Collect schematic coordinates `{ partId, x, y }` for any part that carries
 * `part.coords` or numeric `part.x`/`part.y`.
 *
 * @param {string[]} partIds
 * @param {Map<string, any>} partById
 * @returns {DiagnosticCoord[]}
 */
function coordsForParts(partIds, partById) {
  const coords = [];
  for (const id of partIds) {
    const part = partById.get(id);
    if (!part) continue;
    if (part.coords && Number.isFinite(part.coords.x) && Number.isFinite(part.coords.y)) {
      coords.push({ partId: id, x: part.coords.x, y: part.coords.y });
    } else if (Number.isFinite(part.x) && Number.isFinite(part.y)) {
      coords.push({ partId: id, x: part.x, y: part.y });
    }
  }
  return coords;
}

/**
 * Construct a standardized diagnostic object carrying `{ severity, code, message, fix, hint, partIds, coords, time }`.
 *
 * @param {{
 *   severity: PreflightSeverity,
 *   code: string,
 *   message: string,
 *   fix: string,
 *   partIds?: string[],
 *   coords?: DiagnosticCoord[],
 *   time?: number | null,
 *   [key: string]: any,
 * }} spec
 * @returns {PreflightDiagnostic}
 */
function makeDiagnostic(spec) {
  const { severity, code, message, fix, partIds = [], coords = [], time = null, ...rest } = spec;
  return {
    severity,
    code,
    message,
    fix,
    hint: fix,
    partIds: uniq(partIds),
    coords: Array.isArray(coords) ? coords : [],
    time: Number.isFinite(time) ? time : null,
    ...rest,
  };
}

/**
 * Run static + netlist pre-simulation diagnostics on a circuit or board.
 *
 * @param {object | import('./types.js').Part[]} circuit
 * @param {import('./types.js').Net[]} [maybeNets]
 * @returns {PreflightDiagnostic[]}
 */
export function runCircuitPreflight(circuit, maybeNets) {
  const { parts, nets, pinStates, vcc: defaultVcc, powered } = normalizeCircuit(circuit, maybeNets);
  /** @type {PreflightDiagnostic[]} */
  const diagnostics = [];

  /** @type {Map<string, import('./types.js').Part>} */
  const partById = new Map();
  for (const p of parts) {
    if (p && p.id) partById.set(p.id, p);
  }

  function emitDiag(spec) {
    const ids = uniq(spec.partIds || []);
    const coords = spec.coords !== undefined ? spec.coords : coordsForParts(ids, partById);
    diagnostics.push(makeDiagnostic({
      severity: spec.severity,
      code: spec.code,
      message: spec.message,
      fix: spec.fix ?? spec.hint ?? '',
      partIds: ids,
      coords,
      time: spec.time ?? null,
    }));
  }

  if (!powered) {
    emitDiag({
      code: 'UNPOWERED_RAIL',
      severity: 'warning',
      partIds: [],
      message: 'Board power is currently switched off.',
      fix: 'Enable board power (setPower(true)) before running the simulation.',
    });
  }

  /** @type {Map<string, string>} "partId.terminal" -> netId */
  const termToNet = new Map();
  /** @type {Map<string, string>} "partId.terminalLower" -> netId */
  const termLowerToNet = new Map();
  /** @type {Map<string, import('./types.js').Net>} */
  const netById = new Map();

  for (const net of nets) {
    if (!net || !net.id) continue;
    netById.set(net.id, net);
    const terms = Array.isArray(net.terminals) ? net.terminals : [];
    for (const t of terms) {
      if (!t || !t.part || t.terminal === undefined) continue;
      termToNet.set(`${t.part}.${t.terminal}`, net.id);
      termLowerToNet.set(`${t.part}.${String(t.terminal).toLowerCase()}`, net.id);
    }
  }

  function netOf(partId, terminal) {
    return termToNet.get(`${partId}.${terminal}`)
      ?? termLowerToNet.get(`${partId}.${String(terminal).toLowerCase()}`)
      ?? null;
  }

  // ─── Classify supply nets (VCC / power sources) and ground nets (GND) ───
  /** @type {Map<string, Array<{ partId: string, voltage: number | null, label: string }>>} */
  const vccSourcesByNet = new Map();
  /** @type {Map<string, Array<{ partId: string, label: string }>>} */
  const gndSourcesByNet = new Map();
  /** @type {Set<string>} */
  const explicitGndSymbolNets = new Set();

  function addVccSource(netId, entry) {
    if (!netId) return;
    if (!vccSourcesByNet.has(netId)) vccSourcesByNet.set(netId, []);
    vccSourcesByNet.get(netId).push(entry);
  }

  function addGndSource(netId, entry) {
    if (!netId) return;
    if (!gndSourcesByNet.has(netId)) gndSourcesByNet.set(netId, []);
    gndSourcesByNet.get(netId).push(entry);
  }

  for (const part of parts) {
    if (!part) continue;
    if (part.kind === 'vcc') {
      const n = netOf(part.id, 'vcc') ?? (Array.isArray(part.terminals) && part.terminals[0] ? netOf(part.id, part.terminals[0]) : null);
      const volts = Number.isFinite(part.params?.volts) ? Number(part.params.volts) : defaultVcc;
      addVccSource(n, { partId: part.id, voltage: volts, label: `VCC "${part.id}" (${volts} V)` });
    } else if (part.kind === 'gnd' || part.kind === 'earth') {
      const n = netOf(part.id, 'gnd') ?? (Array.isArray(part.terminals) && part.terminals[0] ? netOf(part.id, part.terminals[0]) : null);
      if (n) {
        explicitGndSymbolNets.add(n);
        addGndSource(n, { partId: part.id, label: `GND "${part.id}"` });
      }
    } else if (part.kind === 'vsource' || part.kind === 'battery' || part.kind === 'power_supply') {
      const posNet = netOf(part.id, 'pos') ?? netOf(part.id, '+') ?? netOf(part.id, 'vcc');
      const negNet = netOf(part.id, 'neg') ?? netOf(part.id, '-') ?? netOf(part.id, 'gnd');
      const volts = Number.isFinite(part.params?.volts) ? Number(part.params.volts) : null;
      addVccSource(posNet, { partId: part.id, voltage: volts, label: `${part.kind} "${part.id}".pos` });
      addGndSource(negNet, { partId: part.id, label: `${part.kind} "${part.id}".neg` });
    } else if (REGULATOR_KINDS.has(part.kind)) {
      const outNet = netOf(part.id, 'out') ?? netOf(part.id, 'vout');
      const volts = Number.isFinite(part.params?.volts) ? Number(part.params.volts)
        : part.kind === 'lm7805' ? 5.0
        : part.kind === 'ld1117v33' ? 3.3
        : null;
      addVccSource(outNet, { partId: part.id, voltage: volts, label: `${part.kind} "${part.id}".out` });
    }
  }

  // Zero-ohm / closed-path adjacency for short-circuit & LED current-limit tracing.
  // `includeOpenSwitches`: false for hard VCC-GND short (only closed switch/0Ω/fuse),
  // true for LED current-limiting check (an LED with only a button/switch and no resistor
  // will burn out the instant the button is pressed!).
  function buildZeroOhmNeighbors(includeOpenSwitches) {
    /** @type {Map<string, Array<{ toNet: string, partId: string }>>} */
    const adj = new Map();
    function link(n1, n2, partId) {
      if (!n1 || !n2 || n1 === n2) return;
      if (!adj.has(n1)) adj.set(n1, []);
      if (!adj.has(n2)) adj.set(n2, []);
      adj.get(n1).push({ toNet: n2, partId });
      adj.get(n2).push({ toNet: n1, partId });
    }

    for (const part of parts) {
      if (!part) continue;
      if (part.kind === 'resistor') {
        const ohms = Number(part.params?.ohms);
        if (Number.isFinite(ohms) && ohms <= 0) {
          link(netOf(part.id, 'a'), netOf(part.id, 'b'), part.id);
        }
      } else if (part.kind === 'fuse') {
        link(netOf(part.id, 'a'), netOf(part.id, 'b'), part.id);
      } else if (part.kind === 'switch' || part.kind === 'button') {
        const isClosed = Boolean(part.params?.closed || part.params?.pressed);
        if (includeOpenSwitches || isClosed) {
          link(netOf(part.id, 'a'), netOf(part.id, 'b'), part.id);
        }
      }
    }
    return adj;
  }

  function reachableNets(startNet, adj) {
    /** @type {Map<string, string[]>} netId -> via partIds */
    const visited = new Map();
    if (!startNet) return visited;
    visited.set(startNet, []);
    const queue = [startNet];
    while (queue.length > 0) {
      const cur = queue.shift();
      const pathParts = visited.get(cur);
      const edges = adj.get(cur);
      if (!edges) continue;
      for (const e of edges) {
        if (!visited.has(e.toNet)) {
          visited.set(e.toNet, [...pathParts, e.partId]);
          queue.push(e.toNet);
        }
      }
    }
    return visited;
  }

  const hardZeroAdj = buildZeroOhmNeighbors(false);
  const switchZeroAdj = buildZeroOhmNeighbors(true);

  // ─── Check 1: Direct VCC-to-GND short circuit ───────────────────────────
  const reportedShorts = new Set();
  for (const [vccNet, vccEntries] of vccSourcesByNet.entries()) {
    const reached = reachableNets(vccNet, hardZeroAdj);
    for (const [reachedNet, viaParts] of reached.entries()) {
      const gndEntries = gndSourcesByNet.get(reachedNet);
      if (!gndEntries || gndEntries.length === 0) continue;
      const key = `${vccNet}->${reachedNet}`;
      if (reportedShorts.has(key)) continue;
      reportedShorts.add(key);

      const partIds = uniq([
        ...vccEntries.map(e => e.partId),
        ...viaParts,
        ...gndEntries.map(e => e.partId),
      ]);
      emitDiag({
        code: 'VCC_GND_SHORT',
        severity: 'error',
        partIds,
        message: `Direct short circuit between power (${vccEntries[0].label}) and ground (${gndEntries[0].label})${viaParts.length ? ` via ${viaParts.join(', ')}` : ` on net "${vccNet}"`}.`,
        fix: 'Remove the direct connection between power and ground or insert an appropriate load/resistor.',
      });
    }
  }

  // ─── Check 2: Conflicting output-to-output pin drive ────────────────────
  for (const net of nets) {
    if (!net || !Array.isArray(net.terminals)) continue;
    /** @type {Array<{ partId: string, desc: string, kind: 'ic' | 'mcu-pp' | 'vcc' | 'gnd', voltage?: number | null, driveHigh?: boolean }>} */
    const drivers = [];

    for (const t of net.terminals) {
      const part = partById.get(t.part);
      if (!part) continue;

      if (part.kind === 'mcu') {
        const ps = getPinState(pinStates, t.terminal);
        if (ps && ps.mode === 'pushpull') {
          drivers.push({
            partId: part.id,
            desc: `${part.id}.${t.terminal} (pushpull ${ps.driveHigh ? 'HIGH' : 'LOW'})`,
            kind: 'mcu-pp',
            driveHigh: Boolean(ps.driveHigh),
          });
        }
      } else if (isPushPullOutputTerminal(part, t.terminal)) {
        drivers.push({
          partId: part.id,
          desc: `${part.id}.${t.terminal} (${part.kind} output)`,
          kind: 'ic',
        });
      }
    }

    // Multiple active push-pull outputs on the same net
    if (drivers.length >= 2) {
      emitDiag({
        code: 'OUTPUT_CONFLICT',
        severity: 'error',
        partIds: uniq(drivers.map(d => d.partId)),
        message: `Conflicting output-to-output drive on net "${net.id}": ${drivers.map(d => d.desc).join(' and ')} are wired together.`,
        fix: 'Connect only one push-pull output per net, or use open-drain/tri-state outputs with proper bus arbitration.',
      });
    } else if (drivers.length === 1) {
      // Single push-pull driver fighting a supply rail directly
      const d = drivers[0];
      const vccHere = vccSourcesByNet.get(net.id);
      const gndHere = gndSourcesByNet.get(net.id);
      if (d.kind === 'mcu-pp' && d.driveHigh === false && vccHere && vccHere.length > 0) {
        emitDiag({
          code: 'OUTPUT_CONFLICT',
          severity: 'error',
          partIds: uniq([d.partId, ...vccHere.map(v => v.partId)]),
          message: `Conflicting drive on net "${net.id}": ${d.desc} is shorted directly to ${vccHere[0].label}.`,
          fix: 'Do not connect a push-pull GPIO output directly to a VCC power rail; insert a series resistor or configure the pin as input/open-drain.',
        });
      } else if (d.kind === 'mcu-pp' && d.driveHigh === true && gndHere && gndHere.length > 0) {
        emitDiag({
          code: 'OUTPUT_CONFLICT',
          severity: 'error',
          partIds: uniq([d.partId, ...gndHere.map(g => g.partId)]),
          message: `Conflicting drive on net "${net.id}": ${d.desc} is shorted directly to ${gndHere[0].label}.`,
          fix: 'Do not connect a push-pull GPIO output directly to GND; insert a series resistor or configure the pin as input.',
        });
      }
    }

    // Two supply rails of different voltages shorted on the same net (e.g. 5V and 3.3V)
    const vccEntries = vccSourcesByNet.get(net.id);
    if (vccEntries && vccEntries.length >= 2) {
      const finiteVolts = vccEntries.filter(v => Number.isFinite(v.voltage));
      if (finiteVolts.length >= 2) {
        const minV = Math.min(...finiteVolts.map(v => v.voltage));
        const maxV = Math.max(...finiteVolts.map(v => v.voltage));
        if (Math.abs(maxV - minV) > 1e-3) {
          emitDiag({
            code: 'OUTPUT_CONFLICT',
            severity: 'error',
            partIds: uniq(finiteVolts.map(v => v.partId)),
            message: `Conflicting power rails on net "${net.id}": ${finiteVolts.map(v => v.label).join(' and ')} have different voltages.`,
            fix: 'Keep power rails with different voltages on separate nets and use a level shifter between voltage domains.',
          });
        }
      }
    }
  }

  // ─── Check 3: LED without a series current-limiting resistor ────────────
  function describeStiffEndpoint(netId) {
    const reached = reachableNets(netId, switchZeroAdj);
    for (const [rNet, viaParts] of reached.entries()) {
      const vccList = vccSourcesByNet.get(rNet);
      if (vccList && vccList.length > 0) {
        return { kind: 'vcc', partIds: [vccList[0].partId, ...viaParts], label: vccList[0].label };
      }
      const gndList = gndSourcesByNet.get(rNet);
      if (gndList && gndList.length > 0) {
        return { kind: 'gnd', partIds: [gndList[0].partId, ...viaParts], label: gndList[0].label };
      }
      const net = netById.get(rNet);
      if (net && Array.isArray(net.terminals)) {
        for (const t of net.terminals) {
          const p = partById.get(t.part);
          if (!p) continue;
          if (p.kind === 'mcu') {
            return { kind: 'gpio', partIds: [p.id, ...viaParts], label: `GPIO "${p.id}.${t.terminal}"` };
          }
          if (isPushPullOutputTerminal(p, t.terminal)) {
            return { kind: 'output', partIds: [p.id, ...viaParts], label: `output "${p.id}.${t.terminal}"` };
          }
        }
      }
    }
    return null;
  }

  for (const part of parts) {
    if (!part) continue;
    if (part.kind === 'led') {
      const netA = netOf(part.id, 'anode');
      const netK = netOf(part.id, 'cathode');
      if (!netA || !netK || netA === netK) continue;

      const anodeEnd = describeStiffEndpoint(netA);
      const cathodeEnd = describeStiffEndpoint(netK);

      // Flag when anode reaches a stiff high/drive source (VCC, GPIO, push-pull output)
      // AND cathode reaches a stiff sink (GND, GPIO, push-pull output).
      const anodeCanDrive = anodeEnd && (anodeEnd.kind === 'vcc' || anodeEnd.kind === 'gpio' || anodeEnd.kind === 'output');
      const cathodeCanSink = cathodeEnd && (cathodeEnd.kind === 'gnd' || cathodeEnd.kind === 'gpio' || cathodeEnd.kind === 'output');
      if (anodeCanDrive && cathodeCanSink) {
        emitDiag({
          code: 'LED_NO_CURRENT_LIMIT',
          severity: 'error',
          partIds: uniq([part.id, ...anodeEnd.partIds, ...cathodeEnd.partIds]),
          message: `LED "${part.id}" is connected directly between ${anodeEnd.label} and ${cathodeEnd.label} without a series current-limiting resistor.`,
          fix: 'Insert a series current-limiting resistor (typically 220 Ω – 1 kΩ) in series with the LED.',
        });
      }
    }
  }

  // ─── Check 4: I2C bus (SDA/SCL) missing pull-up resistors to VCC ────────
  function hasPullupToVcc(i2cNetId) {
    for (const part of parts) {
      if (!part) continue;
      if (part.kind === 'resistor' || part.kind === 'potentiometer') {
        const ohms = Number(part.params?.ohms);
        if (Number.isFinite(ohms) && ohms <= 0) continue;
        const nA = netOf(part.id, 'a');
        const nB = netOf(part.id, 'b');
        let otherNet = null;
        if (nA === i2cNetId && nB && nB !== i2cNetId) otherNet = nB;
        else if (nB === i2cNetId && nA && nA !== i2cNetId) otherNet = nA;
        if (!otherNet) continue;

        const reached = reachableNets(otherNet, hardZeroAdj);
        for (const rNet of reached.keys()) {
          if (vccSourcesByNet.has(rNet)) return true;
        }
      }
    }
    return false;
  }

  for (const net of nets) {
    if (!net || !Array.isArray(net.terminals)) continue;
    let i2cLine = null;
    const busParts = [];
    for (const t of net.terminals) {
      const termStr = String(t.terminal || '');
      if (I2C_SDA_RE.test(termStr)) {
        i2cLine = i2cLine || 'SDA';
        busParts.push(t.part);
      } else if (I2C_SCL_RE.test(termStr)) {
        i2cLine = i2cLine || 'SCL';
        busParts.push(t.part);
      }
    }
    if (!i2cLine) continue;
    if (!hasPullupToVcc(net.id)) {
      emitDiag({
        code: 'I2C_MISSING_PULLUP',
        severity: 'warning',
        partIds: uniq(busParts),
        message: `I2C ${i2cLine} line on net "${net.id}" is missing a pull-up resistor to VCC.`,
        fix: `Connect a 4.7 kΩ (2.2 kΩ – 10 kΩ) pull-up resistor between ${i2cLine} (net "${net.id}") and VCC.`,
      });
    }
  }

  // ─── Check 5: Floating / unconnected power pins on active ICs ───────────
  for (const part of parts) {
    if (!part) continue;
    const powerPins = expectedPowerPinsFor(part);
    if (powerPins.length === 0) continue;

    const missingPins = [];
    for (const pin of powerPins) {
      const netId = netOf(part.id, pin);
      if (!netId) {
        missingPins.push(pin);
        continue;
      }
      const net = netById.get(netId);
      const count = Array.isArray(net?.terminals) ? net.terminals.length : 0;
      if (count <= 1) {
        missingPins.push(pin);
      }
    }

    if (missingPins.length > 0) {
      emitDiag({
        code: 'FLOATING_POWER_PIN',
        severity: 'error',
        partIds: [part.id],
        message: `Active IC "${part.id}" (${part.kind}) has unconnected power pin(s): ${missingPins.join(', ')}.`,
        fix: 'Wire every VCC/VDD pin to a powered supply rail and every GND/VSS pin to common ground.',
      });
    }
  }

  // ─── Check 6: Unpowered supply rails & Missing common GND reference ─────
  // 6a: Any net hosting consumer positive power pins (vcc/vdd/...) with no
  //     power source reachable through zero-ohm links.
  const reportedUnpoweredNets = new Set();
  for (const net of nets) {
    if (!net || !Array.isArray(net.terminals)) continue;
    const consumers = [];
    for (const t of net.terminals) {
      const p = partById.get(t.part);
      if (!p || SUPPLY_ONLY_KINDS.has(p.kind) || REGULATOR_KINDS.has(p.kind)) continue;
      if (isPositivePowerPin(t.terminal)) {
        consumers.push(p.id);
      }
    }
    if (consumers.length === 0) continue;

    const reached = reachableNets(net.id, switchZeroAdj);
    let hasPowerSource = false;
    for (const rNet of reached.keys()) {
      if (vccSourcesByNet.has(rNet)) {
        hasPowerSource = true;
        break;
      }
    }
    if (!hasPowerSource && !reportedUnpoweredNets.has(net.id)) {
      reportedUnpoweredNets.add(net.id);
      emitDiag({
        code: 'UNPOWERED_RAIL',
        severity: 'error',
        partIds: uniq(consumers),
        message: `Supply rail on net "${net.id}" powers ${uniq(consumers).join(', ')} but has no power source (VCC, battery, voltage source, or regulator).`,
        fix: 'Connect a VCC rail, battery, voltage source, or voltage regulator output to this supply net.',
      });
    }
  }

  // 6b: Missing common GND reference between MCU and peripherals (or entire circuit)
  const mcus = parts.filter(p => p && p.kind === 'mcu');
  const hasAnyGndSource = gndSourcesByNet.size > 0;
  const hasAnyVccSource = vccSourcesByNet.size > 0;

  if (hasAnyVccSource && !hasAnyGndSource && parts.length > 1) {
    emitDiag({
      code: 'MISSING_COMMON_GND',
      severity: 'error',
      partIds: uniq(parts.filter(p => !SUPPLY_ONLY_KINDS.has(p.kind)).map(p => p.id)),
      message: 'Circuit has a power source but no GND reference.',
      fix: 'Add a GND symbol and connect the ground pins of the power supply, MCU, and peripherals to it.',
    });
  } else if (mcus.length > 0) {
    // Determine the MCU's ground net(s) if it declares an explicit gnd/vss pin.
    const mcuExplicitGndNets = new Set();
    for (const mcu of mcus) {
      for (const term of mcu.terminals || []) {
        if (isGroundPowerPin(term)) {
          const n = netOf(mcu.id, term);
          if (n) mcuExplicitGndNets.add(n);
        }
      }
    }

    for (const part of parts) {
      if (!part || part.kind === 'mcu' || SUPPLY_ONLY_KINDS.has(part.kind) || PASSIVE_KINDS.has(part.kind)) continue;
      for (const term of part.terminals || []) {
        if (!isGroundPowerPin(term)) continue;
        const periphGndNet = netOf(part.id, term);
        if (!periphGndNet) continue; // Already caught by FLOATING_POWER_PIN

        // Check if this peripheral's GND net connects to a GND source or the MCU's GND net
        const reached = reachableNets(periphGndNet, hardZeroAdj);
        let sharesCommonGnd = false;
        for (const rNet of reached.keys()) {
          if (mcuExplicitGndNets.size > 0) {
            // If MCU has an explicit GND pin, peripheral must either be on the same net
            // OR both must be tied to explicit GND symbols (which share reference 0 V).
            if (mcuExplicitGndNets.has(rNet)) {
              sharesCommonGnd = true;
              break;
            }
            const mcuHasExplicitGndSymbol = [...mcuExplicitGndNets].some(mn => explicitGndSymbolNets.has(mn));
            if (mcuHasExplicitGndSymbol && explicitGndSymbolNets.has(rNet)) {
              sharesCommonGnd = true;
              break;
            }
          } else if (gndSourcesByNet.has(rNet)) {
            sharesCommonGnd = true;
            break;
          }
        }

        if (!sharesCommonGnd) {
          emitDiag({
            code: 'MISSING_COMMON_GND',
            severity: 'error',
            partIds: uniq([mcus[0].id, part.id]),
            message: `Peripheral "${part.id}" (${part.kind}) ground pin "${term}" on net "${periphGndNet}" does not share a common GND reference with MCU "${mcus[0].id}".`,
            fix: 'Tie the GND pin of the peripheral and the MCU/power supply together to a common GND net.',
          });
        }
      }
    }
  }

  // ─── Check 7: Typo-similar net labels (Levenshtein distance <= 1) ──────
  // Catch dangling single-endpoint nets whose label is within edit distance 1
  // of another named net (e.g. `VCC_3V3` vs `VCC_3V`, `SDA` vs `SDA1`).
  const namedNets = nets.filter(n => n && typeof n.id === 'string' && n.id.length >= 2 && !AUTO_NET_NAME_RE.test(n.id));
  const reportedTypoPairs = new Set();
  for (let i = 0; i < namedNets.length; i++) {
    for (let j = i + 1; j < namedNets.length; j++) {
      const a = namedNets[i];
      const b = namedNets[j];
      if (a.id === b.id) continue;
      const countA = Array.isArray(a.terminals) ? a.terminals.length : 0;
      const countB = Array.isArray(b.terminals) ? b.terminals.length : 0;
      // Only flag when at least one net is single-endpoint (dangling), avoiding
      // false positives on distinct multi-endpoint bus lines (e.g. SCL vs SCK).
      if (countA > 1 && countB > 1) continue;
      if (Math.abs(a.id.length - b.id.length) > 1) continue;

      const dist = levenshteinDistance(a.id.toLowerCase(), b.id.toLowerCase());
      if (dist <= 1) {
        const pairKey = [a.id, b.id].sort().join('\0');
        if (reportedTypoPairs.has(pairKey)) continue;
        reportedTypoPairs.add(pairKey);

        const suspect = countA <= countB ? a : b;
        const primary = suspect === a ? b : a;
        const involvedParts = uniq([
          ...(Array.isArray(a.terminals) ? a.terminals.map(t => t.part) : []),
          ...(Array.isArray(b.terminals) ? b.terminals.map(t => t.part) : []),
        ]);
        emitDiag({
          code: 'TYPO_SIMILAR_NET_LABEL',
          severity: 'warning',
          partIds: involvedParts,
          message: `Single-endpoint net "${suspect.id}" is nearly identical to net "${primary.id}" (edit distance ${dist}) and may be a net label typo.`,
          fix: `Rename net "${suspect.id}" to "${primary.id}" if they are meant to be connected, or give it a distinct name.`,
        });
      }
    }
  }

  // ─── Check 8: Pin-role floating inputs (MCU/gate/comparator/opamp) ─────
  for (const part of parts) {
    if (!part) continue;
    const floatingInputs = [];

    if (part.kind === 'mcu') {
      const candidatePins = new Set(Array.isArray(part.terminals) ? part.terminals : []);
      for (const pin of candidatePins) {
        const ps = getPinState(pinStates, pin);
        if (!ps || ps.mode !== 'input') continue; // input-pullup / input-pulldown are safely pulled
        const netId = netOf(part.id, pin);
        const count = netId ? (netById.get(netId)?.terminals?.length || 0) : 0;
        if (!netId || count <= 1) {
          floatingInputs.push(pin);
        }
      }
    } else if (STATIC_INPUT_PINS[part.kind]) {
      const known = STATIC_INPUT_PINS[part.kind];
      const declared = Array.isArray(part.terminals) && part.terminals.length > 0
        ? new Set(part.terminals.map(t => String(t).toLowerCase()))
        : null;
      const toCheck = declared
        ? part.terminals.filter(t => known.includes(String(t).toLowerCase()))
        : known;

      for (const pin of toCheck) {
        const netId = netOf(part.id, pin);
        const count = netId ? (netById.get(netId)?.terminals?.length || 0) : 0;
        if (!netId || count <= 1) {
          floatingInputs.push(pin);
        }
      }
    }

    if (floatingInputs.length > 0) {
      emitDiag({
        code: 'FLOATING_INPUT_PIN',
        severity: 'warning',
        partIds: [part.id],
        message: `${part.kind === 'mcu' ? 'MCU' : `Device (${part.kind})`} "${part.id}" has floating high-impedance input pin(s): ${floatingInputs.join(', ')}.`,
        fix: part.kind === 'mcu'
          ? `Connect ${part.id}.${floatingInputs[0]} to a driven signal, add an external pull-up/pull-down resistor, or configure the pin as input-pullup/input-pulldown.`
          : `Tie unused input pin(s) (${floatingInputs.join(', ')}) on "${part.id}" to a valid logic level (GND or VCC) or a driven net.`,
      });
    }
  }

  return diagnostics;
}

/**
 * Convert a SPICE/MNA solver failure into a structured, machine-actionable
 * culprit diagnostic (`E_NEWTON` or `E_NUMERIC`) naming the offending part/pin
 * and a concrete fix.
 *
 * @param {Error | Record<string, any>} solverError
 * @param {{ parts?: import('./types.js').Part[], nets?: import('./types.js').Net[] }} [context]
 * @returns {PreflightDiagnostic & { culprit: { partId: string | null, pin: string | null, node: string | null } }}
 */
export function buildSolverBlameDiagnostic(solverError, context = {}) {
  const err = solverError && typeof solverError === 'object' ? solverError : { message: String(solverError || 'Solver failure') };
  const rawCode = String(err.code || '').toUpperCase();
  const rawName = String(err.name || '');
  const rawMsg = String(err.message || '');

  // Classify into E_NEWTON vs E_NUMERIC
  let code = 'E_NUMERIC';
  if (
    rawCode === 'E_NEWTON' ||
    rawCode === 'CONVERGENCE_FAILED' ||
    rawName === 'SpiceConvergenceError' ||
    /newton|converg/i.test(rawMsg)
  ) {
    code = 'E_NEWTON';
  } else if (
    rawCode === 'E_NUMERIC' ||
    rawCode === 'SINGULAR_MATRIX' ||
    rawName === 'SpiceSingularMatrixError' ||
    /singular|nan|inf|pivot|numeric|matrix/i.test(rawMsg)
  ) {
    code = 'E_NUMERIC';
  }

  const parts = Array.isArray(context.parts) ? context.parts : [];
  const nets = Array.isArray(context.nets) ? context.nets : [];
  const partById = new Map(parts.filter(p => p && p.id).map(p => [p.id, p]));

  const details = err.details && typeof err.details === 'object' ? err.details : {};
  let partId = err.partId ?? err.element ?? err.device ?? details.partId ?? details.element ?? (Array.isArray(err.elementIds) && err.elementIds[0] ? err.elementIds[0] : null);
  let pin = err.pin ?? err.terminal ?? details.pin ?? details.terminal ?? null;
  const node = err.node ?? err.net ?? details.node ?? details.net ?? (Array.isArray(err.nodeIds) && err.nodeIds[0] ? err.nodeIds[0] : null);
  const rawTime = err.time ?? err.simTime ?? details.time ?? details.simTime;
  const time = Number.isFinite(rawTime) ? rawTime : null;
  const iterations = err.iterations ?? details.iterations;
  const residual = err.residual ?? details.residual;

  // If solver only reported a node/net, infer the most likely culprit part & pin from context
  if (!partId && node && nets.length > 0) {
    const net = nets.find(n => n && n.id === node);
    if (net && Array.isArray(net.terminals) && net.terminals.length > 0) {
      const preferred = net.terminals.find(t => {
        const p = partById.get(t.part);
        return p && NONLINEAR_CULPRIT_KINDS.has(p.kind);
      }) || net.terminals[0];
      partId = preferred.part;
      if (!pin) pin = preferred.terminal;
    }
  } else if (partId && !pin && node && nets.length > 0) {
    const net = nets.find(n => n && n.id === node);
    const match = net?.terminals?.find(t => t.part === partId);
    if (match) pin = match.terminal;
  }

  const partIds = partId ? [String(partId)] : [];
  const coords = Array.isArray(err.coords)
    ? err.coords
    : coordsForParts(partIds, partById);

  const targetDesc = partId
    ? (pin ? `${partId}.${pin}` : String(partId))
    : (node ? `net "${node}"` : 'circuit');
  const timeSuffix = time !== null ? ` at t=${time}s` : '';

  let message;
  let fix;
  if (code === 'E_NEWTON') {
    const iterInfo = Number.isFinite(iterations) ? ` after ${iterations} Newton iterations` : '';
    const residInfo = Number.isFinite(residual) ? ` (residual ${residual.toExponential(2)})` : '';
    message = `Newton-Raphson solver failed to converge on ${targetDesc}${node && partId ? ` (net "${node}")` : ''}${timeSuffix}${iterInfo}${residInfo}.${rawMsg ? ` ${rawMsg}` : ''}`;
    fix = partId
      ? `Check biasing and nonlinear steepness around ${targetDesc}: add small series resistance (e.g. 1 Ω–10 Ω), reduce transient timestep, or enable gmin/source stepping.`
      : 'Check nonlinear device biasing (diodes/transistors/op-amps), add small series resistance to stiff loops, or enable gmin/source stepping.';
  } else {
    message = `Numerical solver failure (singular matrix or non-finite value) involving ${targetDesc}${node && partId ? ` (net "${node}")` : ''}${timeSuffix}.${rawMsg ? ` ${rawMsg}` : ''}`;
    fix = partId
      ? `Ensure ${targetDesc} has a valid DC path to GND (e.g. add a 1 MΩ bleed resistor to GND) and is not part of an ideal voltage-source or inductor short loop.`
      : 'Ensure every floating node has a DC path to GND (e.g. 1 MΩ bleed resistor) and remove any ideal voltage-source or inductor short loops.';
  }

  return /** @type {any} */ (makeDiagnostic({
    severity: 'error',
    code,
    message,
    fix,
    partIds,
    coords,
    time,
    culprit: {
      partId: partId ? String(partId) : null,
      pin: pin ? String(pin) : null,
      node: node ? String(node) : null,
    },
  }));
}

/**
 * Summarize a preflight diagnostics array into counts and an overall `ok` flag.
 *
 * @param {PreflightDiagnostic[]} diagnostics
 */
export function summarizePreflight(diagnostics) {
  const list = Array.isArray(diagnostics) ? diagnostics : [];
  let errorCount = 0;
  let warningCount = 0;
  let infoCount = 0;
  for (const d of list) {
    if (d.severity === 'error') errorCount++;
    else if (d.severity === 'warning') warningCount++;
    else infoCount++;
  }
  return {
    ok: errorCount === 0,
    errorCount,
    warningCount,
    infoCount,
    diagnostics: list,
  };
}
