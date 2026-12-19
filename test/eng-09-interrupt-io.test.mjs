// ENG-09 · Interrupts and peripherals.
//
// A wired 4-bit microcoded machine whose control store is addressed directly
// by PC and microstep. It has a real one-shot 74LS161 timer, a 74HC74 pending
// latch and software mask, interrupt entry that saves PC/ACC and vectors
// through a 74LS157, decoded I/O writes (74HC138) to pixel and sound
// registers, and RETI restoring PC/ACC. A cut IRQ line is a separate control.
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
  buzzer: ['a', 'b'],
  dip_switch_spst: ['1a', '2a', '3a', '4a', '1b', '2b', '3b', '4b'],
};
const terminalsFor = (kind) => BUILTIN_TERMS[kind] ?? getDevice(kind)?.terminals;

function buildMicrocode({ resultData = 1, soundData = 7 } = {}) {
  const lo = new Array(128).fill(0);
  const hi = new Array(128).fill(0);
  const row = (pc, step, {
    pc_inc = false, acc_we = false, io_we = false, mask_we = false,
    restore = false, ack = false, data = 0, port = 0,
  } = {}) => {
    const addr = (pc << 3) | step;
    if (pc_inc) lo[addr] |= 1 << 0;
    if (acc_we) lo[addr] |= 1 << 1;
    if (io_we) lo[addr] |= 1 << 2;
    if (mask_we) lo[addr] |= 1 << 3;
    if (restore) lo[addr] |= 1 << 4;
    if (ack) lo[addr] |= 1 << 5;
    hi[addr] = (data & 0xf) | ((port & 1) << 4);
  };
  // Main program at PC 0..11; ISR vector at PC 12..15.
  row(0, 1, { acc_we: true, data: 5 });
  row(0, 5, { pc_inc: true });
  row(1, 1, { mask_we: true, data: 1 }); // mask interrupts
  row(1, 5, { pc_inc: true });
  for (const pc of [2, 3, 4]) row(pc, 5, { pc_inc: true });
  row(5, 1, { mask_we: true, data: 0 }); // unmask; pending IRQ is then serviced
  row(5, 5, { pc_inc: true });
  for (const pc of [6, 7, 8, 9, 10, 11]) row(pc, 5, { pc_inc: true });
  row(12, 1, { ack: true, acc_we: true, data: 9 }); // acknowledge, change ACC
  row(12, 5, { pc_inc: true });
  row(13, 1, { io_we: true, data: resultData, port: 0 }); // pixel port
  row(13, 5, { pc_inc: true });
  row(14, 1, { io_we: true, data: soundData, port: 1 }); // sound port
  row(14, 5, { pc_inc: true });
  row(15, 5, { restore: true, acc_we: true }); // RETI: restore PC and ACC
  return { lo, hi };
}

