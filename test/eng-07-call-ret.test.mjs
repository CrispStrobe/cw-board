// ENG-07 · pc116 CALL and RET — a wired 4-bit microcoded machine.
//
// The computer-ladder c15 rung in cw-circuit-ui shows the CALL/RET control
// words and a stack pointer, but its gallery circuit has no program memory,
// program counter or stack RAM attached. This fixture wires the missing
// halves from the same SAP-1 TTL parts (74LS161, 74LS173, 74LS189, 74LS193,
// 74HC244, 28C256) and runs an actual nested-call program through them.
//
// Control-store layout follows C15: three fetch rows plus three execute rows,
// addressed by step (a0..a2) and the instruction-register high nibble
// (a3..a6). C15's CALL/RET words are replayed exactly, except that the
// otherwise-unused `la` bit (a spare control bit for this reduced
// instruction set) is the stack RAM /WE strobe at CALL T5. A derived
// ep & ~lm strobe was measured glitching on the T6->T1 ROM transition and
// wiping the stack; a dedicated ROM bit is the real wired write line.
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
  led: ['anode', 'cathode'],
  dip_switch_spst: ['1a', '2a', '3a', '4a', '1b', '2b', '3b', '4b'],
};
const terminalsFor = (kind) => BUILTIN_TERMS[kind] ?? getDevice(kind)?.terminals;

const CTRL_LO = ['ep', 'lm', 'cp', 'ce', 'li', 'ei', 'la', 'lb'];
const CTRL_HI = ['eu', 'su', 'ea', 'lo', 'lp', 'spd', 'spu', 'esp'];
const FETCH = [['ep', 'lm'], ['cp'], ['ce', 'li']];
const EXEC = {
  // C15 CALL: address the slot, put the return PC on the bus, move the
  // pointer and load the target. `la` is wired to the stack RAM write here.
  0b0101: () => [['esp', 'lm'], ['ep', 'la'], ['spd', 'ei', 'lp']],
  // C15 RET: move the pointer FIRST, address that slot, then read it into PC.
  0b0110: () => [['spu'], ['esp', 'lm'], ['ce', 'lp']],
};

function c15CallRetMicrocode() {
  const lo = new Array(512).fill(0);
  const hi = new Array(512).fill(0);
  const at = (op, stp, z, c) => (c << 8) | (z << 7) | (op << 3) | stp;
  const put = (addr, lines) => {
    for (const line of lines) {
      const i = CTRL_LO.indexOf(line);
      if (i >= 0) lo[addr] |= 1 << i;
      const j = CTRL_HI.indexOf(line);
      if (j >= 0) hi[addr] |= 1 << j;
    }
  };
  for (let op = 0; op < 16; op++) {
    for (let z = 0; z < 2; z++) {
      for (let c = 0; c < 2; c++) {
        FETCH.forEach((lines, stp) => put(at(op, stp, z, c), lines));
        const exec = EXEC[op];
        if (exec) exec(z, c).forEach((lines, k) => put(at(op, k + 3, z, c), lines));
      }
    }
  }
  return { lo, hi };
}

function programWords() {
  const program = new Array(16).fill(0x00);
  program[0] = (0b0101 << 4) | 5; // CALL 5
  program[1] = 0x00;              // NOP (where the outer call returns)
  program[5] = (0b0101 << 4) | 9; // CALL 9
  program[6] = (0b0110 << 4) | 0; // RET   (where the inner call returns)
  program[9] = (0b0110 << 4) | 0; // RET
  return program;
}

