// SPDX-License-Identifier: MPL-2.0
/**
 * High-Level SPICE Diagnostics, Streaming Simulation & `.measure` Engine
 * (`SPICE-DIAG-STREAM`).
 *
 * Bridges `src/spice-parser.js` onto `cw-board`'s own `BoardImpl`, MNA solver,
 * and native complex sparse LU AC engine (`src/ac.js`).
 *
 * Runtime-agnostic (zero external dependencies, no `node:` imports) so it runs
 * identically in both browser and Node environments.
 *
 * @module
 */

import { BoardImpl, estimateTransientTmax } from './board.js';
import { acSweep } from './ac.js';
import { generalizedPoleZeroRoots, describeRoot } from './pz.js';
import {
  solveSpiceTf,
  solveLoopGain,
  analyzeHarmonicDistortion,
} from './stability.js';
import {
  solveMNA,
  expandPassiveParasitics,
  normalizeIntegrationMethod,
  findNet,
} from './mna.js';
import {
  SpiceError,
  SpiceParseError,
  SpiceCycleError,
  SpiceConvergenceError,
  SpiceSingularMatrixError,
  parseSpiceNetlist,
  evaluateSpiceExpr,
  normalizeNodeName,
} from './spice-parser.js';
import {
  applyPartBypassToNetlist,
  synthesizeRailSources,
} from './spice-physics-ext.js';

/**
 * @typedef {object} SpiceDiagnostic
 * @property {string} code
 * @property {'error' | 'warning' | 'info'} severity
 * @property {number|null} line
 * @property {string[]} nodeIds
 * @property {string[]} elementIds
 * @property {string} message
 * @property {string} hint
 */

// ─── Structured Netlist Validation / Diagnostics ────────────────────────────

/**
 * Validate a SPICE3 netlist (raw text or already-parsed object) and return
 * structured, machine-actionable diagnostics without throwing on malformed
 * decks.
 *
 * Detected codes:
 *   - `PARSE_ERROR`
 *   - `CYCLE_ERROR`
 *   - `UNKNOWN_SUBCKT`
 *   - `UNKNOWN_MODEL`
 *   - `VOLTAGE_SOURCE_LOOP`
 *   - `FLOATING_NODE`
 *   - `NO_DC_PATH_TO_GROUND`
 *
 * @param {string|object} netlistOrParsed
 * @param {object} [opts]
 * @returns {{ valid: boolean, diagnostics: SpiceDiagnostic[], parsed: object|null }}
 */
export function validateSpiceNetlist(netlistOrParsed, opts = {}) {
  /** @type {SpiceDiagnostic[]} */
  const diagnostics = [];

  let parsed = null;
  if (typeof netlistOrParsed === 'string') {
    try {
      parsed = parseSpiceNetlist(netlistOrParsed, { ...opts, allowUnknownSubckt: true });
    } catch (err) {
      if (err instanceof SpiceCycleError) {
        diagnostics.push({
          code: 'CYCLE_ERROR',
          severity: 'error',
          line: err.line ?? null,
          nodeIds: err.nodeIds ?? [],
          elementIds: err.elementIds ?? [],
          message: err.message,
          hint: 'Break the circular .include, .lib, .param, or .subckt reference.',
        });
        return { valid: false, diagnostics, parsed: null };
      }
      if (err instanceof SpiceParseError || err instanceof SpiceError) {
        diagnostics.push({
          code: err.code || 'PARSE_ERROR',
          severity: 'error',
          line: err.line ?? null,
          nodeIds: err.nodeIds ?? [],
          elementIds: err.elementIds ?? [],
          message: err.message,
          hint: 'Check SPICE element syntax, node count, or directive arguments.',
        });
        return { valid: false, diagnostics, parsed: null };
      }
      diagnostics.push({
        code: 'PARSE_ERROR',
        severity: 'error',
        line: null,
        nodeIds: [],
        elementIds: [],
        message: String(err?.message ?? err),
        hint: 'Check SPICE deck syntax.',
      });
      return { valid: false, diagnostics, parsed: null };
    }
  } else if (netlistOrParsed && typeof netlistOrParsed === 'object') {
    parsed = netlistOrParsed;
  } else {
    diagnostics.push({
      code: 'PARSE_ERROR',
      severity: 'error',
      line: null,
      nodeIds: [],
      elementIds: [],
      message: 'Expected SPICE netlist string or parsed netlist object',
      hint: 'Pass a SPICE deck string or the result of parseSpiceNetlist().',
    });
    return { valid: false, diagnostics, parsed: null };
  }

  // 1. Unknown subcircuits
  for (const u of parsed.unknownSubckts ?? []) {
    diagnostics.push({
      code: 'UNKNOWN_SUBCKT',
      severity: 'error',
      line: u.line ?? null,
      nodeIds: [],
      elementIds: [u.name],
      message: `Subcircuit "${u.subcktName}" referenced by "${u.name}" is not defined`,
      hint: `Add a .subckt ${u.subcktName} ... .ends definition or .include the library defining it.`,
    });
  }

  // 2. Unknown models & missing controlling voltage sources for H/F
  const vsourceNames = new Set(
    parsed.elements.filter((e) => e.kind === 'V').map((e) => e.name.toLowerCase()),
  );
  for (const el of parsed.elements) {
    if ((el.kind === 'D' || el.kind === 'Q' || el.kind === 'M') && el.model) {
      if (!parsed.models.has(el.model.toLowerCase())) {
        diagnostics.push({
          code: 'UNKNOWN_MODEL',
          severity: 'error',
          line: el.line ?? null,
          nodeIds: [...el.nodes],
          elementIds: [el.name],
          message: `Model "${el.model}" referenced by "${el.name}" is not defined`,
          hint: `Add a .model ${el.model} ... directive to the netlist.`,
        });
      }
    }
    if ((el.kind === 'H' || el.kind === 'F') && el.vctrl) {
      if (!vsourceNames.has(el.vctrl.toLowerCase())) {
        diagnostics.push({
          code: 'PARSE_ERROR',
          severity: 'error',
          line: el.line ?? null,
          nodeIds: [...el.nodes],
          elementIds: [el.name],
          message: `Controlling voltage source "${el.vctrl}" referenced by "${el.name}" does not exist`,
          hint: `Define a voltage source "${el.vctrl}" (e.g. 0V sense source) in the circuit.`,
        });
      }
    }
  }

  // 3. Voltage source loops (ideal voltage constraints: V, E output, H output)
  /** @type {Map<string, Array<{ to: string, el: object }>>} */
  const vAdj = new Map();
  const addVEdge = (a, b, el) => {
    if (!vAdj.has(a)) vAdj.set(a, []);
    if (!vAdj.has(b)) vAdj.set(b, []);
    vAdj.get(a).push({ to: b, el });
    vAdj.get(b).push({ to: a, el });
  };
  const findVPath = (start, goal) => {
    const visited = new Set([start]);
    const queue = [{ node: start, pathNodes: [start], pathEls: [] }];
    while (queue.length > 0) {
      const { node, pathNodes, pathEls } = queue.shift();
      for (const edge of vAdj.get(node) ?? []) {
        if (edge.to === goal) {
          return { nodes: [...pathNodes, goal], els: [...pathEls, edge.el] };
        }
        if (!visited.has(edge.to)) {
          visited.add(edge.to);
          queue.push({
            node: edge.to,
            pathNodes: [...pathNodes, edge.to],
            pathEls: [...pathEls, edge.el],
          });
        }
      }
    }
    return null;
  };

  for (const el of parsed.elements) {
    if (el.kind === 'V' || el.kind === 'E' || el.kind === 'H') {
      const [np, nn] = el.nodes;
      if (np === nn) {
        diagnostics.push({
          code: 'VOLTAGE_SOURCE_LOOP',
          severity: 'error',
          line: el.line ?? null,
          nodeIds: [np],
          elementIds: [el.name],
          message: `Voltage source "${el.name}" is shorted across node "${np}"`,
          hint: 'Connect the positive and negative terminals to distinct nodes or insert a series resistor.',
        });
        continue;
      }
      const existing = findVPath(np, nn);
      if (existing) {
        const elIds = [...existing.els.map((e) => e.name), el.name];
        const nodeIds = [...new Set(existing.nodes)];
        diagnostics.push({
          code: 'VOLTAGE_SOURCE_LOOP',
          severity: 'error',
          line: el.line ?? null,
          nodeIds,
          elementIds: elIds,
          message: `Ideal voltage source loop detected involving ${elIds.join(', ')}`,
          hint: 'Break the loop by inserting a small series resistance in at least one branch.',
        });
      } else {
        addVEdge(np, nn, el);
      }
    }
  }

  // 4. Floating nodes (non-ground nodes with < 2 terminal connections)
  /** @type {Map<string, string[]>} */
  const nodeElements = new Map();
  for (const el of parsed.elements) {
    for (const n of el.nodes) {
      if (!nodeElements.has(n)) nodeElements.set(n, []);
      nodeElements.get(n).push(el.name);
    }
  }
  for (const [node, els] of nodeElements) {
    if (node === '0') continue;
    if (els.length < 2) {
      diagnostics.push({
        code: 'FLOATING_NODE',
        severity: 'error',
        line: null,
        nodeIds: [node],
        elementIds: [...new Set(els)],
        message: `Node "${node}" is floating (only ${els.length} terminal connected: ${els.join(', ')})`,
        hint: `Connect node "${node}" to at least one additional element or ground (0).`,
      });
    }
  }

  // 5. DC path to ground (0)
  const hasGround = nodeElements.has('0');
  if (!hasGround && parsed.elements.length > 0) {
    const allNodes = [...nodeElements.keys()];
    diagnostics.push({
      code: 'NO_DC_PATH_TO_GROUND',
      severity: 'error',
      line: null,
      nodeIds: allNodes,
      elementIds: parsed.elements.map((e) => e.name),
      message: 'Circuit has no ground reference node (0 or GND)',
      hint: 'Connect at least one reference node to ground (0).',
    });
  } else if (hasGround) {
    /** @type {Map<string, Set<string>>} */
    const dcAdj = new Map();
    const addDcEdge = (a, b) => {
      if (!a || !b || a === b) return;
      if (!dcAdj.has(a)) dcAdj.set(a, new Set());
      if (!dcAdj.has(b)) dcAdj.set(b, new Set());
      dcAdj.get(a).add(b);
      dcAdj.get(b).add(a);
    };
    for (const el of parsed.elements) {
      switch (el.kind) {
        case 'R':
        case 'L':
        case 'V':
        case 'D':
          addDcEdge(el.nodes[0], el.nodes[1]);
          break;
        case 'Q':
          addDcEdge(el.nodes[1], el.nodes[2]); // B-E
          addDcEdge(el.nodes[1], el.nodes[0]); // B-C
          break;
        case 'M':
          addDcEdge(el.nodes[0], el.nodes[2]); // D-S (gate is DC-insulated)
          break;
        case 'E':
        case 'H':
          addDcEdge(el.nodes[0], el.nodes[1]); // output branch
          break;
        case 'C':
          // A capacitor with finite parallel leakage resistance provides a DC path
          if (Number(el.params?.rleak) > 0) addDcEdge(el.nodes[0], el.nodes[1]);
          break;
        default:
          // Ideal C, I, G, F output provide no DC path to ground
          break;
      }
    }
    const reached = new Set(['0']);
    const queue = ['0'];
    while (queue.length > 0) {
      const cur = queue.shift();
      for (const nxt of dcAdj.get(cur) ?? []) {
        if (!reached.has(nxt)) {
          reached.add(nxt);
          queue.push(nxt);
        }
      }
    }
    const ungrounded = [...nodeElements.keys()].filter((n) => !reached.has(n));
    if (ungrounded.length > 0) {
      const touchedEls = new Set();
      for (const n of ungrounded) {
        for (const id of nodeElements.get(n) ?? []) touchedEls.add(id);
      }
      diagnostics.push({
        code: 'NO_DC_PATH_TO_GROUND',
        severity: 'error',
        line: null,
        nodeIds: ungrounded,
        elementIds: [...touchedEls],
        message: `Node(s) without DC path to ground: ${ungrounded.join(', ')}`,
        hint: 'Add a high-value bleed resistor (e.g. 1G) to ground or check for series capacitors/current sources isolating the node.',
      });
    }
  }

  const valid = !diagnostics.some((d) => d.severity === 'error');
  return { valid, diagnostics, parsed };
}

// ─── Compiler: Parsed SPICE Netlist → cw-board { parts, nets } ──────────────

function buildSourceParams(el, tranHints = {}) {
  const spec = el.spec ?? { dc: 0, hasExplicitDc: true, ac: null, waveform: null };
  const isCurrent = el.kind === 'I';
  const baseKey = isCurrent ? 'amps' : 'volts';

  if (!spec.waveform) {
    return { [baseKey]: spec.dc };
  }

  const wf = spec.waveform;
  const defaultTstep = tranHints.tstep ?? 1e-6;
  const defaultTstop = tranHints.tstop ?? 1e-3;

  if (wf.type === 'sin') {
    const t0Val = wf.offset + wf.amplitude * Math.sin((wf.phase * Math.PI) / 180);
    return {
      wave: 'spice-sine',
      offset: wf.offset,
      amplitude: wf.amplitude,
      freq: wf.freq,
      td: wf.td,
      theta: wf.theta,
      phase: wf.phase,
      dcValue: spec.hasExplicitDc ? spec.dc : t0Val,
    };
  }
  if (wf.type === 'pulse') {
    const tr = wf.tr !== null && wf.tr > 0 ? wf.tr : Math.max(defaultTstep, 1e-9);
    const tf = wf.tf !== null && wf.tf > 0 ? wf.tf : Math.max(defaultTstep, 1e-9);
    const pw = wf.pw !== null ? wf.pw : Math.max(defaultTstop, tr + tf);
    const per = wf.per !== null && wf.per > 0 ? wf.per : Math.max(defaultTstop * 2, tr + pw + tf + defaultTstep);
    return {
      wave: 'spice-pulse',
      v1: wf.v1,
      v2: wf.v2,
      td: wf.td,
      tr,
      tf,
      pw,
      per,
      dcValue: spec.hasExplicitDc ? spec.dc : wf.v1,
    };
  }
  if (wf.type === 'exp') {
    const tau1 = wf.tau1 !== null && wf.tau1 > 0 ? wf.tau1 : Math.max(defaultTstep, 1e-6);
    const td2 = wf.td2 !== null ? wf.td2 : wf.td1 + 5 * tau1;
    const tau2 = wf.tau2 !== null && wf.tau2 > 0 ? wf.tau2 : tau1;
    return {
      wave: 'spice-exp',
      v1: wf.v1,
      v2: wf.v2,
      td1: wf.td1,
      tau1,
      td2,
      tau2,
      dcValue: spec.hasExplicitDc ? spec.dc : wf.v1,
    };
  }
  if (wf.type === 'pwl') {
    return {
      wave: 'spice-pwl',
      points: wf.points,
      dcValue: spec.hasExplicitDc ? spec.dc : wf.points[0][1],
    };
  }
  return { [baseKey]: spec.dc };
}

