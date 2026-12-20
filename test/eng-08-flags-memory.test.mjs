// ENG-08 · Flags and memory.
//
// Two wired fixtures using the board models:
//   1. An 8-bit ALU built from two 74HC283 adders, 74HC86 XORs, a 74HC688
//      zero comparator and an overflow gate, muxing carry/zero/sign/overflow
//      into a 74LS161 program counter that either loads a target or falls
//      through on the rising clock edge.
//   2. A 256-byte address path with one 62256 SRAM, then a 16-bit address
//      path with two 62256 SRAM banks selected by A15 through a 74HC138.
//      Data is driven through one 74HC244 and read back from the selected
//      bank; an open A15 line is kept as a separate aliasing control.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { registerAllDevices } from '../src/register-all.js';
import { getDevice } from '../src/devices.js';

registerAllDevices();

const BUILTIN_TERMS = {
  vcc: ['vcc'],
  gnd: ['gnd'],
  resistor: ['a', 'b'],
  dip_switch_spst: ['1a', '2a', '3a', '4a', '1b', '2b', '3b', '4b'],
};
const terminalsFor = (kind) => BUILTIN_TERMS[kind] ?? getDevice(kind)?.terminals;

function addSwitchBanks(parts, nets, vcc, gnd, bankIds) {
  const switchPairs = new Map();
  for (const bank of bankIds) {
    parts.push({ id: bank, kind: 'dip_switch_spst', params: { switches: 0 }, terminals: [...terminalsFor('dip_switch_spst')] });
    for (let pos = 1; pos <= 4; pos++) {
      const r = `r_${bank}_${pos}`;
      parts.push({ id: r, kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] });
      vcc.push([bank, `${pos}a`]);
      gnd.push([r, 'b']);
      switchPairs.set(`${bank}:${pos}`, [[bank, `${pos}b`], [r, 'a']]);
    }
  }
  const attach = (bank, pos, ...consumers) => {
    const list = switchPairs.get(`${bank}:${pos}`);
    if (!list) throw new Error(`no switch net ${bank}:${pos}`);
    list.push(...consumers);
  };
  const flush = (addNet) => {
    for (const [id, pairs] of switchPairs) addNet(id, pairs);
  };
  return { attach, flush };
}

const bit = (board, netId) => ((board.nodeVoltages.get(netId) ?? 0) > 2.5 ? 1 : 0);
const nibble = (board, prefix) => [0, 1, 2, 3].reduce((v, i) => v + (bit(board, `${prefix}${i}`) << i), 0);
const byte = (board, prefix) => [0, 1, 2, 3, 4, 5, 6, 7].reduce((v, i) => v + (bit(board, `${prefix}${i}`) << i), 0);

function makePartAdder(parts, vcc, gnd) {
  return (id, kind, params = {}) => {
    const terminals = terminalsFor(kind);
    if (!terminals) throw new Error(`unknown device kind ${kind}`);
    parts.push({ id, kind, params, terminals: [...terminals] });
    if (terminals.includes('vcc')) vcc.push([id, 'vcc']);
    if (terminals.includes('gnd')) gnd.push([id, 'gnd']);
  };
}