function buildMachine({ lo, hi, program = programWords(), clock = 'switch' }) {
  const parts = [];
  const nets = [];
  const addPart = (id, kind, params = {}) => {
    const terminals = terminalsFor(kind);
    if (!terminals) throw new Error(`unknown device kind ${kind}`);
    parts.push({ id, kind, params, terminals: [...terminals] });
  };
  const addNet = (id, pairs) => {
    nets.push({
      id,
      terminals: pairs.map(([part, terminal]) => ({ part, terminal })),
    });
  };

  addPart('vcc1', 'vcc');
  addPart('gnd1', 'gnd');
  addPart('r_ck', 'resistor', { ohms: 10000 });
  addPart('swc', 'dip_switch_spst', { switches: 0 });
  for (let i = 0; i < 4; i++) addPart(`r_bus${i}`, 'resistor', { ohms: 100000 });

  const chipDefs = [
    ['step', '74ls161', {}],
    ['wrap', '74hc00', {}],
    ['pc', '74ls161', {}],
    ['sp', '74ls193', {}],
    ['mar', '74ls173', {}],
    ['ir_lo', '74ls173', {}],
    ['ir_hi', '74ls173', {}],
    ['stack', '74ls189', {}],
    ['prog', '28c256', { readOnly: true, contents: [...program] }],
    ['rom_lo', '28c256', { readOnly: true, contents: [...lo] }],
    ['rom_hi', '28c256', { readOnly: true, contents: [...hi] }],
    ['buf_pc', '74hc244', {}],
    ['buf_ir', '74hc244', {}],
    ['buf_stack', '74hc244', {}],
    ['buf_sp', '74hc244', {}],
    ['inv1', '74hc04', {}],
    ['inv2', '74hc04', {}],
    ['inv3', '74hc04', {}],
    ['gand', '74hc08', {}],
    ['gor', '74hc32', {}],
  ];
  for (const [id, kind, params] of chipDefs) addPart(id, kind, params);

  const vcc = [['vcc1', 'vcc']];
  for (const [id, kind] of chipDefs) {
    if (terminalsFor(kind).includes('vcc')) vcc.push([id, 'vcc']);
  }
  vcc.push(
    ['prog', 'web'], ['rom_lo', 'web'], ['rom_hi', 'web'],
    ['step', 'loadb'], ['step', 'enp'], ['step', 'ent'],
    ['pc', 'clrb'], ['pc', 'enp'], ['pc', 'ent'],
    ['sp', 'loadb'],
  );

  const gnd = [['gnd1', 'gnd'], ['r_ck', 'b']];
  for (let i = 0; i < 4; i++) gnd.push([`r_bus${i}`, 'b']);
  for (const [id, kind] of chipDefs) {
    if (terminalsFor(kind).includes('gnd')) gnd.push([id, 'gnd']);
  }
  gnd.push(
    // Unused gates and static-low inputs.
    ['wrap', '2a'], ['wrap', '2b'], ['wrap', '3a'], ['wrap', '3b'],
    ['wrap', '4a'], ['wrap', '4b'],
    ['gor', '2a'], ['gor', '2b'], ['gor', '3a'], ['gor', '3b'],
    ['gor', '4a'], ['gor', '4b'],
    ['inv2', '3a'], ['inv2', '5a'], ['inv2', '6a'],
    ['inv3', '5a'], ['inv3', '6a'],
    // Register enables/clears: always enabled and never cleared in this run.
    ['mar', 'g1b'], ['mar', 'g2b'], ['mar', 'oe1b'], ['mar', 'oe2b'], ['mar', 'mr'],
    ['ir_lo', 'g1b'], ['ir_lo', 'g2b'], ['ir_lo', 'oe1b'], ['ir_lo', 'oe2b'], ['ir_lo', 'mr'],
    ['ir_hi', 'g1b'], ['ir_hi', 'g2b'], ['ir_hi', 'oe1b'], ['ir_hi', 'oe2b'], ['ir_hi', 'mr'],
    ['sp', 'clr'],
    ['stack', 'csb'],
    // Second buffer halves are unused.
    ['buf_pc', '2oeb'], ['buf_pc', '2a0'], ['buf_pc', '2a1'], ['buf_pc', '2a2'], ['buf_pc', '2a3'],
    ['buf_ir', '2oeb'], ['buf_ir', '2a0'], ['buf_ir', '2a1'], ['buf_ir', '2a2'], ['buf_ir', '2a3'],
    ['buf_stack', '2oeb'], ['buf_stack', '2a0'], ['buf_stack', '2a1'], ['buf_stack', '2a2'], ['buf_stack', '2a3'],
    ['buf_sp', '2oeb'], ['buf_sp', '2a0'], ['buf_sp', '2a1'], ['buf_sp', '2a2'], ['buf_sp', '2a3'],
    // Memories permanently selected for reads; control ROMs never writable.
    ['prog', 'ceb'], ['prog', 'oeb'],
    ['rom_lo', 'ceb'], ['rom_lo', 'oeb'],
    ['rom_hi', 'ceb'], ['rom_hi', 'oeb'],
    // Address high bits and register parallel inputs wired low.
    ...Array.from({ length: 11 }, (_, i) => ['prog', `a${i + 4}`]),
    ...Array.from({ length: 8 }, (_, i) => ['rom_lo', `a${i + 7}`]),
    ...Array.from({ length: 8 }, (_, i) => ['rom_hi', `a${i + 7}`]),
    ...Array.from({ length: 4 }, (_, i) => ['step', `d${i}`]),
    ...Array.from({ length: 4 }, (_, i) => ['sp', `d${i}`]),
  );

  if (clock === 'switch') {
    vcc.push(['swc', '1a']);
    addNet('net_vcc', vcc);
    addNet('net_gnd', gnd);
    addNet('clk', [['swc', '1b'], ['r_ck', 'a'], ['step', 'clk'], ['inv1', '1a']]);
  } else {
    addPart('fg', 'function_gen', {
      wave: 'square', freq: 1000, amplitude: 2.5, offset: 2.5, rOut: 50,
    });
    gnd.push(['fg', 'gnd']);
    addNet('net_vcc', vcc);
    addNet('net_gnd', gnd);
    addNet('clk', [['fg', 'out'], ['step', 'clk'], ['inv1', '1a']]);
  }

  addNet('nclk', [['inv1', '1y'], ['gand', '1b'], ['gand', '2b'], ['gand', '3b'], ['gand', '4b']]);
  addNet('step_clrb', [['wrap', '1y'], ['step', 'clrb']]);
  addNet('sa0', [['step', 'q0'], ['rom_lo', 'a0'], ['rom_hi', 'a0']]);
  addNet('sa1', [['step', 'q1'], ['rom_lo', 'a1'], ['rom_hi', 'a1'], ['wrap', '1a']]);
  addNet('sa2', [['step', 'q2'], ['rom_lo', 'a2'], ['rom_hi', 'a2'], ['wrap', '1b']]);

  addNet('li', [['rom_lo', 'd4'], ['gand', '1a']]);
  addNet('lm', [['rom_lo', 'd1'], ['gand', '2a']]);
  addNet('la', [['rom_lo', 'd6'], ['inv2', '4a']]);
  addNet('cp', [['rom_lo', 'd2'], ['gand', '3a']]);
  addNet('ce', [['rom_lo', 'd3'], ['inv1', '5a']]);
  addNet('ei', [['rom_lo', 'd5'], ['inv1', '4a']]);
  addNet('ep', [['rom_lo', 'd0'], ['inv1', '3a']]);
  addNet('lp', [['rom_hi', 'd4'], ['gand', '4a'], ['inv1', '2a']]);
  addNet('spd', [['rom_hi', 'd5'], ['inv2', '1a']]);
  addNet('spu', [['rom_hi', 'd6'], ['inv2', '2a']]);
  addNet('esp', [['rom_hi', 'd7'], ['inv1', '6a']]);

  addNet('ir_clk', [['gand', '1y'], ['ir_lo', 'clk'], ['ir_hi', 'clk']]);
  addNet('mar_clk', [['gand', '2y'], ['mar', 'clk']]);
  addNet('cp_gated', [['gand', '3y'], ['gor', '1a']]);
  addNet('lp_gated', [['gand', '4y'], ['gor', '1b']]);
  addNet('pc_clk', [['gor', '1y'], ['pc', 'clk']]);
  addNet('pc_loadb', [['inv1', '2y'], ['pc', 'loadb']]);
  addNet('ep_n', [['inv1', '3y'], ['buf_pc', '1oeb']]);
  addNet('ei_n', [['inv1', '4y'], ['buf_ir', '1oeb']]);
  addNet('ce_n', [['inv1', '5y'], ['buf_stack', '1oeb']]);
  addNet('esp_n', [['inv1', '6y'], ['buf_sp', '1oeb']]);
  addNet('sp_down', [['inv2', '1y'], ['sp', 'down']]);
  addNet('sp_up', [['inv2', '2y'], ['sp', 'up']]);
  addNet('stack_web', [['inv2', '4y'], ['stack', 'web']]);

  for (let i = 0; i < 4; i++) {
    addNet(`op${i}`, [['ir_hi', `q${i}`], ['rom_lo', `a${i + 3}`], ['rom_hi', `a${i + 3}`]]);
    addNet(`pa${i}`, [['mar', `q${i}`], ['prog', `a${i}`], ['stack', `a${i}`]]);
    addNet(`pd${i}`, [['prog', `d${i}`], ['ir_lo', `d${i}`]]);
    addNet(`pd${i + 4}`, [['prog', `d${i + 4}`], ['ir_hi', `d${i}`]]);
    addNet(`bus${i}`, [
      ['mar', `d${i}`], ['pc', `d${i}`], ['stack', `d${i}`],
      ['buf_pc', `1y${i}`], ['buf_ir', `1y${i}`],
      ['buf_stack', `1y${i}`], ['buf_sp', `1y${i}`],
      [`r_bus${i}`, 'a'],
    ]);
    addNet(`ir_bus${i}`, [['ir_lo', `q${i}`], ['buf_ir', `1a${i}`]]);
    addNet(`pc_buf${i}`, [['pc', `q${i}`], ['buf_pc', `1a${i}`]]);
    addNet(`sp_buf${i}`, [['sp', `q${i}`], ['buf_sp', `1a${i}`]]);
    addNet(`stack_inv${i}`, [['stack', `o${i}`], ['inv3', `${i + 1}a`]]);
    addNet(`stack_buf${i}`, [['inv3', `${i + 1}y`], ['buf_stack', `1a${i}`]]);
  }

  const board = new BoardImpl(5.0);
  board.setNetlist(parts, nets);
  return { board, parts, nets };
}

