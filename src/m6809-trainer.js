// SPDX-License-Identifier: MIT
//
// MC6809 trainer: 4 KiB ROM at F000-FFFF, 32 KiB SRAM at 0000-7FFF, an MC6850
// ACIA at A000/A001 and the 6809 hardware/software vectors. The CPU subset
// implements the trainer-facing integer, load/store, indexed addressing,
// stack, branch, LDS/LDU/LDX/LDY, JSR/RTS, RTI and interrupt paths the monitor
// and fixture programs exercise; unsupported opcodes fault loudly.
//
// The machine is config-driven like M6502Machine/Z80Machine: `regions` and
// `chips` use the same config language as EATER6502, so an ACIA, PIA or VIA
// from the shared bus-chip factory can be placed at any decoded address (and
// the same chip model serves other machines and circuits).
import { BUS_CHIP_REGISTERS, createBusChip } from './bus-chips.js';

export const M6809_TRAINER = Object.freeze({
  clockHz: 1_000_000,
  regions: Object.freeze([
    Object.freeze({ kind: 'ram', start: 0x0000, end: 0x7fff }),
    Object.freeze({ kind: 'rom', start: 0xf000, end: 0xffff }),
  ]),
  chips: Object.freeze([
    Object.freeze({ kind: 'acia6850', name: 'acia1', at: 0xa000 }),
  ]),
  vectors: Object.freeze({ firq: 0xfff6, irq: 0xfff8, swi: 0xfffa, nmi: 0xfffc, reset: 0xfffe }),
});

const MASK16 = 0xffff;
const s8 = (v) => (v & 0x80 ? v - 0x100 : v);
const s16 = (v) => (v & 0x8000 ? v - 0x10000 : v);