function buildAluBranch() {
  const parts = [];
  const nets = [];
  const vcc = [['vcc1', 'vcc']];
  const gnd = [['gnd1', 'gnd']];
  const addPart = makePartAdder(parts, vcc, gnd);
  const addNet = (id, pairs) => {
    nets.push({ id, terminals: pairs.map(([part, terminal]) => ({ part, terminal })) });
  };
  addPart('vcc1', 'vcc');
  addPart('gnd1', 'gnd');

  const switches = addSwitchBanks(parts, nets, vcc, gnd,
    ['swa_lo', 'swa_hi', 'swb_lo', 'swb_hi', 'swm', 'swcc', 'swt', 'swc']);

  for (const [id, kind] of [
    ['add_lo', '74hc283'], ['add_hi', '74hc283'],
    ['xor_lo', '74hc86'], ['xor_hi', '74hc86'], ['xovf', '74hc86'],
    ['zero', '74hc688'], ['inv', '74hc04'], ['aand', '74hc08'],
    ['mux1', '74ls157'], ['mux2', '74ls157'], ['pc', '74ls161'],
  ]) addPart(id, kind);

  gnd.push(
    ['zero', 'gb'],
    ['mux1', 'gb'], ['mux2', 'gb'],
    ['mux1', '3a'], ['mux1', '3b'], ['mux1', '4a'], ['mux1', '4b'],
    ['mux2', '2a'], ['mux2', '2b'], ['mux2', '3a'], ['mux2', '3b'],
    ['mux2', '4a'], ['mux2', '4b'],
    ['inv', '5a'], ['inv', '6a'],
    ['aand', '2a'], ['aand', '2b'], ['aand', '3a'], ['aand', '3b'],
    ['aand', '4a'], ['aand', '4b'],
    ['xovf', '3a'], ['xovf', '3b'], ['xovf', '4a'], ['xovf', '4b'],
  );
  vcc.push(['pc', 'enp'], ['pc', 'ent']);
  for (let i = 0; i < 8; i++) gnd.push(['zero', `q${i}`]);

  // A/B operands.
  for (let i = 0; i < 8; i++) {
    const abank = i < 4 ? 'swa_lo' : 'swa_hi';
    const apos = (i % 4) + 1;
    const aConsumers = [[i < 4 ? 'add_lo' : 'add_hi', `a${i % 4}`]];
    if (i === 7) aConsumers.push(['xovf', '1a'], ['xovf', '2a']);
    switches.attach(abank, apos, ...aConsumers);

    const bbank = i < 4 ? 'swb_lo' : 'swb_hi';
    const bpos = (i % 4) + 1;
    const xorChip = i < 4 ? 'xor_lo' : 'xor_hi';
    switches.attach(bbank, bpos, [xorChip, `${(i % 4) + 1}a`]);
  }
  switches.attach('swm', 1,
    ['xor_lo', '1b'], ['xor_lo', '2b'], ['xor_lo', '3b'], ['xor_lo', '4b'],
    ['xor_hi', '1b'], ['xor_hi', '2b'], ['xor_hi', '3b'], ['xor_hi', '4b'],
    ['add_lo', 'cin']);
  switches.attach('swcc', 1, ['mux1', 's']);
  switches.attach('swcc', 2, ['mux2', 's']);
  for (let k = 0; k < 4; k++) switches.attach('swt', k + 1, ['pc', `d${k}`]);
  switches.attach('swc', 1, ['pc', 'clk']);
  switches.attach('swc', 2, ['inv', '4a']);

  for (let i = 0; i < 4; i++) {
    addNet(`bxe_lo${i}`, [['xor_lo', `${i + 1}y`], ['add_lo', `b${i}`]]);
    addNet(`bxe_hi${i}`, [['xor_hi', `${i + 1}y`], ['add_hi', `b${i}`]]);
  }
  addNet('carry_lo_hi', [['add_lo', 'cout'], ['add_hi', 'cin']]);
  for (let i = 0; i < 4; i++) {
    const extra = i === 3 ? [['xovf', '2b'], ['mux1', '2a']] : [];
    addNet(`sum${i}`, [['add_lo', `s${i}`], ['zero', `p${i}`]]);
    addNet(`sum${i + 4}`, [['add_hi', `s${i}`], ['zero', `p${i + 4}`], ...extra]);
    addNet(`pc${i}`, [['pc', `q${i}`]]);
  }
  // xovf gate1 input b is the post-subtract effective B7.
  nets.find((n) => n.id === 'bxe_hi3').terminals.push({ part: 'xovf', terminal: '1b' });

  // Flags into the 4:1 mux: 00 carry, 01 zero, 10 sign, 11 overflow.
  addNet('carry', [['add_hi', 'cout'], ['mux1', '1a']]);
  addNet('zero_raw', [['zero', 'pqb'], ['inv', '1a']]);
  addNet('zero', [['inv', '1y'], ['mux1', '1b']]);
  // Overflow = ~(A7 ^ B7ef) & (A7 ^ S7).
  addNet('axb', [['xovf', '1y'], ['inv', '2a']]);
  addNet('axs', [['xovf', '2y'], ['aand', '1b']]);
  addNet('not_axb', [['inv', '2y'], ['aand', '1a']]);
  addNet('overflow', [['aand', '1y'], ['mux1', '2b']]);
  addNet('m0', [['mux1', '1y'], ['mux2', '1a']]);
  addNet('m1', [['mux1', '2y'], ['mux2', '1b']]);
  addNet('selected', [['mux2', '1y'], ['inv', '3a']]);
  addNet('branched', [['inv', '3y'], ['pc', 'loadb']]);
  addNet('pc_clrb', [['inv', '4y'], ['pc', 'clrb']]);

  switches.flush(addNet);
  addNet('net_vcc', vcc);
  addNet('net_gnd', gnd);

  const board = new BoardImpl(5.0);
  board.setNetlist(parts, nets);
  return { board, parts, nets };
}