function readBit(board, netId) {
  return (board.nodeVoltages.get(netId) ?? 0) > 2.5 ? 1 : 0;
}
function readNibble(board, prefix) {
  return [0, 1, 2, 3].reduce((v, i) => v + (readBit(board, `${prefix}${i}`) << i), 0);
}
function readStep(board) {
  return [0, 1, 2].reduce((v, i) => v + (readBit(board, `sa${i}`) << i), 0);
}

function steppingMachine() {
  const { lo, hi } = c15CallRetMicrocode();
  const { board } = buildMachine({ lo, hi });
  let now = 0n;
  const settle = () => {
    now += 1_000_000n; board.advanceTo(now);
    now += 1_000_000n; board.advanceTo(now);
  };
  let switches = 0;
  const setClock = (high) => {
    switches = high ? (switches | 1) : (switches & ~1);
    board.setPartParam('swc', 'switches', switches);
    settle();
  };
  const tick = () => { setClock(true); setClock(false); };
  settle();
  return {
    board, tick,
    snapshot: () => ({
      pc: readNibble(board, 'pc_buf'),
      sp: readNibble(board, 'sp_buf'),
      step: readStep(board),
    }),
  };
}

function stateAt(board) {
  return { pc: readNibble(board, 'pc_buf'), sp: readNibble(board, 'sp_buf') };
}

