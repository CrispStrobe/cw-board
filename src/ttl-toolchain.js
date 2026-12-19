/**
 * ENG-10 · Host toolchain and debugger interface for the 4-bit microcoded
 * TTL machine.
 *
 * Instruction encoding is one byte: high nibble = opcode, low nibble =
 * operand/address/port (0..15). Programs and data share 16 bytes of memory,
 * the stack is 16 nibbles (full-descending like the wired ENG-07 fixture),
 * and every instruction has six explicit microstep boundaries T1..T6:
 *
 *   T1 fetch     read memory[PC] into IR
 *   T2 pc-inc    PC = (PC + 1) & 0xf
 *   T3 decode    opcode/operand available to control
 *   T4 execute   ALU/load/store/stack/port primary action
 *   T5 transfer  CALL/RET/JMP/JZ/JC load PC (conditional branch records both)
 *   T6 complete  instruction boundary; cycle advances
 *
 * Calling convention for hand-coded subroutines:
 *   - CALL pushes the return PC (the instruction following CALL) at stack[SP]
 *     then decrements SP; RET increments SP then pops PC.
 *   - A subroutine returns via RET and leaves SP at its entry depth.
 *   - The accumulator carries the single return value; flags are
 *     caller-clobbered; ports and memory are explicit side effects.
 *
 * The trace schema is intentionally plain JSON-compatible objects so TTL-07
 * (and the host debugger/compiler) can consume the same microstep, memory,
 * stack, port and branch traces.
 *
 * @module cw-board/ttl-toolchain
 */

export const TTL_TRACE_SCHEMA = 'ttl.micro-trace.v1';
export const TTL_MICROSTEPS = Object.freeze(['T1', 'T2', 'T3', 'T4', 'T5', 'T6']);
export const TTL_MEMORY_SIZE = 16;
export const TTL_STACK_DEPTH = 16;

export const TTL_OPCODES = Object.freeze({
  NOP: 0x0,
  LDI: 0x1,
  ADD: 0x2,
  SUB: 0x3,
  LDA: 0x4,
  CALL: 0x5,
  RET: 0x6,
  STA: 0x7,
  JMP: 0x8,
  JZ: 0x9,
  JC: 0xa,
  OUT: 0xb,
  HLT: 0xf,
});

export const TTL_OPCODE_NAMES = Object.freeze(Object.fromEntries(
  Object.entries(TTL_OPCODES).map(([name, code]) => [code, name]),
));

export const TTL_PORTS = Object.freeze({ PIXEL: 0, SOUND: 1 });

const NO_OPERAND = new Set(['NOP', 'RET', 'HLT']);

function parseNumber(text) {
  const t = String(text).trim();
  if (/^0x[0-9a-f]+$/i.test(t)) return Number.parseInt(t.slice(2), 16);
  if (/^\$[0-9a-f]+$/i.test(t)) return Number.parseInt(t.slice(1), 16);
  if (/^0b[01]+$/i.test(t)) return Number.parseInt(t.slice(2), 2);
  if (/^[0-9]+$/.test(t)) return Number.parseInt(t, 10);
  return null;
}

/** Encode one instruction byte (opcode high nibble, operand low nibble). */
export function encodeTtlInstruction(mnemonic, operand = 0) {
  const name = String(mnemonic).trim().toUpperCase();
  const opcode = TTL_OPCODES[name];
  if (opcode === undefined) throw new Error(`unknown TTL instruction ${mnemonic}`);
  if (NO_OPERAND.has(name) && operand !== 0 && operand !== '0') {
    throw new Error(`${name} takes no operand`);
  }
  const value = Number(operand);
  if (!Number.isInteger(value) || value < 0 || value > 0xf) {
    throw new Error(`TTL operand ${operand} is not a 4-bit value`);
  }
  return ((opcode << 4) | value) & 0xff;
}

/** Decode a byte into its opcode/mnemonic/operand fields. */
export function decodeTtlInstruction(byte) {
  const value = Number(byte) & 0xff;
  const opcode = (value >> 4) & 0xf;
  return {
    byte: value,
    opcode,
    operand: value & 0xf,
    mnemonic: TTL_OPCODE_NAMES[opcode] ?? null,
    recognized: TTL_OPCODE_NAMES[opcode] !== undefined,
  };
}

/**
 * Assemble a small TTL program.
 * Syntax: one instruction per line, `name:` labels, `;`/`#` comments,
 * decimal/0x/$/0b operands, port aliases PIXEL/SOUND for OUT.
 *
 * @returns {{ bytes: Uint8Array, labels: Record<string, number> }}
 */
