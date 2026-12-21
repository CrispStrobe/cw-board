// SPDX-License-Identifier: MIT
//
// RCA CDP1802 COSMAC ELF machine.
//
// The front panel has LOAD/RUN modes, a byte INPUT (deposit) action, four EF
// input switches, the Q output flip-flop and DMA input. R0 is the 16-bit
// address/PC register; in LOAD mode each accepted deposit writes M(R0) and
// advances R0 once. RUN executes the deposited program from the chosen start
// address (0 by default), with short/long branches on EF1-EF4, Q=0/1, BZ/BNZ
// and BDF/BNF, plus the common register-transfer, load/store, arithmetic and
// OUT/INP opcodes the ELF monitor and blink programs use.
//
// Memory is the ELF's 256-byte page (configurable power-of-two memoryBytes);
// an address wraps through that page. DMA input writes bytes at R0 and
// advances it only while the DMA bus is not stalled.
const MASK16 = 0xffff;

export class Cdp1802Machine {
  /**
   * @param {{ memoryBytes?: number, ef?: number[], onQChange?: (level: 0|1, cycles: number) => void,
   *           onOut?: (port: number, value: number, cycles: number) => void }} [opts]
   */
  constructor(opts = {}) {
    const bytes = opts.memoryBytes ?? 0x100;
    if (!Number.isInteger(bytes) || bytes < 1 || (bytes & (bytes - 1)) !== 0) {
      throw new RangeError('CDP1802 ELF memoryBytes must be a positive power of two');
    }
    this.memoryBytes = bytes;
    this.mem = new Uint8Array(bytes);
    this.r = new Uint16Array(16);
    this.d = 0;
    this.df = 0;
    this.q = 0;
    this.ef = [0, 0, 0, 0];
    if (opts.ef) for (let i = 0; i < 4; i++) this.ef[i] = opts.ef[i] ? 1 : 0;
    this.p = 0;
    this.x = 0;
    this.ie = true;
    this.t = 0;
    this.waiting = false;
    this.mode = 'load';
    this.cycles = 0;
    this.dmaStalled = false;
    this.qEvents = [];
    this.outEvents = [];
    this.inPorts = new Uint8Array(8);
    this.hooks = opts;
  }

  /** CLEAR: all registers zero, p=x=0, mode LOAD, memory erased to 00. */
  reset() {
    this.mem.fill(0);
    this.r.fill(0);
    this.d = 0; this.df = 0; this.q = 0; this.p = 0; this.x = 0;
    this.ie = true; this.t = 0; this.waiting = false; this.mode = 'load';
    this.cycles = 0; this.dmaStalled = false;
    this.qEvents.length = 0; this.outEvents.length = 0;
  }

  _addr(addr) { return addr & (this.memoryBytes - 1); }
  _read(addr) { return this.mem[this._addr(addr)]; }
  _write(addr, value) { this.mem[this._addr(addr)] = value & 0xff; }

  /** Front-panel LOAD mode: deposit one byte at R0 and advance R0 once. */
  deposit(byte) {
    if (this.mode !== 'load') return false;
    if (!Number.isInteger(byte) || byte < 0 || byte > 255) {
      throw new RangeError('CDP1802 deposit expects one byte');
    }
    this._write(this.r[0], byte);
    this.r[0] = (this.r[0] + 1) & MASK16;
    this.cycles += 1;
    return true;
  }

  /** CLEAR the panel pointer without changing memory. */
  clearPanel() { this.r[0] = 0; return 0; }

  setLoadMode() { this.mode = 'load'; this.waiting = false; return this; }
  /** Leave LOAD and start RUN at address (0 by default) through P=R0. */
  start(address = 0) {
    this.mode = 'run';
    this.p = 0;
    this.r[0] = address & MASK16;
    this.waiting = false;
    return this;
  }

