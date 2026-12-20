import test from 'node:test';
import assert from 'node:assert/strict';
import {BoardImpl} from '../src/board.js';
import {getDevice} from '../src/devices.js';
import {registerAllDevices} from '../src/register-all.js';

registerAllDevices();

const PROGRAM = [
  0x3e, 0x11,        // MVI A,$11
  0x32, 0x00, 0x20,  // STA $2000
  0x3e, 0x22,        // MVI A,$22
  0x32, 0x01, 0x20,  // STA $2001
  0x32, 0x00, 0x80,  // STA $8000 (outside the selected SRAM range)
  0x3a, 0x01, 0x20,  // LDA $2001
  0xfe, 0x22,        // CPI $22
  0xc2, 0x19, 0x00,  // JNZ $0019 (halt with OUT0 dark)
  0x3e, 0x01,        // MVI A,$01
  0xd3, 0x42,        // OUT $42 (light OUT0)
  0x76              // HLT
];

function bench(program = PROGRAM) {
  const part = (id, kind, params = {}) => ({id, kind, params, terminals: getDevice(kind)?.terminals ?? ['a', 'b']});
  const net = (id, ...pins) => ({id, terminals: pins.map(pin => {
    const [part, terminal] = pin.split('.');
    return {part, terminal};
  })});
  const parts = [
    part('cpu', 'i8085-bus-trainer'),
    part('latch', '74hc373'), part('ram', '62256', {contents: program}),
    part('decode', '74hc32'), part('link', 'switch', {closed: true}),
    part('run', 'switch'), part('rst75', 'switch'), part('trap', 'switch'), part('bias', 'resistor', {ohms: 33000})
  ];
  const nets = [
    net('VCC', 'cpu.5v', 'latch.vcc', 'ram.vcc', 'decode.vcc', 'run.a', 'rst75.a', 'trap.a'),
    net('GND', 'cpu.gnd', 'latch.gnd', 'latch.oeb', 'ram.gnd', 'decode.gnd',
      'decode.2a', 'decode.2b', 'decode.3a', 'decode.3b', 'decode.4a', 'decode.4b', 'bias.b'),
    net('run', 'run.b', 'cpu.RUN'),
    net('rst75', 'rst75.b', 'cpu.RST75'),
    net('trap', 'trap.b', 'cpu.TRAP'),
    net('ALE', 'cpu.ALE', 'link.a'),
    net('LE', 'link.b', 'latch.le', 'bias.a'),
    net('read', 'cpu.RDb', 'ram.oeb'),
    net('write', 'cpu.WRb', 'ram.web'),
    net('IO', 'cpu.IOM', 'decode.1a'),
    net('A15', 'cpu.A15', 'decode.1b'),
    net('SRAM select', 'decode.1y', 'ram.csb')
  ];
  for (let bit = 0; bit < 8; bit++) {
    nets.push(net('AD' + bit, 'cpu.AD' + bit, 'latch.d' + bit, 'ram.d' + bit));
    nets.push(net('A' + bit, 'latch.q' + bit, 'ram.a' + bit, 'cpu.LA' + bit));
  }
  for (let bit = 8; bit < 15; bit++) nets.push(net('A' + bit, 'cpu.A' + bit, 'ram.a' + bit));
  const board = new BoardImpl(5);
  board.setNetlist(parts, nets);
  return board;
}

function advanceBench(board, until, observe = () => {}) {
  const cpu = board.getDeviceState('cpu');
  const end = board.getTime() + until;
  while (cpu._wakeNs !== null && cpu._wakeNs <= end) {
    const next = cpu._wakeNs;
    assert.ok(next > board.getTime(), 'bus event moves board time forward');
    board.advanceTo(next);
    observe(cpu, board);
  }
  board.advanceTo(end);
  return cpu.machine;
}

test('8085 fetches, writes and reads the placed SRAM through the placed 373', () => {
  const board = bench();
  const ram = board.getDeviceState('ram').mem;
  board.setControl('run', 1);
  let sawWrite = false;
  const cpu = advanceBench(board, 1_000_000_000n, state => {
    const {phase, request} = state;
    if (phase === 'address') assert.ok(board.nodeVoltage('ALE') > 4);
    if (phase !== 'strobe') return;
    assert.ok(board.nodeVoltage('ALE') < 0.1);
    const reading = board.nodeVoltage('read') < 0.1;
    const writing = board.nodeVoltage('write') < 0.1;
    assert.notEqual(reading, writing, 'only one strobe is asserted');
    const selected = board.nodeVoltage('SRAM select') < 0.1;
    assert.equal(selected, request.kind === 'mem' && request.address < 0x8000);
    if (writing && request.address === 0x2001) {
      sawWrite = true;
      assert.equal(ram[0x2001], 0, 'write waits for the trailing edge');
      assert.ok(board.nodeVoltage('AD1') > 4, 'AD carries bit 1 of the write byte');
      assert.ok(board.nodeVoltage('A0') > 4, 'latched A0 holds while AD0 switches to data');
    }
  });
  assert.equal(sawWrite, true);
  assert.equal(cpu.fault, null);
  assert.equal(cpu.halted, true);
  assert.deepEqual(Array.from(ram.subarray(0x2000, 0x2002)), [0x11, 0x22]);
  assert.equal(ram[0x0000], PROGRAM[0], 'A15 prevents an out-of-range write from aliasing');
  assert.equal(ram[0x0042], 0, 'IO/M prevents a port write from selecting SRAM');
  assert.equal(cpu.mem[0x2001], 0, 'the CPU-local store did not receive any external write');
  assert.deepEqual(cpu.ioWrites.map(({port, value}) => [port, value]), [[0x42, 1]]);
});

