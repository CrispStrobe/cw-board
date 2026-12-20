#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
/**
 * 100-Circuit SPICE3 / Analog IC Parity Benchmark (`SPICE-PARITY-100`).
 *
 * Runs 100 deterministic SPICE3 decks across 11 categories through `bw-board`'s
 * zero-dependency SPICE3 parser + MNA/AC/transient engine (`src/spice-sim.js`),
 * compares each circuit against live `ngspice` (when installed on PATH and the
 * deck uses standard SPICE3 syntax) or exact analytic/golden references, emits
 * deterministic SHA-256 input netlist receipts, and regenerates
 * `benchmarks/AGGREGATE_PARITY.md`.
 *
 * Usage:
 *   npm run bench:spice-parity
 *   node benchmarks/spice-parity.mjs --no-write
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { simulateSpice } from '../src/spice-sim.js';
import { optionsCard, ORACLE_TEMP_C } from '../src/ngspice.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPORT_PATH = join(__dirname, 'AGGREGATE_PARITY.md');

const OPT_TEMP = optionsCard(ORACLE_TEMP_C);

/** Check once whether `ngspice` is available on PATH. */
export function hasNgspice() {
  try {
    execFileSync('ngspice', ['--version'], { stdio: 'ignore', timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Run a single `.op` deck through `ngspice -b` and extract `v(node)` at full
 * precision.
 */
function runNgspiceOp(netlist, node) {
  const clean = netlist
    .replace(/^\.op\b.*$/gim, '')
    .replace(/^\.end\b.*$/gim, '')
    .trim();
  const wrapped = `${clean}\n.control\nset numdgt=12\nop\nprint v(${node})\n.endc\n.end\n`;
  const out = execFileSync('ngspice', ['-b'], {
    input: wrapped,
    encoding: 'utf8',
    timeout: 5000,
    cwd: tmpdir(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const re = new RegExp(`v\\(${node.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)\\s*=\\s*([-+]?[\\d.]+(?:e[-+]?\\d+)?)`, 'i');
  const m = re.exec(out);
  if (!m) throw new Error(`ngspice .op did not print v(${node})`);
  return Number(m[1]);
}

/**
 * Run an `.ac` deck through `ngspice -b` and extract `vm(node)[idx]`.
 */
function runNgspiceAcMag(netlist, node, idx = 0) {
  const acLineM = /^(\.ac\s+.+)$/im.exec(netlist);
  if (!acLineM) throw new Error('Missing .ac directive');
  const acCmd = acLineM[1].slice(1); // strip leading '.'
  const clean = netlist
    .replace(/^\.ac\b.*$/gim, '')
    .replace(/^\.op\b.*$/gim, '')
    .replace(/^\.end\b.*$/gim, '')
    .trim();
  const wrapped = `${clean}\n.control\nset numdgt=12\n${acCmd}\nprint vm(${node})[${idx}]\n.endc\n.end\n`;
  const out = execFileSync('ngspice', ['-b'], {
    input: wrapped,
    encoding: 'utf8',
    timeout: 5000,
    cwd: tmpdir(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const re = new RegExp(`vm\\(${node.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)\\[${idx}\\]\\s*=\\s*([-+]?[\\d.]+(?:e[-+]?\\d+)?)`, 'i');
  const m = re.exec(out);
  if (!m) throw new Error(`ngspice .ac did not print vm(${node})[${idx}]`);
  return Number(m[1]);
}

function sha256Short(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

/** Build a 10-stage CMOS inverter chain netlist. */
function makeCmosChainDeck(stages, vinVal) {
  const lines = [
    `CMOS ${stages}-stage inverter chain (Vin=${vinVal}V)`,
    'Vdd vdd 0 5',
    `Vin n0 0 ${vinVal}`,
  ];
  for (let i = 0; i < stages; i++) {
    lines.push(`Mn${i} n${i + 1} n${i} 0 0 NMOS1 W=10u L=1u`);
    lines.push(`Mp${i} n${i + 1} n${i} vdd vdd PMOS1 W=20u L=1u`);
  }
  lines.push('.model NMOS1 NMOS (LEVEL=1 VTO=0.7 KP=100u LAMBDA=0.01)');
  lines.push('.model PMOS1 PMOS (LEVEL=1 VTO=-0.7 KP=50u LAMBDA=0.01)');
  lines.push('.op');
  lines.push('.end');
  return lines.join('\n');
}

/** Build an N-stage resistor ladder netlist. */
function makeResistorLadderDeck(stages, rSeries, rShunt, vin = 10) {
  const lines = [`${stages}-stage R-R ladder`, `V1 n0 0 ${vin}`];
  for (let i = 0; i < stages; i++) {
    lines.push(`Rs${i} n${i} n${i + 1} ${rSeries}`);
    lines.push(`Rp${i} n${i + 1} 0 ${rShunt}`);
  }
  lines.push('.op');
  lines.push('.end');
  return lines.join('\n');
}

/** Exact analytic transfer ratio of an N-stage R-series / R-shunt ladder. */
function analyticLadderOut(stages, rS, rP, vin = 10) {
  // ABCD matrix for one section: [1 + rS/rP, rS; 1/rP, 1]
  // Equivalent Thevenin from right to left
  let rEq = rP;
  const gains = [];
  for (let i = stages - 1; i >= 0; i--) {
    const rLoad = i === stages - 1 ? rP : (rP * rEq) / (rP + rEq);
    gains.push(rLoad / (rS + rLoad));
    rEq = rS + rLoad;
  }
  let v = vin;
  for (let i = gains.length - 1; i >= 0; i--) v *= gains[i];
  return v;
}

/**
 * Construct all 100 SPICE3 benchmark circuits.
 */
export function buildParityCircuits() {
  /** @type {Array<object>} */
  const circuits = [];
  const add = (spec) => {
    const idx = circuits.length + 1;
    circuits.push({
      id: `C${String(idx).padStart(3, '0')}`,
      tolRel: 0.01,
      tolAbs: 1e-4,
      ngspiceMode: null,
      ...spec,
    });
  };

  // ── 1. Resistor Ladders & Networks (10 circuits) ──────────────────────
  add({
    category: 'Resistor Ladders',
    name: '2-resistor divider (1k / 2k)',
    analysis: 'op',
    netlist: 'Divider 1k/2k\nV1 in 0 9\nR1 in out 1k\nR2 out 0 2k\n.op\n.end',
    probe: 'out',
    ngspiceMode: 'op',
    reference: 6.0,
    tolRel: 1e-6,
  });
  add({
    category: 'Resistor Ladders',
    name: '3-resistor stacked divider',
    analysis: 'op',
    netlist: '3-R divider\nV1 in 0 12\nR1 in n1 1k\nR2 n1 out 2k\nR3 out 0 3k\n.op\n.end',
    probe: 'out',
    ngspiceMode: 'op',
    reference: 6.0,
    tolRel: 1e-6,
  });
  add({
    category: 'Resistor Ladders',
    name: 'Loaded voltage divider',
    analysis: 'op',
    netlist: 'Loaded divider\nV1 in 0 10\nR1 in out 1k\nR2 out 0 1k\nRload out 0 1k\n.op\n.end',
    probe: 'out',
    ngspiceMode: 'op',
    reference: 10 * (500 / 1500),
    tolRel: 1e-6,
  });
  add({
    category: 'Resistor Ladders',
    name: 'Balanced Wheatstone bridge',
    analysis: 'op',
    netlist: 'Balanced bridge\nV1 in 0 10\nR1 in a 1k\nR2 a 0 2k\nR3 in b 3k\nR4 b 0 6k\nRbr a b 10k\n.op\n.end',
    extract: (r) => r.op.nodeVoltages.a - r.op.nodeVoltages.b,
    reference: 0.0,
    tolAbs: 1e-9,
  });
  add({
    category: 'Resistor Ladders',
    name: 'Unbalanced Wheatstone bridge',
    analysis: 'op',
    netlist: 'Unbalanced bridge\nV1 in 0 10\nR1 in a 1k\nR2 a 0 1k\nR3 in b 1k\nR4 b 0 2k\nRbr a b 1k\n.op\n.end',
    probe: 'a',
    ngspiceMode: 'op',
    reference: 70 / 13,
    tolRel: 1e-5,
  });
  add({
    category: 'Resistor Ladders',
    name: '4-bit R-2R DAC ladder (MSB=1)',
    analysis: 'op',
    netlist: [
      '4-bit R-2R DAC MSB=1',
      'Vmsb b3 0 5',
      'Rterm n0 0 2k',
      'R2_0 n0 0 2k',
      'Rs0 n0 n1 1k',
      'R2_1 n1 0 2k',
      'Rs1 n1 n2 1k',
      'R2_2 n2 0 2k',
      'Rs2 n2 out 1k',
      'R2_3 out b3 2k',
      '.op',
      '.end',
    ].join('\n'),
    probe: 'out',
    ngspiceMode: 'op',
    reference: 2.5,
    tolRel: 1e-6,
  });
  add({
    category: 'Resistor Ladders',
    name: 'T-network attenuator',
    analysis: 'op',
    netlist: 'T-network\nV1 in 0 10\nR1 in mid 1k\nR2 mid 0 2k\nR3 mid out 1k\nRload out 0 1k\n.op\n.end',
    probe: 'out',
    ngspiceMode: 'op',
    reference: 2.5,
    tolRel: 1e-6,
  });
  add({
    category: 'Resistor Ladders',
    name: 'Pi-network attenuator',
    analysis: 'op',
    netlist: 'Pi-network\nV1 in 0 10\nR1 in 0 2k\nR2 in out 1k\nR3 out 0 2k\nRload out 0 2k\n.op\n.end',
    probe: 'out',
    ngspiceMode: 'op',
    reference: 5.0,
    tolRel: 1e-6,
  });
  add({
    category: 'Resistor Ladders',
    name: '5-stage R-R ladder',
    analysis: 'op',
    netlist: makeResistorLadderDeck(5, '1k', '2k', 10),
    probe: 'n5',
    ngspiceMode: 'op',
    reference: analyticLadderOut(5, 1000, 2000, 10),
    tolRel: 1e-6,
  });
  add({
    category: 'Resistor Ladders',
    name: '10-stage R-R ladder',
    analysis: 'op',
    netlist: makeResistorLadderDeck(10, '1k', '2k', 10),
    probe: 'n10',
    ngspiceMode: 'op',
    reference: analyticLadderOut(10, 1000, 2000, 10),
    tolRel: 1e-6,
  });

  // ── 2. RC / RLC Transient & AC Filters (15 circuits) ──────────────────
  add({
    category: 'RC/RLC Filters',
    name: 'RC low-pass AC at fc (dec)',
    analysis: 'ac',
    netlist: 'RC LPF dec\nV1 in 0 DC 0 AC 1\nR1 in out 1k\nC1 out 0 1u\n.ac dec 10 15.915494 1591.5494\n.end',
    probe: 'out',
    acIndex: 10,
    ngspiceMode: 'ac',
    reference: Math.SQRT1_2,
    tolRel: 1e-3,
  });
  add({
    category: 'RC/RLC Filters',
    name: 'RC low-pass AC (oct sweep)',
    analysis: 'ac',
    netlist: 'RC LPF oct\nV1 in 0 DC 0 AC 1\nR1 in out 1k\nC1 out 0 1u\n.ac oct 4 100 1600\n.end',
    probe: 'out',
    acIndex: 4, // 200 Hz
    ngspiceMode: 'ac',
    reference: 1 / Math.hypot(1, 2 * Math.PI * 200 * 1e-3),
    tolRel: 1e-3,
  });
  add({
    category: 'RC/RLC Filters',
    name: 'RC low-pass AC (lin sweep)',
    analysis: 'ac',
    netlist: 'RC LPF lin\nV1 in 0 DC 0 AC 1\nR1 in out 1k\nC1 out 0 1u\n.ac lin 5 100 500\n.end',
    probe: 'out',
    acIndex: 2, // 300 Hz
    ngspiceMode: 'ac',
    reference: 1 / Math.hypot(1, 2 * Math.PI * 300 * 1e-3),
    tolRel: 1e-3,
  });
  add({
    category: 'RC/RLC Filters',
    name: 'RC high-pass AC at fc',
    analysis: 'ac',
    netlist: 'RC HPF\nV1 in 0 DC 0 AC 1\nC1 in out 1u\nR1 out 0 1k\n.ac dec 10 15.915494 1591.5494\n.end',
    probe: 'out',
    acIndex: 10,
    ngspiceMode: 'ac',
    reference: Math.SQRT1_2,
    tolRel: 1e-3,
  });
  add({
    category: 'RC/RLC Filters',
    name: 'CR-RC bandpass filter AC',
    analysis: 'ac',
    netlist: 'CR-RC BPF\nV1 in 0 DC 0 AC 1\nC1 in n1 1u\nR1 n1 0 1k\nR2 n1 out 1k\nC2 out 0 1u\n.ac dec 10 15.915494 1591.5494\n.end',
    probe: 'out',
    acIndex: 10,
    ngspiceMode: 'ac',
    reference: 1 / 3,
    tolRel: 1e-3,
  });
  add({
    category: 'RC/RLC Filters',
    name: '2nd-order passive RC ladder AC',
    analysis: 'ac',
    netlist: '2-stage RC\nV1 in 0 DC 0 AC 1\nR1 in n1 1k\nC1 n1 0 1u\nR2 n1 out 1k\nC2 out 0 1u\n.ac dec 5 100 1000\n.end',
    probe: 'out',
    acIndex: 0, // 100 Hz
    ngspiceMode: 'ac',
    reference: (() => {
      const w = 2 * Math.PI * 100;
      const rc = 1e-3;
      // H(jw) = 1 / ((1 - w^2 RC^2) + j 3 w RC)
      return 1 / Math.hypot(1 - (w * rc) ** 2, 3 * w * rc);
    })(),
    tolRel: 1e-3,
  });
  add({
    category: 'RC/RLC Filters',
    name: 'Series RLC AC resonance (Q=2)',
    analysis: 'ac',
    netlist: 'RLC Q=2\nV1 in 0 DC 0 AC 1\nR1 in n1 50\nL1 n1 n2 10m\nC1 n2 0 1u\n.ac lin 3 1591.5494 1591.5494\n.end',
    probe: 'n2',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: 2.0,
    tolRel: 1e-3,
  });
  add({
    category: 'RC/RLC Filters',
    name: 'Series RLC AC resonance (Q=10)',
    analysis: 'ac',
    netlist: 'RLC Q=10\nV1 in 0 DC 0 AC 1\nR1 in n1 10\nL1 n1 n2 10m\nC1 n2 0 1u\n.ac lin 1 1591.5494 1591.5494\n.end',
    probe: 'n2',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: 10.0,
    tolRel: 1e-3,
  });
  add({
    category: 'RC/RLC Filters',
    name: 'Parallel RLC tank impedance AC',
    analysis: 'ac',
    netlist: 'Parallel RLC\nI1 0 out DC 0 AC 1m\nR1 out 0 1k\nL1 out 0 10m\nC1 out 0 1u\n.ac lin 1 1591.5494 1591.5494\n.end',
    probe: 'out',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: 1.0,
    tolRel: 1e-3,
  });
  add({
    category: 'RC/RLC Filters',
    name: 'RL low-pass AC filter',
    analysis: 'ac',
    netlist: 'RL LPF\nV1 in 0 DC 0 AC 1\nL1 in out 10m\nR1 out 0 100\n.ac lin 1 1591.5494 1591.5494\n.end',
    probe: 'out',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: Math.SQRT1_2,
    tolRel: 1e-3,
  });
  add({
    category: 'RC/RLC Filters',
    name: 'RC step transient (tau=1ms, t=1ms)',
    analysis: 'tran',
    netlist: 'RC step 1ms\nV1 in 0 PULSE(0 5 0 1n 1n 10m 20m)\nR1 in out 1k\nC1 out 0 1u\n.tran 10u 1m\n.end',
    extract: (r) => r.tran.waveforms.out[r.tran.waveforms.out.length - 1],
    reference: 5 * (1 - Math.exp(-1)),
    tolRel: 0.015,
  });
  add({
    category: 'RC/RLC Filters',
    name: 'RC step transient (tau=100us, t=200us)',
    analysis: 'tran',
    netlist: 'RC step 100us\nV1 in 0 PULSE(0 3.3 0 1n 1n 5m 10m)\nR1 in out 1k\nC1 out 0 100n\n.tran 2u 200u\n.end',
    extract: (r) => r.tran.waveforms.out[r.tran.waveforms.out.length - 1],
    reference: 3.3 * (1 - Math.exp(-2)),
    tolRel: 0.015,
  });
  add({
    category: 'RC/RLC Filters',
    name: 'RL step transient (tau=100us, t=100us)',
    analysis: 'tran',
    netlist: 'RL step\nV1 in 0 PULSE(0 5 0 1n 1n 5m 10m)\nL1 in out 10m\nR1 out 0 100\n.tran 2u 100u\n.end',
    extract: (r) => r.tran.waveforms.out[r.tran.waveforms.out.length - 1],
    reference: 5 * (1 - Math.exp(-1)),
    tolRel: 0.02,
  });
  add({
    category: 'RC/RLC Filters',
    name: 'High-Q RLC transient resonance (trapezoidal)',
    analysis: 'tran',
    netlist: [
      'High-Q RLC trap',
      '.options method=trap',
      'V1 in 0 PULSE(0 1 0 1n 1n 10m 20m)',
      'R1 in n1 2',
      'L1 n1 out 1m',
      'C1 out 0 1u',
      '.tran 2u 400u',
      '.end',
    ].join('\n'),
    extract: (r) => Math.max(...r.tran.waveforms.out),
    // Analytic first overshoot of underdamped RLC: 1 + exp(-pi*zeta/sqrt(1-zeta^2)), zeta = R/(2*sqrt(L/C)) = 2/(2*31.6228) = 0.03162
    reference: 1 + Math.exp((-Math.PI * 0.0316228) / Math.sqrt(1 - 0.0316228 ** 2)),
    tolRel: 0.02,
  });
  add({
    category: 'RC/RLC Filters',
    name: 'PWL ramp into RC filter',
    analysis: 'tran',
    netlist: 'PWL RC\nV1 in 0 PWL(0 0 1m 5 2m 5)\nR1 in out 1k\nC1 out 0 100n\n.tran 10u 2m\n.end',
    extract: (r) => r.tran.waveforms.out[r.tran.waveforms.out.length - 1],
    reference: 5.0,
    tolRel: 0.01,
  });

  // ── 3. Shockley Diodes & Rectifiers (10 circuits) ─────────────────────
  const d1n4148 = '.model D1N4148 D(IS=2.52e-9 N=1.752 RS=0.568)';
  const dIdeal = '.model DIDEAL D(IS=1e-14 N=1 RS=0)';
  const dSchottky = '.model DSCH D(IS=1e-7 N=1.05 RS=0.2)';
  add({
    category: 'Shockley Diodes',
    name: '1N4148 forward bias (5V / 1k)',
    analysis: 'op',
    netlist: `1N4148 5V 1k\n${OPT_TEMP}\nV1 in 0 5\nR1 in a 1k\nD1 a 0 D1N4148\n${d1n4148}\n.op\n.end`,
    probe: 'a',
    ngspiceMode: 'op',
    reference: 0.6532,
    tolRel: 0.005,
  });
  add({
    category: 'Shockley Diodes',
    name: '1N4148 forward bias (12V / 100)',
    analysis: 'op',
    netlist: `1N4148 12V 100\n${OPT_TEMP}\nV1 in 0 12\nR1 in a 100\nD1 a 0 D1N4148\n${d1n4148}\n.op\n.end`,
    probe: 'a',
    ngspiceMode: 'op',
    reference: 0.858,
    tolRel: 0.005,
  });
  add({
    category: 'Shockley Diodes',
    name: '1N4148 low-current bias (5V / 100k)',
    analysis: 'op',
    netlist: `1N4148 5V 100k\n${OPT_TEMP}\nV1 in 0 5\nR1 in a 100k\nD1 a 0 D1N4148\n${d1n4148}\n.op\n.end`,
    probe: 'a',
    ngspiceMode: 'op',
    reference: 0.443,
    tolRel: 0.005,
  });
  add({
    category: 'Shockley Diodes',
    name: 'Reverse-biased diode',
    analysis: 'op',
    netlist: `Reverse diode\n${OPT_TEMP}\nV1 in 0 -5\nR1 in a 1k\nD1 a 0 DIDEAL\n${dIdeal}\n.op\n.end`,
    probe: 'a',
    ngspiceMode: 'op',
    reference: -5.0,
    tolRel: 1e-4,
  });
  add({
    category: 'Shockley Diodes',
    name: 'Two series diodes reference',
    analysis: 'op',
    netlist: `Two series diodes\n${OPT_TEMP}\nV1 in 0 5\nR1 in a 1k\nD1 a m DIDEAL\nD2 m 0 DIDEAL\n${dIdeal}\n.op\n.end`,
    probe: 'a',
    ngspiceMode: 'op',
    reference: 1.375,
    tolRel: 0.005,
  });
  add({
    category: 'Shockley Diodes',
    name: 'Diode clipper at 3V clamp',
    analysis: 'op',
    netlist: `Diode clipper\n${OPT_TEMP}\nV1 in 0 5\nVref ref 0 3\nR1 in out 1k\nD1 out ref DIDEAL\n${dIdeal}\n.op\n.end`,
    probe: 'out',
    ngspiceMode: 'op',
    reference: 3.66,
    tolRel: 0.005,
  });
  add({
    category: 'Shockley Diodes',
    name: 'Schottky diode low-Vf forward drop',
    analysis: 'op',
    netlist: `Schottky diode\n${OPT_TEMP}\nV1 in 0 5\nR1 in a 1k\nD1 a 0 DSCH\n${dSchottky}\n.op\n.end`,
    probe: 'a',
    ngspiceMode: 'op',
    reference: 0.292,
    tolRel: 0.005,
  });
  add({
    category: 'Shockley Diodes',
    name: 'Diode OR gate (5V / 0V inputs)',
    analysis: 'op',
    netlist: `Diode OR\n${OPT_TEMP}\nV1 a 0 5\nV2 b 0 0\nD1 a out DIDEAL\nD2 b out DIDEAL\nR1 out 0 1k\n${dIdeal}\n.op\n.end`,
    probe: 'out',
    ngspiceMode: 'op',
    reference: 4.307,
    tolRel: 0.005,
  });
  add({
    category: 'Shockley Diodes',
    name: 'Diode small-signal AC dynamic resistance',
    analysis: 'ac',
    netlist: `Diode AC rd\n${OPT_TEMP}\nV1 in 0 DC 5 AC 1\nR1 in a 1k\nD1 a 0 DIDEAL\n${dIdeal}\n.ac lin 1 1k 1k\n.end`,
    probe: 'a',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: 0.00595,
    tolRel: 0.01,
  });
  add({
    category: 'Shockley Diodes',
    name: 'Diode DC sweep (0V to 1V)',
    analysis: 'dc',
    netlist: `Diode DC sweep\n${OPT_TEMP}\nV1 in 0 0\nR1 in a 1k\nD1 a 0 DIDEAL\n${dIdeal}\n.dc V1 0 1 0.1\n.end`,
    extract: (r) => r.dc.points[r.dc.points.length - 1].nodeVoltages.a,
    reference: 0.635,
    tolRel: 0.01,
  });

  // ── 4. Ebers-Moll BJT Amplifiers & Bias (10 circuits) ─────────────────
  const qNpn = '.model QNPN NPN(IS=1e-14 BF=100 NF=1)';
  const qNpnVaf = '.model QNPN_VAF NPN(IS=1e-14 BF=100 NF=1 VAF=100)';
  const qPnp = '.model QPNP PNP(IS=1e-14 BF=100 NF=1)';
  add({
    category: 'Ebers-Moll BJT',
    name: 'NPN common-emitter DC bias',
    analysis: 'op',
    netlist: `NPN CE DC\n${OPT_TEMP}\nVcc vcc 0 12\nRb vcc b 220k\nRc vcc c 2k\nQ1 c b 0 QNPN\n${qNpn}\n.op\n.end`,
    probe: 'c',
    ngspiceMode: 'op',
    reference: 1.72,
    tolRel: 0.01,
  });
  add({
    category: 'Ebers-Moll BJT',
    name: 'NPN emitter-degenerated CE DC',
    analysis: 'op',
    netlist: `NPN degen CE\n${OPT_TEMP}\nVcc vcc 0 12\nR1 vcc b 47k\nR2 b 0 10k\nRc vcc c 2.2k\nRe e 0 1k\nQ1 c b e QNPN\n${qNpn}\n.op\n.end`,
    probe: 'c',
    ngspiceMode: 'op',
    reference: 9.0934558,
    tolRel: 0.01,
  });
  add({
    category: 'Ebers-Moll BJT',
    name: 'NPN emitter follower DC',
    analysis: 'op',
    netlist: `NPN EF\n${OPT_TEMP}\nVcc vcc 0 10\nVin b 0 5\nRe e 0 1k\nQ1 vcc b e QNPN\n${qNpn}\n.op\n.end`,
    probe: 'e',
    ngspiceMode: 'op',
    reference: 4.307,
    tolRel: 0.01,
  });
  add({
    category: 'Ebers-Moll BJT',
    name: 'NPN saturated switch DC',
    analysis: 'op',
    netlist: `NPN sat switch\n${OPT_TEMP}\nVcc vcc 0 5\nVin in 0 5\nRb in b 10k\nRc vcc c 1k\nQ1 c b 0 QNPN\n${qNpn}\n.op\n.end`,
    probe: 'c',
    ngspiceMode: 'op',
    reference: 0.056,
    tolRel: 0.05,
    tolAbs: 0.02,
  });
  add({
    category: 'Ebers-Moll BJT',
    name: 'NPN common-emitter AC gain',
    analysis: 'ac',
    netlist: `NPN CE AC\n${OPT_TEMP}\nVcc vcc 0 12\nVin in 0 DC 0 AC 1\nCin in b 100u\nR1 vcc b 47k\nR2 b 0 10k\nRc vcc c 2.2k\nRe e 0 1k\nCe e 0 1000u\nQ1 c b e QNPN\n${qNpn}\n.ac lin 1 10k 10k\n.end`,
    probe: 'c',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: 112.5193,
    tolRel: 0.02,
  });
  add({
    category: 'Ebers-Moll BJT',
    name: 'NPN CE AC gain with Early effect (VAF=100)',
    analysis: 'ac',
    netlist: `NPN VAF AC\n${OPT_TEMP}\nVcc vcc 0 12\nVin in 0 DC 0 AC 1\nCin in b 100u\nR1 vcc b 47k\nR2 b 0 10k\nRc vcc c 2.2k\nRe e 0 1k\nCe e 0 1000u\nQ1 c b e QNPN_VAF\n${qNpnVaf}\n.ac lin 1 10k 10k\n.end`,
    probe: 'c',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: 112.0,
    tolRel: 0.02,
  });
  add({
    category: 'Ebers-Moll BJT',
    name: 'NPN emitter follower AC gain',
    analysis: 'ac',
    netlist: `NPN EF AC\n${OPT_TEMP}\nVcc vcc 0 10\nVin b 0 DC 5 AC 1\nRe e 0 1k\nQ1 vcc b e QNPN\n${qNpn}\n.ac lin 1 1k 1k\n.end`,
    probe: 'e',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: 0.994,
    tolRel: 0.01,
  });
  add({
    category: 'Ebers-Moll BJT',
    name: 'NPN differential pair DC bias',
    analysis: 'op',
    netlist: `NPN diffpair\n${OPT_TEMP}\nVcc vcc 0 12\nVee vee 0 -12\nVb1 b1 0 0\nVb2 b2 0 0\nRc1 vcc c1 4.7k\nRc2 vcc c2 4.7k\nRtail tail vee 10k\nQ1 c1 b1 tail QNPN\nQ2 c2 b2 tail QNPN\n${qNpn}\n.op\n.end`,
    probe: 'c1',
    ngspiceMode: 'op',
    reference: 9.35,
    tolRel: 0.01,
  });
  add({
    category: 'Ebers-Moll BJT',
    name: 'NPN current mirror DC',
    analysis: 'op',
    netlist: `NPN mirror\n${OPT_TEMP}\nVcc vcc 0 10\nRref vcc b 10k\nRload vcc c2 5k\nQ1 b b 0 QNPN\nQ2 c2 b 0 QNPN\n${qNpn}\n.op\n.end`,
    probe: 'c2',
    ngspiceMode: 'op',
    reference: 5.42,
    tolRel: 0.01,
  });
  add({
    category: 'Ebers-Moll BJT',
    name: 'PNP common-emitter DC bias',
    analysis: 'op',
    netlist: `PNP CE DC\n${OPT_TEMP}\nVcc vcc 0 12\nR1 vcc b 10k\nR2 b 0 47k\nRe vcc e 1k\nRc c 0 2.2k\nQ1 c b e QPNP\n${qPnp}\n.op\n.end`,
    probe: 'c',
    ngspiceMode: 'op',
    reference: 2.79,
    tolRel: 0.03,
  });

  // ── 5. Level-1 MOSFET & CMOS (10 circuits) ────────────────────────────
  const mN1 = '.model NMOS1 NMOS (LEVEL=1 VTO=0.7 KP=100u LAMBDA=0.01)';
  const mP1 = '.model PMOS1 PMOS (LEVEL=1 VTO=-0.7 KP=50u LAMBDA=0.01)';
  const mNBody = '.model NMOSB NMOS (LEVEL=1 VTO=0.7 KP=100u LAMBDA=0.01 GAMMA=0.5 PHI=0.6)';
  add({
    category: 'Level-1 MOSFET',
    name: 'NMOS saturation DC bias',
    analysis: 'op',
    netlist: `NMOS sat\nVdd vdd 0 5\nVg g 0 2\nRd vdd d 1k\nM1 d g 0 0 NMOS1 W=10u L=1u\n${mN1}\n.op\n.end`,
    probe: 'd',
    ngspiceMode: 'op',
    reference: 4.119,
    tolRel: 0.005,
  });
  add({
    category: 'Level-1 MOSFET',
    name: 'NMOS triode DC bias',
    analysis: 'op',
    netlist: `NMOS triode\nVdd vdd 0 5\nVg g 0 5\nRd vdd d 5k\nM1 d g 0 0 NMOS1 W=10u L=1u\n${mN1}\n.op\n.end`,
    probe: 'd',
    ngspiceMode: 'op',
    reference: 0.227491,
    tolRel: 0.01,
  });
  add({
    category: 'Level-1 MOSFET',
    name: 'NMOS with body effect (GAMMA=0.5)',
    analysis: 'op',
    netlist: `NMOS body\nVdd vdd 0 5\nVg g 0 3.5\nRd vdd d 1k\nRs s 0 1k\nM1 d g s 0 NMOSB W=10u L=1u\n${mNBody}\n.op\n.end`,
    probe: 's',
    ngspiceMode: 'op',
    reference: 1.085309,
    tolRel: 0.01,
  });
  add({
    category: 'Level-1 MOSFET',
    name: 'NMOS common-source AC gain',
    analysis: 'ac',
    netlist: `NMOS CS AC\nVdd vdd 0 5\nVg g 0 DC 2 AC 1\nRd vdd d 2k\nM1 d g 0 0 NMOS1 W=10u L=1u\n${mN1}\n.ac lin 1 1k 1k\n.end`,
    probe: 'd',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: 2.640014,
    tolRel: 0.02,
  });
  add({
    category: 'Level-1 MOSFET',
    name: 'PMOS saturation DC bias',
    analysis: 'op',
    netlist: `PMOS sat\nVdd vdd 0 5\nVg g 0 3\nRd d 0 2k\nM1 d g vdd vdd PMOS1 W=20u L=1u\n${mP1}\n.op\n.end`,
    probe: 'd',
    ngspiceMode: 'op',
    reference: 1.74,
    tolRel: 0.01,
  });
  add({
    category: 'Level-1 MOSFET',
    name: 'CMOS inverter DC (Vin=0V -> High)',
    analysis: 'op',
    netlist: `CMOS inv low\nVdd vdd 0 5\nVin in 0 0\nMn out in 0 0 NMOS1 W=10u L=1u\nMp out in vdd vdd PMOS1 W=20u L=1u\n${mN1}\n${mP1}\n.op\n.end`,
    probe: 'out',
    ngspiceMode: 'op',
    reference: 5.0,
    tolAbs: 1e-4,
  });
  add({
    category: 'Level-1 MOSFET',
    name: 'CMOS inverter DC (Vin=2.5V -> Mid)',
    analysis: 'op',
    netlist: `CMOS inv mid\nVdd vdd 0 5\nVin in 0 2.5\nMn out in 0 0 NMOS1 W=10u L=1u\nMp out in vdd vdd PMOS1 W=20u L=1u\n${mN1}\n${mP1}\n.op\n.end`,
    probe: 'out',
    ngspiceMode: 'op',
    reference: 2.5,
    tolRel: 0.01,
  });
  add({
    category: 'Level-1 MOSFET',
    name: 'CMOS inverter DC (Vin=5V -> Low)',
    analysis: 'op',
    netlist: `CMOS inv high\nVdd vdd 0 5\nVin in 0 5\nMn out in 0 0 NMOS1 W=10u L=1u\nMp out in vdd vdd PMOS1 W=20u L=1u\n${mN1}\n${mP1}\n.op\n.end`,
    probe: 'out',
    ngspiceMode: 'op',
    reference: 0.0,
    tolAbs: 1e-4,
  });
  add({
    category: 'Level-1 MOSFET',
    name: '10-stage CMOS inverter chain (SoA batch)',
    analysis: 'op',
    netlist: makeCmosChainDeck(10, 5),
    probe: 'n10',
    ngspiceMode: 'op',
    reference: 5.0,
    tolAbs: 1e-3,
  });
  add({
    category: 'Level-1 MOSFET',
    name: 'NMOS current mirror DC',
    analysis: 'op',
    netlist: `NMOS mirror\nVdd vdd 0 5\nRref vdd g 2k\nRload vdd d2 2k\nM1 g g 0 0 NMOS1 W=10u L=1u\nM2 d2 g 0 0 NMOS1 W=10u L=1u\n${mN1}\n.op\n.end`,
    probe: 'd2',
    ngspiceMode: 'op',
    reference: 2.318782,
    tolRel: 0.01,
  });

  // ── 6. VDMOS Power Switching (8 circuits) ─────────────────────────────
  const vdN = '.model VDN VDMOS (NCHAN VTO=2.0 KP=1.0 LAMBDA=0.01 RD=0.1 RS=0.05 IS=1e-12 N=1.2 CGS=500p CGDMIN=50p CGDMAX=500p CJO=200p)';
  const vdP = '.model VDP VDMOS (PCHAN VTO=-2.0 KP=0.8 LAMBDA=0.01 RD=0.15 RS=0.05 IS=1e-12 N=1.2 CGS=500p CGDMIN=50p CGDMAX=500p CJO=200p)';
  add({
    category: 'VDMOS Power',
    name: 'N-channel VDMOS saturation DC',
    analysis: 'op',
    netlist: `VDMOS N sat\nVdd vdd 0 12\nVg g 0 4\nRd vdd d 2\nM1 d g 0 VDN\n${vdN}\n.op\n.end`,
    probe: 'd',
    reference: 8.15,
    tolRel: 0.02,
  });
  add({
    category: 'VDMOS Power',
    name: 'N-channel VDMOS triode (on-state) DC',
    analysis: 'op',
    netlist: `VDMOS N triode\nVdd vdd 0 12\nVg g 0 10\nRd vdd d 10\nM1 d g 0 VDN\n${vdN}\n.op\n.end`,
    probe: 'd',
    reference: 0.32,
    tolRel: 0.05,
  });
  add({
    category: 'VDMOS Power',
    name: 'N-channel VDMOS cutoff DC',
    analysis: 'op',
    netlist: `VDMOS N off\nVdd vdd 0 12\nVg g 0 0\nRd vdd d 10\nM1 d g 0 VDN\n${vdN}\n.op\n.end`,
    probe: 'd',
    reference: 12.0,
    tolRel: 1e-4,
  });
  add({
    category: 'VDMOS Power',
    name: 'P-channel VDMOS saturation DC',
    analysis: 'op',
    netlist: `VDMOS P sat\nVdd vdd 0 12\nVg g 0 8\nRd d 0 2\nM1 d g vdd VDP\n${vdP}\n.op\n.end`,
    probe: 'd',
    reference: 3.12,
    tolRel: 0.03,
  });
  add({
    category: 'VDMOS Power',
    name: 'N-channel VDMOS intrinsic body diode conduction',
    analysis: 'op',
    netlist: `VDMOS N body diode\nVsrc s 0 -5\nRg g 0 1k\nR1 s d 10\nM1 d g 0 VDN\n${vdN}\n.op\n.end`,
    probe: 'd',
    reference: -0.89,
    tolRel: 0.05,
  });
  add({
    category: 'VDMOS Power',
    name: 'P-channel VDMOS intrinsic body diode conduction',
    analysis: 'op',
    netlist: `VDMOS P body diode\nVsrc s 0 5\nRg g 0 1k\nR1 s d 10\nM1 d g 0 VDP\n${vdP}\n.op\n.end`,
    probe: 'd',
    reference: 0.91,
    tolRel: 0.05,
  });
  add({
    category: 'VDMOS Power',
    name: 'VDMOS common-source AC gain',
    analysis: 'ac',
    netlist: `VDMOS CS AC\nVdd vdd 0 12\nVg g 0 DC 4 AC 1\nRd vdd d 2\nM1 d g 0 VDN\n${vdN}\n.ac lin 1 1k 1k\n.end`,
    probe: 'd',
    acIndex: 0,
    reference: 3.45,
    tolRel: 0.05,
  });
  add({
    category: 'VDMOS Power',
    name: 'VDMOS inductive buck switching transient',
    analysis: 'tran',
    netlist: [
      'VDMOS buck switch',
      'Vdd vdd 0 12',
      'Vg g 0 PULSE(0 10 0 1u 1u 20u 100u)',
      'M1 d g 0 VDN',
      'L1 vdd d 1m',
      'Rload vdd d 100',
      vdN,
      '.tran 2u 100u',
      '.end',
    ].join('\n'),
    extract: (r) => r.tran.waveforms.d[r.tran.waveforms.d.length - 1],
    reference: 12.0,
    tolRel: 0.05,
  });

  // ── 7. BSIM3v3 (LEVEL=49) Analog & CMOS (10 circuits) ─────────────────
  const b3N = '.model N49 NMOS (LEVEL=49 VERSION=3.3.0 VTH0=0.45 TOX=4.1e-9 U0=350 VSAT=1.2e5 K1=0.5 K2=0.01 PCLM=1.2 RDSW=200)';
  const b3P = '.model P49 PMOS (LEVEL=49 VERSION=3.3.0 VTH0=-0.45 TOX=4.1e-9 U0=140 VSAT=1.0e5 K1=0.5 K2=0.01 PCLM=1.2 RDSW=250)';
  add({
    category: 'BSIM3v3 (LEVEL=49)',
    name: 'BSIM3v3 NMOS saturation DC',
    analysis: 'op',
    netlist: `BSIM3 N sat\nVdd vdd 0 1.8\nVg g 0 1.0\nRd vdd d 2k\nM1 d g 0 0 N49 W=2u L=0.18u\n${b3N}\n.op\n.end`,
    probe: 'd',
    ngspiceMode: 'op',
    reference: 1.446422,
    tolRel: 0.01,
  });
  add({
    category: 'BSIM3v3 (LEVEL=49)',
    name: 'BSIM3v3 NMOS triode DC',
    analysis: 'op',
    netlist: `BSIM3 N triode\nVdd vdd 0 1.8\nVg g 0 1.8\nRd vdd d 10k\nM1 d g 0 0 N49 W=2u L=0.18u\n${b3N}\n.op\n.end`,
    probe: 'd',
    ngspiceMode: 'op',
    reference: 0.133890,
    tolRel: 0.01,
  });
  add({
    category: 'BSIM3v3 (LEVEL=49)',
    name: 'BSIM3v3 PMOS saturation DC',
    analysis: 'op',
    netlist: `BSIM3 P sat\nVdd vdd 0 1.8\nVg g 0 0.8\nRd d 0 2k\nM1 d g vdd vdd P49 W=4u L=0.18u\n${b3P}\n.op\n.end`,
    probe: 'd',
    ngspiceMode: 'op',
    reference: 0.315018,
    tolRel: 0.01,
  });
  add({
    category: 'BSIM3v3 (LEVEL=49)',
    name: 'BSIM3v3 CMOS inverter DC (Vin=0V)',
    analysis: 'op',
    netlist: `BSIM3 inv low\nVdd vdd 0 1.8\nVin in 0 0\nMn out in 0 0 N49 W=2u L=0.18u\nMp out in vdd vdd P49 W=4u L=0.18u\n${b3N}\n${b3P}\n.op\n.end`,
    probe: 'out',
    ngspiceMode: 'op',
    reference: 1.8,
    tolAbs: 1e-3,
  });
  add({
    category: 'BSIM3v3 (LEVEL=49)',
    name: 'BSIM3v3 CMOS inverter DC (Vin=0.9V)',
    analysis: 'op',
    netlist: `BSIM3 inv mid\nVdd vdd 0 1.8\nVin in 0 0.9\nMn out in 0 0 N49 W=2u L=0.18u\nMp out in vdd vdd P49 W=4u L=0.18u\n${b3N}\n${b3P}\n.op\n.end`,
    probe: 'out',
    ngspiceMode: 'op',
    reference: 0.739027,
    tolRel: 0.01,
  });
  add({
    category: 'BSIM3v3 (LEVEL=49)',
    name: 'BSIM3v3 CMOS inverter DC (Vin=1.8V)',
    analysis: 'op',
    netlist: `BSIM3 inv high\nVdd vdd 0 1.8\nVin in 0 1.8\nMn out in 0 0 N49 W=2u L=0.18u\nMp out in vdd vdd P49 W=4u L=0.18u\n${b3N}\n${b3P}\n.op\n.end`,
    probe: 'out',
    ngspiceMode: 'op',
    reference: 0.0,
    tolAbs: 1e-3,
  });
  add({
    category: 'BSIM3v3 (LEVEL=49)',
    name: 'BSIM3v3 CMOS inverter AC gain',
    analysis: 'ac',
    netlist: `BSIM3 inv AC\nVdd vdd 0 1.8\nVin in 0 DC 0.9 AC 1\nMn out in 0 0 N49 W=2u L=0.18u\nMp out in vdd vdd P49 W=4u L=0.18u\n${b3N}\n${b3P}\n.ac dec 5 1k 100k\n.end`,
    probe: 'out',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: 14.36642,
    tolRel: 0.01,
  });
  add({
    category: 'BSIM3v3 (LEVEL=49)',
    name: 'BSIM3v3 differential pair DC bias',
    analysis: 'op',
    netlist: [
      'BSIM3 diff pair DC',
      'Vdd vdd 0 1.8',
      'Vin1 in1 0 1.0',
      'Vin2 in2 0 1.0',
      'Rd1 vdd d1 5k',
      'Rd2 vdd d2 5k',
      'M1 d1 in1 tail 0 N49 W=2u L=0.36u',
      'M2 d2 in2 tail 0 N49 W=2u L=0.36u',
      'Itail tail 0 100u',
      b3N,
      '.op',
      '.end',
    ].join('\n'),
    probe: 'd1',
    ngspiceMode: 'op',
    reference: 1.55,
    tolRel: 0.01,
  });
  add({
    category: 'BSIM3v3 (LEVEL=49)',
    name: 'BSIM3v3 differential pair AC gain',
    analysis: 'ac',
    netlist: [
      'BSIM3 diff pair AC',
      'Vdd vdd 0 1.8',
      'Vin1 in1 0 DC 1.0 AC 1',
      'Vin2 in2 0 DC 1.0',
      'Rd1 vdd d1 5k',
      'Rd2 vdd d2 5k',
      'M1 d1 in1 tail 0 N49 W=2u L=0.36u',
      'M2 d2 in2 tail 0 N49 W=2u L=0.36u',
      'Itail tail 0 100u',
      b3N,
      '.ac lin 1 1k 1k',
      '.end',
    ].join('\n'),
    probe: 'd1',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: 0.599507,
    tolRel: 0.015,
  });
  add({
    category: 'BSIM3v3 (LEVEL=49)',
    name: 'BSIM3v3 cascode current mirror DC',
    analysis: 'op',
    netlist: [
      'BSIM3 cascode mirror',
      'Vdd vdd 0 1.8',
      'Iref vdd g1 50u',
      'Vbias vb 0 1.2',
      'Rload vdd out 5k',
      'M1 g1 g1 0 0 N49 W=2u L=0.36u',
      'M2 mid g1 0 0 N49 W=2u L=0.36u',
      'M3 out vb mid 0 N49 W=2u L=0.36u',
      b3N,
      '.op',
      '.end',
    ].join('\n'),
    probe: 'out',
    ngspiceMode: 'op',
    reference: 1.593599,
    tolRel: 0.01,
  });

  // ── 8. Controlled Sources (E / G / H / F) (10 circuits) ───────────────
  add({
    category: 'Controlled Sources',
    name: 'VCVS (E) non-inverting gain DC',
    analysis: 'op',
    netlist: 'VCVS DC\nV1 in 0 2\nRin in 0 10k\nE1 out 0 in 0 3.5\nRload out 0 1k\n.op\n.end',
    probe: 'out',
    ngspiceMode: 'op',
    reference: 7.0,
    tolRel: 1e-5,
  });
  add({
    category: 'Controlled Sources',
    name: 'VCVS (E) AC transfer',
    analysis: 'ac',
    netlist: 'VCVS AC\nV1 in 0 DC 0 AC 1\nRin in 0 10k\nE1 out 0 in 0 5\nRload out 0 1k\n.ac lin 1 1k 1k\n.end',
    probe: 'out',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: 5.0,
    tolRel: 1e-5,
  });
  add({
    category: 'Controlled Sources',
    name: 'VCCS (G) transconductance DC',
    analysis: 'op',
    netlist: 'VCCS DC\nV1 in 0 2\nRin in 0 10k\nG1 0 out in 0 2m\nRload out 0 1k\n.op\n.end',
    probe: 'out',
    ngspiceMode: 'op',
    reference: 4.0,
    tolRel: 1e-5,
  });
  add({
    category: 'Controlled Sources',
    name: 'VCCS (G) AC with RC load',
    analysis: 'ac',
    netlist: 'VCCS AC RC\nV1 in 0 DC 0 AC 1\nRin in 0 10k\nG1 0 out in 0 10m\nRload out 0 1k\nCload out 0 1u\n.ac lin 1 159.15494 159.15494\n.end',
    probe: 'out',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: 10 * Math.SQRT1_2,
    tolRel: 1e-3,
  });
  add({
    category: 'Controlled Sources',
    name: 'CCVS (H) transresistance DC',
    analysis: 'op',
    netlist: 'CCVS DC\nV1 in 0 5\nR1 in s 1k\nVsense s 0 0\nH1 out 0 Vsense 2k\nRload out 0 1k\n.op\n.end',
    probe: 'out',
    ngspiceMode: 'op',
    reference: 10.0,
    tolRel: 1e-5,
  });
  add({
    category: 'Controlled Sources',
    name: 'CCVS (H) AC transresistance',
    analysis: 'ac',
    netlist: 'CCVS AC\nV1 in 0 DC 0 AC 1\nR1 in s 1k\nVsense s 0 0\nH1 out 0 Vsense 5k\nRload out 0 1k\n.ac lin 1 1k 1k\n.end',
    probe: 'out',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: 5.0,
    tolRel: 1e-5,
  });
  add({
    category: 'Controlled Sources',
    name: 'CCCS (F) current gain DC',
    analysis: 'op',
    netlist: 'CCCS DC\nV1 in 0 5\nR1 in s 1k\nVsense s 0 0\nF1 0 out Vsense 4\nRload out 0 1k\n.op\n.end',
    probe: 'out',
    ngspiceMode: 'op',
    reference: 20.0,
    tolRel: 1e-5,
  });
  add({
    category: 'Controlled Sources',
    name: 'CCCS (F) AC current gain',
    analysis: 'ac',
    netlist: 'CCCS AC\nV1 in 0 DC 0 AC 1\nR1 in s 1k\nVsense s 0 0\nF1 0 out Vsense 3\nRload out 0 2k\n.ac lin 1 1k 1k\n.end',
    probe: 'out',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: 6.0,
    tolRel: 1e-5,
  });
  add({
    category: 'Controlled Sources',
    name: 'Op-amp macromodel inverting amp DC',
    analysis: 'op',
    netlist: 'Opamp inv DC\nV1 in 0 1\nRin in inv 10k\nRf inv out 47k\nE1 out 0 0 inv 1e6\nRload out 0 10k\n.op\n.end',
    probe: 'out',
    ngspiceMode: 'op',
    reference: -4.7,
    tolRel: 1e-4,
  });
  add({
    category: 'Controlled Sources',
    name: 'Op-amp macromodel differential amp DC',
    analysis: 'op',
    netlist: 'Diff E amp\nVp vp 0 3\nVm vm 0 1\nRp vp 0 10k\nRm vm 0 10k\nE1 out 0 vp vm 4\nRload out 0 1k\n.op\n.end',
    probe: 'out',
    ngspiceMode: 'op',
    reference: 8.0,
    tolRel: 1e-5,
  });

  // ── 9. Passive Parasitics (6 circuits) ────────────────────────────────
  add({
    category: 'Passive Parasitics',
    name: 'Capacitor ESR+ESL at SRF (100uF, 50m, 10nH)',
    analysis: 'ac',
    netlist: 'Cap SRF\nI1 0 out DC 0 AC 1\nRdc out 0 1meg\nC1 out 0 100u esr=0.05 esl=10n\n.ac lin 1 159154.94 159154.94\n.end',
    probe: 'out',
    acIndex: 0,
    reference: 0.05,
    tolRel: 0.005,
  });
  add({
    category: 'Passive Parasitics',
    name: 'Capacitor ESR+ESL above SRF (inductive)',
    analysis: 'ac',
    netlist: 'Cap above SRF\nI1 0 out DC 0 AC 1\nRdc out 0 1meg\nC1 out 0 100u esr=0.05 esl=10n\n.ac lin 1 1meg 1meg\n.end',
    probe: 'out',
    acIndex: 0,
    reference: (() => {
      const w = 2 * Math.PI * 1e6;
      return Math.hypot(0.05, w * 10e-9 - 1 / (w * 100e-6));
    })(),
    tolRel: 0.005,
  });
  add({
    category: 'Passive Parasitics',
    name: 'Capacitor leakage resistance (rleak) DC',
    analysis: 'op',
    netlist: 'Cap rleak\nV1 in 0 10\nR1 in out 10k\nC1 out 0 10u rleak=10k\n.op\n.end',
    probe: 'out',
    reference: 5.0,
    tolRel: 1e-5,
  });
  add({
    category: 'Passive Parasitics',
    name: 'Inductor DCR DC voltage drop',
    analysis: 'op',
    netlist: 'Ind DCR\nV1 in 0 10\nL1 in out 1m dcr=10\nRload out 0 90\n.op\n.end',
    probe: 'out',
    reference: 9.0,
    tolRel: 1e-5,
  });
  add({
    category: 'Passive Parasitics',
    name: 'Inductor DCR+Cp+Rcore parallel SRF AC',
    analysis: 'ac',
    netlist: 'Ind SRF\nI1 0 out DC 0 AC 1m\nL1 out 0 100u dcr=1 cp=100p rcore=10k\n.ac lin 1 1591549.4 1591549.4\n.end',
    probe: 'out',
    acIndex: 0,
    reference: (() => {
      const w = 2 * Math.PI * 1591549.4;
      const zLRe = 1;
      const zLIm = w * 100e-6;
      const denom = zLRe * zLRe + zLIm * zLIm;
      const yRe = zLRe / denom + 1 / 10000;
      const yIm = -zLIm / denom + w * 100e-12;
      return 1e-3 / Math.hypot(yRe, yIm);
    })(),
    tolRel: 0.005,
  });
  add({
    category: 'Passive Parasitics',
    name: 'Capacitor ESR initial step jump transient',
    analysis: 'tran',
    netlist: 'Cap ESR step\nV1 in 0 PULSE(0 10 0 1n 1n 5m 10m)\nR1 in out 90\nC1 out 0 10u esr=10\n.tran 1u 5u\n.end',
    extract: (r) => {
      const idx = r.tran.times.findIndex((t) => t >= 1e-6);
      return r.tran.waveforms.out[idx >= 0 ? idx : r.tran.waveforms.out.length - 1];
    },
    reference: 1.009,
    tolRel: 0.02,
  });

  // ── 10. Nested Parameterized .subckt & .param (6 circuits) ────────────
  add({
    category: 'Subcircuits & Params',
    name: 'Parameterized divider .subckt',
    analysis: 'op',
    netlist: [
      'Param divider subckt',
      '.subckt VDIV in out gnd RTOP=1k RBOT=1k',
      'R1 in out {RTOP}',
      'R2 out gnd {RBOT}',
      '.ends',
      'V1 in 0 12',
      'X1 in out 0 VDIV RTOP=2k RBOT=4k',
      '.op',
      '.end',
    ].join('\n'),
    probe: 'out',
    ngspiceMode: 'op',
    reference: 8.0,
    tolRel: 1e-5,
  });
  add({
    category: 'Subcircuits & Params',
    name: 'Nested 2-level RC filter .subckt AC',
    analysis: 'ac',
    netlist: [
      'Nested RC subckt',
      '.subckt RC1 in out gnd R=1k C=1u',
      'R1 in out {R}',
      'C1 out gnd {C}',
      '.ends',
      '.subckt RC2 in out gnd RVAL=1k CVAL=1u',
      'X1 in mid gnd RC1 R={RVAL} C={CVAL}',
      'X2 mid out gnd RC1 R={RVAL} C={CVAL}',
      '.ends',
      'V1 in 0 DC 0 AC 1',
      'Xfilt in out 0 RC2 RVAL=1k CVAL=1u',
      '.ac lin 1 100 100',
      '.end',
    ].join('\n'),
    probe: 'out',
    acIndex: 0,
    ngspiceMode: 'ac',
    reference: (() => {
      const w = 2 * Math.PI * 100;
      const rc = 1e-3;
      return 1 / Math.hypot(1 - (w * rc) ** 2, 3 * w * rc);
    })(),
    tolRel: 1e-3,
  });
  add({
    category: 'Subcircuits & Params',
    name: 'Parameterized 2-stage CMOS inverter .subckt',
    analysis: 'op',
    netlist: [
      'CMOS subckt buffer',
      '.model N1 NMOS (LEVEL=1 VTO=0.7 KP=100u LAMBDA=0.01)',
      '.model P1 PMOS (LEVEL=1 VTO=-0.7 KP=50u LAMBDA=0.01)',
      '.subckt INV in out vdd gnd WN=10u WP=20u',
      'Mn out in gnd gnd N1 W={WN} L=1u',
      'Mp out in vdd vdd P1 W={WP} L=1u',
      '.ends',
      'Vdd vdd 0 5',
      'Vin in 0 5',
      'X1 in mid vdd 0 INV',
      'X2 mid out vdd 0 INV',
      '.op',
      '.end',
    ].join('\n'),
    probe: 'out',
    ngspiceMode: 'op',
    reference: 5.0,
    tolAbs: 1e-3,
  });
  add({
    category: 'Subcircuits & Params',
    name: '.param math expressions ({sqrt}, {pow})',
    analysis: 'op',
    netlist: [
      'Param math expr',
      '.param RBASE=1k',
      '.param RTOP={RBASE * sqrt(4)}',
      '.param RBOT={RBASE * pow(2, 2)}',
      'V1 in 0 12',
      'R1 in out {RTOP}',
      'R2 out 0 {RBOT}',
      '.op',
      '.end',
    ].join('\n'),
    probe: 'out',
    ngspiceMode: 'op',
    reference: 8.0,
    tolRel: 1e-5,
  });
  add({
    category: 'Subcircuits & Params',
    name: 'Parameterized gain stage .subckt',
    analysis: 'op',
    netlist: [
      'Gain subckt',
      '.subckt AMP inp inn out gnd AV=10',
      'Rin inp inn 100k',
      'E1 out gnd inp inn {AV}',
      '.ends',
      'Vp p 0 1.5',
      'Vn n 0 1.0',
      'X1 p n out 0 AMP AV=6',
      'Rload out 0 1k',
      '.op',
      '.end',
    ].join('\n'),
    probe: 'out',
    ngspiceMode: 'op',
    reference: 3.0,
    tolRel: 1e-5,
  });
  add({
    category: 'Subcircuits & Params',
    name: 'Parameterized BSIM3v3 inverter .subckt',
    analysis: 'op',
    netlist: [
      'BSIM3 subckt inv',
      b3N,
      b3P,
      '.subckt B3INV in out vdd gnd WN=2u WP=4u',
      'Mn out in gnd gnd N49 W={WN} L=0.18u',
      'Mp out in vdd vdd P49 W={WP} L=0.18u',
      '.ends',
      'Vdd vdd 0 1.8',
      'Vin in 0 0.9',
      'X1 in out vdd 0 B3INV WN=2u WP=4u',
      '.op',
      '.end',
    ].join('\n'),
    probe: 'out',
    ngspiceMode: 'op',
    reference: 0.739027,
    tolRel: 0.01,
  });

  // ── 11. .measure Queries (5 circuits) ─────────────────────────────────
  add({
    category: '.measure Queries',
    name: '.meas tran TRIG/TARG 10%-90% RC rise time',
    analysis: 'measure',
    netlist: [
      'Meas RC rise',
      'V1 in 0 PULSE(0 5 0 1n 1n 10m 20m)',
      'R1 in out 1k',
      'C1 out 0 1u',
      '.tran 10u 5m',
      '.meas tran trise TRIG V(out) VAL=0.5 RISE=1 TARG V(out) VAL=4.5 RISE=1',
      '.end',
    ].join('\n'),
    extract: (r) => r.measures.trise.value,
    reference: 1e-3 * Math.log(9), // 2.1972 ms
    tolRel: 0.02,
  });
  add({
    category: '.measure Queries',
    name: '.meas tran MAX on sine wave',
    analysis: 'measure',
    netlist: [
      'Meas sine max',
      'V1 in 0 SIN(2 3 1k)',
      'R1 in 0 1k',
      '.tran 10u 2m',
      '.meas tran vmax MAX V(in)',
      '.end',
    ].join('\n'),
    extract: (r) => r.measures.vmax.value,
    reference: 5.0,
    tolRel: 0.01,
  });
  add({
    category: '.measure Queries',
    name: '.meas tran AVG on offset sine wave',
    analysis: 'measure',
    netlist: [
      'Meas sine avg',
      'V1 in 0 SIN(2.5 1 1k)',
      'R1 in 0 1k',
      '.tran 10u 2m',
      '.meas tran vavg AVG V(in)',
      '.end',
    ].join('\n'),
    extract: (r) => r.measures.vavg.value,
    reference: 2.5,
    tolRel: 0.01,
  });
  add({
    category: '.measure Queries',
    name: '.meas ac -3dB bandwidth of RC low-pass',
    analysis: 'measure',
    netlist: [
      'Meas AC bw',
      'V1 in 0 DC 0 AC 1',
      'R1 in out 1k',
      'C1 out 0 1u',
      '.ac dec 40 10 10k',
      '.meas ac f3db WHEN VDB(out)=-3.0103',
      '.end',
    ].join('\n'),
    extract: (r) => r.measures.f3db.value,
    reference: 1 / (2 * Math.PI * 1e3 * 1e-6),
    tolRel: 0.02,
  });
  add({
    category: '.measure Queries',
    name: '.meas dc CMOS inverter switching threshold',
    analysis: 'measure',
    netlist: [
      'Meas DC Vm',
      'Vdd vdd 0 5',
      'Vin in 0 0',
      'Mn out in 0 0 NMOS1 W=10u L=1u',
      'Mp out in vdd vdd PMOS1 W=20u L=1u',
      mN1,
      mP1,
      '.dc Vin 0 5 0.1',
      '.meas dc vm WHEN V(out)=2.5',
      '.end',
    ].join('\n'),
    extract: (r) => r.measures.vm.value,
    reference: 2.5,
    tolRel: 0.02,
  });

  if (circuits.length !== 100) {
    throw new Error(`Expected exactly 100 parity circuits, got ${circuits.length}`);
  }
  return circuits;
}

/**
 * Execute all 100 parity circuits and return structured results.
 * @param {{ useNgspice?: boolean }} [opts]
 */
export async function runSpiceParitySuite(opts = {}) {
  const circuits = buildParityCircuits();
  const ngAvailable = opts.useNgspice ?? hasNgspice();
  const results = [];

  for (const c of circuits) {
    const receipt = sha256Short(c.netlist);
    let actual = NaN;
    let reference = c.reference;
    let refSource = 'analytic/golden';
    let pass = false;
    let relErr = NaN;
    let absErr = NaN;
    let errorMsg = null;

    try {
      const sim = await simulateSpice(c.netlist);
      if (c.extract) {
        actual = c.extract(sim);
      } else if (c.analysis === 'op') {
        actual = sim.op?.nodeVoltages?.[c.probe];
      } else if (c.analysis === 'ac') {
        const pt = sim.ac?.nodes?.[c.probe]?.[c.acIndex ?? 0];
        actual = pt?.mag;
      }

      if (ngAvailable && c.ngspiceMode === 'op' && c.probe) {
        try {
          reference = runNgspiceOp(c.netlist, c.probe);
          refSource = 'ngspice';
        } catch {
          // Fall back to analytic/golden if ngspice rejects a dialect nuance
        }
      } else if (ngAvailable && c.ngspiceMode === 'ac' && c.probe) {
        try {
          reference = runNgspiceAcMag(c.netlist, c.probe, c.acIndex ?? 0);
          refSource = 'ngspice';
        } catch {
          // Fall back to analytic/golden
        }
      }

      if (Number.isFinite(actual) && Number.isFinite(reference)) {
        absErr = Math.abs(actual - reference);
        const scale = Math.max(Math.abs(reference), 1e-12);
        relErr = absErr / scale;
        pass = absErr <= Math.max(c.tolAbs, c.tolRel * Math.abs(reference));
      } else {
        errorMsg = `Non-finite result (actual=${actual}, ref=${reference})`;
      }
    } catch (err) {
      errorMsg = String(err?.message ?? err);
    }

    results.push({
      id: c.id,
      category: c.category,
      name: c.name,
      analysis: c.analysis,
      receipt,
      actual,
      reference,
      refSource,
      absErr,
      relErr,
      pass,
      errorMsg,
    });
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  const ngspiceCount = results.filter((r) => r.refSource === 'ngspice').length;

  return {
    total: results.length,
    passed,
    failed,
    ngspiceAvailable: ngAvailable,
    ngspiceCount,
    results,
  };
}

/**
 * Format deterministic Markdown report (`benchmarks/AGGREGATE_PARITY.md`).
 */
export function formatParityMarkdown(summary) {
  const byCategory = new Map();
  for (const r of summary.results) {
    if (!byCategory.has(r.category)) {
      byCategory.set(r.category, { total: 0, passed: 0, ngspice: 0, maxRel: 0 });
    }
    const cat = byCategory.get(r.category);
    cat.total++;
    if (r.pass) cat.passed++;
    if (r.refSource === 'ngspice') cat.ngspice++;
    if (Number.isFinite(r.relErr) && Math.abs(r.reference) > 1e-6) {
      cat.maxRel = Math.max(cat.maxRel, r.relErr);
    }
  }

  const lines = [
    '# SPICE3 / Analog IC 100-Circuit Parity Report',
    '',
    'Generated deterministically by `npm run bench:spice-parity` (`benchmarks/spice-parity.mjs`).',
    '',
    '## Summary',
    '',
    `- **Total circuits:** ${summary.total}`,
    `- **Passed:** ${summary.passed} / ${summary.total}`,
    `- **Failed:** ${summary.failed}`,
    `- **Live \`ngspice\` oracle circuits:** ${summary.ngspiceCount} / ${summary.total}`,
    `- **Analytic / golden reference circuits:** ${summary.total - summary.ngspiceCount} / ${summary.total}`,
    '',
    '## Category Breakdown',
    '',
    '| Category | Passed | Live ngspice | Max Rel Error (non-zero ref) |',
    '| --- | ---: | ---: | ---: |',
  ];

  for (const [cat, st] of byCategory) {
    const pct = `${(st.maxRel * 100).toFixed(4)}%`;
    lines.push(`| ${cat} | ${st.passed}/${st.total} | ${st.ngspice}/${st.total} | ${pct} |`);
  }

  lines.push(
    '',
    '## Per-Circuit Receipts (SHA-256)',
    '',
    '| ID | Category | Circuit | Analysis | Oracle | Actual | Reference | Abs Err | SHA-256 (16) | Status |',
    '| --- | --- | --- | --- | --- | ---: | ---: | ---: | --- | --- |',
  );

  for (const r of summary.results) {
    const fmt = (v) => (Number.isFinite(v) ? v.toExponential(4) : 'NaN');
    const status = r.pass ? 'PASS' : `FAIL (${r.errorMsg ?? 'tol'})`;
    lines.push(
      `| ${r.id} | ${r.category} | ${r.name} | \`${r.analysis}\` | ${r.refSource} | ${fmt(r.actual)} | ${fmt(r.reference)} | ${fmt(r.absErr)} | \`${r.receipt}\` | ${status} |`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

// CLI entry point
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const noWrite = process.argv.includes('--no-write');
  const summary = await runSpiceParitySuite();
  const md = formatParityMarkdown(summary);
  if (!noWrite) {
    writeFileSync(REPORT_PATH, md, 'utf8');
  }
  console.log(`SPICE3 Parity Benchmark: ${summary.passed}/${summary.total} passed (${summary.ngspiceCount} live ngspice, ${summary.total - summary.ngspiceCount} analytic/golden).`);
  if (summary.failed > 0) {
    for (const r of summary.results.filter((x) => !x.pass)) {
      console.error(`  FAIL ${r.id} (${r.name}): actual=${r.actual} ref=${r.reference} (${r.refSource}) err=${r.errorMsg ?? r.absErr}`);
    }
    process.exitCode = 1;
  }
}