/**
 * Compile a flattened parsed SPICE netlist into `cw-board` `{ parts, nets }`
 * plus metadata for AC sources and controlling-source lookups.
 *
 * @param {object} parsed
 * @param {object} [tranHints]
 */
export function compileSpiceToBoard(parsed, tranHints = {}) {
  const parts = [];
  /** @type {Map<string, Array<{ part: string, terminal: string }>>} */
  const netTerms = new Map();

  const connect = (netId, partId, terminal) => {
    const nid = normalizeNodeName(netId);
    if (!netTerms.has(nid)) netTerms.set(nid, []);
    netTerms.get(nid).push({ part: partId, terminal });
  };

  // Explicit ground symbol on node '0'
  parts.push({ id: '__GND__', kind: 'gnd', params: {}, terminals: ['gnd'] });
  connect('0', '__GND__', 'gnd');

  // Collect H/F elements that sense a V-source current so we can splice their
  // 0V sensing branches in series with the target V-source's pos terminal.
  /** @type {Map<string, Array<object>>} vctrlLower -> H/F elements */
  const sensedBy = new Map();
  for (const el of parsed.elements) {
    if (el.kind === 'H' || el.kind === 'F') {
      const key = el.vctrl.toLowerCase();
      if (!sensedBy.has(key)) sensedBy.set(key, []);
      sensedBy.get(key).push(el);
    }
  }

  /** @type {Map<string, { partId: string, ac: { mag: number, phase: number }|null, kind: string }>} */
  const sourceMeta = new Map();
  /** @type {Map<string, { inp: string, inn: string }>} */
  const senseWiring = new Map();

  // First pass: wire V-sources and allocate series sense chains for any H/F referencing them
  for (const el of parsed.elements) {
    if (el.kind === 'V') {
      const watchers = sensedBy.get(el.name.toLowerCase()) ?? [];
      let posNode = el.nodes[0];
      for (let w = 0; w < watchers.length; w++) {
        const watcher = watchers[w];
        const midNode = `__sense_${watcher.name}`;
        senseWiring.set(watcher.name, { inp: posNode, inn: midNode });
        posNode = midNode;
      }
      const params = buildSourceParams(el, tranHints);
      parts.push({
        id: el.name,
        kind: 'vsource',
        params,
        terminals: ['pos', 'neg'],
      });
      connect(posNode, el.name, 'pos');
      connect(el.nodes[1], el.name, 'neg');
      sourceMeta.set(el.name.toLowerCase(), {
        partId: el.name,
        ac: el.spec?.ac ?? null,
        kind: 'vsource',
      });
    }
  }

  // Second pass: all other elements
  for (const el of parsed.elements) {
    switch (el.kind) {
      case 'V':
        break; // already handled above

      case 'I': {
        // SPICE: I1 n+ n- val draws current from n+ to n-.
        // cw-board isource injects current into pos and extracts from neg.
        const params = buildSourceParams(el, tranHints);
        parts.push({
          id: el.name,
          kind: 'isource',
          params,
          terminals: ['pos', 'neg'],
        });
        connect(el.nodes[1], el.name, 'pos');
        connect(el.nodes[0], el.name, 'neg');
        sourceMeta.set(el.name.toLowerCase(), {
          partId: el.name,
          ac: el.spec?.ac ?? null,
          kind: 'isource',
        });
        break;
      }

      case 'R':
        parts.push({
          id: el.name,
          kind: 'resistor',
          params: { ohms: el.value },
          terminals: ['a', 'b'],
        });
        connect(el.nodes[0], el.name, 'a');
        connect(el.nodes[1], el.name, 'b');
        break;

      case 'C': {
        const ep = el.params ?? {};
        const params = {
          farads: el.value,
          ...(Number.isFinite(Number(ep.ic)) ? { ic: Number(ep.ic) } : {}),
          ...(Number(ep.esr) > 0 ? { esr: Number(ep.esr) } : {}),
          ...(Number(ep.esl) > 0 ? { esl: Number(ep.esl) } : {}),
          ...(Number(ep.rleak) > 0 ? { rleak: Number(ep.rleak) } : {}),
        };
        parts.push({
          id: el.name,
          kind: 'capacitor',
          params,
          terminals: ['a', 'b'],
        });
        connect(el.nodes[0], el.name, 'a');
        connect(el.nodes[1], el.name, 'b');
        break;
      }

      case 'L': {
        const ep = el.params ?? {};
        const params = {
          henrys: el.value,
          ...(Number.isFinite(Number(ep.ic)) ? { ic: Number(ep.ic) } : {}),
          ...(Number(ep.dcr) > 0 ? { dcr: Number(ep.dcr) } : {}),
          ...(Number(ep.rcore) > 0 ? { rcore: Number(ep.rcore) } : {}),
          ...(Number(ep.cp) > 0 ? { cp: Number(ep.cp) } : {}),
        };
        parts.push({
          id: el.name,
          kind: 'inductor',
          params,
          terminals: ['a', 'b'],
        });
        connect(el.nodes[0], el.name, 'a');
        connect(el.nodes[1], el.name, 'b');
        break;
      }

      case 'D': {
        const model = parsed.models.get(el.model.toLowerCase());
        const mp = model?.params ?? {};
        const params = {
          model: 'shockley',
          is: Number.isFinite(mp.is) ? mp.is : 1e-14,
          n: Number.isFinite(mp.n) ? mp.n : 1,
          rs: Number.isFinite(mp.rs) ? mp.rs : 0,
        };
        parts.push({
          id: el.name,
          kind: 'diode',
          params,
          terminals: ['anode', 'cathode'],
        });
        connect(el.nodes[0], el.name, 'anode');
        connect(el.nodes[1], el.name, 'cathode');
        break;
      }

      case 'Q': {
        const model = parsed.models.get(el.model.toLowerCase());
        const mp = model?.params ?? {};
        const isPnp = model?.type === 'PNP';
        const params = isPnp
          ? {
              beta: Number.isFinite(mp.bf) ? mp.bf : 100,
              is: Number.isFinite(mp.is) ? mp.is : 1e-14,
              n: Number.isFinite(mp.nf) ? mp.nf : (Number.isFinite(mp.n) ? mp.n : 1),
            }
          : {
              model: 'shockley',
              beta: Number.isFinite(mp.bf) ? mp.bf : 100,
              br: Number.isFinite(mp.br) ? mp.br : 1,
              is: Number.isFinite(mp.is) ? mp.is : 1e-14,
              n: Number.isFinite(mp.nf) ? mp.nf : (Number.isFinite(mp.n) ? mp.n : 1),
              ...(Number.isFinite(mp.vaf) ? { vaf: mp.vaf } : {}),
              ...(Number.isFinite(mp.ikf) ? { ikf: mp.ikf } : {}),
              ...(Number.isFinite(mp.rb) ? { rb: mp.rb } : {}),
              ...(Number.isFinite(mp.rc) ? { rc: mp.rc } : {}),
              ...(Number.isFinite(mp.cje) ? { cje: mp.cje } : {}),
              ...(Number.isFinite(mp.cjc) ? { cjc: mp.cjc } : {}),
              ...(Number.isFinite(mp.tf) ? { tf: mp.tf } : {}),
            };
        parts.push({
          id: el.name,
          kind: isPnp ? 'pnp' : 'npn',
          params,
          terminals: ['collector', 'base', 'emitter'],
        });
        connect(el.nodes[0], el.name, 'collector');
        connect(el.nodes[1], el.name, 'base');
        connect(el.nodes[2], el.name, 'emitter');
        break;
      }

      case 'M': {
        const model = parsed.models.get(el.model.toLowerCase());
        const mp = model?.params ?? {};
        const ip = el.params ?? {};
        if (model?.type === 'VDMOS') {
          const channel = mp.channel === 'pchan' || model.flags?.includes('pchan') ? 'pchan' : 'nchan';
          const params = {
            channel,
            ...(Number.isFinite(mp.vto) ? { vto: mp.vto } : (Number.isFinite(mp.vth) ? { vto: mp.vth } : {})),
            ...(Number.isFinite(mp.kp) ? { kp: mp.kp } : {}),
            ...(Number.isFinite(mp.lambda) ? { lambda: mp.lambda } : {}),
            ...(Number.isFinite(mp.rd) ? { rd: mp.rd } : {}),
            ...(Number.isFinite(mp.rs) ? { rs: mp.rs } : {}),
            ...(Number.isFinite(mp.rg) ? { rg: mp.rg } : {}),
            ...(Number.isFinite(mp.is) ? { is: mp.is } : {}),
            ...(Number.isFinite(mp.n) ? { n: mp.n } : {}),
            ...(Number.isFinite(mp.rb) ? { rb: mp.rb } : {}),
            ...(Number.isFinite(mp.cgs) ? { cgs: mp.cgs } : {}),
            ...(Number.isFinite(mp.cgd) ? { cgd: mp.cgd } : {}),
            ...(Number.isFinite(mp.cgdmin) ? { cgdmin: mp.cgdmin } : {}),
            ...(Number.isFinite(mp.cgdmax) ? { cgdmax: mp.cgdmax } : {}),
            ...(Number.isFinite(mp.a) ? { a: mp.a } : {}),
            ...(Number.isFinite(mp.cds) ? { cds: mp.cds } : {}),
            ...(Number.isFinite(mp.cjo) ? { cjo: mp.cjo } : {}),
            ...(Number.isFinite(ip.m) ? { m: ip.m } : (Number.isFinite(mp.m) ? { m: mp.m } : {})),
          };
          parts.push({
            id: el.name,
            kind: 'vdmos',
            params,
            terminals: ['drain', 'gate', 'source'],
          });
          connect(el.nodes[0], el.name, 'drain');
          connect(el.nodes[1], el.name, 'gate');
          connect(el.nodes[2], el.name, 'source');
          break;
        }
        const isPmos = model?.type === 'PMOS';
        const levelNum = Number(mp.level);
        if (levelNum === 49 || levelNum === 8) {
          const params = {
            ...mp,
            level: 49,
            model: 'bsim3',
            w: Number.isFinite(ip.w) ? ip.w : (Number.isFinite(mp.w) ? mp.w : 5e-6),
            l: Number.isFinite(ip.l) ? ip.l : (Number.isFinite(mp.l) ? mp.l : 5e-6),
            ...(Number.isFinite(ip.m) ? { m: ip.m } : (Number.isFinite(mp.m) ? { m: mp.m } : {})),
          };
          parts.push({
            id: el.name,
            kind: isPmos ? 'pmos' : 'nmos',
            params,
            terminals: ['drain', 'gate', 'source', 'bulk'],
          });
          connect(el.nodes[0], el.name, 'drain');
          connect(el.nodes[1], el.name, 'gate');
          connect(el.nodes[2], el.name, 'source');
          connect(el.nodes[3] ?? el.nodes[2], el.name, 'bulk');
          break;
        }
        const params = {
          model: 'level1',
          vth: Number.isFinite(mp.vto) ? mp.vto : (Number.isFinite(mp.vth) ? mp.vth : (isPmos ? -0.7 : 0.7)),
          kp: Number.isFinite(mp.kp) ? mp.kp : 2e-5,
          w: Number.isFinite(ip.w) ? ip.w : (Number.isFinite(mp.w) ? mp.w : 1e-4),
          l: Number.isFinite(ip.l) ? ip.l : (Number.isFinite(mp.l) ? mp.l : 1e-4),
          lambda: Number.isFinite(mp.lambda) ? mp.lambda : 0,
          ...(Number.isFinite(mp.gamma) ? { gamma: mp.gamma } : {}),
          ...(Number.isFinite(mp.phi) ? { phi: mp.phi } : {}),
        };
        parts.push({
          id: el.name,
          kind: isPmos ? 'pmos' : 'nmos',
          params,
          terminals: ['drain', 'gate', 'source', 'bulk'],
        });
        connect(el.nodes[0], el.name, 'drain');
        connect(el.nodes[1], el.name, 'gate');
        connect(el.nodes[2], el.name, 'source');
        connect(el.nodes[3] ?? el.nodes[2], el.name, 'bulk');
        break;
      }

      case 'E':
        parts.push({
          id: el.name,
          kind: 'vcvs',
          params: { gain: el.value },
          terminals: ['outp', 'outn', 'inp', 'inn'],
        });
        connect(el.nodes[0], el.name, 'outp');
        connect(el.nodes[1], el.name, 'outn');
        connect(el.nodes[2], el.name, 'inp');
        connect(el.nodes[3], el.name, 'inn');
        break;

      case 'G':
        // SPICE: G1 n+ n- nc+ nc- gm draws current from n+ to n-.
        // cw-board vccs injects +gm*(V(inp)-V(inn)) into outp, extracts from outn.
        parts.push({
          id: el.name,
          kind: 'vccs',
          params: { gm: el.value },
          terminals: ['outp', 'outn', 'inp', 'inn'],
        });
        connect(el.nodes[1], el.name, 'outp');
        connect(el.nodes[0], el.name, 'outn');
        connect(el.nodes[2], el.name, 'inp');
        connect(el.nodes[3], el.name, 'inn');
        break;

      case 'H': {
        const sense = senseWiring.get(el.name);
        if (!sense) {
          throw new SpiceParseError(
            `CCVS "${el.name}" references unknown controlling voltage source "${el.vctrl}"`,
            { line: el.line, elementIds: [el.name] },
          );
        }
        parts.push({
          id: el.name,
          kind: 'ccvs',
          params: { rm: el.value },
          terminals: ['outp', 'outn', 'inp', 'inn'],
        });
        connect(el.nodes[0], el.name, 'outp');
        connect(el.nodes[1], el.name, 'outn');
        connect(sense.inp, el.name, 'inp');
        connect(sense.inn, el.name, 'inn');
        break;
      }

      case 'F': {
        const sense = senseWiring.get(el.name);
        if (!sense) {
          throw new SpiceParseError(
            `CCCS "${el.name}" references unknown controlling voltage source "${el.vctrl}"`,
            { line: el.line, elementIds: [el.name] },
          );
        }
        // SPICE: F1 n+ n- Vctrl gain draws current from n+ to n-.
        // cw-board cccs injects +beta*I_sense into outp, extracts from outn.
        parts.push({
          id: el.name,
          kind: 'cccs',
          params: { beta: el.value },
          terminals: ['outp', 'outn', 'inp', 'inn'],
        });
        connect(el.nodes[1], el.name, 'outp');
        connect(el.nodes[0], el.name, 'outn');
        connect(sense.inp, el.name, 'inp');
        connect(sense.inn, el.name, 'inn');
        break;
      }

      default:
        throw new SpiceParseError(`Unsupported compiled element kind "${el.kind}"`, {
          line: el.line, elementIds: [el.name],
        });
    }
  }

  let finalParts = parts;
  let finalNets = [...netTerms.entries()].map(([id, terminals]) => ({ id, terminals }));
  let railResult = null;
  if (tranHints.railFlags) {
    railResult = synthesizeRailSources(finalParts, finalNets, tranHints.railFlags, tranHints.railOptions);
    finalParts = railResult.parts;
    finalNets = railResult.nets;
  }
  if (tranHints.bypass) {
    const bypassed = applyPartBypassToNetlist(finalParts, finalNets, tranHints.bypass, tranHints.bypassOptions);
    finalParts = bypassed.parts;
    finalNets = bypassed.nets;
  }
  const userNodes = parsed.nodes.filter((n) => n !== '0' && !n.startsWith('__sense_'));

  return {
    parts: finalParts,
    nets: finalNets,
    sourceMeta,
    userNodes,
    ...(railResult ? { railSources: railResult.sources, railConflicts: railResult.conflicts } : {}),
  };
}