  /** EF1-EF4 switch input levels (1..4). */
  setSwitch(which, level) {
    if (!Number.isInteger(which) || which < 1 || which > 4) {
      throw new RangeError('CDP1802 EF switch is 1..4');
    }
    this.ef[which - 1] = level ? 1 : 0;
    return this.ef[which - 1];
  }
  setEF(which, level) { return this.setSwitch(which, level); }

  /** External DMA bus stall: a stalled request must not touch memory or R0. */
  setDmaStalled(stalled) { this.dmaStalled = !!stalled; return this; }

  /** DMA input byte: store at R0 and advance R0 only when the bus is ready. */
  dmaIn(byte) {
    if (this.dmaStalled || byte == null) return false;
    if (!Number.isInteger(byte) || byte < 0 || byte > 255) {
      throw new RangeError('CDP1802 DMA byte must be 0..255');
    }
    this._write(this.r[0], byte);
    this.r[0] = (this.r[0] + 1) & MASK16;
    this.cycles += 1;
    if (this.mode === 'run') this.waiting = false;
    return true;
  }

  dmaInBytes(bytes) {
    let accepted = 0;
    for (const byte of bytes) {
      if (!this.dmaIn(byte)) break;
      accepted++;
    }
    return accepted;
  }

  _setQ(level) {
    const next = level ? 1 : 0;
    if (this.q === next) return;
    this.q = next;
    this.qEvents.push({ level: next, cycles: this.cycles });
    this.hooks.onQChange?.(next, this.cycles);
  }

  _fetch8() {
    const at = this.r[this.p] & MASK16;
    const v = this._read(at);
    this.r[this.p] = (at + 1) & MASK16;
    return v;
  }

  _fetch16() { const hi = this._fetch8(); const lo = this._fetch8(); return (hi << 8) | lo; }
  _rx() { return this.x & 0xf; }
  _incRx() { const n = this._rx(); this.r[n] = (this.r[n] + 1) & MASK16; }
  _decRx() { const n = this._rx(); this.r[n] = (this.r[n] - 1) & MASK16; }

  _add(v, carry = 0) {
    const sum = this.d + v + carry;
    this.df = sum > 0xff ? 1 : 0;
    this.d = sum & 0xff;
  }

  _sub(left, right, borrow = 0) {
    const diff = left - right - borrow;
    this.df = diff >= 0 ? 1 : 0;
    this.d = diff & 0xff;
  }

  _branchCondition(op) {
    switch (op) {
      case 0x30: return true;
      case 0x31: return this.q === 1;
      case 0x32: return this.d === 0;
      case 0x33: return this.df === 1;
      case 0x34: return this.ef[0] === 1;
      case 0x35: return this.ef[1] === 1;
      case 0x36: return this.ef[2] === 1;
      case 0x37: return this.ef[3] === 1;
      case 0x39: return this.q === 0;
      case 0x3a: return this.d !== 0;
      case 0x3b: return this.df === 0;
      case 0x3c: return this.ef[0] === 0;
      case 0x3d: return this.ef[1] === 0;
      case 0x3e: return this.ef[2] === 0;
      case 0x3f: return this.ef[3] === 0;
      default: return false;
    }
  }

  _longBranchCondition(op) {
    switch (op) {
      case 0xc0: return true;
      case 0xc1: return this.q === 1;
      case 0xc2: return this.d === 0;
      case 0xc3: return this.df === 1;
      case 0xc9: return this.q === 0;
      case 0xca: return this.d !== 0;
      case 0xcb: return this.df === 0;
      default: return false;
    }
  }

  _longSkipCondition(op) {
    switch (op) {
      case 0xc5: return this.q === 0;
      case 0xc6: return this.d !== 0;
      case 0xc7: return this.df === 0;
      case 0xc8: return true;
      case 0xcc: return this.ie;
      case 0xcd: return this.q === 1;
      case 0xce: return this.d === 0;
      case 0xcf: return this.df === 1;
      default: return false;
    }
  }