function branchRunner() {
  const { board } = buildAluBranch();
  const masks = { swa_lo: 0, swa_hi: 0, swb_lo: 0, swb_hi: 0, swm: 0, swcc: 0, swt: 0, swc: 0 };
  let now = 0n;
  const settle = () => {
    now += 100_000n; board.advanceTo(now);
    now += 100_000n; board.advanceTo(now);
  };
  const apply = ({ a = 0, b = 0, sub = 0, cc = 0, target = 0, reset = false, clock = false }) => {
    masks.swa_lo = a & 0xf;
    masks.swa_hi = (a >> 4) & 0xf;
    masks.swb_lo = b & 0xf;
    masks.swb_hi = (b >> 4) & 0xf;
    masks.swm = sub ? 1 : 0;
    masks.swcc = cc & 3;
    masks.swt = target & 0xf;
    masks.swc = (clock ? 1 : 0) | (reset ? 2 : 0);
    for (const [id, value] of Object.entries(masks)) board.setPartParam(id, 'switches', value);
    settle();
  };
  settle();
  return {
    board, apply,
    sum: () => byte(board, 'sum'),
    flags: () => ({
      carry: bit(board, 'carry'),
      zero: bit(board, 'zero'),
      sign: bit(board, 'sum7'),
      overflow: bit(board, 'overflow'),
    }),
    pc: () => nibble(board, 'pc'),
    branch({ a, b, sub = 0, cc, target }) {
      apply({ a, b, sub, cc, target, reset: true });
      apply({ a, b, sub, cc, target, reset: false, clock: false });
      apply({ a, b, sub, cc, target, reset: false, clock: true });
      apply({ a, b, sub, cc, target, reset: false, clock: false });
      return nibble(board, 'pc');
    },
  };
}

