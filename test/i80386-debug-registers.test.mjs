import assert from 'node:assert/strict';
import test from 'node:test';
import I80386, {I80386Fault, UnsupportedI80386} from '../src/experimental/i80386.js';

const fixture = bytes => {
  const mem = new Uint8Array(32);
  mem.set(bytes);
  return new I80386({read: address => mem[address] ?? 0,
    fetch: address => mem[address] ?? 0});
};

test('80386 MOV DR transfers full-width values and resets the debug bank', () => {
  const cpu = fixture([0x0f, 0x23, 0xc0, 0x0f, 0x21, 0xc3]);
  cpu.eax = 0x12345678;
  cpu.step(); // MOV DR0,EAX
  cpu.eax = 0;
  cpu.step(); // MOV EBX,DR0
  assert.equal(cpu.ebx, 0x12345678);
  cpu.reset();
  assert.equal(cpu._debugRegisters[0], 0);
});

test('80386 MOV DR refuses memory forms, reserved registers, and nonzero CPL', () => {
  for (const [bytes, vector] of [
    [[0x0f, 0x21, 0x00], 6], // memory operand
    [[0x0f, 0x21, 0xe0], 6], // reserved DR4
  ]) {
    const cpu = fixture(bytes);
    assert.throws(() => cpu.step(), error => error instanceof I80386Fault && error.vector === vector);
    assert.equal(cpu.eip, 0);
  }
  const user = fixture([0x0f, 0x21, 0xc0]);
  user.cr0 = 1;
  user.cs = 3;
  assert.throws(() => user.step(), error => error instanceof I80386Fault && error.vector === 13);
  assert.equal(user.eip, 0);
});

test('the ordinary profile refuses to enable hardware breakpoints', () => {
  const cpu = fixture([0x0f, 0x23, 0xf8]); // MOV DR7,EAX
  cpu.eax = 1;
  assert.throws(() => cpu.step(), UnsupportedI80386);
  assert.equal(cpu.eip, 0);
  assert.equal(cpu._debugRegisters[7], 0);
  cpu.eax = 0;
  cpu.step();
  assert.equal(cpu._debugRegisters[7], 0);
});

// Real mode: code at 1000h, the handler of vector 1 at 2000h, data at 3000h.
const debugged = (bytes, {dr = [], dr7 = 0, ...registers} = {}) => {
  const mem = new Uint8Array(0x10000);
  mem.set(bytes, 0x1000);
  mem.set([0x00, 0x20, 0, 0], 4);
  const cpu = new I80386({read: address => mem[address] ?? 0, fetch: address => mem[address] ?? 0,
    write: (address, value) => { mem[address] = value; }}, {cpuProfile: 'strict386', deliverFaults: true});
  Object.assign(cpu, {eip: 0x1000, esp: 0x8000, ebx: 0x3000, ...registers});
  dr.forEach((address, n) => { cpu._debugRegisters[n] = address; });
  cpu._debugRegisters[7] = dr7;
  // The address to which the handler would return, or null outside it.
  const returnsTo = () => cpu.eip === 0x2000 ? mem[cpu.sp] | mem[cpu.sp + 1] << 8 : null;
  return {cpu, mem, returnsTo};
};
const rw = (n, access, length) => (access | (length - 1) << 2) << (16 + 4 * n);

test('an execution breakpoint is a fault before its instruction, and RF passes it once', () => {
  const {cpu, returnsTo} = debugged([0x90, 0x40, 0x40], {dr: [0x1001], dr7: 1});
  cpu.step();
  assert.equal(returnsTo(), null);
  cpu.step();
  assert.equal(returnsTo(), 0x1001);
  assert.equal(cpu.eax, 0);
  assert.equal(cpu._debugRegisters[6], 1);
  Object.assign(cpu, {eip: 0x1001, eflags: 0x10002});
  cpu.step();
  assert.equal(cpu.eax, 1);
  assert.equal(cpu.eflags & 0x10000, 0);
});

test('the instruction after a load of SS takes no breakpoint', () => {
  const {cpu, returnsTo} = debugged([0x8e, 0xd0, 0x41, 0x41], {dr: [0x1002, 0x1003], dr7: 5}); // MOV SS,AX; INC CX
  cpu.step();
  cpu.step();
  assert.equal(cpu.ecx, 1);
  cpu.step();
  assert.equal(returnsTo(), 0x1003);
  assert.equal(cpu._debugRegisters[6], 2);
});

test('data breakpoints follow the examples of the 80386 manual', () => {
  const dr = [0xa001, 0xa002, 0xb002, 0xc000], dr7 = 0xff | rw(0, 3, 1) | rw(1, 3, 1) | rw(2, 3, 2) | rw(3, 3, 4);
  for (const [address, bytes, hits] of [
    [0xa001, 1, 1], [0xa002, 1, 2], [0xa001, 2, 3], [0xa002, 2, 2], [0xb002, 2, 4], [0xb001, 4, 4],
    [0xc000, 4, 8], [0xc001, 2, 8], [0xc003, 1, 8],
    [0xa000, 1, 0], [0xa003, 4, 0], [0xb000, 2, 0], [0xc004, 4, 0]
  ]) for (const store of [2, 0]) {
    const code = {1: [0x8a - store, 0x07], 2: [0x8b - store, 0x07], 4: [0x66, 0x8b - store, 0x07]}[bytes]; // MOV with [BX]
    const {cpu, returnsTo} = debugged(code, {dr, dr7, ebx: address});
    cpu.step();
    const at = `${address.toString(16)} ${bytes}`;
    assert.equal(cpu._debugRegisters[6], hits, at);
    // It is a trap: the handler returns behind the instruction.
    assert.equal(returnsTo(), hits ? 0x1000 + code.length : null, at);
  }
});