  _exec(op) {
    // Short branch/skip group.
    if ((op & 0xf0) === 0x30) {
      if (op === 0x38) { // SKP: skip the next byte
        this.r[this.p] = (this.r[this.p] + 1) & MASK16;
        return;
      }
      // The operand address supplies the page, including at a page boundary.
      const page = this.r[this.p] & 0xff00;
      const low = this._fetch8();
      if (this._branchCondition(op)) this.r[this.p] = page | low;
      return;
    }
    // Register transfer and arithmetic opcode map.
    if (op === 0x00) { this.waiting = true; return; }
    if ((op & 0xf0) === 0x00) {
      const n = op & 0xf; this.d = this._read(this.r[n]); return;             // LDN Rn
    }
    if ((op & 0xf0) === 0x10) {
      const n = op & 0xf; this.r[n] = (this.r[n] + 1) & MASK16; return;        // INC Rn
    }
    if ((op & 0xf0) === 0x20) {
      const n = op & 0xf; this.r[n] = (this.r[n] - 1) & MASK16; return;        // DEC Rn
    }
    if ((op & 0xf0) === 0x40) {                                                // LDA Rn
      const n = op & 0xf; this.d = this._read(this.r[n]); this.r[n] = (this.r[n] + 1) & MASK16; return;
    }
    if ((op & 0xf0) === 0x50) {                                                // STR Rn
      const n = op & 0xf; this._write(this.r[n], this.d); return;
    }
    if (op === 0x60) { this._incRx(); return; }                                // IRX
    if (op >= 0x61 && op <= 0x67) {                                            // OUT 1-7
      const port = op & 7;
      const value = this._read(this.r[this._rx()]);
      this._incRx();
      this.outEvents.push({ port, value, cycles: this.cycles });
      this.hooks.onOut?.(port, value, this.cycles);
      return;
    }
    if (op >= 0x69 && op <= 0x6f) {                                            // INP 1-7
      const port = op & 7;
      this.d = this.inPorts[port];
      this._write(this.r[this._rx()], this.d);
      return;
    }
    if (op === 0x70 || op === 0x71) {                                         // RET / DIS
      const selectors = this._read(this.r[this._rx()]);
      this._incRx();
      this.x = selectors >> 4;
      this.p = selectors & 0xf;
      this.ie = op === 0x70;
      return;
    }
    if (op === 0x72) {                                                         // LDXA
      this.d = this._read(this.r[this._rx()]); this._incRx(); return;
    }
    if (op === 0x73) {                                                         // STXD
      this._write(this.r[this._rx()], this.d); this._decRx(); return;
    }
    if (op === 0x74) { this._add(this._read(this.r[this._rx()]), this.df); return; } // ADC
    if (op === 0x75) { this._sub(this._read(this.r[this._rx()]), this.d, this.df ? 0 : 1); return; } // SDB
    if (op === 0x76) {                                                         // SHRC
      const cy = this.d & 1; this.d = (this.d >> 1) | (this.df << 7); this.df = cy; return;
    }
    if (op === 0x77) { this._sub(this.d, this._read(this.r[this._rx()]), this.df ? 0 : 1); return; } // SMB
    if (op === 0x78) { this._write(this.r[this._rx()], this.t); return; }        // SAV
    if (op === 0x79) {                                                         // MARK
      this.t = (this.x << 4) | this.p;
      this._write(this.r[2], this.t);
      this.x = this.p;
      this.r[2] = (this.r[2] - 1) & MASK16;
      return;
    }
    if (op === 0x7a) { this._setQ(0); return; }                                // REQ
    if (op === 0x7b) { this._setQ(1); return; }                                // SEQ
    if (op === 0x7c) { this._add(this._fetch8(), this.df); return; }           // ADCI
    if (op === 0x7d) { this._sub(this._fetch8(), this.d, this.df ? 0 : 1); return; }   // SDBI
    if (op === 0x7e) {                                                         // SHLC
      const cy = (this.d >> 7) & 1; this.d = ((this.d << 1) | this.df) & 0xff; this.df = cy; return;
    }
    if (op === 0x7f) { this._sub(this.d, this._fetch8(), this.df ? 0 : 1); return; }   // SMBI
    if ((op & 0xf0) === 0x80) { this.d = this.r[op & 0xf] & 0xff; return; }    // GLO Rn
    if ((op & 0xf0) === 0x90) { this.d = (this.r[op & 0xf] >> 8) & 0xff; return; } // GHI Rn
    if ((op & 0xf0) === 0xa0) {
      const n = op & 0xf; this.r[n] = (this.r[n] & 0xff00) | this.d; return;   // PLO Rn
    }
    if ((op & 0xf0) === 0xb0) {
      const n = op & 0xf; this.r[n] = (this.r[n] & 0x00ff) | (this.d << 8); return; // PHI Rn
    }
    if ((op & 0xf0) === 0xc0) {
      if (this._longSkipCondition(op)) {
        this.r[this.p] = (this.r[this.p] + 2) & MASK16;
      } else if (op <= 0xc3 || (op >= 0xc9 && op <= 0xcb)) {
        const addr = this._fetch16();
        if (this._longBranchCondition(op)) this.r[this.p] = addr;
      }
      return;
    }
    if ((op & 0xf0) === 0xd0) { this.p = op & 0xf; return; }                  // SEP Rn
    if ((op & 0xf0) === 0xe0) { this.x = op & 0xf; return; }                  // SEX Rn
    if (op === 0xf0) { this.d = this._read(this.r[this._rx()]); return; }      // LDX
    if (op === 0xf1) { this.d = (this.d | this._read(this.r[this._rx()])) & 0xff; return; }
    if (op === 0xf2) { this.d = (this.d & this._read(this.r[this._rx()])) & 0xff; return; }
    if (op === 0xf3) { this.d = (this.d ^ this._read(this.r[this._rx()])) & 0xff; return; }
    if (op === 0xf4) { this._add(this._read(this.r[this._rx()]), 0); return; }
    if (op === 0xf5) { this._sub(this._read(this.r[this._rx()]), this.d, 0); return; }
    if (op === 0xf6) {                                                         // SHR
      const cy = this.d & 1; this.d >>= 1; this.df = cy; return;
    }
    if (op === 0xf7) { this._sub(this.d, this._read(this.r[this._rx()]), 0); return; }
    if (op === 0xf8) { this.d = this._fetch8(); return; }                     // LDI
    if (op === 0xf9) { this.d |= this._fetch8(); return; }                    // ORI
    if (op === 0xfa) { this.d &= this._fetch8(); return; }                    // ANI
    if (op === 0xfb) { this.d ^= this._fetch8(); return; }                    // XRI
    if (op === 0xfc) { this._add(this._fetch8(), 0); return; }                // ADI
    if (op === 0xfd) { this._sub(this._fetch8(), this.d, 0); return; }                // SDI
    if (op === 0xfe) {                                                         // SHL
      const cy = (this.d >> 7) & 1; this.d = (this.d << 1) & 0xff; this.df = cy; return;
    }
    if (op === 0xff) { this._sub(this.d, this._fetch8(), 0); return; }                // SMI
    throw new Error(`CDP1802: unsupported opcode ${op.toString(16).padStart(2, '0')}h`);
  }

  /** Execute one instruction and return the cycles charged. */
  step() {
    if (this.mode !== 'run') return 0;
    this.hooks.beforeStep?.();
    if (this.waiting) return 1;
    const op = this._fetch8();
    if (op === 0x00) { this.waiting = true; this.cycles += 2; return 2; }
    this._exec(op);
    const charged = (op & 0xf0) === 0xc0 ? 3 : 2;
    this.cycles += charged;
    return charged;
  }

  /** Run up to a cycle budget (bounded per call), stopping on IDL/WAIT. */
  runFor(maxCycles = 16) {
    let used = 0;
    while (used < maxCycles && this.mode === 'run' && !this.waiting) {
      const n = this.step();
      if (n === 0) break;
      used += n;
    }
    return used;
  }
}

export default Cdp1802Machine;