function buildMachine({ cutIrq = false, resultData = 1, soundData = 7 } = {}) {
  const { lo, hi } = buildMicrocode({ resultData, soundData });
  const parts = [];
  const nets = [];
  const vcc = [['vcc1', 'vcc']];
  const gnd = [['gnd1', 'gnd']];
  const addPart = (id, kind, params = {}) => {
    const terminals = terminalsFor(kind);
    if (!terminals) throw new Error(`unknown device kind ${kind}`);
    parts.push({ id, kind, params, terminals: [...terminals] });
    if (terminals.includes('vcc')) vcc.push([id, 'vcc']);
    if (terminals.includes('gnd')) gnd.push([id, 'gnd']);
  };
  const addNet = (id, pairs) => {
    nets.push({ id, terminals: pairs.map(([part, terminal]) => ({ part, terminal })) });
  };
  addPart('vcc1', 'vcc');
  addPart('gnd1', 'gnd');
  addPart('swc', 'dip_switch_spst', { switches: 0 });
  for (let pos = 1; pos <= 4; pos++) {
    const r = `r_swc_${pos}`;
    addPart(r, 'resistor', { ohms: 10000 });
    vcc.push(['swc', `${pos}a`]);
    gnd.push([r, 'b']);
    if (pos > 1) addNet(`swc_${pos}`, [['swc', `${pos}b`], [r, 'a']]);
  }

  for (const [id, kind, params] of [
    ['step', '74ls161', {}], ['pc', '74ls161', {}], ['timer', '74ls161', {}],
    ['acc', '74ls173', {}], ['pix', '74ls173', {}], ['snd', '74ls173', {}],
    ['retpc', '74ls173', {}], ['retacc', '74ls173', {}],
    ['rom_lo', '28c256', { readOnly: true, contents: [...lo] }],
    ['rom_hi', '28c256', { readOnly: true, contents: [...hi] }],
    ['ff1', '74hc74', {}], ['ffdone', '74hc74', {}],
    ['and1', '74hc08', {}], ['and2', '74hc08', {}], ['and3', '74hc08', {}],
    ['or1', '74hc32', {}], ['nor1', '74hc02', {}],
    ['inv1', '74hc04', {}], ['inv2', '74hc04', {}],
    ['pcmux', '74ls157', {}], ['accmux', '74ls157', {}],
    ['iodec', '74hc138', {}], ['wrap', '74hc00', {}],
  ]) addPart(id, kind, params);

  addPart('pixel', 'led', { vf: 2.0, color: 'green' });
  addPart('r_pix', 'resistor', { ohms: 330 });
  addPart('sndbuzz', 'buzzer', { toneHz: 2400 });

  vcc.push(
    ['step', 'loadb'], ['step', 'enp'], ['step', 'ent'],
    ['pc', 'clrb'], ['pc', 'enp'], ['pc', 'ent'],
    ['timer', 'loadb'], ['timer', 'enp'], ['timer', 'ent'], ['timer', 'clrb'],
    ['ff1', '1clr'], ['ff1', '1pre'], ['ff1', '2pre'], ['ff1', '2d'],
    ['ffdone', '1clr'], ['ffdone', '1pre'], ['ffdone', '1d'], ['ffdone', '2clr'], ['ffdone', '2pre'],
    ['rom_lo', 'web'], ['rom_hi', 'web'],
    ['pcmux', '3b'], ['pcmux', '4b'], // vector 0b1100 (high nibble bits 2 and 3)
    ['wrap', '2a'], ['wrap', '2b'], ['wrap', '3a'], ['wrap', '3b'], ['wrap', '4a'], ['wrap', '4b'],
  );
  gnd.push(
    ['acc', 'g1b'], ['acc', 'g2b'], ['acc', 'oe1b'], ['acc', 'oe2b'], ['acc', 'mr'],
    ['pix', 'g1b'], ['pix', 'g2b'], ['pix', 'oe1b'], ['pix', 'oe2b'], ['pix', 'mr'],
    ['snd', 'g1b'], ['snd', 'g2b'], ['snd', 'oe1b'], ['snd', 'oe2b'], ['snd', 'mr'],
    ['retpc', 'g1b'], ['retpc', 'g2b'], ['retpc', 'oe1b'], ['retpc', 'oe2b'], ['retpc', 'mr'],
    ['retacc', 'g1b'], ['retacc', 'g2b'], ['retacc', 'oe1b'], ['retacc', 'oe2b'], ['retacc', 'mr'],
    ['ffdone', '2d'], ['ffdone', '2clk'],
    ['rom_lo', 'ceb'], ['rom_lo', 'oeb'], ['rom_hi', 'ceb'], ['rom_hi', 'oeb'],
    ['iodec', 'b'], ['iodec', 'c'], ['iodec', 'g2ab'], ['iodec', 'g2bb'],
    ['accmux', 'gb'], ['pcmux', 'gb'],
    ['pcmux', '1b'], ['pcmux', '2b'],
    ['inv1', '6a'], ['inv2', '3a'], ['inv2', '4a'], ['inv2', '5a'], ['inv2', '6a'],
    ['nor1', '2a'], ['nor1', '2b'], ['nor1', '3a'], ['nor1', '3b'], ['nor1', '4a'], ['nor1', '4b'],
    ['and3', '2a'], ['and3', '2b'], ['and3', '3a'], ['and3', '3b'], ['and3', '4a'], ['and3', '4b'],
  );
  for (let i = 0; i < 4; i++) gnd.push(['step', `d${i}`], ['timer', `d${i}`]);

  // Clock and step wrap.
  addNet('clock', [['swc', '1b'], ['r_swc_1', 'a'], ['step', 'clk'], ['inv1', '1a'], ['and1', '4a']]);
  addNet('step_clrb', [['wrap', '1y'], ['step', 'clrb']]);
  addNet('sa0', [['step', 'q0'], ['rom_lo', 'a0'], ['rom_hi', 'a0'], ['or1', '4a']]);
  addNet('sa1', [['step', 'q1'], ['rom_lo', 'a1'], ['rom_hi', 'a1'], ['or1', '4b'], ['wrap', '1a']]);
  addNet('sa2', [['step', 'q2'], ['rom_lo', 'a2'], ['rom_hi', 'a2'], ['nor1', '1b'], ['wrap', '1b']]);

  // Control ROM routing.
  addNet('nclk', [['inv1', '1y'], ['and1', '3b'], ['and2', '1b'], ['and2', '2b'], ['and2', '3b'], ['and2', '4b'], ['and3', '1b']]);
  addNet('pc_inc_sig', [['rom_lo', 'd0'], ['or1', '1a']]);
  addNet('acc_we_sig', [['rom_lo', 'd1'], ['and2', '2a']]);
  addNet('io_we_sig', [['rom_lo', 'd2'], ['iodec', 'g1']]);
  addNet('mask_we_sig', [['rom_lo', 'd3'], ['and2', '1a']]);
  addNet('restore_sig', [['rom_lo', 'd4'], ['or1', '2b'], ['or1', '3b'], ['accmux', 's']]);
  addNet('ack_sig', [['rom_lo', 'd5'], ['inv1', '3a']]);
  addNet('port_sig', [['rom_hi', 'd4'], ['iodec', 'a']]);

  // Decoded I/O and register clocks.
  addNet('io0', [['iodec', 'y0b'], ['inv2', '1a']]);
  addNet('io1', [['iodec', 'y1b'], ['inv2', '2a']]);
  addNet('not_io0', [['inv2', '1y'], ['and2', '3a']]);
  addNet('not_io1', [['inv2', '2y'], ['and2', '4a']]);
  addNet('mask_clk', [['and2', '1y'], ['ff1', '1clk']]);
  addNet('acc_clk', [['and2', '2y'], ['acc', 'clk']]);
  addNet('pix_clk', [['and2', '3y'], ['pix', 'clk']]);
  addNet('snd_clk', [['and2', '4y'], ['snd', 'clk']]);

  // Data nibble from control ROM high nibble.
  addNet('data0', [['rom_hi', 'd0'], ['accmux', '1a'], ['pix', 'd0'], ['snd', 'd0'], ['ff1', '1d']]);
  addNet('data1', [['rom_hi', 'd1'], ['accmux', '2a'], ['pix', 'd1'], ['snd', 'd1']]);
  addNet('data2', [['rom_hi', 'd2'], ['accmux', '3a'], ['pix', 'd2'], ['snd', 'd2']]);
  addNet('data3', [['rom_hi', 'd3'], ['accmux', '4a'], ['pix', 'd3'], ['snd', 'd3']]);

  // Mask, pending, timer, interrupt line.
  addNet('maskq', [['ff1', '1q'], ['inv1', '2a']]);
  addNet('not_mask', [['inv1', '2y'], ['and1', '1b']]);
  addNet('pendingq', [['ff1', '2q'], ['and1', '1a']]);
  addNet('not_ack', [['inv1', '3y'], ['ff1', '2clr']]);
  addNet('timer_rco', [['timer', 'rco'], ['ff1', '2clk'], ['ffdone', '1clk']]);
  addNet('timer_done', [['ffdone', '1q'], ['inv1', '4a']]);
  addNet('not_done', [['inv1', '4y'], ['and1', '4b']]);
  addNet('timer_clk', [['and1', '4y'], ['timer', 'clk']]);
  addNet('irq_line', [['and1', '1y'], ...(cutIrq ? [] : [['and1', '2a']])]);
  if (cutIrq) gnd.push(['and1', '2a']);

  addNet('step_lo_or', [['or1', '4y'], ['nor1', '1a']]);
  addNet('step0', [['nor1', '1y'], ['and1', '2b']]);
  addNet('take_irq', [['and1', '2y'], ['and1', '3a'], ['or1', '1b'], ['or1', '3a'], ['pcmux', 's']]);
  addNet('save_clk', [['and1', '3y'], ['retpc', 'clk'], ['retacc', 'clk']]);
  addNet('pc_step_any', [['or1', '1y'], ['or1', '2a']]);
  addNet('pc_clk_req', [['or1', '2y'], ['and3', '1a']]);
  addNet('pc_clk', [['and3', '1y'], ['pc', 'clk']]);
  addNet('pc_load', [['or1', '3y'], ['inv1', '5a']]);
  addNet('pc_loadb', [['inv1', '5y'], ['pc', 'loadb']]);

  // PC, accumulator, saved state and vector mux.
  for (let i = 0; i < 4; i++) {
    addNet(`pcq${i}`, [
      ['pc', `q${i}`], ['retpc', `d${i}`],
      ['rom_lo', `a${i + 3}`], ['rom_hi', `a${i + 3}`],
    ]);
    addNet(`retpcq${i}`, [['retpc', `q${i}`], ['pcmux', `${i + 1}a`]]);
    addNet(`accq${i}`, [['acc', `q${i}`], ['retacc', `d${i}`]]);
    addNet(`retaccq${i}`, [['retacc', `q${i}`], ['accmux', `${i + 1}b`]]);
    addNet(`pc_d${i}`, [['pcmux', `${i + 1}y`], ['pc', `d${i}`]]);
    addNet(`acc_d${i}`, [['accmux', `${i + 1}y`], ['acc', `d${i}`]]);
    addNet(`pixq${i}`, [['pix', `q${i}`], ...(i === 0 ? [['pixel', 'anode']] : [])]);
    addNet(`sndq${i}`, [['snd', `q${i}`], ...(i === 0 ? [['sndbuzz', 'a']] : [])]);
  }
  addNet('led_k', [['pixel', 'cathode'], ['r_pix', 'a']]);
  gnd.push(['r_pix', 'b'], ['sndbuzz', 'b']);
  addNet('net_vcc', vcc);
  addNet('net_gnd', gnd);

  const board = new BoardImpl(5.0);
  board.setNetlist(parts, nets);
  return { board, parts, nets };
}