test('a write breakpoint ignores reads, and a disabled one only adds its bit', () => {
  const dr = [0x3000, 0x3000];
  const read = debugged([0x8b, 0x07], {dr, dr7: 1 | rw(0, 1, 2) | rw(1, 3, 2)});
  read.cpu.step();
  assert.equal(read.returnsTo(), null);
  assert.equal(read.cpu._debugRegisters[6], 0);
  const write = debugged([0x89, 0x07], {dr, dr7: 1 | rw(0, 1, 2) | rw(1, 3, 2), eax: 0x1234});
  write.cpu.step();
  assert.equal(write.returnsTo(), 0x1002);
  assert.equal(write.mem[0x3000], 0x34);
  assert.equal(write.cpu._debugRegisters[6], 3);
});

test('REP stops after the iteration which meets a data breakpoint and then goes on', () => {
  const {cpu, mem, returnsTo} = debugged([0xf3, 0xaa], {dr: [0x3001], dr7: 1 | rw(0, 1, 1), edi: 0x3000, ecx: 3, eax: 0xaa});
  while (returnsTo() === null) cpu.step();
  assert.equal(returnsTo(), 0x1000);
  assert.deepEqual([cpu.ecx, cpu.edi, mem[0x3001], mem[0x3002]], [1, 0x3002, 0xaa, 0]);
  Object.assign(cpu, {eip: 0x1000});
  while (cpu.eip === 0x1000) cpu.step();
  assert.deepEqual([cpu.ecx, mem[0x3002], cpu.eip], [0, 0xaa, 0x1002]);
});

test('RF covers every iteration of a REP instruction', () => {
  const {cpu} = debugged([0xf3, 0xaa], {dr: [0x1000], dr7: 1, edi: 0x3000, ecx: 3, eflags: 0x10002});
  while (cpu.eip === 0x1000) cpu.step();
  assert.deepEqual([cpu.eip, cpu.ecx, cpu.eflags & 0x10000], [0x1002, 0, 0]);
});

test('single steps report BS with the breakpoints of the same instruction', () => {
  const {cpu, returnsTo} = debugged([0x8b, 0x07], {dr: [0x3000], dr7: 1 | rw(0, 3, 2), eflags: 0x102});
  cpu.step();
  assert.equal(returnsTo(), 0x1002);
  assert.equal(cpu._debugRegisters[6], 0x4001);
});

test('DR7.GD guards the debug registers until its handler starts', () => {
  const {cpu, returnsTo} = debugged([0x0f, 0x21, 0xc0], {dr7: 0x2000});
  cpu.step();
  assert.equal(returnsTo(), 0x1000);
  assert.equal(cpu._debugRegisters[6], 0x2000);
  assert.equal(cpu._debugRegisters[7], 0);
});

test('opcode F1 is a trap through vector 1 which leaves DR6 alone', () => {
  const {cpu, returnsTo} = debugged([0xf1]);
  cpu.step();
  assert.equal(returnsTo(), 0x1001);
  assert.equal(cpu._debugRegisters[6], 0);
});

test('a task switch ends the local breakpoints, and the T bit traps before the new task', () => {
  const mem = new Uint8Array(0x10000);
  const put = (address, value, size = 4) => { for (let i = 0; i < size; i++) mem[address + i] = value >>> (8 * i); };
  const segment = (index, base, access, limit = 0xffff, flags = 0) => {
    put(0x100 + 8 * index, (limit & 0xffff) | (base & 0xffff) << 16);
    put(0x104 + 8 * index, (base >>> 16) & 255 | access << 8 | flags << 20 | base & 0xff000000);
  };
  segment(1, 0, 0x9a, 0xffff, 4);
  segment(2, 0, 0x92, 0xffff, 4);
  segment(3, 0x400, 0x8b, 0x67);
  segment(4, 0x500, 0x89, 0x67);
  put(0x208, 8 << 16 | 0x2000);
  put(0x20c, 0x8e00);
  for (const [offset, value] of [[0x20, 0x1800], [0x24, 2], [0x38, 0x9000], [0x48, 16], [0x4c, 8], [0x50, 16],
    [0x54, 16], [0x58, 16], [0x5c, 16], [0x64, 1]]) put(0x500 + offset, value);
  mem.set([0xea, 0, 0, 0, 0, 0x20, 0], 0x1000); // JMP 0020:0
  const cpu = new I80386({read: address => mem[address] ?? 0, fetch: address => mem[address] ?? 0,
    write: (address, value) => { mem[address] = value; }}, {cpuProfile: 'strict386', deliverFaults: true});
  const flat = {base: 0, limit: 0xffff, default32: true, present: true, readable: true, writable: true, access: 0x93};
  Object.assign(cpu, {cr0: 1, cs: 8, ss: 16, ds: 16, eip: 0x1000, esp: 0x8000,
    gdtr: {base: 0x100, limit: 0x27}, idtr: {base: 0x200, limit: 0xf},
    tr: {selector: 24, base: 0x400, limit: 0x67, present: true, type: 11}});
  cpu.segmentCaches[1] = {...flat, code: true, writable: false, access: 0x9b};
  cpu.segmentCaches[2] = cpu.segmentCaches[3] = flat;
  cpu._debugRegisters[0] = 0x7000;
  cpu._debugRegisters[7] = 0x303;
  cpu.step();
  assert.equal(cpu.tr.selector, 0x20);
  assert.equal(cpu.eip, 0x2000);
  assert.equal(mem[cpu.esp] | mem[cpu.esp + 1] << 8, 0x1800);
  assert.equal(cpu._debugRegisters[6], 0x8000);
  assert.equal(cpu._debugRegisters[7], 0x202);
});
