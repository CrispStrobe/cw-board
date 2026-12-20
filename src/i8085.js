// SPDX-License-Identifier: MIT
//
// Intel 8085 breadboard machine with an externally latched multiplexed bus.
//
// The 8085 puts A0-A7 and D0-D7 on the same AD0-AD7 pins. Every bus cycle
// raises ALE so an external latch (74HC373/74HC573) captures the low address
// byte; memory and I/O strobes then qualify the transfer. This module models
// that latch explicitly: cut ALE and the latch holds its old output instead of
// tracking the cycle address, which aliases writes in the page exactly as the
// board does.
//
// ISA scope is the classic 8085 core: data transfer, arithmetic/logic, rotate,
// branches/calls/returns, stack, IN/OUT, EI/DI and the four vectored hardware
// interrupts that have internal vectors (TRAP 0024h, RST5.5 002Ch, RST6.5
// 0034h, RST7.5 003Ch). INTR needs an external opcode and is not modelled.

const F_CY = 0x01, F_P = 0x04, F_AC = 0x10, F_Z = 0x40, F_S = 0x80;

const PARITY = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let x = i;
  x ^= x >> 4; x ^= x >> 2; x ^= x >> 1;
  PARITY[i] = (x & 1) ? 0 : F_P;
}

export class Latch373 {
  constructor() { this.d = 0; this.q = 0; this.le = false; }
  setD(value) { this.d = value & 0xff; if (this.le) this.q = this.d; }
  setLE(level) {
    const next = level ? 1 : 0;
    if (next && !this.le) this.q = this.d;   // transparent while LE is high
    else if (this.le && !next) this.q = this.d; // falling edge latches D
    this.le = !!next;
  }
}

const VECTORS = { trap: 0x0024, rst55: 0x002c, rst65: 0x0034, rst75: 0x003c };
const PRIORITY = ['trap', 'rst75', 'rst65', 'rst55'];

export class I8085Machine {
  /** @param {{aleConnected?: boolean}} [opts] */
  constructor(opts = {}) {
    this.mem = new Uint8Array(0x10000);
    this.ioInputs = new Uint8Array(0x100);
    this.ioOutputs = new Uint8Array(0x100);
    this.bus = { ad: 0, aHigh: 0, ale: false, rdB: false, wrB: false, iom: false };
    this.latch = new Latch373();
    this.aleConnected = opts.aleConnected !== false;
    this.hooks = { onIoWrite: opts.onIoWrite, onIoRead: opts.onIoRead };
    this.memWrites = [];
    this.ioWrites = [];
    this.busTrace = [];
    this.interruptLog = [];
    this.reset();
  }

  reset() {
    this.a = 0; this.b = 0; this.c = 0; this.d = 0; this.e = 0; this.h = 0; this.l = 0;
    this.pc = 0x0000;
    this.sp = 0xfffe;
    this.flags = 0x02;
    this.cycles = 0;
    this.halted = false;
    this.interruptsEnabled = false;
    this.pending = new Set();
    this.fault = null;
    this.memWrites.length = 0;
    this.ioWrites.length = 0;
    this.busTrace.length = 0;
    this.interruptLog.length = 0;
  }

  /** Raise a vectored hardware interrupt ('trap', 'rst55', 'rst65', 'rst75'). */
  raiseInterrupt(kind) {
    if (!(kind in VECTORS)) throw new Error(`8085: unknown interrupt ${JSON.stringify(kind)}`);
    this.pending.add(kind);
  }

  _busCycle(kind, rw, addr, fetch = false) {
    const low = addr & 0xff;
    const high = (addr >> 8) & 0xff;
    this.bus.ad = low;
    this.bus.aHigh = high;
    this.bus.iom = kind === 'io';
    this.bus.rdB = rw === 'r';
    this.bus.wrB = rw === 'w';
    if (this.aleConnected) {
      this.latch.setD(low);
      this.latch.setLE(true);
      this.bus.ale = true;
      this.latch.setLE(false);
      this.bus.ale = false;
    } else {
      this.bus.ale = false;
      this.latch.setLE(false);
    }
    const effective = kind === 'io'
      ? (this.latch.q & 0xff)
      : ((high << 8) | this.latch.q);
    if (this.busTrace) {
      this.busTrace.push({ kind, rw, intended: addr & 0xffff, address: effective,
        ad: low, high, latchedLow: this.latch.q, ale: this.bus.ale, fetch, cycles: this.cycles });
    }
    return effective;
  }

  _memRead(addr, fetch = false) {
    const at = this._busCycle('mem', 'r', addr, fetch);
    return this.mem[at & 0xffff];
  }