const bit = (board, net) => ((board.nodeVoltages.get(net) ?? 0) > 2.5 ? 1 : 0);
const nibble = (board, prefix) => [0, 1, 2, 3].reduce((v, i) => v + (bit(board, `${prefix}${i}`) << i), 0);

function steppingMachine(options = {}) {
  const { board } = buildMachine(options);
  let now = 0n;
  const settle = () => {
    now += 100_000n; board.advanceTo(now);
    now += 100_000n; board.advanceTo(now);
  };
  let switches = 0;
  const setClock = (high) => {
    switches = high ? (switches | 1) : (switches & ~1);
    board.setPartParam('swc', 'switches', switches);
    settle();
  };
  const tick = () => { setClock(true); setClock(false); };
  settle();
  const snapshot = () => ({
    pc: nibble(board, 'pcq'),
    acc: nibble(board, 'accq'),
    pix: nibble(board, 'pixq'),
    snd: nibble(board, 'sndq'),
    mask: bit(board, 'maskq'),
    pending: bit(board, 'pendingq'),
    timerDone: bit(board, 'timer_done'),
    irq: bit(board, 'irq_line'),
    take: bit(board, 'take_irq'),
  });
  return { board, tick, snapshot };
}

describe('ENG-09 — interrupts and decoded I/O', () => {
  it('masks a pending timer IRQ, then services it, writes pixel and sound, and restores PC/ACC', () => {
    const m = steppingMachine();
    const events = [];
    let prev = JSON.stringify(m.snapshot());
    for (let t = 1; t <= 72; t++) {
      m.tick();
      const s = m.snapshot();
      const key = JSON.stringify(s);
      if (key !== prev) {
        events.push({ tick: t, ...s });
        prev = key;
      }
    }
    // The timer fires while mask=1: the pending latch sets but the IRQ line
    // stays low and the main stream advances from PC2 through PC5 untouched.
    assert.ok(events.some((e) => e.timerDone === 1 && e.mask === 1 && e.pending === 1 && e.irq === 0 && e.pc >= 2 && e.pc <= 5),
      `masked pending timer event missing: ${JSON.stringify(events.slice(0, 18))}`);
    // Unmasking at PC5 lets the next boundary enter the ISR at vector 12.
    const entry = events.find((e) => e.take === 1);
    assert.ok(entry, 'interrupt entry was never taken after unmask');
    assert.equal(entry.pc, 12, 'entry loads the ISR vector');
    // The ISR acknowledges pending, changes ACC, and writes both I/O ports.
    const isr = events.filter((e) => e.pc >= 12 && e.pc <= 15);
    assert.ok(isr.some((e) => e.pc === 12 && e.pending === 0 && e.acc === 9), 'ISR acks and changes ACC');
    assert.ok(isr.some((e) => e.pc === 13 && e.pix === 1 && e.snd === 0), 'decoded pixel port writes only pixel');
    assert.ok(isr.some((e) => e.pc === 14 && e.pix === 1 && e.snd === 7), 'decoded sound port writes only sound');
    // RETI restores both PC=6 and the pre-interrupt ACC=5.
    const returned = events.find((e) => e.pc === 6 && e.acc === 5 && e.pix === 1 && e.snd === 7 && e.take === 0);
    assert.ok(returned, 'RETI did not restore PC 6 and ACC 5');
    // The interrupted main stream continues past PC6.
    assert.ok(events.some((e) => e.pc === 7 || e.pc === 8), 'main stream did not resume');
    assert.equal(m.board.getWarnings().length, 0);
    // Observable devices: the LED is lit and the active buzzer sounds.
    const final = m.snapshot();
    assert.equal(final.pix, 1);
    assert.equal(final.snd, 7);
    m.board.advanceTo(nowPlus(m.board, 25_000_000n));
    assert.ok(m.board.ledBrightness('pixel') > 0.05, 'pixel LED is visibly lit');
    assert.equal(m.board.buzzerTone('sndbuzz').on, true, 'active buzzer is driven');
  });

  it('a cut interrupt line prevents service even when the timer is pending and unmasked', () => {
    const m = steppingMachine({ cutIrq: true });
    for (let t = 0; t < 72; t++) m.tick();
    const s = m.snapshot();
    assert.equal(s.timerDone, 1, 'the timer still fires');
    assert.equal(s.pending, 1, 'the pending latch still sets');
    assert.equal(s.irq, 1, 'the controller output is high, but the CPU line is cut');
    assert.equal(s.take, 0, 'the cut line never enters the ISR');
    assert.equal(s.pix, 0, 'no pixel write');
    assert.equal(s.snd, 0, 'no sound write');
    assert.ok(s.pc >= 6, `main stream continues without service: PC=${s.pc}`);
    assert.equal(m.board.getWarnings().length, 0);
  });
});

function nowPlus(board, ns) {
  return board.timeNs + ns;
}