// ─── AC Frequency Grid Generator ────────────────────────────────────────────

/**
 * Generate a SPICE3 `.ac` frequency grid (`dec`, `oct`, or `lin`).
 *
 * @param {'dec'|'oct'|'lin'} sweepType
 * @param {number} points
 * @param {number} fstart
 * @param {number} fstop
 * @returns {number[]}
 */
export function generateAcFrequencies(sweepType, points, fstart, fstop) {
  if (!(fstart > 0) || !(fstop >= fstart) || !(points >= 1)) {
    throw new SpiceParseError(`Invalid .ac sweep range: ${sweepType} ${points} ${fstart} ${fstop}`);
  }
  const freqs = [];
  if (sweepType === 'lin') {
    if (points === 1 || fstart === fstop) return [fstart];
    for (let k = 0; k < points; k++) {
      freqs.push(fstart + ((fstop - fstart) * k) / (points - 1));
    }
    return freqs;
  }
  const base = sweepType === 'oct' ? 2 : 10;
  let k = 0;
  while (true) {
    const f = fstart * Math.pow(base, k / points);
    if (f > fstop * (1 + 1e-12)) break;
    freqs.push(Math.min(f, fstop));
    if (f >= fstop * (1 - 1e-12)) break;
    k++;
    if (k > 100000) break;
  }
  if (freqs.length === 0) freqs.push(fstart);
  return freqs;
}

// ─── Small-signal .noise / .pz helpers ─────────────────────────────────────

function currentsIntoTerminals(branchCurrents) {
  const out = new Map();
  for (const [partId, terminals] of branchCurrents ?? []) {
    out.set(partId, new Map([...terminals].map(([terminal, amps]) => [terminal, amps === 0 ? 0 : -amps])));
  }
  return out;
}

/**
 * Translate a SPICE `.options temp`/`.options tnom` pair to the board's
 * 25 °C-calibrated junction reference. SPICE model cards state IS/IS(T) at
 * `tnom` (default 27 °C); when temp equals tnom no junction shift applies,
 * even though the absolute temperature is not 25 °C.
 */
function spiceBoardTemperatureC(parsed, defaultTempC = null) {
  const rawTemp = parsed?.options?.temp;
  if (rawTemp === undefined || rawTemp === null || rawTemp === '') {
    return defaultTempC !== null && Number.isFinite(Number(defaultTempC))
      ? Number(defaultTempC) : null;
  }
  const temp = Number(rawTemp);
  if (!Number.isFinite(temp)) return null;
  const rawTnom = parsed?.options?.tnom;
  const tnom = Number.isFinite(Number(rawTnom)) ? Number(rawTnom) : 27;
  return 25 + (temp - tnom);
}

function smallSignalBoard(compiled, parsed) {
  const board = new BoardImpl(5);
  board.setNetlist(compiled.parts, compiled.nets);
  const tempC = Number.isFinite(Number(parsed.options?.temp)) ? Number(parsed.options.temp) : 27;
  board.setTemperature(tempC);
  const op = board._solveDcOperatingPoint({
    parts: board._solveParts,
    controls: new Map(),
    deviceStates: board._deviceStates,
    tSeconds: 0,
    dcSources: true,
  });
  if (op.converged === false) {
    throw new SpiceConvergenceError('DC operating point failed to converge');
  }
  const opBranchCurrents = currentsIntoTerminals(op.branchCurrents);
  return {
    board,
    op,
    opBranchCurrents,
    tempK: tempC + 273.15,
    acArgs: {
      parts: board._solveParts,
      nets: board._solveNets,
      pinSources: board._pinSources(),
      controls: new Map(),
      vcc: board.vcc,
      opVoltages: op.nodeVoltages,
      opBranchCurrents,
      opRegions: op.opampRegions,
      deviceStates: board._deviceStates,
      partTemperatures: board._thermal?.temps ?? null,
      analysisProfile: 'source-analysis-v1',
      nodeRegularizationSiemens: 1e-12,
    },
  };
}

function terminalNetMap(compiled) {
  const map = new Map();
  for (const net of compiled.nets) {
    for (const t of net.terminals) map.set(`${t.part}\0${t.terminal}`, net.id);
  }
  return map;
}

function collectNoiseSources(compiled, small) {
  const netOf = terminalNetMap(compiled);
  const currentOf = (partId, terminal) => {
    const v = small.opBranchCurrents.get(partId)?.get(terminal);
    if (Number.isFinite(v)) return v;
    const raw = small.op.branchCurrents?.get(partId)?.get(terminal);
    return Number.isFinite(raw) ? -raw : 0;
  };
  const KB = 1.380649e-23;
  const Q = 1.602176634e-19;
  const sources = [];
  for (const part of compiled.parts) {
    const P = part.params ?? {};
    const net = (t) => netOf.get(`${part.id}\0${t}`);
    if (part.kind === 'resistor') {
      const R = Number(P.ohms);
      if (!(R > 0) || !Number.isFinite(R)) continue;
      const a = net('a');
      const b = net('b');
      if (!a || !b) continue;
      sources.push({
        partId: part.id, kind: 'resistor', posNet: a, negNet: b,
        psd: (4 * KB * small.tempK) / R,
      });
    } else if (part.kind === 'led' || part.kind === 'diode') {
      const current = Math.abs(currentOf(part.id, 'anode'));
      const a = net('anode');
      const k = net('cathode');
      if (current > 0 && a && k) {
        sources.push({
          partId: part.id, kind: part.kind, posNet: a, negNet: k,
          psd: 2 * Q * current,
        });
      }
    } else if (part.kind === 'npn' || part.kind === 'pnp') {
      const c = net('collector');
      const b = net('base');
      const e = net('emitter');
      const ic = Math.abs(currentOf(part.id, 'collector'));
      const ib = Math.abs(currentOf(part.id, 'base'));
      if (ic > 0 && c && e) {
        sources.push({
          partId: part.id, kind: `${part.kind}-ic`, posNet: c, negNet: e,
          psd: 2 * Q * ic,
        });
      }
      if (ib > 0 && b && e) {
        sources.push({
          partId: part.id, kind: `${part.kind}-ib`, posNet: b, negNet: e,
          psd: 2 * Q * ib,
        });
      }
    }
  }
  return sources;
}

function integrateNoiseBand(amplitudes, frequencies, sweepType) {
  if (!amplitudes || amplitudes.length !== frequencies.length) return null;
  if (amplitudes.some((v) => v === null || !Number.isFinite(v))) return null;
  if (frequencies.length < 2) return 0;
  let integral = 0;
  for (let i = 1; i < frequencies.length; i++) {
    const f0 = frequencies[i - 1];
    const f1 = frequencies[i];
    const p0 = amplitudes[i - 1] * amplitudes[i - 1];
    const p1 = amplitudes[i] * amplitudes[i];
    if (sweepType === 'lin') {
      integral += 0.5 * (p0 + p1) * (f1 - f0);
    } else {
      integral += 0.5 * (p0 * f0 + p1 * f1) * Math.log(f1 / f0);
    }
  }
  return Math.sqrt(Math.max(0, integral));
}

function sortedRoots(roots) {
  return roots.map(describeRoot).sort((a, b) => (a.re - b.re) || (a.im - b.im));
}

function solveSpiceNoise(compiled, parsed, analysis, srcMeta, small) {
  const frequencies = generateAcFrequencies(
    analysis.sweepType, analysis.points, analysis.fstart, analysis.fstop,
  );
  const sources = collectNoiseSources(compiled, small);
  const rows = acSweep({
    ...small.acArgs,
    sourceId: srcMeta.partId,
    frequencies,
    probes: compiled.userNodes,
    freqs: frequencies,
    noise: {
      outputPos: analysis.output,
      outputNeg: analysis.reference,
      sources,
    },
  });
  const onoiseSpectrum = rows.map((r) => r.noise.onoiseSpectrum);
  const inoiseSpectrum = rows.map((r) => r.noise.inoiseSpectrum);
  const partIds = [...new Set(sources.map((s) => s.partId))];
  const contributions = {};
  for (const partId of partIds) {
    const on = rows.map((r) => r.noise.contributions[partId]?.onoiseSpectrum ?? 0);
    const inz = rows.map((r) => r.noise.contributions[partId]?.inoiseSpectrum ?? null);
    contributions[partId] = {
      onoiseSpectrum: on,
      inoiseSpectrum: inz.slice(),
      onoiseTotal: integrateNoiseBand(on, frequencies, analysis.sweepType),
      inoiseTotal: integrateNoiseBand(inz, frequencies, analysis.sweepType),
    };
  }
  return {
    output: analysis.output,
    reference: analysis.reference,
    inputSource: srcMeta.partId,
    sweepType: analysis.sweepType,
    frequencies,
    onoiseSpectrum,
    inoiseSpectrum,
    onoiseTotal: integrateNoiseBand(onoiseSpectrum, frequencies, analysis.sweepType),
    inoiseTotal: integrateNoiseBand(inoiseSpectrum, frequencies, analysis.sweepType),
    contributions,
  };
}

function solveSpicePz(compiled, parsed, analysis, small) {
  const firstSource = [...compiled.sourceMeta.values()][0] ?? null;
  const dense = acSweep({
    ...small.acArgs,
    nodeRegularizationSiemens: 0,
    sourceId: firstSource?.partId,
    freqs: [],
    dense: true,
  });
  const N0 = dense.N;
  const m1 = dense.matrix(1);
  const m2 = dense.matrix(2);
  let scale = 1;
  for (let i = 0; i < m1.re.length; i++) {
    scale = Math.max(scale, Math.abs(m1.re[i]), Math.abs(m1.im[i]), Math.abs(m2.re[i]), Math.abs(m2.im[i]));
  }
  for (let i = 0; i < m1.re.length; i++) {
    if (Math.abs(m2.re[i] - m1.re[i]) > 1e-8 * scale
        || Math.abs(m2.im[i] - 2 * m1.im[i]) > 1e-8 * scale) {
      throw new SpiceParseError(
        'Pole-zero analysis requires a polynomial (G + sC) circuit; non-linear frequency-dependent parts are unsupported',
        { line: analysis.line },
      );
    }
  }
  let N = N0;
  let G = Float64Array.from(m1.re);
  let C = Float64Array.from(m1.im);
  const netOf = terminalNetMap(compiled);
  const sourceParts = compiled.parts.filter((p) => p.kind === 'vsource');
  const findSourceBetween = (n1, n2) => sourceParts.find((p) => {
    const pos = netOf.get(`${p.id}\0pos`);
    const neg = netOf.get(`${p.id}\0neg`);
    return (pos === n1 && neg === n2) || (pos === n2 && neg === n1);
  });

  const ip = dense.idxOf(analysis.inputPos);
  const ineg = dense.idxOf(analysis.inputNeg);
  if ((ip === undefined && ineg === undefined) || analysis.inputPos === analysis.inputNeg) {
    throw new SpiceParseError('.pz input port must connect two distinct non-ground nodes', { line: analysis.line });
  }
  let b = new Float64Array(N);
  let inputBranchRow = null;
  let inputSource = findSourceBetween(analysis.inputPos, analysis.inputNeg);
  if (inputSource) {
    const rowIdx = dense.rowIndex.get(inputSource.id);
    if (rowIdx === undefined) {
      throw new SpiceParseError(`.pz input source "${inputSource.id}" has no AC branch row`, { line: analysis.line });
    }
    inputBranchRow = dense.nodeCount + rowIdx;
    b[inputBranchRow] = 1;
  } else {
    // Insert an ideal input voltage source between the named input nodes.
    const oldN = N;
    N = oldN + 1;
    const G2 = new Float64Array(N * N);
    const C2 = new Float64Array(N * N);
    for (let i = 0; i < oldN; i++) {
      for (let j = 0; j < oldN; j++) {
        G2[i * N + j] = G[i * oldN + j];
        C2[i * N + j] = C[i * oldN + j];
      }
    }
    const row = oldN;
    if (ip !== undefined) { G2[ip * N + row] += 1; G2[row * N + ip] += 1; }
    if (ineg !== undefined) { G2[ineg * N + row] -= 1; G2[row * N + ineg] -= 1; }
    G = G2;
    C = C2;
    b = new Float64Array(N);
    b[row] = 1;
    inputBranchRow = row;
    inputSource = null;
  }

  const c = new Float64Array(N);
  if (analysis.outputMode === 'vol') {
    const outP = dense.idxOf(analysis.outputPos);
    const outN = dense.idxOf(analysis.outputNeg);
    if (outP === undefined && outN === undefined) {
      throw new SpiceParseError('.pz voltage output port is grounded on both terminals', { line: analysis.line });
    }
    if (analysis.outputPos === analysis.outputNeg) {
      throw new SpiceParseError('.pz output port must connect two distinct nodes', { line: analysis.line });
    }
    if (outP !== undefined) c[outP] += 1;
    if (outN !== undefined) c[outN] -= 1;
  } else {
    const outSource = findSourceBetween(analysis.outputPos, analysis.outputNeg);
    if (!outSource || !dense.rowIndex.has(outSource.id)) {
      throw new SpiceParseError('.pz current output requires a voltage source between out+ and out-', { line: analysis.line });
    }
    c[dense.nodeCount + dense.rowIndex.get(outSource.id)] = 1;
  }

  const wantPoles = analysis.mode === 'pol' || analysis.mode === 'pz';
  const wantZeros = analysis.mode === 'zer' || analysis.mode === 'pz';
  const poles = wantPoles
    ? sortedRoots(generalizedPoleZeroRoots(G, C, N))
    : [];
  let zeros = [];
  if (wantZeros) {
    const M = N + 1;
    const GA = new Float64Array(M * M);
    const CA = new Float64Array(M * M);
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        GA[i * M + j] = G[i * N + j];
        CA[i * M + j] = C[i * N + j];
      }
    }
    for (let i = 0; i < N; i++) {
      GA[i * M + N] = -b[i];
      GA[N * M + i] = c[i];
    }
    zeros = sortedRoots(generalizedPoleZeroRoots(GA, CA, M));
  }
  return {
    mode: analysis.mode,
    outputMode: analysis.outputMode,
    input: { pos: analysis.inputPos, neg: analysis.inputNeg },
    output: { pos: analysis.outputPos, neg: analysis.outputNeg },
    inputSource: inputSource?.id ?? null,
    poles,
    zeros,
  };
}

