/**
 * ENG-13 · RC2014-style card bus composer.
 *
 * Composes the classic adult Z80 breadboard as swappable cards on one
 * backplane: clock, CPU, ROM, RAM, MC6850 ACIA, and swappable 74HC244 input
 * and 74HC374 output cards. Card order changes the parts/wires ordering in the
 * emitted circuit but not the decoded memory map or direction-aware port
 * slots:
 *
 *   memory:  ROM $0000-$7FFF (A15 low), RAM $8000-$FFFF (A15 high)
 *   ports:   $00-$7F read  -> 74HC244 input card  (DIP switches -> data bus)
 *            $00-$7F write -> 74HC374 output card (data bus -> LEDs)
 *            $80-$FF       -> MC6850 ACIA (status/control at even, data odd)
 *
 * The input 74HC244 and output 74HC374 legally share the $00-$7F port window
 * because /OE is qualified by /RD and the latch clock by /WR. Two output
 * cards on the same decode overlap and the Z80 extractor must refuse them.
 *
 * Devices must be registered (call registerAllDevices()) before composing
 * so terminal lists can be read from the registry.
 *
 * @module cw-board/rc2014-cards
 */

import { getDevice } from './devices.js';

export const RC2014_CARD_NAMES = Object.freeze([
  'clock', 'cpu', 'rom', 'ram', 'acia', 'input', 'output',
]);

const FALLBACK_TERMINALS = {
  vcc: ['vcc'],
  gnd: ['gnd'],
  resistor: ['a', 'b'],
  led: ['anode', 'cathode'],
  function_gen: ['out', 'gnd'],
  dip_switch: ['s0_a', 's0_b', 's1_a', 's1_b', 's2_a', 's2_b', 's3_a', 's3_b'],
};

function terminalsFor(kind) {
  const fromRegistry = getDevice(kind)?.terminals;
  const list = fromRegistry ?? FALLBACK_TERMINALS[kind];
  if (!list) throw new Error(`RC2014 card device ${kind} is not registered`);
  return [...list];
}

/**
 * Compose a complete RC2014-style circuit.
 *
 * @param {object} [options]
 * @param {string[]} [options.order] card order; defaults to the canonical list
 * @param {number} [options.switches=0] initial 8-bit DIP value
 * @param {number} [options.clockHz=4_000_000] clock card frequency
 * @param {boolean} [options.includeInput=true] present the 74HC244 input card
 * @param {boolean} [options.includeOutput=true] present the 74HC374 output card
 * @param {boolean} [options.duplicateOutput=false] add a second output latch on the same decode
 * @returns {{ parts: object[], wires: object[], order: string[], clockHz: number }}
 */