export class M6809Trainer {
  /**
   * @param {{ rom: Uint8Array, config?: object, clockHz?: number,
   *           onSerial?: (byte: number) => void,
   *           onPortChange?: (chip: string, port: 'a'|'b', value: number, ddr: number) => void,
   *           onPortRead?: (chip: string, port: 'a'|'b', ddr: number) => void }} opts
   */
  constructor(opts = {}) {
    const config = opts.config ?? M6809_TRAINER;
    this.config = config;
    this.clockHz = opts.clockHz ?? config.clockHz ?? M6809_TRAINER.clockHz;
    this.vectors = { ...M6809_TRAINER.vectors, ...(config.vectors || {}) };
    this.hooks = {
      onSerial: opts.onSerial,
      onPortChange: opts.onPortChange,
      onPortRead: opts.onPortRead,
    };
    this.mem = new Uint8Array(0x10000);
    this.serialOut = [];
    this.chips = {};
    this._decode = [];
    for (const r of config.regions || []) {
      if (r.kind !== 'ram' && r.kind !== 'rom') {
        throw new Error(`6809 machine config: unknown region kind ${r.kind}`);
      }
      this._decode.push({ ...r, chip: null });
    }
    const romRegion = (config.regions || []).find((r) => r.kind === 'rom');
    if (!romRegion) throw new Error('6809 machine config: a ROM region is required');
    for (const c of config.chips || []) {
      const regs = BUS_CHIP_REGISTERS[c.kind];
      if (!regs) throw new Error(`unknown chip kind in 6809 machine config: ${c.kind}`);
      const span = c.span || regs;
      if (span < regs) throw new Error(`machine config: ${c.kind} span ${span} smaller than its ${regs} registers`);
      const made = createBusChip(c, {
        onTx: (byte) => {
          this.serialOut.push(byte);
          this.hooks.onSerial?.(byte);
        },
        onPortChange: (port, value, ddr) => this.hooks.onPortChange?.(c.name, port, value, ddr),
        onPortRead: (port, ddr) => this.hooks.onPortRead?.(c.name, port, ddr),
      });
      if (!made) throw new Error(`unknown chip kind in 6809 machine config: ${c.kind}`);
      this.chips[c.name] = made.chip;
      this._decode.push({
        kind: c.kind, start: c.at, end: c.at + span - 1,
        regs: made.regs, chip: made.chip,
      });
    }
    const sorted = [...this._decode].sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].start <= sorted[i - 1].end) {
        throw new Error(`6809 machine config: ${sorted[i - 1].kind} and ${sorted[i].kind} overlap at $${sorted[i].start.toString(16)}`);
      }
    }
    const rom = opts.rom;
    const romCapacity = romRegion.end - romRegion.start + 1;
    if (!(rom instanceof Uint8Array) || rom.length < 2 || rom.length > romCapacity) {
      throw new RangeError(`6809 trainer ROM must be 2..${romCapacity} bytes mapped at ${romRegion.start.toString(16).toUpperCase()}-${romRegion.end.toString(16).toUpperCase()}`);
    }
    this.mem.set(rom, romRegion.start);
    this.reset();
  }

  /** Default serial chip selected by config (the 6850 or W65C51 ACIA). */
  get acia() {
    for (const c of this.config.chips || []) {
      if (c.kind === 'acia6850' || c.kind === 'acia') return this.chips[c.name] ?? null;
    }
    return null;
  }

  reset() {
    this.a = 0; this.b = 0;
    this.x = 0; this.y = 0; this.u = 0; this.s = 0;
    this.dp = 0;
    this.cc = 0x50;             // reset masks IRQ/FIRQ (I and F set)
    this.pc = 0;
    this.cycles = 0;
    this.fault = null;
    this.halted = false;
    this.irqPending = false;
    this.firqPending = false;
    this.interruptLog = [];
    this.serialOut.length = 0;
    for (const c of this.config.chips || []) {
      const chip = this.chips[c.name];
      if (!chip || typeof chip.reset !== 'function') continue;
      if (c.kind === 'acia') chip.reset(true); else chip.reset();
    }
    this.pc = this._read16(this.vectors.reset);
  }

  _region(addr) {
    for (const r of this._decode) if (addr >= r.start && addr <= r.end) return r;
    return null;
  }

  _read8(addr, fetch = false) {
    addr &= MASK16;
    const r = this._region(addr);
    if (!r) {
      if (fetch) throw new Error(`6809: unmapped instruction fetch at $${addr.toString(16).padStart(4, '0')}`);
      return 0xff;
    }
    if (r.chip) return r.chip.read((addr - r.start) % r.regs);
    return this.mem[addr];
  }

  _read16(addr) {
    return (this._read8(addr) << 8) | this._read8((addr + 1) & MASK16);
  }

  _write8(addr, value) {
    addr &= MASK16;
    const v = value & 0xff;
    const r = this._region(addr);
    if (!r) return;
    if (r.chip) { r.chip.write((addr - r.start) % r.regs, v); return; }
    if (r.kind === 'rom') return;            // ROM writes vanish
    this.mem[addr] = v;
  }

  _write16(addr, value) {
    this._write8(addr, (value >> 8) & 0xff);
    this._write8((addr + 1) & MASK16, value & 0xff);
  }

  _fetch8() {
    const v = this._read8(this.pc, true);
    this.pc = (this.pc + 1) & MASK16;
    return v;
  }
  _fetch16() { const hi = this._fetch8(); const lo = this._fetch8(); return (hi << 8) | lo; }

  get d() { return ((this.a << 8) | this.b) & MASK16; }
  set d(v) { this.a = (v >> 8) & 0xff; this.b = v & 0xff; }

  _setNZ8(v) {
    v &= 0xff;
    this.cc = (this.cc & ~0x0e) | (v & 0x80 ? 0x08 : 0) | (v === 0 ? 0x04 : 0);
  }
  _setNZ16(v) {
    v &= MASK16;
    this.cc = (this.cc & ~0x0e) | (v & 0x8000 ? 0x08 : 0) | (v === 0 ? 0x04 : 0);
  }

  // Indexed selectors are 0..3: X, Y, U, S.
  _idxValue(n) {
    if (n === 0) return this.x;
    if (n === 1) return this.y;
    if (n === 2) return this.u;
    return this.s;
  }
  _setIdx(n, v) {
    v &= MASK16;
    if (n === 0) this.x = v; else if (n === 1) this.y = v;
    else if (n === 2) this.u = v; else this.s = v;
  }

  _indexed() {
    const pb = this._fetch8();
    if ((pb & 0x80) === 0) {
      const rr = (pb >> 5) & 3;
      let off = pb & 0x1f;
      if (off & 0x10) off -= 0x20;
      return (this._idxValue(rr) + off) & MASK16;
    }
    const rr = (pb >> 5) & 3;
    const low = pb & 0x1f;
    let base = this._idxValue(rr);
    switch (low) {
      case 0x00: this._setIdx(rr, base + 1); return base;
      case 0x01: this._setIdx(rr, base + 2); return base;
      case 0x02: base = (base - 1) & MASK16; this._setIdx(rr, base); return base;
      case 0x03: base = (base - 2) & MASK16; this._setIdx(rr, base); return base;
      case 0x04: return base;
      case 0x05: return (base + s8(this.b)) & MASK16;
      case 0x06: return (base + s8(this.a)) & MASK16;
      case 0x08: return (base + s8(this._fetch8())) & MASK16;
      case 0x09: return (base + s16(this._fetch16())) & MASK16;
      case 0x0b: return (base + s16(this.d)) & MASK16;
      case 0x0c: return (this.pc + s8(this._fetch8())) & MASK16;
      case 0x0d: return (this.pc + s16(this._fetch16())) & MASK16;
      case 0x0f: {
        const ptr = this._fetch16();
        return (this._read8(ptr) << 8) | this._read8((ptr + 1) & MASK16);
      }
      default: throw new Error(`6809: unsupported indexed postbyte ${pb.toString(16)}`);
    }
  }

  _push8(stack, v) {
    this[stack] = (this[stack] - 1) & MASK16;
    this._write8(this[stack], v);
  }
  _push16(stack, v) {
    this._push8(stack, (v >> 8) & 0xff);
    this._push8(stack, v & 0xff);
  }
  _pull8(stack) {
    const v = this._read8(this[stack]);
    this[stack] = (this[stack] + 1) & MASK16;
    return v;
  }
  _pull16(stack) {
    const lo = this._pull8(stack);
    const hi = this._pull8(stack);
    return (hi << 8) | lo;
  }

  _pushRegs(stack, mask) {
    if (mask & 0x01) this._push8(stack, this.cc);
    if (mask & 0x02) this._push8(stack, this.a);
    if (mask & 0x04) this._push8(stack, this.b);
    if (mask & 0x08) this._push8(stack, this.dp);
    if (mask & 0x10) this._push16(stack, this.x);
    if (mask & 0x20) this._push16(stack, this.y);
    if (mask & 0x40) this._push16(stack, stack === 's' ? this.u : this.s);
    if (mask & 0x80) this._push16(stack, this.pc);
  }

  _pullRegs(stack, mask) {
    if (mask & 0x80) this.pc = this._pull16(stack);
    if (mask & 0x40) {
      const v = this._pull16(stack);
      if (stack === 's') this.u = v; else this.s = v;
    }
    if (mask & 0x20) this.y = this._pull16(stack);
    if (mask & 0x10) this.x = this._pull16(stack);
    if (mask & 0x08) this.dp = this._pull8(stack);
    if (mask & 0x04) this.b = this._pull8(stack);
    if (mask & 0x02) this.a = this._pull8(stack);
    if (mask & 0x01) this.cc = this._pull8(stack);
  }

  _branchCond(op) {
    const C = this.cc & 0x01, Z = this.cc & 0x04, N = this.cc & 0x08, V = this.cc & 0x02;
    switch (op & 0x0f) {
      case 0x0: return true;             // BRA
      case 0x1: return false;            // BRN
      case 0x2: return !(C || Z);        // BHI
      case 0x3: return !!(C || Z);       // BLS
      case 0x4: return !C;               // BCC/BHS
      case 0x5: return !!C;              // BCS/BLO
      case 0x6: return !Z;               // BNE
      case 0x7: return !!Z;              // BEQ
      case 0x8: return !V;               // BVC
      case 0x9: return !!V;              // BVS
      case 0xa: return !N;               // BPL
      case 0xb: return !!N;              // BMI
      case 0xc: return !(N ^ V);         // BGE
      case 0xd: return !!(N ^ V);        // BLT
      case 0xe: return !Z && !(N ^ V);   // BGT
      default: return !!Z || !!(N ^ V);  // BLE
    }
  }

  raiseIRQ() { this.irqPending = true; return this; }
  raiseFIRQ() { this.firqPending = true; return this; }

  _serviceInterrupt() {
    if (this.firqPending && !(this.cc & 0x40)) {
      this.firqPending = false;
      const before = { sp: this.s, pc: this.pc, cc: this.cc };
      this.cc = before.cc & ~0x80;
      this._push8('s', this.cc);
      this._push16('s', this.pc);
      const vector = this._read16(this.vectors.firq);
      this.cc = (before.cc | 0x50) & ~0x80;
      this.pc = vector;
      this.interruptLog.push({ kind: 'firq', vector: this.vectors.firq, target: vector, from: before.pc,
        frameBytes: before.sp - this.s, spBefore: before.sp, spAfter: this.s });
      return true;
    }
    if (this.irqPending && !(this.cc & 0x10)) {
      this.irqPending = false;
      const before = { sp: this.s, pc: this.pc, cc: this.cc };
      this.cc = before.cc | 0x80;  // E marks the full frame stacked by IRQ
      this._pushRegs('s', 0xff);
      const vector = this._read16(this.vectors.irq);
      this.cc = before.cc | 0x90;  // E marks the full frame; I masks further IRQs
      this.pc = vector;
      this.interruptLog.push({ kind: 'irq', vector: this.vectors.irq, target: vector, from: before.pc,
        frameBytes: before.sp - this.s, spBefore: before.sp, spAfter: this.s });
      return true;
    }
    return false;
  }

  _exec(op) {
    if (op >= 0x20 && op <= 0x2f) {                     // short branches
      const off = s8(this._fetch8());
      if (this._branchCond(op)) this.pc = (this.pc + off) & MASK16;
      return;
    }
    if (op === 0x12) return;                            // NOP
    if (op === 0x1a) { this.cc |= this._fetch8(); return; } // ORCC
    if (op === 0x1c) { this.cc &= this._fetch8(); return; } // ANDCC
    if (op === 0x16) { const off = s16(this._fetch16()); this.pc = (this.pc + off) & MASK16; return; }
    if (op === 0x17) { const off = s16(this._fetch16()); this._push16('s', this.pc); this.pc = (this.pc + off) & MASK16; return; }
    if (op >= 0x30 && op <= 0x33) {                     // LEAX/Y/S/U
      const ea = this._indexed();
      this._setIdx(op & 3, ea);
      return;
    }
    if (op >= 0x34 && op <= 0x37) {
      const mask = this._fetch8();
      const stack = op === 0x34 || op === 0x35 ? 's' : 'u';
      if (op === 0x34 || op === 0x36) this._pushRegs(stack, mask);
      else this._pullRegs(stack, mask);
      return;
    }
    if (op === 0x39) { this.pc = this._pull16('s'); return; } // RTS
    if (op === 0x3a) { this.x = (this.x + this.b) & MASK16; return; } // ABX
    if (op === 0x3d) { this.d = (this.a * this.b) & MASK16; return; } // MUL
    if (op === 0x3b) {                                   // RTI
      const full = !!(this.cc & 0x80);
      if (full) {
        this.pc = this._pull16('s');
        this.u = this._pull16('s');
        this.y = this._pull16('s');
        this.x = this._pull16('s');
        this.dp = this._pull8('s');
        this.b = this._pull8('s');
        this.a = this._pull8('s');
        this.cc = this._pull8('s');
      } else {
        this.pc = this._pull16('s');
        this.cc = this._pull8('s');
      }
      return;
    }
    if (op === 0x4c) { this.a = (this.a + 1) & 0xff; this._setNZ8(this.a); return; }
    if (op === 0x4a) { this.a = (this.a - 1) & 0xff; this._setNZ8(this.a); return; }
    if (op === 0x4f) { this.a = 0; this._setNZ8(0); return; }
    if (op === 0x4d) { this._setNZ8(this.a); return; }
    if (op === 0x5c) { this.b = (this.b + 1) & 0xff; this._setNZ8(this.b); return; }
    if (op === 0x5a) { this.b = (this.b - 1) & 0xff; this._setNZ8(this.b); return; }
    if (op === 0x5f) { this.b = 0; this._setNZ8(0); return; }
    if (op === 0x5d) { this._setNZ8(this.b); return; }
    if (op === 0x84) { this.a &= this._fetch8(); this._setNZ8(this.a); return; } // ANDA #
    if (op === 0x85) { const v = this.a & this._fetch8(); this._setNZ8(v); return; } // BITA #
    if (op === 0x86) { this.a = this._fetch8(); this._setNZ8(this.a); return; } // LDA #
    if (op === 0x96) { this.a = this._read8((this.dp << 8) | this._fetch8()); this._setNZ8(this.a); return; }
    if (op === 0xa6) { this.a = this._read8(this._indexed()); this._setNZ8(this.a); return; }
    if (op === 0xb6) { this.a = this._read8(this._fetch16()); this._setNZ8(this.a); return; }
    if (op === 0x97) { this._write8((this.dp << 8) | this._fetch8(), this.a); return; }
    if (op === 0xa7) { this._write8(this._indexed(), this.a); return; }
    if (op === 0xb7) { this._write8(this._fetch16(), this.a); return; }
    if (op === 0xc6) { this.b = this._fetch8(); this._setNZ8(this.b); return; } // LDB #
    if (op === 0xd6) { this.b = this._read8((this.dp << 8) | this._fetch8()); this._setNZ8(this.b); return; }
    if (op === 0xe6) { this.b = this._read8(this._indexed()); this._setNZ8(this.b); return; }
    if (op === 0xf6) { this.b = this._read8(this._fetch16()); this._setNZ8(this.b); return; }
    if (op === 0xd7) { this._write8((this.dp << 8) | this._fetch8(), this.b); return; }
    if (op === 0xe7) { this._write8(this._indexed(), this.b); return; }
    if (op === 0xf7) { this._write8(this._fetch16(), this.b); return; }
    if (op === 0x8e) { this.x = this._fetch16(); this._setNZ16(this.x); return; } // LDX #
    if (op === 0x9e) { this.x = this._read16((this.dp << 8) | this._fetch8()); this._setNZ16(this.x); return; }
    if (op === 0xae) { this.x = this._read16(this._indexed()); this._setNZ16(this.x); return; }
    if (op === 0xbe) { this.x = this._read16(this._fetch16()); this._setNZ16(this.x); return; }
    if (op === 0x9f) { this._write16((this.dp << 8) | this._fetch8(), this.x); return; }
    if (op === 0xaf) { this._write16(this._indexed(), this.x); return; }
    if (op === 0xbf) { this._write16(this._fetch16(), this.x); return; }
    if (op === 0xce) { this.u = this._fetch16(); this._setNZ16(this.u); return; } // LDU #
    if (op === 0xde) { this.u = this._read16((this.dp << 8) | this._fetch8()); this._setNZ16(this.u); return; }
    if (op === 0xee) { this.u = this._read16(this._indexed()); this._setNZ16(this.u); return; }
    if (op === 0xfe) { this.u = this._read16(this._fetch16()); this._setNZ16(this.u); return; }
    if (op === 0xdf) { this._write16((this.dp << 8) | this._fetch8(), this.u); return; }
    if (op === 0xef) { this._write16(this._indexed(), this.u); return; }
    if (op === 0xff) { this._write16(this._fetch16(), this.u); return; }
    if (op === 0xcc) { this.d = this._fetch16(); this._setNZ16(this.d); return; } // LDD #
    if (op === 0xdc) { this.d = this._read16((this.dp << 8) | this._fetch8()); this._setNZ16(this.d); return; }
    if (op === 0xec) { this.d = this._read16(this._indexed()); this._setNZ16(this.d); return; }
    if (op === 0xfc) { this.d = this._read16(this._fetch16()); this._setNZ16(this.d); return; }
    if (op === 0xdd) { this._write16((this.dp << 8) | this._fetch8(), this.d); return; }
    if (op === 0xed) { this._write16(this._indexed(), this.d); return; }
    if (op === 0xfd) { this._write16(this._fetch16(), this.d); return; }
    if (op === 0x7e) { this.pc = this._fetch16(); return; } // JMP extended
    if (op === 0x6e) { this.pc = this._indexed(); return; } // JMP indexed
    if (op === 0x8d) { const off = s8(this._fetch8()); this._push16('s', this.pc); this.pc = (this.pc + off) & MASK16; return; }
    if (op === 0xbd) { const target = this._fetch16(); this._push16('s', this.pc); this.pc = target; return; }
    if (op === 0xad) { const target = this._indexed(); this._push16('s', this.pc); this.pc = target; return; }
    if (op === 0x10) {
      const op2 = this._fetch8();
      if (op2 === 0x8e) { this.y = this._fetch16(); this._setNZ16(this.y); return; }
      if (op2 === 0x9e) { this.y = this._read16((this.dp << 8) | this._fetch8()); this._setNZ16(this.y); return; }
      if (op2 === 0xae) { this.y = this._read16(this._indexed()); this._setNZ16(this.y); return; }
      if (op2 === 0xbe) { this.y = this._read16(this._fetch16()); this._setNZ16(this.y); return; }
      if (op2 === 0x9f) { this._write16((this.dp << 8) | this._fetch8(), this.y); return; }
      if (op2 === 0xaf) { this._write16(this._indexed(), this.y); return; }
      if (op2 === 0xbf) { this._write16(this._fetch16(), this.y); return; }
      if (op2 === 0xce) { this.s = this._fetch16(); this._setNZ16(this.s); return; }
      if (op2 === 0xde) { this.s = this._read16((this.dp << 8) | this._fetch8()); this._setNZ16(this.s); return; }
      if (op2 === 0xee) { this.s = this._read16(this._indexed()); this._setNZ16(this.s); return; }
      if (op2 === 0xfe) { this.s = this._read16(this._fetch16()); this._setNZ16(this.s); return; }
      if (op2 === 0xdf) { this._write16((this.dp << 8) | this._fetch8(), this.s); return; }
      if (op2 === 0xef) { this._write16(this._indexed(), this.s); return; }
      if (op2 === 0xff) { this._write16(this._fetch16(), this.s); return; }
      if (op2 >= 0x21 && op2 <= 0x2f) {
        const off = s16(this._fetch16());
        if (this._branchCond(op2)) this.pc = (this.pc + off) & MASK16;
        return;
      }
      throw new Error(`6809: unsupported page-2 opcode 10 ${op2.toString(16)}`);
    }
    if (op === 0x11) {
      const op2 = this._fetch8();
      throw new Error(`6809: unsupported page-3 opcode 11 ${op2.toString(16)}`);
    }
    throw new Error(`6809: unsupported opcode ${op.toString(16)} at $${((this.pc - 1) & MASK16).toString(16)}`);
  }

  /** Execute one instruction, servicing a pending FIRQ/IRQ first. */
  step() {
    if (this.halted) { this.cycles++; return 1; }
    try {
      if (this._serviceInterrupt()) { this.cycles += 12; return 12; }
      const op = this._fetch8();
      this._exec(op);
      this.cycles += 2;
      return 2;
    } catch (err) {
      this.fault = err.message;
      this.halted = true;
      this.cycles += 2;
      return 2;
    }
  }

  runFor(maxCycles = 64) {
    let used = 0;
    while (used < maxCycles && !this.halted) {
      const n = this.step();
      if (n === 0) break;
      used += n;
    }
    return used;
  }

  sendSerial(byte, name) {
    const chip = name ? this.chips[name] : this.acia;
    if (!chip || typeof chip.rxPush !== 'function') return false;
    chip.rxPush(byte & 0xff);
    return true;
  }

  registers() {
    return {
      a: this.a, b: this.b, d: this.d, x: this.x, y: this.y, u: this.u,
      s: this.s, dp: this.dp, cc: this.cc, pc: this.pc, halted: this.halted
    };
  }
}

export default M6809Trainer;