function buildMemory({ addressBits = 16, openA15 = false } = {}) {
  const parts = [];
  const nets = [];
  const vcc = [['vcc1', 'vcc']];
  const gnd = [['gnd1', 'gnd']];
  const addPart = makePartAdder(parts, vcc, gnd);
  const addNet = (id, pairs) => {
    nets.push({ id, terminals: pairs.map(([part, terminal]) => ({ part, terminal })) });
  };
  addPart('vcc1', 'vcc');
  addPart('gnd1', 'gnd');

  const addrBanks = addressBits === 8 ? ['swa0', 'swa1'] : ['swa0', 'swa1', 'swa2', 'swa3'];
  const switches = addSwitchBanks(parts, nets, vcc, gnd,
    ['swdl', 'swdh', 'swc', ...addrBanks]);
  for (const [id, kind] of [['dec', '74hc138'], ['buf', '74hc244'], ['inv', '74hc04'], ['ram0', '62256']]) {
    addPart(id, kind);
  }
  const ramIds = addressBits === 16 ? ['ram0', 'ram1'] : ['ram0'];
  if (addressBits === 16) addPart('ram1', '62256');

  gnd.push(
    ['dec', 'b'], ['dec', 'c'], ['dec', 'g2ab'], ['dec', 'g2bb'],
    ['inv', '2a'], ['inv', '3a'], ['inv', '4a'], ['inv', '5a'], ['inv', '6a'],
  );
  for (let i = 0; i < 8; i++) {
    addPart(`r_d${i}`, 'resistor', { ohms: 100000 });
    gnd.push([`r_d${i}`, 'b']);
  }

  const addressConsumers = Array.from({ length: 16 }, () => []);
  for (let i = 0; i < 15; i++) {
    for (const ram of ramIds) addressConsumers[i].push([ram, `a${i}`]);
  }
  if (addressBits === 16 && !openA15) addressConsumers[15].push(['dec', 'a']);
  for (let bank = 0; bank < addrBanks.length; bank++) {
    for (let k = 0; k < 4; k++) {
      switches.attach(`swa${bank}`, k + 1, ...addressConsumers[bank * 4 + k]);
    }
  }
  for (let bitIndex = addressBits; bitIndex < 15; bitIndex++) {
    for (const ram of ramIds) gnd.push([ram, `a${bitIndex}`]);
  }
  if (openA15) addNet('open_a15', [['dec', 'a']]);
  else if (addressBits < 16) gnd.push(['dec', 'a']);

  for (let k = 0; k < 4; k++) {
    switches.attach('swdl', k + 1, ['buf', `1a${k}`]);
    switches.attach('swdh', k + 1, ['buf', `2a${k}`]);
  }
  // swc bit 2 = write (active high); bit 3 = decoder enable (active high).
  switches.attach('swc', 2, ['inv', '1a'], ['ram0', 'oeb']);
  switches.attach('swc', 3, ['dec', 'g1']);
  if (addressBits === 16) switches.attach('swc', 2, ['ram1', 'oeb']);

  for (let i = 0; i < 8; i++) {
    const grp = i < 4 ? '1' : '2';
    const k = i % 4;
    const consumers = [['buf', `${grp}y${k}`], ['ram0', `d${i}`], [`r_d${i}`, 'a']];
    if (addressBits === 16) consumers.push(['ram1', `d${i}`]);
    addNet(`d${i}`, consumers);
  }
  addNet('not_wr', [
    ['inv', '1y'], ['ram0', 'web'], ['buf', '1oeb'], ['buf', '2oeb'],
    ...(addressBits === 16 ? [['ram1', 'web']] : []),
  ]);
  addNet('cs0', [['dec', 'y0b'], ['ram0', 'csb']]);
  if (addressBits === 16) addNet('cs1', [['dec', 'y1b'], ['ram1', 'csb']]);

  switches.flush(addNet);
  addNet('net_vcc', vcc);
  addNet('net_gnd', gnd);

  const board = new BoardImpl(5.0);
  board.setNetlist(parts, nets);
  return { board, parts, nets };
}

function memoryRunner(options = {}) {
  const { board } = buildMemory(options);
  const masks = { swa0: 0, swa1: 0, swa2: 0, swa3: 0, swdl: 0, swdh: 0, swc: 0 };
  let now = 0n;
  const settle = () => {
    now += 200_000n; board.advanceTo(now);
    now += 200_000n; board.advanceTo(now);
  };
  const apply = ({ address = 0, data = 0, write = false, enable = true }) => {
    masks.swa0 = address & 0xf;
    masks.swa1 = (address >> 4) & 0xf;
    masks.swa2 = (address >> 8) & 0xf;
    masks.swa3 = (address >> 12) & 0xf;
    masks.swdl = data & 0xf;
    masks.swdh = (data >> 4) & 0xf;
    masks.swc = (write ? 0b10 : 0) | (enable ? 0b100 : 0);
    for (const [id, value] of Object.entries(masks)) board.setPartParam(id, 'switches', value);
    settle();
  };
  settle();
  return {
    board,
    write(address, data) {
      apply({ address, data, write: true, enable: true });
      apply({ address, data, write: false, enable: true });
    },
    read(address) {
      apply({ address, write: false, enable: true });
      return byte(board, 'd');
    },
  };
}