// ─── DC transfer function / DC sensitivity / .four helpers ──────────────────

function evaluateSpiceDcOutput(compiled, output, op) {
  if (output.kind === 'v') {
    const vp = output.pos === '0' ? 0 : (op.nodeVoltages.get(output.pos) ?? 0);
    const vn = output.neg === '0' ? 0 : (op.nodeVoltages.get(output.neg) ?? 0);
    return vp - vn;
  }
  const meta = compiled.sourceMeta.get(String(output.source).toLowerCase());
  if (!meta || meta.kind !== 'vsource') {
    throw new RangeError(`output "${output.label}" must reference a voltage source`);
  }
  const raw = op.branchCurrents?.get(meta.partId)?.get('pos') ?? 0;
  // solveMNA's raw branch current is positive out of the source; ngspice's
  // i(Vsrc) is positive into the source's positive terminal.
  return -raw;
}

function solveSpiceDcPoint(compiled, parsed, parts, output) {
  const board = new BoardImpl(5);
  board.setNetlist(parts, compiled.nets);
  const tempC = Number.isFinite(Number(parsed.options?.temp)) ? Number(parsed.options.temp) : 27;
  board.setTemperature(tempC);
  const op = board._solveDcOperatingPoint({
    parts: board._solveParts,
    controls: new Map(),
    deviceStates: board._deviceStates,
    tSeconds: 0,
    dcSources: true,
  });
  if (op.converged === false) {
    throw new SpiceConvergenceError('DC operating point failed to converge');
  }
  return evaluateSpiceDcOutput(compiled, output, op);
}

function collectSensitivityTargets(compiled) {
  const targets = [];
  for (const part of compiled.parts) {
    if (!part || !part.id || part.id.startsWith('__')) continue;
    const P = part.params ?? {};
    let spec = null;
    switch (part.kind) {
      case 'resistor':
        if (Number.isFinite(Number(P.ohms)) && Number(P.ohms) > 0) {
          spec = { param: 'ohms', suffix: null, value: Number(P.ohms) };
        }
        break;
      case 'vsource':
        if (Number.isFinite(Number(P.volts))) spec = { param: 'volts', suffix: null, value: Number(P.volts) };
        else if (Number.isFinite(Number(P.dcValue))) spec = { param: 'dcValue', suffix: null, value: Number(P.dcValue) };
        break;
      case 'isource':
        if (Number.isFinite(Number(P.amps))) spec = { param: 'amps', suffix: null, value: Number(P.amps) };
        else if (Number.isFinite(Number(P.dcValue))) spec = { param: 'dcValue', suffix: null, value: Number(P.dcValue) };
        break;
      case 'vcvs':
      case 'opamp':
        if (Number.isFinite(Number(P.gain))) spec = { param: 'gain', suffix: 'gain', value: Number(P.gain) };
        break;
      case 'vccs':
        if (Number.isFinite(Number(P.gm))) spec = { param: 'gm', suffix: 'gm', value: Number(P.gm) };
        break;
      case 'ccvs':
        if (Number.isFinite(Number(P.rm))) spec = { param: 'rm', suffix: 'rm', value: Number(P.rm) };
        break;
      case 'cccs':
        if (Number.isFinite(Number(P.beta))) spec = { param: 'beta', suffix: 'gain', value: Number(P.beta) };
        break;
      default:
        break;
    }
    if (spec) targets.push({ part, ...spec });
  }
  return targets;
}

function solveSpiceSens(compiled, parsed, analysis) {
  const output = analysis.output;
  // Validate current-output reference early, even for a zero-size circuit.
  if (output.kind === 'i') {
    const meta = compiled.sourceMeta.get(String(output.source).toLowerCase());
    if (!meta || meta.kind !== 'vsource') {
      throw new RangeError(`.sens output "${analysis.outputLabel}" must reference a voltage source`);
    }
  }
  for (const netId of output.kind === 'v' ? [output.pos, output.neg] : []) {
    if (netId !== '0' && !compiled.nets.some((n) => n.id === netId)) {
      throw new RangeError(`.sens output node "${netId}" does not exist in the circuit`);
    }
  }
  const nominal = solveSpiceDcPoint(compiled, parsed, compiled.parts, output);
  const targets = collectSensitivityTargets(compiled);
  const sensitivities = {};
  const named = {};
  const elements = {};
  for (const target of targets) {
    const { part, param, suffix, value } = target;
    const h = Math.max(Math.abs(value) * 1e-4, 1e-7);
    const cloneWith = (newValue) => compiled.parts.map((p) => {
      if (p.id !== part.id) return p;
      return { ...p, params: { ...(p.params ?? {}), [param]: newValue } };
    });
    const up = solveSpiceDcPoint(compiled, parsed, cloneWith(value + h), output);
    const down = solveSpiceDcPoint(compiled, parsed, cloneWith(value - h), output);
    const sens = (up - down) / (2 * h);
    sensitivities[part.id] = sens;
    const ngName = `${part.id.toLowerCase()}${suffix ? `_${suffix}` : ''}`;
    named[ngName] = sens;
    elements[part.id] = {
      part: part.id,
      kind: part.kind,
      parameter: param,
      value,
      sensitivity: sens,
      ngspiceName: ngName,
      normalizedSensitivity: nominal !== 0 ? sens * value / nominal : null,
    };
  }
  return {
    output,
    outputLabel: analysis.outputLabel,
    mode: 'dc',
    dc: true,
    nominal,
    value: nominal,
    sensitivities,
    nominalValue: nominal,
    named,
    ngspice: named,
    raw: named,
    values: named,
    elements,
    byElement: elements,
  };
}

function evaluateSpiceFourDirective(compiled, parsed, analysis, tran) {
  if (!(analysis.frequency > 0)) {
    throw new SpiceParseError(`.four frequency must be positive (got ${analysis.frequency})`, {
      line: analysis.line,
    });
  }
  if (!tran) {
    throw new SpiceParseError('.four requires a .tran transient analysis', { line: analysis.line });
  }
  const times = tran.times ?? [];
  if (times.length < 2) {
    throw new SpiceParseError('.four requires a completed transient with at least two time points', {
      line: analysis.line,
    });
  }
  const outputs = {};
  const results = [];
  for (const out of analysis.outputs) {
    let values;
    if (out.kind === 'v') {
      const pos = out.pos === '0' ? null : tran.waveforms[out.pos];
      const neg = out.neg === '0' ? null : tran.waveforms[out.neg];
      if (out.pos !== '0' && !pos) {
        throw new SpiceParseError(`.four output node "${out.pos}" was not recorded in the transient`, {
          line: analysis.line,
        });
      }
      if (out.neg !== '0' && !neg) {
        throw new SpiceParseError(`.four output node "${out.neg}" was not recorded in the transient`, {
          line: analysis.line,
        });
      }
      values = new Array(times.length).fill(0);
      for (let i = 0; i < times.length; i++) {
        values[i] = (pos ? pos[i] : 0) - (neg ? neg[i] : 0);
      }
    } else {
      const meta = compiled.sourceMeta.get(String(out.source).toLowerCase());
      if (!meta || meta.kind !== 'vsource') {
        throw new SpiceParseError(`.four current output "${out.label}" must reference a voltage source`, {
          line: analysis.line,
        });
      }
      const arr = tran.currents?.[meta.partId];
      if (!arr) {
        throw new SpiceParseError(`.four current output source "${out.source}" was not recorded in the transient`, {
          line: analysis.line,
        });
      }
      values = arr;
    }
    let computed;
    try {
      computed = analyzeHarmonicDistortion({
        times,
        values,
        frequencyHz: analysis.frequency,
        // ngspice-42 prints 10 spectral rows (DC + harmonics 1..9) and sums
        // harmonics 2..9 for THD.
        harmonics: 9,
        gridSize: 200,
      });
    } catch (err) {
      throw new SpiceParseError(`.four: ${err.message}`, { line: analysis.line });
    }
    const row = {
      ...computed,
      label: out.label,
      expression: out.label,
      output: out,
      directive: '.four',
    };
    outputs[out.label] = row;
    results.push(row);
  }
  const primary = results[0] ?? null;
  return {
    frequencyHz: analysis.frequency,
    fundamentalHz: analysis.frequency,
    outputLabels: results.map((r) => r.label),
    outputs,
    results,
    perOutput: outputs,
    primaryOutput: primary?.label ?? null,
    outputLabel: primary?.label ?? null,
    output: primary?.label ?? null,
    ...(primary ? {
      frequency: primary.frequencyHz,
      numberOfHarmonics: primary.harmonicCount,
      nHarmonics: primary.harmonicCount,
      harmonics: primary.harmonics,
      harmonicRows: primary.harmonicRows,
      harmonicCount: primary.harmonicCount,
      maxHarmonic: primary.maxHarmonic,
      gridSize: primary.gridSize,
      thd: primary.thd,
      thdPercent: primary.thdPercent,
      thdFraction: primary.thdFraction,
      thdRatio: primary.thdRatio,
      thdPlusNoise: primary.thdPlusNoise,
      thdN: primary.thdN,
      thdPlusNoisePercent: primary.thdPlusNoisePercent,
      thdPlusNoiseFraction: primary.thdPlusNoiseFraction,
      thdNFraction: primary.thdNFraction,
      totalHarmonicDistortion: primary.totalHarmonicDistortion,
      totalHarmonicDistortionPlusNoise: primary.totalHarmonicDistortionPlusNoise,
      rms: primary.rms,
      acRms: primary.acRms,
      dc: primary.dc,
      mean: primary.mean,
      fundamental: primary.fundamental,
      fundamentalMagnitude: primary.fundamentalMagnitude,
      fundamentalPhaseDeg: primary.fundamentalPhaseDeg,
    } : {}),
  };
}

// ─── .measure Evaluator ─────────────────────────────────────────────────────

/**
 * Evaluate a signal expression like `V(out)`, `V(a,b)`, `VM(out)`, `VDB(out)`,
 * `VP(out)`, `I(V1)` across a swept trace.
 */
function sampleSignalExpr(expr, data, analysis) {
  const s = expr.trim();

  // AC magnitude / dB / phase functions
  const acFn = /^(vm|vdb|vp|vr|vi)\(([^)]+)\)$/i.exec(s);
  if (acFn && analysis === 'ac') {
    const fn = acFn[1].toLowerCase();
    const node = normalizeNodeName(acFn[2]);
    const series = data.nodes[node];
    if (!series) throw new Error(`Unknown AC node "${node}"`);
    return series.map((pt) => {
      if (fn === 'vm') return pt.mag;
      if (fn === 'vdb') return pt.magDb;
      if (fn === 'vp') return pt.phaseDeg;
      if (fn === 'vr') return pt.re;
      return pt.im;
    });
  }

  // V(node) or V(a,b)
  const vMatch = /^v\(([^,)]+)(?:,([^)]+))?\)$/i.exec(s);
  if (vMatch) {
    const n1 = normalizeNodeName(vMatch[1]);
    const n2 = vMatch[2] ? normalizeNodeName(vMatch[2]) : null;
    const getSeries = (n) => {
      if (n === '0') return null;
      if (analysis === 'tran') return data.waveforms[n];
      if (analysis === 'dc') return data.points.map((p) => p.nodeVoltages[n] ?? 0);
      if (analysis === 'op') return [data.nodeVoltages?.[n] ?? 0];
      if (analysis === 'ac') return data.nodes[n]?.map((pt) => pt.mag);
      return null;
    };
    const len = analysis === 'tran' ? data.times.length
      : analysis === 'dc' ? data.sweepValues.length
        : analysis === 'op' ? 1
          : data.frequencies.length;
    const s1 = n1 === '0' ? new Array(len).fill(0) : getSeries(n1);
    if (!s1) throw new Error(`Unknown node "${n1}" in expression "${expr}"`);
    if (!n2 || n2 === '0') return s1;
    const s2 = getSeries(n2);
    if (!s2) throw new Error(`Unknown node "${n2}" in expression "${expr}"`);
    return s1.map((v, i) => v - s2[i]);
  }

  // I(Vsource)
  const iMatch = /^i\(([^)]+)\)$/i.exec(s);
  if (iMatch) {
    const src = iMatch[1].trim().toLowerCase();
    if (analysis === 'dc') {
      return data.points.map((p) => {
        for (const [k, v] of Object.entries(p.branchCurrents)) {
          if (k.toLowerCase() === src) return v;
        }
        return 0;
      });
    }
    if (analysis === 'tran' && data.currents) {
      for (const [k, v] of Object.entries(data.currents)) {
        if (k.toLowerCase() === src) return v;
      }
    }
    if (analysis === 'op') {
      for (const [k, v] of Object.entries(data.branchCurrents ?? {})) {
        if (k.toLowerCase() === src) return [v];
      }
      return [0];
    }
    throw new Error(`Current trace "${expr}" not available for ${analysis}`);
  }

  throw new Error(`Unsupported .measure signal expression "${expr}"`);
}

function findCrossing(xs, ys, targetVal, edge = 'cross', count = 1, td = -Infinity) {
  const crossings = [];
  for (let i = 1; i < xs.length; i++) {
    if (xs[i] < td) continue;
    const y0 = ys[i - 1] - targetVal;
    const y1 = ys[i] - targetVal;
    const isRise = y0 <= 0 && y1 > 0;
    const isFall = y0 >= 0 && y1 < 0;
    if ((edge === 'rise' && isRise) || (edge === 'fall' && isFall) || (edge === 'cross' && (isRise || isFall))) {
      const denom = ys[i] - ys[i - 1];
      const frac = denom !== 0 ? (targetVal - ys[i - 1]) / denom : 0;
      const xCross = xs[i - 1] + frac * (xs[i] - xs[i - 1]);
      if (xCross >= td) crossings.push(xCross);
    }
  }
  if (crossings.length === 0) return null;
  if (count === -1) return crossings[crossings.length - 1];
  return crossings[count - 1] ?? null;
}

function interpAt(xs, ys, xTarget) {
  if (xs.length === 0) return null;
  if (xTarget <= xs[0]) return ys[0];
  if (xTarget >= xs[xs.length - 1]) return ys[ys.length - 1];
  for (let i = 1; i < xs.length; i++) {
    if (xs[i] >= xTarget) {
      const dx = xs[i] - xs[i - 1];
      const frac = dx !== 0 ? (xTarget - xs[i - 1]) / dx : 0;
      return ys[i - 1] + frac * (ys[i] - ys[i - 1]);
    }
  }
  return ys[ys.length - 1];
}

