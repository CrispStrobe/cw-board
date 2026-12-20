// ENG-10 · TTL host toolchain and debugger interface.
//
// Exercises the instruction encoding/assembler, T1..T6 microstep boundary
// trace, memory/stack/port/branch traces, breakpoint-before-store debugger
// and the hand-coded CALL/RET calling convention using the same machine.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  TTL_TRACE_SCHEMA, TTL_MICROSTEPS, TTL_OPCODES, TTL_PORTS,
  encodeTtlInstruction, decodeTtlInstruction, assembleTtl,
  TtlMachine, createTtlMachine,
} from '../src/ttl-toolchain.js';

const HAND_CALL_BRANCH = [
  0x12, // 0: LDI 2
  0x31, // 1: SUB 1
  0x7e, // 2: STA 14
  0x97, // 3: JZ 7
  0x58, // 4: CALL 8
  0xb0, // 5: OUT 0 / PIXEL
  0xf0, // 6: HLT
  0x1f, // 7: LDI 15 (skipped)
  0x17, // 8: LDI 7 (subroutine)
  0x60, // 9: RET
];

const SOURCE_CALL_BRANCH = `
  LDI 2         ; acc = 2
  SUB 1         ; acc = 1, zero = 0
  STA 14        ; memory[14] = 1
  JZ skip       ; not taken
  CALL sub      ; push return PC 5, jump to 8
  OUT pixel     ; port 0 = 7
  HLT
skip:
  LDI 15
sub:
  LDI 7
  RET
`;

const HAND_TAKEN_BRANCH = [
  0x11, // 0: LDI 1
  0x31, // 1: SUB 1
  0x94, // 2: JZ 4
  0x19, // 3: LDI 9 (skipped)
  0x4e, // 4: LDA 14
  0xb1, // 5: OUT 1 / SOUND
  0xf0, // 6: HLT
];

const SOURCE_TAKEN_BRANCH = `
  LDI 1
  SUB 1
  JZ done
  LDI 9
done:
  LDA 14
  OUT sound
  HLT
`;