export function assembleTtl(source) {
  const lines = String(source).split(/\r?\n/);
  const labels = Object.create(null);
  const instructions = [];
  let address = 0;

  for (const raw of lines) {
    let line = raw.replace(/[;#].*$/, '').trim();
    if (!line) continue;
    while (true) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
      if (!m) break;
      if (m[1] in labels) throw new Error(`duplicate TTL label ${m[1]}`);
      labels[m[1]] = address;
      line = m[2].trim();
      if (!line) break;
    }
    if (!line) continue;
    if (/^\.org\b/i.test(line)) {
      const arg = line.split(/\s+/)[1];
      const value = parseNumber(arg);
      if (value === null || value < 0 || value >= TTL_MEMORY_SIZE) {
        throw new Error(`invalid .org address ${arg}`);
      }
      address = value;
      continue;
    }
    const [token, arg, ...rest] = line.split(/\s+/);
    const name = token.toUpperCase();
    if (TTL_OPCODES[name] === undefined) throw new Error(`unknown TTL instruction ${token}`);
    if (rest.length) throw new Error(`unexpected tokens after ${token}`);
    if (NO_OPERAND.has(name)) {
      if (arg !== undefined) throw new Error(`${name} takes no operand`);
      if (address >= TTL_MEMORY_SIZE) throw new Error('TTL program exceeds 16 bytes');
      instructions.push({ address, name, operand: 0 });
      address++;
      continue;
    }
    if (arg === undefined) throw new Error(`${name} needs an operand`);
    let operand = null;
    if (name === 'OUT' && /^(pixel|sound)$/i.test(arg)) {
      operand = TTL_PORTS[arg.toUpperCase()];
    } else {
      operand = parseNumber(arg);
    }
    if (operand === null) {
      // Label reference, resolved after the first pass.
      instructions.push({ address, name, operandLabel: arg });
    } else {
      if (operand < 0 || operand > 0xf) throw new Error(`operand ${arg} is not 4-bit`);
      instructions.push({ address, name, operand });
    }
    if (address >= TTL_MEMORY_SIZE) throw new Error('TTL program exceeds 16 bytes');
    address++;
  }

  const bytes = new Uint8Array(address);
  for (const ins of instructions) {
    let operand = ins.operand ?? 0;
    if (ins.operandLabel !== undefined) {
      if (!(ins.operandLabel in labels)) throw new Error(`unknown TTL label ${ins.operandLabel}`);
      operand = labels[ins.operandLabel];
    }
    bytes[ins.address] = encodeTtlInstruction(ins.name, operand);
  }
  return { bytes, labels: { ...labels } };
}

function cloneTraceEntry(entry) {
  return { ...entry };
}

export class TtlMachine {
  /**
   * @param {object} [options]
   * @param {string} [options.source] assembly source
   * @param {ArrayLike<number>} [options.program] pre-encoded bytes
   * @param {ArrayLike<number>|Record<number, number>} [options.memory] initial memory
   * @param {ArrayLike<number>} [options.stack] initial stack nibbles
   * @param {Record<string, number>} [options.ports] initial output ports
   * @param {number} [options.acc=0] accumulator
   * @param {number} [options.sp=0] stack pointer
   */
  constructor({ source, program, memory, stack, ports, acc = 0, sp = 0 } = {}) {
    this.memory = new Uint8Array(TTL_MEMORY_SIZE);
    if (source !== undefined) {
      const assembled = assembleTtl(source);
      this.memory.set(assembled.bytes, 0);
    }
    if (program !== undefined) {
      const bytes = Uint8Array.from(program);
      if (bytes.length > TTL_MEMORY_SIZE) throw new Error('TTL program exceeds 16 bytes');
      this.memory.set(bytes, 0);
    }
    if (memory !== undefined) {
      if (ArrayBuffer.isView(memory) || Array.isArray(memory)) {
        this.memory.set(Uint8Array.from(memory).subarray(0, TTL_MEMORY_SIZE), 0);
      } else {
        for (const [k, v] of Object.entries(memory)) {
          this.memory[Number(k) & 0xf] = Number(v) & 0xff;
        }
      }
    }
    this.stack = new Uint8Array(TTL_STACK_DEPTH);
    if (stack !== undefined) this.stack.set(Uint8Array.from(stack).subarray(0, TTL_STACK_DEPTH), 0);
    this.ports = new Uint8Array(16);
    if (ports !== undefined) {
      if (ArrayBuffer.isView(ports) || Array.isArray(ports)) {
        this.ports.set(Uint8Array.from(ports).subarray(0, 16), 0);
      } else {
        for (const [k, v] of Object.entries(ports)) this.ports[Number(k) & 0xf] = Number(v) & 0xf;
      }
    }
    this.acc = acc & 0xf;
    this.sp = sp & 0xf;
    this.flags = { zero: this.acc === 0, carry: false };
    this.pc = 0;
    this.halted = false;
    this.microstep = 0;
    this.cycle = 0;
    this.trace = [];
    this._seq = 0;
    this._instrPc = 0;
    this._ir = 0;
    this._opcode = 0;
    this._operand = 0;
    this._mnemonic = null;
    this._t5 = null;
    this._breakpoints = new Set();
  }

  setBreakpoint(pc) {
    if (!Number.isInteger(pc) || pc < 0 || pc >= TTL_MEMORY_SIZE) {
      throw new Error(`invalid TTL breakpoint ${pc}`);
    }
    this._breakpoints.add(pc & 0xf);
    return this;
  }

  clearBreakpoint(pc) {
    this._breakpoints.delete(pc & 0xf);
    return this;
  }

  breakpoints() {
    return [...this._breakpoints].sort((a, b) => a - b);
  }

  _emit(stepIndex, action, extra = {}) {
    const entry = {
      schema: TTL_TRACE_SCHEMA,
      seq: this._seq++,
      cycle: this.cycle,
      pc: this._instrPc,
      microstep: TTL_MICROSTEPS[stepIndex],
      opcode: this._opcode,
      operand: this._operand,
      mnemonic: this._mnemonic,
      action,
      ...extra,
    };
    this.trace.push(entry);
    return entry;
  }

  _setAcc(value) {
    this.acc = value & 0xf;
    this.flags.zero = this.acc === 0;
  }

  /** Execute one microstep T1..T6; returns its trace entry or null when halted. */
  stepMicro() {
    if (this.halted && this.microstep === 0) return null;
    const step = this.microstep;
    let entry;

    if (step === 0) {
      this._instrPc = this.pc;
      this._ir = this.memory[this.pc];
      const decoded = decodeTtlInstruction(this._ir);
      this._opcode = decoded.opcode;
      this._operand = decoded.operand;
      this._mnemonic = decoded.mnemonic;
      this._t5 = null;
      entry = this._emit(0, 'fetch', {
        byte: this._ir,
        memory: { kind: 'fetch', address: this._instrPc, value: this._ir },
      });
    } else if (step === 1) {
      const from = this.pc;
      this.pc = (this.pc + 1) & 0xf;
      entry = this._emit(1, 'pc-inc', { from, to: this.pc });
    } else if (step === 2) {
      entry = this._emit(2, 'decode', { recognized: this._mnemonic !== null });
    } else if (step === 3) {
      entry = this._executeT4();
    } else if (step === 4) {
      entry = this._executeT5();
    } else {
      entry = this._emit(5, 'complete');
      this.microstep = 0;
      this.cycle++;
      return entry;
    }
    this.microstep = step + 1;
    return entry;
  }

  _executeT4() {
    const name = this._mnemonic;
    const operand = this._operand;
    if (name === 'LDI') {
      this._setAcc(operand);
      return this._emit(3, 'execute', { acc: this.acc });
    }
    if (name === 'ADD') {
      const total = this.acc + operand;
      this.flags.carry = total > 0xf;
      this._setAcc(total & 0xf);
      return this._emit(3, 'execute', { acc: this.acc, carry: this.flags.carry });
    }
    if (name === 'SUB') {
      const noBorrow = this.acc >= operand;
      this.flags.carry = noBorrow;
      this._setAcc((this.acc - operand) & 0xf);
      return this._emit(3, 'execute', { acc: this.acc, carry: this.flags.carry });
    }
    if (name === 'LDA') {
      const value = this.memory[operand];
      this._setAcc(value);
      return this._emit(3, 'read-memory', {
        memory: { kind: 'read', address: operand, value },
        acc: this.acc,
      });
    }
    if (name === 'STA') {
      const value = this.acc;
      this.memory[operand] = value;
      return this._emit(3, 'write-memory', {
        memory: { kind: 'write', address: operand, value },
      });
    }
    if (name === 'CALL') {
      const address = this.sp & 0xf;
      const value = this.pc & 0xf;
      this.stack[address] = value;
      this.sp = (this.sp - 1) & 0xf;
      this._t5 = { kind: 'call', target: operand, from: this._instrPc, taken: true, pc: operand };
      return this._emit(3, 'stack-push', {
        stack: { kind: 'push', address, value, sp: this.sp },
      });
    }
    if (name === 'RET') {
      this.sp = (this.sp + 1) & 0xf;
      const address = this.sp;
      const value = this.stack[address];
      this._t5 = { kind: 'ret', target: value, from: this._instrPc, taken: true, pc: value };
      return this._emit(3, 'stack-pop', {
        stack: { kind: 'pop', address, value, sp: this.sp },
      });
    }
    if (name === 'JMP') {
      this._t5 = { kind: 'jmp', target: operand, from: this._instrPc, taken: true, pc: operand };
      return this._emit(3, 'decode-branch', { kind: 'jmp', target: operand, taken: true });
    }
    if (name === 'JZ' || name === 'JC') {
      const flag = name === 'JZ' ? this.flags.zero : this.flags.carry;
      const kind = name === 'JZ' ? 'jz' : 'jc';
      this._t5 = {
        kind, target: operand, from: this._instrPc,
        taken: Boolean(flag), pc: flag ? operand : this.pc,
      };
      return this._emit(3, 'decode-branch', { kind, target: operand, taken: Boolean(flag) });
    }
    if (name === 'OUT') {
      const value = this.acc;
      this.ports[operand & 0xf] = value;
      return this._emit(3, 'port-write', {
        port: { kind: 'write', port: operand, value },
      });
    }
    if (name === 'HLT') {
      this.halted = true;
      return this._emit(3, 'halt');
    }
    return this._emit(3, 'none');
  }

  _executeT5() {
    const t5 = this._t5;
    if (!t5) return this._emit(4, 'none');
    if (t5.taken) this.pc = t5.pc;
    return this._emit(4, 'branch', {
      branch: {
        kind: t5.kind, from: t5.from, target: t5.target,
        to: t5.pc, taken: t5.taken,
      },
    });
  }

  /** Execute one full instruction (T1..T6). Returns false if halted. */
  stepInstruction() {
    if (this.halted && this.microstep === 0) return false;
    const targetCycle = this.cycle + 1;
    while (this.microstep !== 0 || this.cycle < targetCycle) {
      const entry = this.stepMicro();
      if (!entry) break;
      if (this.microstep === 0) break;
      if (this.halted && this.microstep > 3) {
        // still run through T6 so every instruction has the same boundary count
      }
    }
    return true;
  }

  /**
   * Run until HLT, a PC breakpoint (checked before T1, so before any store),
   * or maxInstructions.
   */
  run({ maxInstructions = Infinity } = {}) {
    let executed = 0;
    while (!this.halted && executed < maxInstructions) {
      if (this.microstep === 0 && this._breakpoints.has(this.pc)) {
        return { reason: 'breakpoint', pc: this.pc, executed };
      }
      if (!this.stepInstruction()) break;
      executed++;
    }
    return {
      reason: this.halted ? 'halt' : 'limit',
      pc: this.pc,
      executed,
    };
  }

  readMemory(address) {
    return this.memory[Number(address) & 0xf];
  }

  readPort(port) {
    return this.ports[Number(port) & 0xf];
  }

  /** Deep-copied inspection snapshot; inspecting never advances or mutates state. */
  inspect() {
    return {
      schema: TTL_TRACE_SCHEMA,
      pc: this.pc,
      acc: this.acc,
      flags: { ...this.flags },
      sp: this.sp,
      stack: Array.from(this.stack),
      memory: Array.from(this.memory),
      ports: Array.from(this.ports),
      halted: this.halted,
      microstep: this.microstep,
      cycle: this.cycle,
      traceLength: this.trace.length,
      breakpoints: this.breakpoints(),
    };
  }

  microstepTrace() {
    return this.trace.map(cloneTraceEntry);
  }

  memoryTrace() {
    return this.trace.filter((e) => e.memory).map((e) => cloneTraceEntry(e));
  }

  portTrace() {
    return this.trace.filter((e) => e.port).map((e) => cloneTraceEntry(e));
  }

  stackTrace() {
    return this.trace.filter((e) => e.stack).map((e) => cloneTraceEntry(e));
  }

  branchTrace() {
    return this.trace.filter((e) => e.branch).map((e) => cloneTraceEntry(e));
  }
}

export function createTtlMachine(options = {}) {
  return new TtlMachine(options);
}