/**
 * Evaluate parsed `.measure` directives against completed analysis results.
 *
 * @param {Array<object>} measures
 * @param {{ op?: object, dc?: object, tran?: object, ac?: object }} results
 * @param {Record<string, number>} [params]
 * @returns {Array<{ kind: 'measure', analysis: string, name: string, value: number|null, ok: boolean, error?: string }>}
 */
export function evaluateMeasures(measures, results, params = {}) {
  const scope = new Map(Object.entries(params).map(([k, v]) => [k.toLowerCase(), v]));
  const out = [];

  for (const m of measures) {
    const record = (value, error = undefined) => {
      const ok = value !== null && Number.isFinite(value) && !error;
      if (ok) scope.set(m.name.toLowerCase(), value);
      out.push({
        kind: 'measure',
        analysis: m.analysis,
        name: m.name,
        value: ok ? value : null,
        ok,
        ...(error ? { error } : {}),
      });
    };

    try {
      if (m.kind === 'param') {
        const val = evaluateSpiceExpr(m.expr, scope, m.line);
        record(val);
        continue;
      }

      const data = results[m.analysis];
      if (!data) {
        record(null, `No ${m.analysis} analysis results available for .measure "${m.name}"`);
        continue;
      }

      const xs = m.analysis === 'tran' ? data.times
        : m.analysis === 'dc' ? data.sweepValues
          : m.analysis === 'op' ? [0]
            : m.analysis === 'ac' ? data.frequencies
              : [];

      if (m.kind === 'trig_targ') {
        const trigYs = sampleSignalExpr(m.trig.expr, data, m.analysis);
        const targYs = sampleSignalExpr(m.targ.expr, data, m.analysis);
        const trigVal = evaluateSpiceExpr(m.trig.val, scope, m.line);
        const targVal = evaluateSpiceExpr(m.targ.val, scope, m.line);
        const trigTd = m.trig.td !== null ? evaluateSpiceExpr(m.trig.td, scope, m.line) : -Infinity;
        const targTd = m.targ.td !== null ? evaluateSpiceExpr(m.targ.td, scope, m.line) : -Infinity;
        const t1 = findCrossing(xs, trigYs, trigVal, m.trig.edge, m.trig.count, trigTd);
        const t2 = findCrossing(xs, targYs, targVal, m.targ.edge, m.targ.count, Math.max(targTd, t1 ?? -Infinity));
        if (t1 === null || t2 === null) {
          record(null, `Crossing not found for TRIG/TARG in "${m.name}"`);
        } else {
          record(t2 - t1);
        }
        continue;
      }

      if (m.kind === 'when') {
        const ys = sampleSignalExpr(m.when.expr, data, m.analysis);
        const val = evaluateSpiceExpr(m.when.val, scope, m.line);
        const td = m.when.td !== null ? evaluateSpiceExpr(m.when.td, scope, m.line) : -Infinity;
        const xCross = findCrossing(xs, ys, val, m.when.edge, m.when.count, td);
        if (xCross === null) record(null, `Condition never met in "${m.name}"`);
        else record(xCross);
        continue;
      }

      if (m.kind === 'find_when') {
        const condYs = sampleSignalExpr(m.when.expr, data, m.analysis);
        const targetYs = sampleSignalExpr(m.expr, data, m.analysis);
        const val = evaluateSpiceExpr(m.when.val, scope, m.line);
        const td = m.when.td !== null ? evaluateSpiceExpr(m.when.td, scope, m.line) : -Infinity;
        const xCross = findCrossing(xs, condYs, val, m.when.edge, m.when.count, td);
        if (xCross === null) record(null, `WHEN condition never met in "${m.name}"`);
        else record(interpAt(xs, targetYs, xCross));
        continue;
      }

      if (m.kind === 'find_at') {
        const targetYs = sampleSignalExpr(m.expr, data, m.analysis);
        const xAt = evaluateSpiceExpr(m.at, scope, m.line);
        record(interpAt(xs, targetYs, xAt));
        continue;
      }

      // Aggregates: min, max, avg, rms, pp, integ
      const ys = sampleSignalExpr(m.expr, data, m.analysis);
      const xFrom = m.from !== null ? evaluateSpiceExpr(m.from, scope, m.line) : -Infinity;
      const xTo = m.to !== null ? evaluateSpiceExpr(m.to, scope, m.line) : Infinity;
      const wXs = [];
      const wYs = [];
      for (let i = 0; i < xs.length; i++) {
        if (xs[i] >= xFrom && xs[i] <= xTo) {
          wXs.push(xs[i]);
          wYs.push(ys[i]);
        }
      }
      if (wYs.length === 0) {
        record(null, `Empty measurement window in "${m.name}"`);
        continue;
      }

      if (m.kind === 'min') {
        record(Math.min(...wYs));
      } else if (m.kind === 'max') {
        record(Math.max(...wYs));
      } else if (m.kind === 'pp') {
        record(Math.max(...wYs) - Math.min(...wYs));
      } else if (m.kind === 'avg' || m.kind === 'rms' || m.kind === 'integ') {
        if (wXs.length === 1 || wXs[wXs.length - 1] === wXs[0]) {
          const val = m.kind === 'rms' ? Math.abs(wYs[0]) : (m.kind === 'integ' ? 0 : wYs[0]);
          record(val);
        } else {
          let area = 0;
          for (let i = 1; i < wXs.length; i++) {
            const dx = wXs[i] - wXs[i - 1];
            if (m.kind === 'rms') {
              area += 0.5 * (wYs[i - 1] * wYs[i - 1] + wYs[i] * wYs[i]) * dx;
            } else {
              area += 0.5 * (wYs[i - 1] + wYs[i]) * dx;
            }
          }
          const span = wXs[wXs.length - 1] - wXs[0];
          if (m.kind === 'integ') record(area);
          else if (m.kind === 'avg') record(area / span);
          else record(Math.sqrt(Math.max(0, area / span)));
        }
      } else {
        record(null, `Unsupported .measure kind "${m.kind}"`);
      }
    } catch (err) {
      record(null, String(err?.message ?? err));
    }
  }

  return out;
}

// ─── Helper: Operating Point Extraction ─────────────────────────────────────

function readBoardOp(board, userNodes, sourceMeta) {
  let opResult = null;
  try {
    opResult = board.operatingPoint({ waveformBias: 'time-zero', junctions: 'explicit' });
  } catch {
    // Fallback for elements outside operatingPoint()'s strict whitelist (e.g. PNP)
    board.advanceTo(0n);
    const warnings = board.getWarnings?.() ?? [];
    if (warnings.some((w) => /converg/i.test(w.message ?? ''))) {
      throw new SpiceConvergenceError('DC operating point failed to converge');
    }
    const nodeVoltages = { '0': 0 };
    for (const n of userNodes) nodeVoltages[n] = board.nodeVoltage(n);
    const branchCurrents = {};
    for (const { partId, kind } of sourceMeta.values()) {
      if (kind === 'vsource') {
        try { branchCurrents[partId] = -board.branchCurrent(partId, 'pos'); } catch { branchCurrents[partId] = 0; }
      }
    }
    return { nodeVoltages, branchCurrents, converged: true };
  }

  if (opResult.converged === false) {
    throw new SpiceConvergenceError('DC operating point failed to converge');
  }
  const nodeVoltages = { '0': 0 };
  for (const n of userNodes) {
    nodeVoltages[n] = opResult.nodeVoltages.get(n) ?? 0;
  }
  const branchCurrents = {};
  for (const { partId, kind } of sourceMeta.values()) {
    if (kind === 'vsource') {
      branchCurrents[partId] = opResult.branchCurrents.get(partId)?.get('pos') ?? 0;
    }
  }
  return { nodeVoltages, branchCurrents, converged: true };
}

function checkAborted(signal) {
  if (signal?.aborted) {
    const err = new SpiceError('Simulation aborted by caller', { code: 'ABORTED' });
    throw err;
  }
}

// ─── Explainable auto-tmax, pre-run budgets & net envelopes ─────────────────

/**
 * Explainable auto-`tmax` estimate for a SPICE deck / compiled circuit.
 * Wraps `estimateTransientTmax` from board.js with SPICE deck compilation.
 *
 * @param {string|object} netlistOrParsed
 * @param {object} [analysis] - `{tstep,tstop,tmax,...}`
 * @param {object} [opts]
 */
export function estimateAutoTmax(netlistOrParsed, analysis = {}, opts = {}) {
  if (netlistOrParsed && Array.isArray(netlistOrParsed.parts)
      && Array.isArray(netlistOrParsed.nets) && !netlistOrParsed.elements) {
    return estimateTransientTmax(netlistOrParsed.parts, netlistOrParsed.nets, {
      profileId: opts.profile ?? opts.profileId ?? 'interactive-v2',
      ...opts, ...analysis,
    });
  }
  const parsed = typeof netlistOrParsed === 'string'
    ? parseSpiceNetlist(netlistOrParsed)
    : netlistOrParsed;
  const tran = parsed?.analyses?.find((a) => a.type === 'tran') ?? {};
  const hints = {
    tstep: analysis?.tstep ?? tran.tstep,
    tstop: analysis?.tstop ?? tran.tstop,
  };
  const compiled = compileSpiceToBoard(parsed, hints);
  return estimateTransientTmax(compiled.parts, compiled.nets, {
    profileId: opts.profile ?? opts.profileId ?? 'interactive-v2',
    ...opts,
  });
}

export const autoTmaxEstimate = estimateAutoTmax;

function readSpiceBudgetLimits(opts = {}, parsed = null) {
  const num = (...values) => {
    for (const v of values) {
      if (v !== undefined && v !== null && Number.isFinite(Number(v)) && Number(v) >= 0) return Number(v);
    }
    return null;
  };
  const opt = parsed?.options ?? {};
  const maxPoints = num(opts.maxPoints, opts.maxSamples, opts.maxSteps,
    opt.maxpoints) ?? 2_000_000;
  const maxMemoryBytes = num(opts.maxMemoryBytes, opts.memoryBytes, opts.maxRamBytes,
    opts.ramBytes, opts.memoryLimitBytes) ?? 512 * 1024 * 1024;
  const timeoutMs = num(opts.timeoutMs, opts.wallTimeoutMs, opts.maxWallMs,
    opts.maxRuntimeMs, opts.timeoutSec !== undefined ? Number(opts.timeoutSec) * 1000 : undefined)
    ?? 120_000;
  const msPerPoint = num(opts.msPerPoint) ?? 0.05;
  return { maxPoints, maxMemoryBytes, timeoutMs, msPerPoint };
}

function preflightSpiceBudget(parsed, compiled, opts = {}, phase = 'tran') {
  const tran = parsed.analyses?.find((a) => a.type === 'tran');
  if (!tran || !(tran.tstop > 0) || !(tran.tstep > 0)) return null;
  const limits = readSpiceBudgetLimits(opts, parsed);
  const autoRequested = opts.autoTmax === true || opts.autoTmax === 'auto'
    || tran.tmax === 'auto' || parsed.options?.auto_tmax === true
    || parsed.options?.autotmax === true;
  let autoEstimate = null;
  let tmax = Number.isFinite(Number(tran.tmax)) && Number(tran.tmax) > 0
    ? Number(tran.tmax) : null;
  if (tmax === null && autoRequested) {
    autoEstimate = estimateTransientTmax(compiled.parts, compiled.nets, {
      profileId: opts.profile ?? 'interactive-v2',
    });
    tmax = autoEstimate.tmaxSec;
  }
  const effectiveStep = Math.min(tran.tstep, tmax ?? tran.tstep);
  const estimatedPoints = Math.max(1, Math.ceil(tran.tstop / effectiveStep) + 1);
  const netCount = compiled.userNodes.length;
  const currentCount = [...compiled.sourceMeta.values()].filter((m) => m.kind === 'vsource').length;
  const pointBytes = 8 * (1 + netCount + currentCount);
  const envelopeDepth = Number.isSafeInteger(opts.envelopeDepth) && opts.envelopeDepth > 0
    ? opts.envelopeDepth : 512;
  const envelopeBytes = netCount * envelopeDepth * 2 * 8;
  const estimatedMemoryBytes = 8192 + estimatedPoints * pointBytes + envelopeBytes;
  const estimatedWallMs = 1 + estimatedPoints * limits.msPerPoint;
  const violations = [];
  if (estimatedPoints > limits.maxPoints) {
    violations.push({ kind: 'points', actual: estimatedPoints, limit: limits.maxPoints });
  }
  if (estimatedMemoryBytes > limits.maxMemoryBytes) {
    violations.push({ kind: 'memory', actual: estimatedMemoryBytes, limit: limits.maxMemoryBytes });
  }
  if (estimatedWallMs > limits.timeoutMs) {
    violations.push({ kind: 'timeout', actual: estimatedWallMs, limit: limits.timeoutMs });
  }
  const report = {
    phase,
    ok: violations.length === 0,
    violations: violations.map((v) => ({ ...v })),
    estimatedPoints,
    estimatedMemoryBytes,
    estimatedWallMs,
    limits: { ...limits },
    effectiveStepSec: effectiveStep,
    ...(autoEstimate ? { autoTmax: autoEstimate } : {}),
  };
  if (violations.length) {
    const first = violations[0];
    const error = new Error(`SPICE pre-run budget guard refused: ${first.kind} ${first.actual} exceeds `
      + `limit ${first.limit} (estimated ${estimatedPoints} points, ${estimatedMemoryBytes} bytes RAM, `
      + `${estimatedWallMs.toFixed(1)} ms wall time)`);
    error.code = 'SPICE_BUDGET_EXCEEDED';
    error.reason = first.kind;
    error.estimate = report;
    error.violations = report.violations;
    throw error;
  }
  return report;
}

function createSpiceEnvelopeAccumulator(nets, tstop, depth = 512) {
  const n = Math.max(1, Math.min(1_000_000, Math.trunc(depth) || 512));
  const bucketSec = tstop > 0 ? tstop / n : 1;
  const data = new Map();
  for (const net of nets) {
    data.set(net, {
      min: new Float64Array(n).fill(Infinity),
      max: new Float64Array(n).fill(-Infinity),
      count: new Uint32Array(n),
    });
  }
  let pointCount = 0;
  const update = (tSec, nodeVoltages) => {
    const idx = Math.max(0, Math.min(n - 1, Math.floor(tSec / bucketSec)));
    pointCount++;
    for (const net of nets) {
      const v = nodeVoltages?.get?.(net);
      if (!Number.isFinite(v)) continue;
      const entry = data.get(net);
      if (v < entry.min[idx]) entry.min[idx] = v;
      if (v > entry.max[idx]) entry.max[idx] = v;
      entry.count[idx]++;
    }
  };
  const finish = () => {
    const out = {};
    for (const net of nets) {
      const entry = data.get(net);
      const min = [];
      const max = [];
      const buckets = [];
      for (let i = 0; i < n; i++) {
        if (!entry.count[i]) continue;
        min.push(entry.min[i]);
        max.push(entry.max[i]);
        buckets.push({
          index: i, startSec: i * bucketSec, endSec: (i + 1) * bucketSec,
          min: entry.min[i], max: entry.max[i], count: entry.count[i],
        });
      }
      out[net] = {
        decimated: true,
        capture: 'envelope',
        depth: n,
        bucketSec,
        bucketIntervalSec: bucketSec,
        startSec: 0,
        pointCount,
        min,
        max,
        buckets,
        ...(min.length ? { minValue: Math.min(...min), maxValue: Math.max(...max) } : {}),
      };
    }
    return out;
  };
  return { update, finish, depth: n, bucketSec, nets };
}