  _memWrite(addr, value) {
    const at = this._busCycle('mem', 'w', addr);
    this.mem[at & 0xffff] = value & 0xff;
    this.memWrites.push({ address: at & 0xffff, intended: addr & 0xffff,
      value: value & 0xff, cycles: this.cycles });
  }

  _ioWrite(port, value) {
    const p = this._busCycle('io', 'w', port & 0xff);
    this.ioOutputs[p] = value & 0xff;
    this.ioWrites.push({ port: p, intended: port & 0xff, value: value & 0xff, cycles: this.cycles });
    this.hooks.onIoWrite?.(p, value & 0xff);
  }

  _ioRead(port) {
    const p = this._busCycle('io', 'r', port & 0xff);
    if (this.hooks.onIoRead) {
      const sampled = this.hooks.onIoRead(p);
      if (sampled !== undefined && sampled !== null) this.ioInputs[p] = sampled & 0xff;
    }
    return this.ioInputs[p];
  }

  _fetch8() {
    const v = this._memRead(this.pc, true);
    this.pc = (this.pc + 1) & 0xffff;
    this.cycles++;
    return v;
  }

  _fetch16() {
    const lo = this._fetch8();
    const hi = this._fetch8();
    return lo | (hi << 8);
  }

  _pair(hiReg, loReg) { return ((this[hiReg] << 8) | this[loReg]) & 0xffff; }
  _setPair(hiReg, loReg, v) { this[hiReg] = (v >> 8) & 0xff; this[loReg] = v & 0xff; }

  _getRP(n) {
    if (n === 0) return this._pair('b', 'c');
    if (n === 1) return this._pair('d', 'e');
    if (n === 2) return this._pair('h', 'l');
    return this.sp;
  }
  _setRP(n, v) {
    if (n === 0) this._setPair('b', 'c', v);
    else if (n === 1) this._setPair('d', 'e', v);
    else if (n === 2) this._setPair('h', 'l', v);
    else this.sp = v & 0xffff;
  }

  _getR(n) {
    switch (n) {
      case 0: return this.b; case 1: return this.c; case 2: return this.d; case 3: return this.e;
      case 4: return this.h; case 5: return this.l;
      case 6: return this._memRead(this._pair('h', 'l'));
      default: return this.a;
    }
  }
  _setR(n, v) {
    v &= 0xff;
    switch (n) {
      case 0: this.b = v; break; case 1: this.c = v; break; case 2: this.d = v; break; case 3: this.e = v; break;
      case 4: this.h = v; break; case 5: this.l = v; break;
      case 6: this._memWrite(this._pair('h', 'l'), v); break;
      default: this.a = v;
    }
  }

  _flag(bit) { return (this.flags & bit) !== 0; }
  _setFlags(f) { this.flags = (f & 0xd5) | 0x02; }
  _szp(v) {
    v &= 0xff;
    let f = PARITY[v] | 0x02;
    if (v === 0) f |= F_Z;
    if (v & 0x80) f |= F_S;
    return f;
  }
  _rdFlag(n) {
    switch (n) {
      case 0: return !this._flag(F_Z); case 1: return this._flag(F_Z);
      case 2: return !this._flag(F_CY); case 3: return this._flag(F_CY);
      case 4: return !this._flag(F_P); case 5: return this._flag(F_P);
      case 6: return !this._flag(F_S); default: return this._flag(F_S);
    }
  }

  _push16(v) {
    this.sp = (this.sp - 1) & 0xffff;
    this._memWrite(this.sp, (v >> 8) & 0xff);
    this.sp = (this.sp - 1) & 0xffff;
    this._memWrite(this.sp, v & 0xff);
  }
  _pop16() {
    const lo = this._memRead(this.sp);
    this.sp = (this.sp + 1) & 0xffff;
    const hi = this._memRead(this.sp);
    this.sp = (this.sp + 1) & 0xffff;
    return lo | (hi << 8);
  }

  _add(v, carry = 0) {
    const a = this.a;
    const sum = a + v + carry;
    const r = sum & 0xff;
    let f = this._szp(r);
    if (sum > 0xff) f |= F_CY;
    if (((a & 0x0f) + (v & 0x0f) + carry) > 0x0f) f |= F_AC;
    this._setFlags(f);
    this.a = r;
  }
  _sub(v, borrow = 0, store = true) {
    const a = this.a;
    const diff = a - v - borrow;
    const r = diff & 0xff;
    let f = this._szp(r);
    if (diff < 0) f |= F_CY;
    if (((a & 0x0f) - (v & 0x0f) - borrow) < 0) f |= F_AC;
    this._setFlags(f);
    if (store) this.a = r;
  }
  _alu(op, v) {
    switch (op) {
      case 0: this._add(v); break;                     // ADD
      case 1: this._add(v, this._flag(F_CY) ? 1 : 0); break; // ADC
      case 2: this._sub(v); break;                     // SUB
      case 3: this._sub(v, this._flag(F_CY) ? 1 : 0); break; // SBB
      case 4: this.a &= v; this._setFlags(this._szp(this.a)); break; // ANA
      case 5: this.a ^= v; this._setFlags(this._szp(this.a)); break; // XRA
      case 6: this.a |= v; this._setFlags(this._szp(this.a)); break; // ORA
      case 7: this._sub(v, 0, false); break;           // CMP
    }
  }