export function composeRc2014Circuit({
  order,
  switches = 0,
  clockHz = 4_000_000,
  includeInput = true,
  includeOutput = true,
  duplicateOutput = false,
} = {}) {
  const enabled = new Set([
    'clock', 'cpu', 'rom', 'ram', 'acia',
    ...(includeInput ? ['input'] : []),
    ...(includeOutput ? ['output'] : []),
  ]);
  const names = order
    ? [...order]
    : ['clock', 'cpu', 'rom', 'ram', 'acia', 'input', 'output'].filter((n) => enabled.has(n));
  if (new Set(names).size !== names.length) throw new Error('duplicate card in RC2014 order');
  for (const name of names) {
    if (!enabled.has(name)) throw new Error(`card ${name} is not enabled or unknown`);
  }
  for (const name of enabled) {
    if (!names.includes(name)) throw new Error(`card ${name} is missing from RC2014 order`);
  }

  const parts = [];
  const wires = [];
  const part = (id, kind, params = {}) => {
    parts.push({ id, kind, params, terminals: terminalsFor(kind) });
    return id;
  };
  const w = (from, fromTerminal, to, toTerminal) => {
    wires.push({ from, fromTerminal, to, toTerminal });
  };

  const cards = {
    clock() {
      part('clk1', 'function_gen', {
        wave: 'square', freq: clockHz, amplitude: 2.5, offset: 2.5, rOut: 50,
      });
    },
    cpu() {
      part('cpu1', 'z80');
    },
    rom() {
      part('rom1', '28c256', { readOnly: true });
    },
    ram() {
      part('ram1', '62256');
    },
    acia() {
      part('acia1', 'mc6850');
    },
    input() {
      part('in1', '74hc244');
      part('dip_lo', 'dip_switch', { switches: switches & 0xf });
      part('dip_hi', 'dip_switch', { switches: (switches >> 4) & 0xf });
      for (let bit = 0; bit < 8; bit++) {
        const bank = bit < 4 ? 'dip_lo' : 'dip_hi';
        const k = bit % 4;
        const pull = `rin${bit}`;
        part(pull, 'resistor', { ohms: 10000 });
        w('vcc1', 'vcc', bank, `s${k}_a`);
        w(bank, `s${k}_b`, 'in1', bit < 4 ? `1a${bit}` : `2a${bit - 4}`);
        w(bank, `s${k}_b`, pull, 'a');
        w(pull, 'b', 'gnd1', 'gnd');
      }
    },
    output() {
      part('out1', '74hc374');
      if (duplicateOutput) part('out2', '74hc374');
      for (let bit = 0; bit < 8; bit++) {
        part(`rled${bit}`, 'resistor', { ohms: 220 });
        part(`led${bit}`, 'led', {});
        w('out1', `q${bit}`, `rled${bit}`, 'a');
        w(`rled${bit}`, 'b', `led${bit}`, 'anode');
        w(`led${bit}`, 'cathode', 'gnd1', 'gnd');
      }
    },
  };

  for (const name of names) cards[name]();

  // Backplane glue and power rails.
  part('vcc1', 'vcc');
  part('gnd1', 'gnd');
  part('glue_mem', '74hc00');
  part('glue_acia', '74hc00');
  part('glue_io', '74hc00');
  part('or_io', '74hc32');

  // Wire power pins for every device that declares them.
  for (const p of parts) {
    if (p.id === 'vcc1' || p.id === 'gnd1') continue;
    if (p.terminals.includes('vcc')) w('vcc1', 'vcc', p.id, 'vcc');
    if (p.terminals.includes('gnd')) w('gnd1', 'gnd', p.id, 'gnd');
  }
  for (const [chip, gate] of [
    ['glue_mem', 2], ['glue_mem', 3], ['glue_mem', 4],
    ['glue_acia', 2], ['glue_acia', 3], ['glue_acia', 4],
    ['glue_io', 4],
    ['or_io', 3], ['or_io', 4],
  ]) {
    w(chip, `${gate}a`, 'gnd1', 'gnd');
    w(chip, `${gate}b`, 'gnd1', 'gnd');
  }

  // Clock card to CPU.
  w('clk1', 'out', 'cpu1', 'clk');

  // Memory: ROM low half, RAM high half.
  w('cpu1', 'a15', 'rom1', 'ceb');
  w('cpu1', 'a15', 'glue_mem', '1a');
  w('cpu1', 'a15', 'glue_mem', '1b');
  w('glue_mem', '1y', 'ram1', 'csb');
  for (let i = 0; i < 15; i++) {
    w('cpu1', `a${i}`, 'rom1', `a${i}`);
    w('cpu1', `a${i}`, 'ram1', `a${i}`);
  }

  // Data bus.
  for (let i = 0; i < 8; i++) {
    w('cpu1', `d${i}`, 'rom1', `d${i}`);
    w('cpu1', `d${i}`, 'ram1', `d${i}`);
    w('cpu1', `d${i}`, 'acia1', `d${i}`);
    if (includeInput) {
      w('in1', i < 4 ? `1y${i}` : `2y${i - 4}`, 'cpu1', `d${i}`);
    }
    if (includeOutput) {
      w('cpu1', `d${i}`, 'out1', `d${i}`);
      if (duplicateOutput) w('cpu1', `d${i}`, 'out2', `d${i}`);
    }
  }

  // ACIA at $80-$FF: cs0 = ~IORQ, cs1 = A7, /CS2 = GND, RS = A0.
  w('cpu1', 'iorqb', 'glue_acia', '1a');
  w('cpu1', 'iorqb', 'glue_acia', '1b');
  w('glue_acia', '1y', 'acia1', 'cs0');
  w('cpu1', 'a7', 'acia1', 'cs1');
  w('gnd1', 'gnd', 'acia1', 'cs2b');
  w('cpu1', 'a0', 'acia1', 'rs');

  // $00-$7F direction-aware shared I/O window.
  w('cpu1', 'iorqb', 'glue_io', '1a');
  w('cpu1', 'iorqb', 'glue_io', '1b');
  w('cpu1', 'a7', 'glue_io', '2a');
  w('cpu1', 'a7', 'glue_io', '2b');
  w('glue_io', '1y', 'glue_io', '3a');
  w('glue_io', '2y', 'glue_io', '3b');
  // block_sel_low = NAND(~IORQ, ~A7): low only for port block $00-$7F.
  w('glue_io', '3y', 'or_io', '1a');
  w('glue_io', '3y', 'or_io', '2a');
  // OUT latch clock = block_sel_low OR /WR; low only on an I/O write.
  w('cpu1', 'wrb', 'or_io', '1b');
  if (includeOutput) {
    w('or_io', '1y', 'out1', 'clk');
    w('gnd1', 'gnd', 'out1', 'oeb');
    if (duplicateOutput) {
      w('or_io', '1y', 'out2', 'clk');
      w('gnd1', 'gnd', 'out2', 'oeb');
    }
  }
  // IN buffer /OE = block_sel_low OR /RD; low only on an I/O read.
  w('cpu1', 'rdb', 'or_io', '2b');
  if (includeInput) {
    w('or_io', '2y', 'in1', '1oeb');
    w('or_io', '2y', 'in1', '2oeb');
  }

  return { parts, wires, order: names, clockHz };
}

/**
 * Convert a composer circuit's point-to-point wires into BoardImpl's
 * one-net-per-electrical-node form, preserving terminal sets and naming the
 * supply nets net_vcc / net_gnd.
 */
export function circuitToNetlist(circuit) {
  const parent = new Map();
  const key = (part, terminal) => `${part}.${terminal}`;
  const find = (k) => {
    let r = k;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r);
    parent.set(k, r);
    return r;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const wire of circuit.wires) {
    union(key(wire.from, wire.fromTerminal), key(wire.to, wire.toTerminal));
  }
  const groups = new Map();
  for (const endpoint of parent.keys()) {
    const root = find(endpoint);
    if (!groups.has(root)) groups.set(root, []);
    const dot = endpoint.search(/\.(?=[^.]+$)/);
    if (dot < 0) continue;
    groups.get(root).push({ part: endpoint.slice(0, dot), terminal: endpoint.slice(dot + 1) });
  }
  const vccRoot = find(key('vcc1', 'vcc'));
  const gndRoot = find(key('gnd1', 'gnd'));
  const nets = [];
  let n = 0;
  for (const [root, terminals] of groups) {
    if (terminals.length < 2 && root !== vccRoot && root !== gndRoot) continue;
    const id = root === vccRoot ? 'net_vcc' : root === gndRoot ? 'net_gnd' : `net_${n++}`;
    nets.push({ id, terminals });
  }
  return { parts: circuit.parts, nets };
}