function createRescueSummary() {
  return {
    order: ['voltage-limiting', 'gmin-stepping', 'source-stepping',
      'pseudo-transient', 'gear-2', 'step-reduction'],
    counts: {},
    events: [],
    rung: null,
    last: null,
    gear2Fallbacks: 0,
    stepReductions: 0,
  };
}

function noteSpiceRescue(summary, rescue, timeSec = null) {
  if (!rescue) return;
  const rung = rescue.rung ?? rescue.stage ?? null;
  if (rung) {
    summary.counts[rung] = (summary.counts[rung] || 0) + 1;
    if (rung !== 'voltage-limiting' || summary.last === null) {
      summary.rung = rung;
      summary.last = {
        ...(typeof rescue === 'object' ? rescue : { rung }),
        ...(timeSec !== null ? { timeSec } : {}),
      };
      if (rung === 'gear-2') summary.gear2Fallbacks++;
      if (rung === 'step-reduction') summary.stepReductions++;
      if (summary.events.length < 64) summary.events.push(summary.last);
    }
  }
}

// ─── Adaptive Transient & Breakpoint Helper (`SPICE-TRAN-TRAP`) ─────────────

/**
 * Collect exact waveform breakpoint timestamps in `(0, tstop]` from `PULSE`,
 * `PWL`, and `EXP` sources so the transient integrator lands on every corner
 * and applies backward-Euler damping immediately afterward.
 *
 * @param {object} parsed - Parsed SPICE netlist
 * @param {number} tstop - Transient stop time (seconds)
 * @param {{ tstep?: number }} [tranHints]
 * @returns {number[]} Sorted, deduplicated breakpoint times in `(0, tstop]`
 */
export function collectSpiceBreakpoints(parsed, tstop, tranHints = {}) {
  if (!(tstop > 0)) return [];
  const defaultTstep = tranHints.tstep ?? tstop / 1000;
  const raw = [];
  const MAX_BP = 50000;

  for (const el of parsed?.elements ?? []) {
    if (el.kind !== 'V' && el.kind !== 'I') continue;
    const wf = el.spec?.waveform;
    if (!wf) continue;

    if (wf.type === 'pulse') {
      const td = wf.td ?? 0;
      const tr = wf.tr !== null && wf.tr > 0 ? wf.tr : Math.max(defaultTstep, 1e-9);
      const tf = wf.tf !== null && wf.tf > 0 ? wf.tf : Math.max(defaultTstep, 1e-9);
      const pw = wf.pw !== null ? wf.pw : Math.max(tstop, tr + tf);
      const per = wf.per !== null && wf.per > 0 ? wf.per : Math.max(tstop * 2, tr + pw + tf + defaultTstep);
      for (let k = 0; raw.length < MAX_BP; k++) {
        const base = td + k * per;
        if (base > tstop + 1e-15) break;
        const corners = [base, base + tr, base + tr + pw, base + tr + pw + tf];
        for (const c of corners) {
          if (c > 1e-15 && c <= tstop + 1e-15) raw.push(Math.min(c, tstop));
        }
        if (!(per > 0)) break;
      }
    } else if (wf.type === 'pwl') {
      for (const [tk] of wf.points ?? []) {
        if (tk > 1e-15 && tk <= tstop + 1e-15) raw.push(Math.min(tk, tstop));
      }
    } else if (wf.type === 'exp') {
      const td1 = wf.td1 ?? 0;
      const tau1 = wf.tau1 !== null && wf.tau1 > 0 ? wf.tau1 : Math.max(defaultTstep, 1e-6);
      const td2 = wf.td2 !== null ? wf.td2 : td1 + 5 * tau1;
      if (td1 > 1e-15 && td1 <= tstop + 1e-15) raw.push(Math.min(td1, tstop));
      if (td2 > 1e-15 && td2 <= tstop + 1e-15) raw.push(Math.min(td2, tstop));
    }
  }

  raw.sort((a, b) => a - b);
  const out = [];
  for (const t of raw) {
    if (out.length === 0 || t - out[out.length - 1] > 1e-14) {
      out.push(t);
    }
  }
  return out;
}

/**
 * Generator driving a SPICE `.tran` analysis with selectable integration method
 * (`'trapezoidal'` or `'euler'`, defaulting to `'euler'`), backward-Euler
 * startup & post-breakpoint damping, and step-doubling Richardson LTE adaptive
 * timestep control.
 *
 * Yields `{ tSec, nodeVoltages, branchCurrents, method, rejectedSteps }` per accepted point.
 *
 * @param {object} compiled - Output of `compileSpiceToBoard`
 * @param {object} analysis - `{ tstep, tstop, tstart, tmax, uic }`
 * @param {object} [opts]
 */
export function* runAdaptiveTransient(compiled, analysis, opts = {}) {
  const { tstep, tstop, tstart = 0, tmax = null, uic = false } = analysis;
  const integrationMethod = opts.integrationMethod ?? 'euler';
  const normalizedMethod = normalizeIntegrationMethod(integrationMethod);
  const useTrap = normalizedMethod === 'trap';
  const useGear = normalizedMethod === 'gear2';
  const adaptive = opts.adaptive !== false;
  const reltol = opts.reltol ?? 1e-3;
  const abstolV = opts.abstolV ?? 1e-6;
  const abstolI = opts.abstolI ?? 1e-9;
  const breakpoints = opts.breakpoints ?? [];
  const maxSteps = opts.maxSteps ?? 200000;
  const temperatureC = Number.isFinite(Number(opts.temperatureC)) ? Number(opts.temperatureC) : undefined;
  const signal = opts.signal;

  const exp = expandPassiveParasitics(compiled.parts, compiled.nets);
  const parts = exp.parts;
  const nets = exp.nets;
  const emptyPins = new Map();
  const emptyControls = new Map();

  let cv = new Map();
  let cc = new Map();
  let il = new Map();
  let lv = new Map();
  let seed = undefined;

  // Initial state at t = 0
  let initRes = null;
  if (uic) {
    for (const p of parts) {
      if (p.kind === 'capacitor') {
        cv.set(p.id, Number.isFinite(Number(p.params?.ic)) ? Number(p.params.ic) : 0);
        cc.set(p.id, 0);
      } else if (p.kind === 'inductor') {
        il.set(p.id, Number.isFinite(Number(p.params?.ic)) ? Number(p.params.ic) : 0);
        lv.set(p.id, 0);
      }
    }
    initRes = solveMNA(parts, nets, emptyPins, emptyControls, 5, {
      tSeconds: 0,
      capVoltages: cv,
      ...(temperatureC !== undefined ? { temperatureC } : {}),
    });
  } else {
    initRes = solveMNA(parts, nets, emptyPins, emptyControls, 5, {
      tSeconds: 0,
      dcSources: true,
      capacitorsOpen: true,
      ...(temperatureC !== undefined ? { temperatureC } : {}),
    });
    for (const p of parts) {
      if (p.kind === 'capacitor') {
        const na = findNet(nets, p.id, 'a');
        const nb = findNet(nets, p.id, 'b');
        const vA = na ? (initRes.nodeVoltages.get(na) ?? 0) : 0;
        const vB = nb ? (initRes.nodeVoltages.get(nb) ?? 0) : 0;
        cv.set(p.id, Number.isFinite(Number(p.params?.ic)) ? Number(p.params.ic) : (vA - vB));
        cc.set(p.id, 0);
      } else if (p.kind === 'inductor') {
        const iB = initRes.branchCurrents.get(p.id)?.get('b') ?? 0;
        il.set(p.id, Number.isFinite(Number(p.params?.ic)) ? Number(p.params.ic) : iB);
        lv.set(p.id, 0);
      }
    }
  }
  seed = initRes?.newtonState;

  // Explainable auto-tmax is opt-in (`analysis.tmax === 'auto'` / opts.autoTmax).
  let autoTmaxReport = null;
  let resolvedTmax = tmax;
  const autoRequested = tmax === 'auto' || opts.autoTmax === true || opts.autoTmax === 'auto'
    || analysis.autoTmax === true;
  if (autoRequested) {
    autoTmaxReport = estimateTransientTmax(parts, nets, {
      profileId: opts.profile ?? 'interactive-v2',
      ...(opts.autoTmaxOptions && typeof opts.autoTmaxOptions === 'object' ? opts.autoTmaxOptions : {}),
    });
    resolvedTmax = autoTmaxReport.tmaxSec;
  }

  const at0Rescue = initRes?.rescue ?? null;
  const initialMethod = useGear ? 'gear2' : useTrap ? 'trapezoidal' : 'euler';
  if (0 >= tstart - 1e-15) {
    yield {
      tSec: 0,
      nodeVoltages: initRes?.nodeVoltages ?? new Map(),
      branchCurrents: initRes?.branchCurrents ?? new Map(),
      method: initialMethod,
      rejectedSteps: 0,
      ...(at0Rescue ? { rescue: at0Rescue } : {}),
      ...(autoTmaxReport ? { autoTmax: autoTmaxReport } : {}),
    };
  }

  const hMax = resolvedTmax !== null && resolvedTmax > 0 ? Math.min(tstep, resolvedTmax) : tstep;
  const hMin = Math.min(hMax * 1e-6, 1e-12);
  let t = 0;
  let h = hMax;
  let bpIdx = 0;
  let gridK = 1;
  let needBeSeed = useTrap || useGear; // BE startup damping step avoids trapezoidal ringing
  let stepCount = 0;
  let rejectedSteps = 0;
  let gearPrevCv = null;
  let gearPrevIl = null;
  let gearPrevDt = null;

  const solveOne = (tAt, dtSec, method, cvS, ilS, ccS, lvS, seedS, gearHistory = null) => solveMNA(
    parts, nets, emptyPins, emptyControls, 5,
    {
      tSeconds: tAt,
      ...(temperatureC !== undefined ? { temperatureC } : {}),
      transient: {
        dtSec,
        method,
        capVoltages: cvS,
        inductorCurrents: ilS,
        capCurrents: ccS,
        inductorVoltages: lvS,
        newtonSeed: seedS,
        ...(method === 'gear2' ? {
          ...(gearHistory?.capVoltagesPrev instanceof Map
            ? { capVoltagesPrev: gearHistory.capVoltagesPrev } : {}),
          ...(gearHistory?.inductorCurrentsPrev instanceof Map
            ? { inductorCurrentsPrev: gearHistory.inductorCurrentsPrev } : {}),
          ...(Number.isFinite(gearHistory?.dtPrevSec)
            ? { dtPrevSec: gearHistory.dtPrevSec } : {}),
        } : {}),
      },
    },
  );

  const isFiniteSol = (r) => r && r.converged !== false && r.nodeVoltages instanceof Map;

  const gearTrialAt = (t0, hStep) => {
    const prevCv = gearPrevCv ? new Map(gearPrevCv) : null;
    const prevIl = gearPrevIl ? new Map(gearPrevIl) : null;
    const prevDt = gearPrevDt;
    const gFull = solveOne(t0 + hStep, hStep, 'gear2', cv, il, cc, lv, seed,
      { capVoltagesPrev: prevCv, inductorCurrentsPrev: prevIl, dtPrevSec: prevDt });
    if (!isFiniteSol(gFull)) return null;
    const g1 = solveOne(t0 + hStep / 2, hStep / 2, 'gear2', cv, il, cc, lv, seed,
      { capVoltagesPrev: prevCv, inductorCurrentsPrev: prevIl, dtPrevSec: prevDt });
    if (!isFiniteSol(g1)) return null;
    const g2 = solveOne(t0 + hStep, hStep / 2, 'gear2',
      g1.capVoltagesNext ?? cv, g1.inductorCurrentsNext ?? il,
      g1.capCurrentsNext ?? cc, g1.inductorVoltagesNext ?? lv,
      g1.newtonState ?? seed,
      { capVoltagesPrev: cv, inductorCurrentsPrev: il, dtPrevSec: hStep / 2 });
    if (!isFiniteSol(g2)) return null;
    return { full: gFull, h1: g1, h2: g2 };
  };

  const advanceGearHistory = (stepSec) => {
    gearPrevCv = new Map(cv);
    gearPrevIl = new Map(il);
    gearPrevDt = stepSec;
  };

  const stepPointRescue = (r, methodUsed, rescued) => {
    if (rescued) {
      return {
        ...(r?.rescue ?? {}),
        rung: 'gear-2', stage: 'gear-2', succeeded: true, fallbackUsed: true,
        detail: 'trapezoidal-newton-rescue',
      };
    }
    return r?.rescue ?? undefined;
  };

  while (t < tstop - 1e-15 && stepCount < maxSteps) {
    checkAborted(signal);
    stepCount++;

    while (bpIdx < breakpoints.length && breakpoints[bpIdx] <= t + 1e-15) bpIdx++;
    const nextBp = bpIdx < breakpoints.length ? breakpoints[bpIdx] : tstop;
    const isRealBp = bpIdx < breakpoints.length && nextBp < tstop - 1e-15;

    while (gridK * tstep <= t + 1e-15 && gridK * tstep < tstop) gridK++;
    const nextGrid = Math.min(gridK * tstep, tstop);
    const targetEnd = Math.min(nextBp, nextGrid, tstop);

    let hEff = Math.min(h, targetEnd - t, hMax);
    if (targetEnd - (t + hEff) < 1e-9 * hEff) hEff = targetEnd - t;
    if (!(hEff > 0)) break;

    const hitsBp = isRealBp && Math.abs((t + hEff) - nextBp) <= 1e-14;
    const truncatedByTarget = hEff < h - 1e-15;

    if (!adaptive) {
      const stepMethod = useGear ? 'gear2' : ((useTrap && !needBeSeed) ? 'trap' : 'be');
      const r = stepMethod === 'gear2'
        ? solveOne(t + hEff, hEff, 'gear2', cv, il, cc, lv, seed,
          { capVoltagesPrev: gearPrevCv, inductorCurrentsPrev: gearPrevIl, dtPrevSec: gearPrevDt })
        : solveOne(t + hEff, hEff, stepMethod, cv, il, cc, lv, seed);
      advanceGearHistory(hEff);
      t += hEff;
      cv = r.capVoltagesNext ?? cv;
      cc = r.capCurrentsNext ?? cc;
      il = r.inductorCurrentsNext ?? il;
      lv = r.inductorVoltagesNext ?? lv;
      seed = r.newtonState ?? seed;
      needBeSeed = hitsBp ? (useTrap || useGear) : false;
      if (t >= tstart - 1e-15) {
        yield {
          tSec: t,
          nodeVoltages: r.nodeVoltages,
          branchCurrents: r.branchCurrents,
          method: stepMethod === 'gear2' ? 'gear2'
            : stepMethod === 'trap' ? 'trapezoidal' : 'euler',
          rejectedSteps,
          ...(r.rescue ? { rescue: r.rescue } : {}),
          ...(autoTmaxReport ? { autoTmax: autoTmaxReport } : {}),
        };
      }
      continue;
    }

    // Backward-Euler startup or post-breakpoint damping step
    if (needBeSeed) {
      let hSeed = Math.min(hEff, Math.max(hMin, hMax * 0.02));
      let r = solveOne(t + hSeed, hSeed, 'be', cv, il, cc, lv, seed);
      while (!isFiniteSol(r) && hSeed > hMin * 1.001) {
        rejectedSteps++;
        hSeed = Math.max(hMin, hSeed / 4);
        r = solveOne(t + hSeed, hSeed, 'be', cv, il, cc, lv, seed);
      }
      advanceGearHistory(hSeed);
      t += hSeed;
      cv = r.capVoltagesNext ?? cv;
      cc = r.capCurrentsNext ?? cc;
      il = r.inductorCurrentsNext ?? il;
      lv = r.inductorVoltagesNext ?? lv;
      seed = r.newtonState ?? seed;
      const reachedBp = isRealBp && Math.abs(t - nextBp) <= 1e-14;
      needBeSeed = reachedBp ? (useTrap || useGear) : false;
      if (t >= tstart - 1e-15) {
        yield {
          tSec: t,
          nodeVoltages: r.nodeVoltages,
          branchCurrents: r.branchCurrents,
          method: 'euler',
          rejectedSteps,
          ...(r.rescue ? { rescue: r.rescue } : {}),
          ...(autoTmaxReport ? { autoTmax: autoTmaxReport } : {}),
        };
      }
      continue;
    }

    // Adaptive step-doubling LTE trial (full hEff vs two hEff/2 steps).
    // Trapezoidal Newton failures try the local Gear-2 rung before the
    // controller falls back to step reduction.
    const method = useGear ? 'gear2' : (useTrap ? 'trap' : 'be');
    let methodUsed = method;
    let rescuedGear = false;
    let full;
    let h1;
    let h2;
    if (useGear) {
      const g = gearTrialAt(t, hEff);
      if (!g) {
        if (hEff > hMin * 1.001) { rejectedSteps++; h = Math.max(hMin, hEff / 2); continue; }
        // At the floor, keep the historical non-finite accepted path below.
        full = solveOne(t + hEff, hEff, 'gear2', cv, il, cc, lv, seed,
          { capVoltagesPrev: gearPrevCv, inductorCurrentsPrev: gearPrevIl, dtPrevSec: gearPrevDt });
        h1 = full;
        h2 = full;
      } else { ({ full, h1, h2 } = g); }
    } else {
      const tryGear = () => {
        if (!useTrap) return null;
        const g = gearTrialAt(t, hEff);
        if (!g) return null;
        ({ full, h1, h2 } = g);
        methodUsed = 'gear2';
        rescuedGear = true;
        return g;
      };
      full = solveOne(t + hEff, hEff, method, cv, il, cc, lv, seed);
      if (!isFiniteSol(full) && hEff > hMin * 1.001) {
        if (!tryGear()) {
          rejectedSteps++;
          h = Math.max(hMin, hEff / 2);
          continue;
        }
      }
      if (methodUsed !== 'gear2') {
        h1 = solveOne(t + hEff / 2, hEff / 2, method, cv, il, cc, lv, seed);
        if (!isFiniteSol(h1) && hEff > hMin * 1.001) {
          if (!tryGear()) {
            rejectedSteps++;
            h = Math.max(hMin, hEff / 2);
            continue;
          }
        }
      }
      if (methodUsed !== 'gear2') {
        h2 = solveOne(
          t + hEff, hEff / 2, method,
          h1.capVoltagesNext ?? cv,
          h1.inductorCurrentsNext ?? il,
          h1.capCurrentsNext ?? cc,
          h1.inductorVoltagesNext ?? lv,
          h1.newtonState ?? seed,
        );
        if (!isFiniteSol(h2) && hEff > hMin * 1.001) {
          if (!tryGear()) {
            rejectedSteps++;
            h = Math.max(hMin, hEff / 2);
            continue;
          }
        }
      }
    }

    // Richardson LTE error norm (2^p - 1: 3 for trapezoidal/Gear-2, 1 for backward Euler)
    const order2 = useTrap || useGear || methodUsed === 'gear2';
    const richardson = order2 ? 3 : 1;
    let err = 0;
    for (const [id, vH] of h2.nodeVoltages ?? []) {
      const vF = full.nodeVoltages?.get(id) ?? 0;
      const sc = abstolV + reltol * Math.max(Math.abs(vH), Math.abs(vF));
      err = Math.max(err, Math.abs(vF - vH) / (richardson * sc));
    }
    for (const [id, vH] of h2.capVoltagesNext ?? []) {
      const vF = full.capVoltagesNext?.get(id) ?? 0;
      const sc = abstolV + reltol * Math.max(Math.abs(vH), Math.abs(vF));
      err = Math.max(err, Math.abs(vF - vH) / (richardson * sc));
    }
    for (const [id, iH] of h2.inductorCurrentsNext ?? []) {
      const iF = full.inductorCurrentsNext?.get(id) ?? 0;
      const sc = abstolI + reltol * Math.max(Math.abs(iH), Math.abs(iF));
      err = Math.max(err, Math.abs(iF - iH) / (richardson * sc));
    }

    const orderExp = order2 ? (-1 / 3) : (-1 / 2);
    if (err <= 1 || !Number.isFinite(err) || hEff <= hMin * 1.001) {
      advanceGearHistory(hEff);
      t += hEff;
      cv = h2.capVoltagesNext ?? cv;
      cc = h2.capCurrentsNext ?? cc;
      il = h2.inductorCurrentsNext ?? il;
      lv = h2.inductorVoltagesNext ?? lv;
      seed = h2.newtonState ?? seed;
      if (hitsBp) needBeSeed = useTrap || useGear;
      const grow = err > 0 && Number.isFinite(err)
        ? Math.min(2.0, 0.9 * Math.pow(err, orderExp))
        : 2.0;
      const proposed = Math.min(hMax, Math.max(hMin, hEff * grow));
      h = truncatedByTarget ? Math.max(h, proposed) : proposed;
      if (t >= tstart - 1e-15) {
        const pointRescue = stepPointRescue(h2, methodUsed, rescuedGear);
        yield {
          tSec: t,
          nodeVoltages: h2.nodeVoltages,
          branchCurrents: h2.branchCurrents,
          method: methodUsed === 'gear2' ? 'gear2'
            : methodUsed === 'trap' ? 'trapezoidal' : 'euler',
          rejectedSteps,
          ...(pointRescue ? { rescue: pointRescue } : {}),
          ...(autoTmaxReport ? { autoTmax: autoTmaxReport } : {}),
        };
      }
    } else {
      rejectedSteps++;
      const shrink = Math.max(0.2, 0.9 * Math.pow(err, orderExp));
      h = Math.max(hMin, hEff * shrink);
    }
  }
}

