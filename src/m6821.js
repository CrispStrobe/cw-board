// SPDX-License-Identifier: MIT
//
// Motorola MC6820/MC6821 Peripheral Interface Adapter — the 6502/6800
// peripheral subset used by Apple-1-style terminals.
//
// Four register addresses (RS1,RS0):
//   0: ORA when CRA bit2 is 1, else DDRA
//   1: CRA
//   2: ORB when CRB bit2 is 1, else DDRB
//   3: CRB
//
// Each side has an 8-bit output register, a direction register (1=output),
// and a control register. Cx1 edge flags live in control bits 7 (IRQx1),
// enabled by bit 0; bit 1 selects falling (0) or rising (1) edge detection.
// Reading the data register clears the side's Cx1/Cx2 flags, exactly as a
// strobed key read acknowledges the PIA. External input bytes and Cx1 lines
// are driven with setInput/setCA1/setCB1; strobeKey supplies the Apple-1
// keyboard's data byte plus one CRA1 edge.
//
// Not modelled: CA2/CB2 handshake modes, output drive modes and the full
// interrupt priority chain (the machine's shared IRQB ORs irqAsserted).

export class M6821 {
  /**
   * @param {{ onPortChange?: (port: 'a'|'b', value: number, ddr: number) => void,
   *           onPortRead?: (port: 'a'|'b', ddr: number) => void,
   *           onIrqChange?: (asserted: boolean) => void }} [hooks]
   */
  constructor(hooks = {}) {
    this.hooks = hooks;
    this.reset();
  }

  reset() {
    this.ora = 0; this.orb = 0;
    this.ddra = 0; this.ddrb = 0;
    this.cra = 0; this.crb = 0;
    this.inA = 0; this.inB = 0;
    this.ca1 = 1; this.ca2 = 1;
    this.cb1 = 1; this.cb2 = 1;
    this._irq = false;
  }

  get irqAsserted() { return this._irq; }

  _syncIrq() {
    const asserted = !!(((this.cra & 0x01) && (this.cra & 0x80)) ||
                        ((this.crb & 0x01) && (this.crb & 0x80)));
    if (asserted !== this._irq) {
      this._irq = asserted;
      this.hooks.onIrqChange?.(asserted);
    }
  }

  /** Drive a CxA input line and latch its flag on the configured edge. */
  setCA1(level) { return this._setFlagLine('ca1', level); }
  setCB1(level) { return this._setFlagLine('cb1', level); }
  _setFlagLine(which, level) {
    const next = level ? 1 : 0;
    const prev = this[which];
    if (next === prev) return false;
    this[which] = next;
    const side = which === 'ca1' ? 'a' : 'b';
    const ctrl = side === 'a' ? this.cra : this.crb;
    const rising = !!(ctrl & 0x02);
    const edge = rising ? next === 1 : next === 0;
    if (!edge) return false;
    if (side === 'a') this.cra |= 0x80; else this.crb |= 0x80;
    this._syncIrq();
    return true;
  }

  /** Keyboard helper: put a key on port A and pulse CA1 (one flag edge). */
  strobeKey(byte) {
    this.inA = byte & 0xff;
    // Return the line low then high; whichever polarity is selected sees
    // exactly one active edge, and the line finishes high.
    this._setFlagLine('ca1', 0);
    this._setFlagLine('ca1', 1);
    return this;
  }

  /** Port input pin drive, in the same shape as the 8255/VIA chips. */
  setInput(port, bit, level) {
    if (!Number.isInteger(bit) || bit < 0 || bit > 7) return false;
    const mask = 1 << bit;
    if (port === 'a') this.inA = level ? (this.inA | mask) : (this.inA & ~mask);
    else if (port === 'b') this.inB = level ? (this.inB | mask) : (this.inB & ~mask);
    else return false;
    return true;
  }

  setInputPort(port, value) {
    if (port === 'a') this.inA = value & 0xff;
    else if (port === 'b') this.inB = value & 0xff;
    else return false;
    return true;
  }

  read(reg) {
    const r = reg & 3;
    if (r === 0) {
      if (!(this.cra & 0x04)) return this.ddra;
      this.hooks.onPortRead?.('a', this.ddra);
      const value = (this.ora & this.ddra) | (this.inA & ~this.ddra & 0xff);
      if (this.cra & 0xc0) { this.cra &= ~0xc0; this._syncIrq(); }
      return value & 0xff;
    }
    if (r === 1) return this.cra & 0xff;
    if (r === 2) {
      if (!(this.crb & 0x04)) return this.ddrb;
      this.hooks.onPortRead?.('b', this.ddrb);
      const value = (this.orb & this.ddrb) | (this.inB & ~this.ddrb & 0xff);
      if (this.crb & 0xc0) { this.crb &= ~0xc0; this._syncIrq(); }
      return value & 0xff;
    }
    return this.crb & 0xff;
  }

  write(reg, value) {
    const r = reg & 3;
    const v = value & 0xff;
    if (r === 0) {
      if (this.cra & 0x04) this.ora = v;
      else this.ddra = v;
      this.hooks.onPortChange?.('a', this.ora, this.ddra);
      return;
    }
    if (r === 1) {
      this.cra = (this.cra & 0xc0) | (v & 0x3f);
      this._syncIrq();
      return;
    }
    if (r === 2) {
      if (this.crb & 0x04) this.orb = v;
      else this.ddrb = v;
      this.hooks.onPortChange?.('b', this.orb, this.ddrb);
      return;
    }
    this.crb = (this.crb & 0xc0) | (v & 0x3f);
    this._syncIrq();
  }

  getState() {
    return {
      ora: this.ora, orb: this.orb, ddra: this.ddra, ddrb: this.ddrb,
      cra: this.cra, crb: this.crb, inA: this.inA, inB: this.inB,
      ca1: this.ca1, ca2: this.ca2, cb1: this.cb1, cb2: this.cb2,
      irq: this._irq
    };
  }

  setState(s) {
    Object.assign(this, {
      ora: s.ora & 0xff, orb: s.orb & 0xff, ddra: s.ddra & 0xff, ddrb: s.ddrb & 0xff,
      cra: s.cra & 0xff, crb: s.crb & 0xff, inA: s.inA & 0xff, inB: s.inB & 0xff,
      ca1: s.ca1 ? 1 : 0, ca2: s.ca2 ? 1 : 0, cb1: s.cb1 ? 1 : 0, cb2: s.cb2 ? 1 : 0
    });
    this._irq = !!s.irq;
  }
}

export default M6821;