test('opening the wired ALE link leaves LE low and stops the SRAM demo reaching its stores', () => {
  const board = bench();
  board.setControl('link', 0);
  board.setControl('run', 1);
  const cpu = advanceBench(board, 1_000_000_000n);
  assert.equal(board.getDeviceState('latch').reg, 0);
  assert.ok(cpu.busTrace.length > 10);
  assert.ok(cpu.busTrace.some(trace => trace.intended !== trace.address));
  assert.ok(cpu.busTrace.every(trace => trace.latchedLow === 0));
  assert.equal(board.getDeviceState('ram').mem[0x2001], 0);
  assert.equal(cpu.ioWrites.length, 0);
});

test('changing the instruction rate cannot shorten an in-flight bus transfer', () => {
  const board = bench();
  board.setControl('run', 1);
  const state = board.getDeviceState('cpu');
  for (let n = 0; n < 8 && state.phase !== 'release'; n++) board.advanceTo(state._wakeNs);
  assert.equal(state.phase, 'release');
  const release = state._wakeNs;
  board.setPartParam('cpu', 'instructionHz', 1000);
  assert.equal(state._wakeNs, release);
  board.advanceTo(release);
  const cpu = advanceBench(board, 1_000_000_000n);
  assert.equal(cpu.halted, true);
  assert.equal(cpu.fault, null);
  assert.equal(board.getDeviceState('ram').mem[0x2001], 0x22);
});

test('opening ALE after latching a nonzero byte preserves that stale address', () => {
  const board = bench();
  board.setControl('run', 1);
  const state = board.getDeviceState('cpu');
  const latch = board.getDeviceState('latch');
  for (let n = 0; n < 12 && !(state.phase === 'hold' && latch.reg === 1); n++) board.advanceTo(state._wakeNs);
  assert.equal(state.phase, 'hold');
  assert.equal(latch.reg, 1);
  board.setControl('link', 0);
  const cpu = advanceBench(board, 300_000_000n);
  assert.equal(latch.reg, 1);
  assert.ok(cpu.busTrace.length > 3);
  assert.ok(cpu.busTrace.slice(1).every(transfer => transfer.latchedLow === 1));
  assert.equal(board.getDeviceState('ram').mem[0x2001], 0);
});


test('an interrupt wakes HLT and pushes the next PC into the placed SRAM', () => {
  for (const [enable, switchId, vector, data] of [[true, 'rst75', 0x3c, 0x75], [false, 'trap', 0x24, 0x24]]) {
    const program = new Uint8Array(0x48);
    // LXI SP,$7000; EI or DI; HLT; JMP $0003
    program.set([0x31, 0x00, 0x70, enable ? 0xfb : 0xf3, 0x76, 0xc3, 0x03, 0x00]);
    // Service the interrupt, store its marker and return.
    program.set([0x3e, data, 0x32, 0x02, 0x20, 0xc9], vector);
    const board = bench([...program]);
    const ram = board.getDeviceState('ram').mem;
    board.setControl('run', 1);
    const cpu = advanceBench(board, 180_000_000n);
    assert.equal(cpu.halted, true);
    assert.equal(cpu.pc, 5);
    assert.equal(board.getDeviceState('cpu')._wakeNs, null);
    if (!enable) {
      board.setControl('rst75', 1);
      advanceBench(board, 100_000_000n);
      assert.equal(cpu.interruptLog.length, 0);
    }
    board.setControl(switchId, 1);
    advanceBench(board, 350_000_000n);
    assert.deepEqual(cpu.interruptLog.map(({kind, vector, from}) => [kind, vector, from]), [[switchId, vector, 5]]);
    assert.ok(cpu.busTrace.some(transfer => transfer.fetch && transfer.address === vector));
    assert.deepEqual([...ram.slice(0x6ffe, 0x7000)], [5, 0]);
    assert.equal(ram[0x2002], data);
    assert.equal(cpu.sp, 0x7000);
    assert.equal(cpu.pc, 5);
    assert.equal(cpu.halted, true);
  }
});