  _takeInterrupt() {
    for (const kind of PRIORITY) {
      if (!this.pending.has(kind)) continue;
      if (kind !== 'trap' && !this.interruptsEnabled) continue;
      this.pending.delete(kind);
      this._push16(this.pc);
      const vector = VECTORS[kind];
      this.interruptLog.push({ kind, vector, from: this.pc, cycles: this.cycles });
      this.pc = vector;
      this.cycles += 4;
      return true;
    }
    return false;
  }

  /** Execute one instruction (or service a pending interrupt before it). */
  step() {
    if (this.halted) { this.cycles++; return 1; }
    if (this._takeInterrupt()) return 5;
    const before = this.cycles;
    try {
      const op = this._fetch8();
      this._exec(op);
    } catch (err) {
      this.fault = err.message;
      this.halted = true;
    }
    return Math.max(1, this.cycles - before);
  }

  _exec(op) {
    // 8-bit immediate/register transfer group.
    if (op === 0x00) return;
    if ((op & 0xcf) === 0x01) { this._setRP((op >> 4) & 3, this._fetch16()); return; }
    if (op === 0x02) { this._memWrite(this._pair('b', 'c'), this.a); return; }
    if (op === 0x12) { this._memWrite(this._pair('d', 'e'), this.a); return; }
    if (op === 0x0a) { this.a = this._memRead(this._pair('b', 'c')); return; }
    if (op === 0x1a) { this.a = this._memRead(this._pair('d', 'e')); return; }
    if ((op & 0xcf) === 0x03) {
      const rp = (op >> 4) & 3;
      this._setRP(rp, (this._getRP(rp) + 1) & 0xffff); return;
    }
    if ((op & 0xcf) === 0x0b) {
      const rp = (op >> 4) & 3;
      this._setRP(rp, (this._getRP(rp) - 1) & 0xffff); return;
    }
    if ((op & 0xc7) === 0x04) {
      const r = (op >> 3) & 7; const v = this._getR(r);
      const nv = (v + 1) & 0xff; this._setR(r, nv);
      let f = this._szp(nv) | (this.flags & F_CY);
      if ((v & 0x0f) === 0x0f) f |= F_AC;
      this._setFlags(f); return;
    }
    if ((op & 0xc7) === 0x05) {
      const r = (op >> 3) & 7; const v = this._getR(r);
      const nv = (v - 1) & 0xff; this._setR(r, nv);
      let f = this._szp(nv) | (this.flags & F_CY);
      if ((v & 0x0f) === 0x00) f |= F_AC;
      this._setFlags(f); return;
    }
    if ((op & 0xc7) === 0x06) {
      const r = (op >> 3) & 7; const imm = this._fetch8(); this._setR(r, imm); return;
    }
    if (op === 0x07) { // RLC
      const cy = (this.a >> 7) & 1; this.a = ((this.a << 1) | cy) & 0xff;
      this._setFlags((this.flags & 0xd6) | (cy ? F_CY : 0)); return;
    }
    if (op === 0x0f) { // RRC
      const cy = this.a & 1; this.a = ((this.a >> 1) | (cy << 7)) & 0xff;
      this._setFlags((this.flags & 0xd6) | (cy ? F_CY : 0)); return;
    }
    if (op === 0x17) { // RAL
      const old = this.a; const cy = old >> 7; const inC = this._flag(F_CY) ? 1 : 0;
      this.a = ((old << 1) | inC) & 0xff;
      this._setFlags((this.flags & 0xd6) | (cy ? F_CY : 0)); return;
    }
    if (op === 0x1f) { // RAR
      const old = this.a; const cy = old & 1; const inC = this._flag(F_CY) ? 0x80 : 0;
      this.a = ((old >> 1) | inC) & 0xff;
      this._setFlags((this.flags & 0xd6) | (cy ? F_CY : 0)); return;
    }
    if (op === 0x2f) { this.a = (~this.a) & 0xff; return; } // CMA
    if (op === 0x37) { this._setFlags(this.flags | F_CY); return; } // STC
    if (op === 0x3f) { this._setFlags(this.flags ^ F_CY); return; } // CMC
    if ((op & 0xcf) === 0x09) { // DAD rp
      const hl = this._pair('h', 'l'); const v = this._getRP((op >> 4) & 3);
      const sum = hl + v; this._setPair('h', 'l', sum & 0xffff);
      this._setFlags((this.flags & ~F_CY) | (sum > 0xffff ? F_CY : 0)); return;
    }
    if (op === 0x22) { const ad = this._fetch16(); this._memWrite(ad, this.l); this._memWrite(ad + 1, this.h); return; }
    if (op === 0x2a) { const ad = this._fetch16(); this.l = this._memRead(ad); this.h = this._memRead(ad + 1); return; }
    if (op === 0x32) { const ad = this._fetch16(); this._memWrite(ad, this.a); return; }
    if (op === 0x3a) { const ad = this._fetch16(); this.a = this._memRead(ad); return; }
    // MOV r,r (includes HLT at 0x76).
    if (op >= 0x40 && op <= 0x7f) {
      if (op === 0x76) { this.halted = true; return; }
      const dst = (op >> 3) & 7, src = op & 7;
      this._setR(dst, this._getR(src)); return;
    }
    // ALU r.
    if (op >= 0x80 && op <= 0xbf) {
      this._alu((op >> 3) & 7, this._getR(op & 7)); return;
    }
    // Immediate ALU group: C6/CE/D6/DE/E6/EE/F6/FE.
    if ((op & 0xc7) === 0xc6) {
      this._alu((op >> 3) & 7, this._fetch8()); return;
    }
    if ((op & 0xc7) === 0xc0) { // Rcc
      if (this._rdFlag((op >> 3) & 7)) this.pc = this._pop16(); return;
    }
    if ((op & 0xc7) === 0xc2) { // Jcc
      const target = this._fetch16();
      if (this._rdFlag((op >> 3) & 7)) this.pc = target; return;
    }
    if ((op & 0xc7) === 0xc4) { // Ccc
      const target = this._fetch16();
      if (this._rdFlag((op >> 3) & 7)) { this._push16(this.pc); this.pc = target; } return;
    }
    if ((op & 0xc7) === 0xc7) { // RST n
      this._push16(this.pc); this.pc = op & 0x38; return;
    }
    if ((op & 0xcf) === 0xc1) { // POP rp
      const v = this._pop16();
      const rp = (op >> 4) & 3;
      if (rp === 3) { this.flags = (v & 0xff) | 0x02; this.a = (v >> 8) & 0xff; }
      else this._setRP(rp, v);
      return;
    }
    if ((op & 0xcf) === 0xc5) { // PUSH rp
      const rp = (op >> 4) & 3;
      this._push16(rp === 3 ? ((this.a << 8) | this.flags) : this._getRP(rp)); return;
    }
    if (op === 0xc3) { this.pc = this._fetch16(); return; } // JMP
    if (op === 0xc9) { this.pc = this._pop16(); return; } // RET
    if (op === 0xcd) { const t = this._fetch16(); this._push16(this.pc); this.pc = t; return; } // CALL
    if (op === 0xd3) { const p = this._fetch8(); this._ioWrite(p, this.a); return; }
    if (op === 0xdb) { const p = this._fetch8(); this.a = this._ioRead(p); return; }
    if (op === 0xe3) { // XTHL
      const lo = this._memRead(this.sp), hi = this._memRead((this.sp + 1) & 0xffff);
      this._memWrite(this.sp, this.l); this._memWrite((this.sp + 1) & 0xffff, this.h);
      this.l = lo; this.h = hi; return;
    }
    if (op === 0xe9) { this.pc = this._pair('h', 'l'); return; } // PCHL
    if (op === 0xeb) { // XCHG
      const de = this._pair('d', 'e'); this._setPair('d', 'e', this._pair('h', 'l'));
      this._setPair('h', 'l', de); return;
    }
    if (op === 0xf9) { this.sp = this._pair('h', 'l'); return; } // SPHL
    if (op === 0xf3) { this.interruptsEnabled = false; return; } // DI
    if (op === 0xfb) { this.interruptsEnabled = true; return; } // EI
    if (op === 0x20 || op === 0x30) return;                     // RIM/SIM ignored
    throw new Error(`8085: unsupported opcode ${op.toString(16).padStart(2, '0')}h at ${(this.pc - 1).toString(16).padStart(4, '0')}h`);
  }

  registers() {
    return {
      a: this.a, b: this.b, c: this.c, d: this.d, e: this.e, h: this.h, l: this.l,
      sp: this.sp, pc: this.pc, flags: this.flags, halted: this.halted,
      interruptsEnabled: this.interruptsEnabled
    };
  }
}

export default I8085Machine;