describe('ENG-07 — pc116 CALL/RET fixture', () => {
  it('replays the c15 CALL/RET control words from two read-only control ROMs', () => {
    const { lo, hi } = c15CallRetMicrocode();
    const mask = (low, high) => ({
      lo: CTRL_LO.reduce((m, n, i) => m | (low.includes(n) ? 1 << i : 0), 0),
      hi: CTRL_HI.reduce((m, n, i) => m | (high.includes(n) ? 1 << i : 0), 0),
    });
    const row = (op, stp) => (op << 3) | stp;
    const expectWords = (op, words) => {
      words.forEach(([low, high], k) => {
        const addr = row(op, k);
        assert.equal(lo[addr], mask(low, high).lo, `LO op ${op} T${k + 1}`);
        assert.equal(hi[addr], mask(low, high).hi, `HI op ${op} T${k + 1}`);
      });
    };
    for (let op = 0; op < 16; op++) {
      expectWords(op, [
        [['ep', 'lm'], []],
        [['cp'], []],
        [['ce', 'li'], []],
      ]);
    }
    expectWords(0b0101, [
      [['ep', 'lm'], []],
      [['cp'], []],
      [['ce', 'li'], []],
      [['lm'], ['esp']],
      [['ep', 'la'], []],
      [['ei'], ['lp', 'spd']],
    ]);
    expectWords(0b0110, [
      [['ep', 'lm'], []],
      [['cp'], []],
      [['ce', 'li'], []],
      [[], ['spu']],
      [['lm'], ['esp']],
      [['ce'], ['lp']],
    ]);
    const { parts } = buildMachine({ lo, hi });
    for (const id of ['rom_lo', 'rom_hi', 'prog']) {
      const part = parts.find((p) => p.id === id);
      assert.equal(part.kind, '28c256');
      assert.equal(part.params.readOnly, true, `${id} is a read-only store`);
    }
  });

  it('returns from two nested CALLs to the exact following instructions and restores stack depth', () => {
    const m = steppingMachine();
    const trace = [{ tick: 0, ...m.snapshot() }];
    for (let t = 1; t <= 24; t++) {
      m.tick();
      if ([6, 12, 18, 24].includes(t)) trace.push({ tick: t, ...m.snapshot() });
    }
    // Instruction-boundary PC sequence: 0 CALL 5 -> 5 CALL 9 -> 9 RET -> 6 RET -> 1.
    assert.deepEqual(trace.map((s) => s.pc), [0, 5, 9, 6, 1]);
    // Full-descending stack pointer: 0 -> 15 -> 14 -> 15 -> 0.
    assert.deepEqual(trace.map((s) => s.sp), [0, 15, 14, 15, 0]);
    assert.ok(trace.every((s) => s.step === 0), 'each boundary is the start of T1');
    const stack = m.board.getDeviceState('stack')._mem;
    assert.equal(stack[0], 1, 'outer CALL saved the return PC 1 in stack cell 0');
    assert.equal(stack[15], 6, 'inner CALL saved the return PC 6 in stack cell 15');
    assert.equal(m.board.getWarnings().length, 0, 'fixture has no coalesced or floating-net warnings');
  });

  it('stepping and continuous clock execution agree at every instruction boundary', () => {
    const stepping = steppingMachine();
    const expected = [];
    for (let t = 1; t <= 24; t++) {
      stepping.tick();
      if ([6, 12, 18, 24].includes(t)) expected.push(stepping.snapshot());
    }

    const { lo, hi } = c15CallRetMicrocode();
    const { board } = buildMachine({ lo, hi, clock: 'continuous' });
    const continuous = [];
    for (const boundary of [6_750_000n, 12_750_000n, 18_750_000n, 24_750_000n]) {
      board.advanceTo(boundary);
      continuous.push({ ...stateAt(board), step: readStep(board) });
    }
    assert.deepEqual(continuous, expected);
    const stack = board.getDeviceState('stack')._mem;
    assert.equal(stack[0], 1);
    assert.equal(stack[15], 6);
  });

  it('clearing the RET T4 stack-up control bit breaks the return', () => {
    const { lo } = c15CallRetMicrocode();
    const { hi } = c15CallRetMicrocode();
    const at = (op, stp, z, c) => (c << 8) | (z << 7) | (op << 3) | stp;
    const spuBit = 1 << CTRL_HI.indexOf('spu');
    for (let z = 0; z < 2; z++) {
      for (let c = 0; c < 2; c++) hi[at(0b0110, 3, z, c)] &= ~spuBit;
    }
    const { board } = buildMachine({ lo, hi });
    let now = 0n;
    const settle = () => {
      now += 1_000_000n; board.advanceTo(now);
      now += 1_000_000n; board.advanceTo(now);
    };
    let switches = 0;
    const setClock = (high) => {
      switches = high ? (switches | 1) : (switches & ~1);
      board.setPartParam('swc', 'switches', switches);
      settle();
    };
    const tick = () => { setClock(true); setClock(false); };
    settle();
    for (let t = 0; t < 18; t++) tick();
    const afterBrokenRet = { pc: snapshotPc(board), sp: snapshotSp(board) };
    for (let t = 18; t < 24; t++) tick();
    assert.deepEqual(afterBrokenRet, { pc: 0, sp: 14 },
      'without SPU the first RET reads uncalled cell 14 -> PC 0 and the pointer stays at 14');
    assert.notEqual(snapshotSp(board), 0, 'stack depth is never restored to the original zero');
    assert.equal(snapshotPc(board), 5, 'the machine then re-enters cell 0 CALL 5 from the wrong return');
    assert.equal(board.getDeviceState('stack')._mem[15], 6,
      'the saved inner return remains in cell 15 but is never read');
  });
});

function snapshotPc(board) {
  return readNibble(board, 'pc_buf');
}
function snapshotSp(board) {
  return readNibble(board, 'sp_buf');
}