/**
 * Run non-invasive Tian/Middlebrook loop-gain stability analysis for a deck
 * or parsed netlist. The feedback loop remains closed at DC; a zero-volt
 * probe is inserted into the linearized AC matrix at the selected feedback
 * element (or auto-detected from the active devices).
 *
 * @param {string|object} netlistOrParsed
 * @param {object} [options] - `{ element, terminal, method, sweepType, points,
 *   fstart, fstop, frequencies }`
 */
export function analyzeLoopGain(netlistOrParsed, options = {}) {
  let parsed;
  let compiled;
  if (typeof netlistOrParsed === 'string') {
    parsed = parseSpiceNetlist(netlistOrParsed, options);
    const tran = parsed.analyses.find((a) => a.type === 'tran');
    compiled = compileSpiceToBoard(parsed, tran ? { tstep: tran.tstep, tstop: tran.tstop } : {});
  } else if (netlistOrParsed && Array.isArray(netlistOrParsed.elements)) {
    parsed = netlistOrParsed;
    const tran = parsed.analyses?.find((a) => a.type === 'tran');
    compiled = compileSpiceToBoard(parsed, tran ? { tstep: tran.tstep, tstop: tran.tstop } : {});
  } else if (netlistOrParsed && Array.isArray(netlistOrParsed.parts)
      && Array.isArray(netlistOrParsed.nets)) {
    parsed = { options: {}, analyses: [] };
    compiled = netlistOrParsed;
  } else {
    throw new TypeError('analyzeLoopGain requires a SPICE netlist/parsed deck or compiled {parts,nets}');
  }
  const directive = parsed.analyses?.find((a) => a.type === 'stability') ?? null;
  const effective = directive ? {
    element: directive.element ?? undefined,
    terminal: directive.terminal ?? undefined,
    method: directive.method ?? undefined,
    sweepType: directive.sweepType,
    points: directive.points,
    fstart: directive.fstart,
    fstop: directive.fstop,
    ...options,
  } : options;
  const small = smallSignalBoard(compiled, parsed);
  return solveLoopGain(compiled, small, effective);
}

export const analyzeStability = analyzeLoopGain;
export const loopGainAnalysis = analyzeLoopGain;

// ─── Streaming & Batch Simulation Entrypoints ───────────────────────────────

/**
 * Run all analyses in a SPICE3 deck as an `AsyncIterableIterator`, yielding
 * progressive structured chunks (`op`, `dc`, `tran`, `ac`, `measure`).
 *
 * Supports cancellation via `opts.signal` (`AbortSignal`) and configurable
 * chunk sizes (`opts.chunkSize`, default 64 samples per `tran`/`dc` chunk).
 *
 * @param {string|object} netlistOrParsed
 * @param {object} [opts]
 * @param {AbortSignal} [opts.signal]
 * @param {number} [opts.chunkSize=64]
 * @param {boolean} [opts.validate=true]
 * @param {Map<string, string>|Record<string, string>} [opts.includes]
 * @param {Function} [opts.includeResolver]
 */