describe('ENG-10 — TTL toolchain and debugger interface', () => {
  it('encodes instructions as opcode high nibble and 4-bit operand low nibble', () => {
    assert.equal(TTL_OPCODES.CALL, 0x5);
    assert.equal(TTL_OPCODES.RET, 0x6);
    assert.equal(encodeTtlInstruction('LDI', 2), 0x12);
    assert.equal(encodeTtlInstruction('CALL', 8), 0x58);
    assert.equal(encodeTtlInstruction('RET'), 0x60);
    assert.equal(encodeTtlInstruction('OUT', TTL_PORTS.SOUND), 0xb1);
    assert.deepEqual(decodeTtlInstruction(0x97), {
      byte: 0x97, opcode: 9, operand: 7, mnemonic: 'JZ', recognized: true,
    });
    assert.throws(() => encodeTtlInstruction('MOV', 1), /unknown TTL instruction/);
    assert.throws(() => encodeTtlInstruction('LDI', 16), /4-bit/);
    assert.throws(() => encodeTtlInstruction('RET', 1), /takes no operand/);
    assert.equal(TTL_TRACE_SCHEMA, 'ttl.micro-trace.v1');
    assert.deepEqual(TTL_MICROSTEPS, ['T1', 'T2', 'T3', 'T4', 'T5', 'T6']);
  });

  it('hand-encoded and assembled programs agree on stack, branch, memory and port traces', () => {
    const assembled = assembleTtl(SOURCE_CALL_BRANCH);
    assert.deepEqual([...assembled.bytes], HAND_CALL_BRANCH);
    assert.deepEqual(assembled.labels, { skip: 7, sub: 8 });

    const hand = createTtlMachine({ program: HAND_CALL_BRANCH });
    const fromAsm = createTtlMachine({ source: SOURCE_CALL_BRANCH });
    assert.deepEqual(hand.run(), { reason: 'halt', pc: 7, executed: 9 });
    assert.deepEqual(fromAsm.run(), { reason: 'halt', pc: 7, executed: 9 });

    for (const method of ['microstepTrace', 'stackTrace', 'branchTrace', 'memoryTrace', 'portTrace']) {
      assert.deepEqual(hand[method](), fromAsm[method](), `${method} differ`);
    }
    assert.deepEqual(hand.inspect(), fromAsm.inspect());
    assert.deepEqual(fromAsm.stackTrace().map((e) => ({
      kind: e.stack.kind, address: e.stack.address, value: e.stack.value, sp: e.stack.sp,
    })), [
      { kind: 'push', address: 0, value: 5, sp: 15 },
      { kind: 'pop', address: 0, value: 5, sp: 0 },
    ]);
    assert.deepEqual(fromAsm.branchTrace().map((e) => e.branch), [
      { kind: 'jz', from: 3, target: 7, to: 4, taken: false },
      { kind: 'call', from: 4, target: 8, to: 8, taken: true },
      { kind: 'ret', from: 9, target: 5, to: 5, taken: true },
    ]);
    assert.equal(fromAsm.memoryTrace().filter((e) => e.memory.kind === 'write').length, 1);
    assert.deepEqual(fromAsm.memoryTrace().find((e) => e.memory.kind === 'write').memory, {
      kind: 'write', address: 14, value: 1,
    });
    assert.deepEqual(fromAsm.portTrace().map((e) => ({ port: e.port.port, value: e.port.value })), [
      { port: 0, value: 7 },
    ]);
    assert.equal(fromAsm.acc, 7);
    assert.equal(fromAsm.sp, 0);
  });

  it('branch-taken path assembles identically and records both branch outcomes across programs', () => {
    assert.deepEqual([...assembleTtl(SOURCE_TAKEN_BRANCH).bytes], HAND_TAKEN_BRANCH);
    const taken = new TtlMachine({ program: HAND_TAKEN_BRANCH, memory: { 14: 0x5 } });
    const run = taken.run();
    assert.equal(run.reason, 'halt');
    assert.equal(taken.acc, 5);
    assert.equal(taken.readPort(TTL_PORTS.SOUND), 5);
    assert.deepEqual(taken.branchTrace().map((e) => e.branch), [
      { kind: 'jz', from: 2, target: 4, to: 4, taken: true },
    ]);

    const notTaken = new TtlMachine({ program: HAND_CALL_BRANCH });
    notTaken.run();
    assert.equal(notTaken.branchTrace()[0].branch.taken, false);
  });

  it('emits six microstep boundaries per instruction', () => {
    const m = new TtlMachine({ program: [0x15, 0xf0] }); // LDI 5; HLT
    for (let i = 0; i < 6; i++) {
      const entry = m.stepMicro();
      assert.equal(entry.microstep, TTL_MICROSTEPS[i]);
      assert.equal(entry.schema, TTL_TRACE_SCHEMA);
    }
    assert.equal(m.microstep, 0);
    assert.equal(m.acc, 5);
    assert.equal(m.stepInstruction(), true);
    assert.equal(m.halted, true);
    assert.equal(m.microstepTrace().length, 12);
    const counts = new Map();
    for (const entry of m.microstepTrace()) {
      counts.set(entry.microstep, (counts.get(entry.microstep) ?? 0) + 1);
    }
    for (const step of TTL_MICROSTEPS) assert.equal(counts.get(step), 2, `${step} count`);
  });

  it('a breakpoint stops before a store and single-step then commits it', () => {
    const m = new TtlMachine({ program: HAND_CALL_BRANCH });
    m.setBreakpoint(2); // STA 14
    assert.deepEqual(m.run(), { reason: 'breakpoint', pc: 2, executed: 2 });
    assert.equal(m.microstep, 0, 'stopped at an instruction boundary before T1');
    assert.equal(m.readMemory(14), 0, 'store has not happened');
    assert.equal(m.memoryTrace().filter((e) => e.memory.kind === 'write').length, 0);
    assert.equal(m.acc, 1);
    assert.equal(m.stepInstruction(), true);
    assert.equal(m.readMemory(14), 1, 'store commits on the next instruction');
    assert.equal(m.memoryTrace().filter((e) => e.memory.kind === 'write').length, 1);
    m.clearBreakpoint(2);
    assert.equal(m.run().reason, 'halt');
    assert.equal(m.readPort(0), 7);
  });

  it('inspection returns independent copies and leaves machine state unchanged', () => {
    const m = new TtlMachine({ program: HAND_CALL_BRANCH });
    m.stepInstruction();
    m.stepInstruction();
    const beforeText = JSON.stringify(m.inspect());
    const beforeMicro = m.microstepTrace().length;
    const snap = m.inspect();
    m.readMemory(0);
    m.readPort(0);
    m.microstepTrace();
    m.memoryTrace();
    m.stackTrace();
    m.branchTrace();
    m.portTrace();
    assert.equal(JSON.stringify(m.inspect()), beforeText, 'read-only inspection changed state');
    assert.equal(m.microstepTrace().length, beforeMicro);
    // Mutating the returned snapshot must not reach the live machine.
    snap.memory[0] = 0xaa;
    snap.stack[0] = 0xbb;
    snap.ports[0] = 9;
    snap.flags.zero = true;
    snap.breakpoints.push(5);
    const traceCopy = m.memoryTrace();
    if (traceCopy[0]?.memory) traceCopy[0].memory.value = 0xff;
    assert.equal(JSON.stringify(m.inspect()), beforeText, 'mutating a copy changed live machine');
    assert.notEqual(m.readMemory(0), 0xaa);
    assert.notEqual(m.readPort(0), 9);
  });

  it('a hand-coded subroutine returns through RET with SP restored and ACC as its result', () => {
    const m = new TtlMachine({ program: HAND_CALL_BRANCH });
    const result = m.run();
    assert.equal(result.reason, 'halt');
    assert.equal(m.sp, 0, 'stack depth restored to entry depth');
    assert.equal(m.acc, 7, 'accumulator carries the subroutine return value');
    assert.equal(m.readMemory(14), 1, 'caller store remains');
    assert.equal(m.readPort(TTL_PORTS.PIXEL), 7, 'caller consumed returned ACC');
    const trace = m.microstepTrace();
    const call = trace.find((e) => e.mnemonic === 'CALL' && e.action === 'branch');
    const ret = trace.find((e) => e.mnemonic === 'RET' && e.action === 'branch');
    assert.equal(call.branch.from, 4);
    assert.equal(call.branch.to, 8);
    assert.equal(ret.branch.from, 9);
    assert.equal(ret.branch.to, 5, 'returns to the instruction after CALL');
    // The returned trace is reusable plain JSON for TTL-07 consumers.
    assert.doesNotThrow(() => JSON.stringify(m.microstepTrace()));
  });
});