describe('ENG-08 — flags and memory', () => {
  it('arithmetic boundary vectors set carry, zero, sign and overflow', () => {
    const r = branchRunner();
    const vectors = [
      { a: 0xff, b: 0x01, sub: 0, sum: 0x00, carry: 1, zero: 1, sign: 0, overflow: 0 },
      { a: 0x01, b: 0x01, sub: 0, sum: 0x02, carry: 0, zero: 0, sign: 0, overflow: 0 },
      { a: 0x00, b: 0x00, sub: 0, sum: 0x00, carry: 0, zero: 1, sign: 0, overflow: 0 },
      { a: 0x80, b: 0x00, sub: 0, sum: 0x80, carry: 0, zero: 0, sign: 1, overflow: 0 },
      { a: 0x7f, b: 0x01, sub: 0, sum: 0x80, carry: 0, zero: 0, sign: 1, overflow: 1 },
      { a: 0x80, b: 0x80, sub: 0, sum: 0x00, carry: 1, zero: 1, sign: 0, overflow: 1 },
      { a: 0x80, b: 0x01, sub: 1, sum: 0x7f, carry: 1, zero: 0, sign: 0, overflow: 1 },
      { a: 0x00, b: 0x01, sub: 1, sum: 0xff, carry: 0, zero: 0, sign: 1, overflow: 0 },
    ];
    for (const v of vectors) {
      r.apply({ a: v.a, b: v.b, sub: v.sub });
      assert.equal(r.sum(), v.sum, `${v.a.toString(16)} ${v.sub ? '-' : '+'} ${v.b.toString(16)} sum`);
      assert.deepEqual(r.flags(), {
        carry: v.carry, zero: v.zero, sign: v.sign, overflow: v.overflow,
      }, `${v.a.toString(16)} ${v.sub ? '-' : '+'} ${v.b.toString(16)} flags`);
    }
    assert.equal(r.board.getWarnings().length, 0, 'ALU fixture has no coalesced or floating-net warnings');
  });

  it('each flag condition drives both taken and fall-through branch outcomes', () => {
    const r = branchRunner();
    const cases = [
      // cc 00 = carry
      { cc: 0, taken: { a: 0xff, b: 0x01 }, fallthrough: { a: 0x01, b: 0x01 } },
      // cc 01 = zero
      { cc: 1, taken: { a: 0x00, b: 0x00 }, fallthrough: { a: 0x01, b: 0x00 } },
      // cc 10 = sign
      { cc: 2, taken: { a: 0x80, b: 0x00 }, fallthrough: { a: 0x7f, b: 0x00 } },
      // cc 11 = overflow
      { cc: 3, taken: { a: 0x7f, b: 0x01 }, fallthrough: { a: 0x7f, b: 0x00 } },
    ];
    for (const c of cases) {
      const target = 0xa;
      assert.equal(r.branch({ ...c.taken, cc: c.cc, target }), target,
        `condition ${c.cc} true loads target`);
      assert.equal(r.branch({ ...c.fallthrough, cc: c.cc, target }), 1,
        `condition ${c.cc} false falls through to PC 1`);
    }
  });

  it('grows the address path to a 256-byte memory with independent cells', () => {
    const m = memoryRunner({ addressBits: 8 });
    const cells = [
      [0x00, 0x11], [0x01, 0x22], [0x7f, 0x33],
      [0x80, 0x44], [0xfe, 0x55], [0xff, 0x66],
    ];
    for (const [address, value] of cells) m.write(address, value);
    for (const [address, value] of cells) {
      assert.equal(m.read(address), value, `256-byte cell 0x${address.toString(16)}`);
    }
    assert.equal(m.board.getWarnings().length, 0);
  });

  it('selects two 32K SRAM banks on A15 and keeps page and bank boundaries independent', () => {
    const m = memoryRunner({ addressBits: 16 });
    const cells = [
      [0x0000, 0x11], [0x00ff, 0x22], [0x0100, 0x33], [0x01ff, 0x44],
      [0x7fff, 0x55], [0x8000, 0x66], [0x80ff, 0x77],
      [0xfffe, 0x88], [0xffff, 0x99],
    ];
    for (const [address, value] of cells) m.write(address, value);
    for (const [address, value] of cells) {
      assert.equal(m.read(address), value, `16-bit cell 0x${address.toString(16)}`);
    }
    assert.equal(m.board.getWarnings().length, 0);
  });

  it('exposes aliasing when the A15 bank-select line is open', () => {
    const m = memoryRunner({ addressBits: 16, openA15: true });
    m.write(0x0000, 0x11);
    m.write(0x8000, 0x22);
    assert.equal(m.read(0x8000), 0x22, 'the open bank select reads bank 0');
    assert.equal(m.read(0x0000), 0x22,
      'writing bank 1 aliases onto bank 0 address 0 when A15 is open');
    assert.equal(m.read(0x0100), 0x00, 'untouched bank-0 pages remain distinct');
  });
});