export async function* simulateSpiceStream(netlistOrParsed, opts = {}) {
  const { signal, chunkSize = 64, validate = true } = opts;
  checkAborted(signal);

  const parsed = typeof netlistOrParsed === 'string'
    ? parseSpiceNetlist(netlistOrParsed, opts)
    : netlistOrParsed;

  if (validate) {
    const check = validateSpiceNetlist(parsed);
    if (!check.valid) {
      const first = check.diagnostics.find((d) => d.severity === 'error') ?? check.diagnostics[0];
      if (first.code === 'VOLTAGE_SOURCE_LOOP') {
        throw new SpiceSingularMatrixError(first.message, {
          line: first.line,
          nodeIds: first.nodeIds,
          elementIds: first.elementIds,
        });
      }
      throw new SpiceParseError(first.message, {
        code: first.code,
        line: first.line,
        nodeIds: first.nodeIds,
        elementIds: first.elementIds,
      });
    }
  }

  const tranDirective = parsed.analyses.find((a) => a.type === 'tran');
  const tranHints = tranDirective ? { tstep: tranDirective.tstep, tstop: tranDirective.tstop } : {};
  const compiled = compileSpiceToBoard(parsed, tranHints);
  const fourDirectives = parsed.analyses.filter((a) => a.type === 'four');
  // Pre-run RAM / point / timeout guards run before any analysis work.
  const budgetReport = preflightSpiceBudget(parsed, compiled, opts, 'tran');

  // If no explicit analysis directive is present, default to `.op`
  const analyses = parsed.analyses.length > 0 ? parsed.analyses : [{ type: 'op' }];

  /** @type {{ op?: object, dc?: object, tran?: object, ac?: object }} */
  const completed = {};

  for (const analysis of analyses) {
    checkAborted(signal);

    // `.four` is evaluated after the transient completes, regardless of
    // directive order in the deck.
    if (analysis.type === 'four') continue;

    if (analysis.type === 'op') {
      const board = new BoardImpl(5);
      board.setNetlist(compiled.parts, compiled.nets);
      const tempC = spiceBoardTemperatureC(parsed);
      if (Number.isFinite(tempC)) board.setTemperature(tempC);
      const op = readBoardOp(board, compiled.userNodes, compiled.sourceMeta);
      const chunk = { kind: 'op', ...op };
      completed.op = op;
      yield chunk;
      continue;
    }

    if (analysis.type === 'dc') {
      const srcMeta = compiled.sourceMeta.get(analysis.source.toLowerCase());
      if (!srcMeta) {
        throw new SpiceParseError(`DC sweep source "${analysis.source}" not found`, {
          line: analysis.line, elementIds: [analysis.source],
        });
      }
      if (analysis.step === 0 || (analysis.stop - analysis.start) * analysis.step < 0) {
        throw new SpiceParseError(`Invalid .dc step ${analysis.step} from ${analysis.start} to ${analysis.stop}`, {
          line: analysis.line,
        });
      }
      const sweepValues = [];
      const dir = analysis.step > 0 ? 1 : -1;
      for (let k = 0; k < 100000; k++) {
        const v = analysis.start + k * analysis.step;
        if (dir * (v - analysis.stop) > Math.abs(analysis.step) * 1e-9) break;
        sweepValues.push(v);
      }
      const board = new BoardImpl(5);
      board.setNetlist(compiled.parts, compiled.nets);
      const tempC = spiceBoardTemperatureC(parsed);
      if (Number.isFinite(tempC)) board.setTemperature(tempC);
      const paramKey = srcMeta.kind === 'isource' ? 'amps' : 'volts';

      const allPoints = [];
      const chunkSz = Math.max(1, chunkSize);
      for (let i = 0; i < sweepValues.length; i += chunkSz) {
        checkAborted(signal);
        const sliceVals = sweepValues.slice(i, i + chunkSz);
        const slicePts = [];
        for (const val of sliceVals) {
          board.setPartParam(srcMeta.partId, paramKey, val);
          const pt = readBoardOp(board, compiled.userNodes, compiled.sourceMeta);
          slicePts.push({ value: val, ...pt });
          allPoints.push({ value: val, ...pt });
        }
        const done = i + sliceVals.length >= sweepValues.length;
        yield {
          kind: 'dc',
          source: srcMeta.partId,
          sweepValues: sliceVals,
          points: slicePts,
          progress: (i + sliceVals.length) / sweepValues.length,
          done,
        };
      }
      completed.dc = { source: srcMeta.partId, sweepValues, points: allPoints };
      continue;
    }

    if (analysis.type === 'tran') {
      const { tstep, tstop, tstart = 0, tmax, uic } = analysis;
      if (!(tstep > 0) || !(tstop > 0)) {
        throw new SpiceParseError(`Invalid .tran parameters: tstep=${tstep}, tstop=${tstop}`, {
          line: analysis.line,
        });
      }
      const integrationMethod = opts.integrationMethod ?? parsed.options?.method ?? 'euler';
      const adaptive = opts.adaptive !== false;
      const tempC = spiceBoardTemperatureC(parsed);
      const breakpoints = collectSpiceBreakpoints(parsed, tstop, { tstep });
      const autoTmaxRequested = opts.autoTmax === true || opts.autoTmax === 'auto'
        || tmax === 'auto' || parsed.options?.auto_tmax === true
        || parsed.options?.autotmax === true;
      const envelopeDepth = Number.isSafeInteger(opts.envelopeDepth) && opts.envelopeDepth > 0
        ? opts.envelopeDepth : (opts.envelope === false ? 0 : 512);
      const envelopes = envelopeDepth > 0
        ? createSpiceEnvelopeAccumulator(compiled.userNodes, tstop, envelopeDepth) : null;
      const rescueSummary = createRescueSummary();
      const deadlineMs = budgetReport?.limits?.timeoutMs != null
        ? Date.now() + Math.max(1, Number(budgetReport.limits.timeoutMs)) : null;

      const allTimes = [];
      /** @type {Record<string, number[]>} */
      const allWaveforms = {};
      for (const n of compiled.userNodes) allWaveforms[n] = [];
      /** @type {Record<string, number[]>} */
      const allCurrents = {};
      for (const { partId, kind } of compiled.sourceMeta.values()) {
        if (kind === 'vsource') allCurrents[partId] = [];
      }

      const chunkSz = Math.max(1, chunkSize);
      let chunkTimes = [];
      let chunkWaves = Object.fromEntries(compiled.userNodes.map((n) => [n, []]));
      let autoTmaxReport = null;

      for (const pt of runAdaptiveTransient(compiled, {
        tstep, tstop, tstart,
        tmax: autoTmaxRequested ? 'auto' : tmax,
        uic,
      }, {
        integrationMethod,
        adaptive,
        breakpoints,
        reltol: opts.reltol ?? (Number(parsed.options?.reltol) > 0 ? Number(parsed.options.reltol) : undefined),
        abstolV: opts.abstolV,
        abstolI: opts.abstolI,
        maxSteps: opts.maxSteps,
        temperatureC: Number.isFinite(tempC) ? tempC : undefined,
        autoTmax: autoTmaxRequested,
        profile: opts.profile,
        autoTmaxOptions: opts.autoTmaxOptions,
        signal,
      })) {
        if (deadlineMs !== null && Date.now() > deadlineMs) {
          const timeoutError = new SpiceError('SPICE pre-run timeout guard exceeded during transient', {
            code: 'SPICE_BUDGET_EXCEEDED',
            details: { reason: 'timeout', timeoutMs: budgetReport.limits.timeoutMs },
          });
          timeoutError.reason = 'timeout';
          throw timeoutError;
        }
        if (pt.autoTmax) autoTmaxReport = pt.autoTmax;
        if (pt.rescue) noteSpiceRescue(rescueSummary, pt.rescue, pt.tSec);
        envelopes?.update(pt.tSec, pt.nodeVoltages);
        allTimes.push(pt.tSec);
        chunkTimes.push(pt.tSec);
        for (const n of compiled.userNodes) {
          const v = pt.nodeVoltages.get(n) ?? 0;
          allWaveforms[n].push(v);
          chunkWaves[n].push(v);
        }
        for (const srcId of Object.keys(allCurrents)) {
          const cur = -(pt.branchCurrents.get(srcId)?.get('pos') ?? 0);
          allCurrents[srcId].push(cur);
        }
        if (chunkTimes.length >= chunkSz) {
          yield {
            kind: 'tran',
            times: chunkTimes,
            waveforms: chunkWaves,
            progress: Math.min(1, pt.tSec / tstop),
            done: false,
            ...(budgetReport ? { budget: budgetReport } : {}),
          };
          chunkTimes = [];
          chunkWaves = Object.fromEntries(compiled.userNodes.map((n) => [n, []]));
        }
      }

      const finishedEnvelopes = envelopes ? envelopes.finish() : {};
      yield {
        kind: 'tran',
        times: chunkTimes,
        waveforms: chunkWaves,
        progress: 1,
        done: true,
        envelopes: finishedEnvelopes,
        rescue: rescueSummary,
        ...(autoTmaxReport ? { autoTmax: autoTmaxReport } : {}),
        ...(budgetReport ? { budget: budgetReport } : {}),
      };
      completed.tran = {
        times: allTimes, waveforms: allWaveforms, currents: allCurrents,
        envelopes: finishedEnvelopes,
        rescue: rescueSummary,
        ...(autoTmaxReport ? { autoTmax: autoTmaxReport } : {}),
      };
      continue;
    }

    if (analysis.type === 'noise') {
      const srcMeta = compiled.sourceMeta.get(analysis.source.toLowerCase());
      if (!srcMeta) {
        throw new SpiceParseError(`Noise input source "${analysis.source}" not found`, {
          line: analysis.line, elementIds: [analysis.source],
        });
      }
      if (!(analysis.points > 0) || !(analysis.fstart > 0) || !(analysis.fstop > analysis.fstart)) {
        throw new SpiceParseError(
          `Invalid .noise sweep ${analysis.sweepType} ${analysis.points} ${analysis.fstart} ${analysis.fstop}`,
          { line: analysis.line },
        );
      }
      const small = smallSignalBoard(compiled, parsed);
      const noise = solveSpiceNoise(compiled, parsed, analysis, srcMeta, small);
      completed.noise = noise;
      yield { kind: 'noise', ...noise, progress: 1, done: true };
      continue;
    }

    if (analysis.type === 'pz') {
      const small = smallSignalBoard(compiled, parsed);
      const pz = solveSpicePz(compiled, parsed, analysis, small);
      completed.pz = pz;
      yield { kind: 'pz', ...pz, progress: 1, done: true };
      continue;
    }

    if (analysis.type === 'tf') {
      const small = smallSignalBoard(compiled, parsed);
      let tf;
      try {
        tf = solveSpiceTf(compiled, small, analysis);
      } catch (err) {
        if (err instanceof SpiceError) throw err;
        throw new SpiceParseError(err.message, { line: analysis.line });
      }
      completed.tf = tf;
      yield { kind: 'tf', ...tf, progress: 1, done: true };
      continue;
    }

    if (analysis.type === 'sens') {
      let sens;
      try {
        sens = solveSpiceSens(compiled, parsed, analysis);
      } catch (err) {
        if (err instanceof SpiceError) throw err;
        throw new SpiceParseError(err.message, { line: analysis.line });
      }
      completed.sens = sens;
      yield { kind: 'sens', ...sens, progress: 1, done: true };
      continue;
    }

    if (analysis.type === 'stability') {
      const small = smallSignalBoard(compiled, parsed);
      let result;
      try {
        result = solveLoopGain(compiled, small, {
          element: analysis.element ?? undefined,
          terminal: analysis.terminal ?? undefined,
          method: analysis.method,
          sweepType: analysis.sweepType,
          points: analysis.points,
          fstart: analysis.fstart,
          fstop: analysis.fstop,
        });
      } catch (err) {
        if (err instanceof SpiceError) throw err;
        throw new SpiceParseError(err.message, { line: analysis.line });
      }
      completed.stability = result;
      completed.loopGain = result;
      yield { kind: 'stability', ...result, progress: 1, done: true };
      continue;
    }

    if (analysis.type === 'ac') {
      const frequencies = generateAcFrequencies(
        analysis.sweepType, analysis.points, analysis.fstart, analysis.fstop,
      );
      // Pick AC stimulus source: first source with explicit `AC` spec, else first vsource
      let acSrc = null;
      for (const meta of compiled.sourceMeta.values()) {
        if (meta.ac) { acSrc = meta; break; }
      }
      if (!acSrc) {
        for (const meta of compiled.sourceMeta.values()) {
          if (meta.kind === 'vsource') { acSrc = meta; break; }
        }
      }
      if (!acSrc) {
        throw new SpiceParseError('No AC voltage or current source found for .ac analysis', {
          line: analysis.line,
        });
      }

      const board = new BoardImpl(5);
      board.setNetlist(compiled.parts, compiled.nets);
      const tempC = spiceBoardTemperatureC(parsed);
      if (Number.isFinite(tempC)) board.setTemperature(tempC);
      const rows = board.runAc({
        sourceId: acSrc.partId,
        frequencies,
        probes: compiled.userNodes,
        analysisProfile: 'source-analysis-v1',
        nodeRegularizationSiemens: 1e-12,
      });

      const acMag = acSrc.ac?.mag ?? 1;
      const acPhaseDeg = acSrc.ac?.phase ?? 0;

      /** @type {Record<string, Array<{ hz: number, mag: number, magDb: number, phaseDeg: number, re: number, im: number }>>} */
      const nodes = Object.fromEntries(compiled.userNodes.map((n) => [n, []]));
      for (const row of rows) {
        for (const n of compiled.userNodes) {
          const entry = row.results.get(n) ?? { mag: 0, phaseDeg: 0 };
          const mag = entry.mag * acMag;
          let phaseDeg = entry.phaseDeg + acPhaseDeg;
          while (phaseDeg > 180) phaseDeg -= 360;
          while (phaseDeg <= -180) phaseDeg += 360;
          const rad = (phaseDeg * Math.PI) / 180;
          nodes[n].push({
            hz: row.hz,
            mag,
            magDb: 20 * Math.log10(Math.max(mag, 1e-30)),
            phaseDeg,
            re: mag * Math.cos(rad),
            im: mag * Math.sin(rad),
          });
        }
      }

      completed.ac = { sweepType: analysis.sweepType, frequencies, nodes };
      yield {
        kind: 'ac',
        sweepType: analysis.sweepType,
        frequencies,
        nodes,
        progress: 1,
        done: true,
      };
      continue;
    }
  }

  // Evaluate deferred `.four` directives after transient data exists.
  if (fourDirectives.length > 0) {
    const results = [];
    for (const analysis of fourDirectives) {
      let result;
      try {
        result = evaluateSpiceFourDirective(compiled, parsed, analysis, completed.tran);
      } catch (err) {
        if (err instanceof SpiceError) throw err;
        throw new SpiceParseError(err.message, { line: analysis.line });
      }
      results.push(result);
      yield { kind: 'four', ...result, progress: 1, done: true };
    }
    if (results.length === 1) {
      completed.four = results[0];
    } else {
      const outputs = {};
      const flat = [];
      for (const r of results) {
        for (const [label, row] of Object.entries(r.outputs)) {
          outputs[label] = row;
          flat.push(row);
        }
      }
      completed.four = {
        ...results[results.length - 1],
        outputs,
        results: flat,
        outputLabels: flat.map((r) => r.label),
        directives: results,
      };
    }
  }

  // Evaluate `.measure` directives across completed analyses
  if (parsed.measures.length > 0) {
    const measureResults = evaluateMeasures(parsed.measures, completed, parsed.params);
    for (const mr of measureResults) {
      yield mr;
    }
  }
}

/**
 * Run a SPICE3 deck to completion and return aggregated results.
 *
 * @param {string|object} netlistOrParsed
 * @param {object} [opts]
 * @returns {Promise<{
 *   parsed: object,
 *   op: object|null,
 *   dc: object|null,
 *   tran: object|null,
 *   ac: object|null,
 *   noise: object|null,
 *   pz: object|null,
 *   tf: object|null,
 *   sens: object|null,
 *   four: object|null,
 *   stability: object|null,
 *   loopGain: object|null,
 *   measures: Record<string, { value: number|null, ok: boolean, analysis: string, error?: string }>
 * }>}
 */
export async function simulateSpice(netlistOrParsed, opts = {}) {
  const parsed = typeof netlistOrParsed === 'string'
    ? parseSpiceNetlist(netlistOrParsed, opts)
    : netlistOrParsed;

  let op = null;
  let dc = null;
  let tran = null;
  let ac = null;
  let noise = null;
  let pz = null;
  let tf = null;
  let sens = null;
  let four = null;
  let stability = null;
  let budget = null;
  const measures = {};

  for await (const chunk of simulateSpiceStream(parsed, opts)) {
    if (chunk.kind === 'op') {
      op = {
        nodeVoltages: chunk.nodeVoltages,
        branchCurrents: chunk.branchCurrents,
        converged: chunk.converged,
      };
    } else if (chunk.kind === 'dc') {
      if (!dc) dc = { source: chunk.source, sweepValues: [], points: [] };
      dc.sweepValues.push(...chunk.sweepValues);
      dc.points.push(...chunk.points);
    } else if (chunk.kind === 'tran') {
      if (!tran) {
        tran = {
          times: [],
          waveforms: Object.fromEntries(Object.keys(chunk.waveforms).map((k) => [k, []])),
        };
      }
      tran.times.push(...chunk.times);
      for (const [k, arr] of Object.entries(chunk.waveforms)) {
        tran.waveforms[k].push(...arr);
      }
      if (chunk.envelopes) tran.envelopes = chunk.envelopes;
      if (chunk.rescue) {
        tran.rescue = chunk.rescue;
        tran.rescueRung = chunk.rescue.rung ?? chunk.rescue.last?.rung ?? null;
        tran.rescueLadder = chunk.rescue;
      }
      if (chunk.autoTmax) tran.autoTmax = chunk.autoTmax;
      if (chunk.budget) budget = chunk.budget;
    } else if (chunk.kind === 'ac') {
      ac = {
        sweepType: chunk.sweepType,
        frequencies: chunk.frequencies,
        nodes: chunk.nodes,
      };
    } else if (chunk.kind === 'noise') {
      const { kind, progress, done, ...rest } = chunk;
      noise = rest;
    } else if (chunk.kind === 'pz') {
      const { kind, progress, done, ...rest } = chunk;
      pz = rest;
    } else if (chunk.kind === 'tf') {
      const { kind, progress, done, ...rest } = chunk;
      tf = rest;
    } else if (chunk.kind === 'sens') {
      const { kind, progress, done, ...rest } = chunk;
      sens = rest;
    } else if (chunk.kind === 'four') {
      const { kind, progress, done, ...rest } = chunk;
      four = rest;
    } else if (chunk.kind === 'stability') {
      const { kind, progress, done, ...rest } = chunk;
      stability = rest;
    } else if (chunk.kind === 'measure') {
      measures[chunk.name] = {
        value: chunk.value,
        ok: chunk.ok,
        analysis: chunk.analysis,
        ...(chunk.error ? { error: chunk.error } : {}),
      };
    }
  }

  return {
    parsed, op, dc, tran, ac, noise, pz, tf, sens, four,
    stability,
    ...(stability ? { loopGain: stability } : {}),
    measures,
    ...(budget ? { budget } : {}),
    ...(tran?.rescue ? { rescue: tran.rescue } : {}),
  };
}
