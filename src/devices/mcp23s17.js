// SPDX-License-Identifier: MPL-2.0
/**
 * Microchip MCP23S17 16-bit SPI GPIO Expander (clean-room implementation).
 *
 * Sibling of the MCP23017: same 22-register BANK=0 map (IODIR/IPOL/GPINTEN/
 * DEFVAL/INTCON/IOCON/GPPU/INTF/INTCAP/GPIO/OLAT for ports A and B),
 * 100 kΩ internal pull-ups, interrupt-on-change and INTA/INTB, but accessed
 * through a 4-wire SPI port (SCK/SI/SO/CS) in mode 0 (0,0).
 *
 * SPI control byte (§3.3.1): 0 1 0 0 A2 A1 A0 R/W.  The hardware address
 * A2:A0 comes from the A2/A1/A0 pins or params.address (0..7).  Every
 * transfer starts with the control byte followed by the register address;
 * write transfers then stream data bytes, read transfers clock them out on
 * SO while SI is ignored.  Register addresses auto-increment unless IOCON
 * SEQOP is set.
 *
 * @module
 */

import { registerDevice } from '../devices.js';
import {
  MCP23017_REG, MCP23017_REG_COUNT, GPA_PINS, GPB_PINS,
  resetRegisters, writeRegister, readRegister, advancePointer,
  syncAllDrives, sensePort, evaluatePortInterrupt,
} from './mcp23017.js';

const R_OUT = 50;
const R_OFF = 1e9;
const R_RESET_PULLUP = 1_000_000;

export const MCP23S17_REG = MCP23017_REG;

function driveEquals(a, b) {
  return a && b && a.vTh === b.vTh && a.rTh === b.rTh;
}

function setSo(state, bit, vcc) {
  const want = bit
    ? { vTh: vcc, rTh: R_OUT }
    : { vTh: 0, rTh: R_OUT };
  if (driveEquals(state.drives.so, want)) return false;
  state.drives.so = want;
  return true;
}

function releaseSo(state) {
  if (driveEquals(state.drives.so, { vTh: 0, rTh: R_OFF })) return false;
  state.drives.so = { vTh: 0, rTh: R_OFF };
  return true;
}

export function registerMcp23s17() {
  registerDevice('mcp23s17', {
    terminals: [
      'vcc', 'gnd', 'cs', 'sck', 'sclk', 'si', 'sdin', 'so', 'mosi', 'miso',
      'reset', 'a0', 'a1', 'a2', 'inta', 'intb',
      ...GPA_PINS, ...GPB_PINS,
    ],

    init(part) {
      const drives = {
        so: { vTh: 0, rTh: R_OFF },
        reset: { vTh: 5.0, rTh: R_RESET_PULLUP },
        inta: { vTh: 5.0, rTh: R_OUT },
        intb: { vTh: 5.0, rTh: R_OUT },
      };
      for (const pin of GPA_PINS) drives[pin] = { vTh: 0, rTh: R_OFF };
      for (const pin of GPB_PINS) drives[pin] = { vTh: 0, rTh: R_OFF };

      const state = {
        drives,
        regs: new Uint8Array(MCP23017_REG_COUNT),
        ptr: 0,
        _first: true,
        _addr: part.params?.address ?? 0,
        _vcc: 5.0,
        _prevRawA: null,
        _prevRawB: null,
        _rawA: 0,
        _rawB: 0,
        _inReset: false,
        _cs: true,
        _sck: false,
        _phase: 'opcode',
        _bit: 0,
        _inByte: 0,
        _txByte: 0,
        _txBit: 0,
        _outEnabled: false,
        _finalVcc: 5.0,
      };
      resetRegisters(state);
      return state;
    },

    reset(part, state) {
      resetRegisters(state);
      state._cs = true;
      state._sck = false;
      state._phase = 'opcode';
      state._bit = 0;
      state._inByte = 0;
      state._outEnabled = false;
      state.drives.so = { vTh: 0, rTh: R_OFF };
      syncAllDrives(state);
    },

    update(part, state, read) {
      const vcc = read('vcc') || 5.0;
      const threshold = vcc * 0.5;
      state._vcc = vcc;
      state._finalVcc = vcc;
      let changed = false;

      // Active-low RESET with internal pull-up aligned to VCC.
      const wantResetPullup = { vTh: vcc, rTh: R_RESET_PULLUP };
      if (!driveEquals(state.drives.reset, wantResetPullup)) {
        state.drives.reset = wantResetPullup;
        changed = true;
      }
      const resetConnected = typeof read.connected === 'function'
        ? read.connected('reset')
        : Boolean(part.terminals?.includes('reset'));
      const resetLow = resetConnected && read('reset') < threshold;
      if (resetLow) {
        if (!state._inReset) {
          state._inReset = true;
          resetRegisters(state);
          state._cs = true;
          state._sck = false;
          state._phase = 'opcode';
          state._bit = 0;
          state._outEnabled = false;
        }
        if (syncAllDrives(state)) changed = true;
        if (driveEquals(state.drives.so, { vTh: 0, rTh: R_OFF })) {
          // already released
        } else {
          state.drives.so = { vTh: 0, rTh: R_OFF };
          changed = true;
        }
        return changed;
      }
      state._inReset = false;

      // Address strapping A2:A0 (0..7); params.address overrides.
      const strapped = (read('a2') > threshold ? 4 : 0)
        | (read('a1') > threshold ? 2 : 0)
        | (read('a0') > threshold ? 1 : 0);
      state._addr = part.params?.address ?? strapped;

      // Sense inputs / interrupt state while the chip is powered.
      state._rawA = sensePort(
        read, GPA_PINS,
        state.regs[MCP23017_REG.IODIRA],
        state.regs[MCP23017_REG.OLATA],
        threshold,
      );
      state._rawB = sensePort(
        read, GPB_PINS,
        state.regs[MCP23017_REG.IODIRB],
        state.regs[MCP23017_REG.OLATB],
        threshold,
      );
      evaluatePortInterrupt(state, false, state._rawA);
      evaluatePortInterrupt(state, true, state._rawB);

      const pick = (names) => {
        if (typeof read.connected === 'function') {
          for (const n of names) if (read.connected(n)) return n;
        }
        return names[0];
      };
      const csHigh = read(pick(['cs'])) > threshold;
      const sckHigh = read(pick(['sck', 'sclk'])) > threshold;
      const siHigh = read(pick(['si', 'sdin', 'mosi'])) > threshold;

      if (csHigh) {
        // Deselect: release SO and restart framing on next falling CS.
        if (!state._cs) {
          if (releaseSo(state)) changed = true;
          state._phase = 'opcode';
          state._bit = 0;
          state._inByte = 0;
          state._outEnabled = false;
        }
        state._cs = csHigh;
        state._sck = sckHigh;
        if (syncAllDrives(state)) changed = true;
        return changed;
      }

      const csFell = state._cs && !csHigh;
      if (csFell) {
        state._phase = 'opcode';
        state._bit = 0;
        state._inByte = 0;
        state._outEnabled = false;
        if (releaseSo(state)) changed = true;
      }
      state._cs = csHigh;

      if (sckHigh && !state._sck) {
        // Rising edge: sample SI (CPOL=0, CPHA=0).
        state._inByte = ((state._inByte << 1) | (siHigh ? 1 : 0)) & 0xff;
        state._bit++;
        if (state._bit === 8) {
          const b = state._inByte;
          state._bit = 0;
          state._inByte = 0;
          changed = this._byte(state, b, vcc) || changed;
        }
      }
      if (!sckHigh && state._sck) {
        // Falling edge: present next SO bit when a read is active.
        if (state._phase === 'read' && state._outEnabled) {
          const bit = (state._txByte >> (7 - state._txBit)) & 1;
          if (setSo(state, bit, vcc)) changed = true;
          state._txBit++;
          if (state._txBit === 8) {
            advancePointer(state);
            state._txByte = readRegister(state, state.ptr);
            state._txBit = 0;
          }
        } else if (!driveEquals(state.drives.so, { vTh: 0, rTh: R_OFF })) {
          if (releaseSo(state)) changed = true;
        }
      }
      state._sck = sckHigh;

      if (syncAllDrives(state)) changed = true;
      return changed;
    },

    _byte(state, b, vcc) {
      if (state._phase === 'dead') return false;
      if (state._phase === 'opcode') {
        // Control byte: 0 1 0 0 A2 A1 A0 R/W.
        const validPrefix = (b & 0xf0) === 0x40;
        const hwAddr = (b >> 1) & 0x07;
        if (!validPrefix || hwAddr !== (state._addr & 0x07)) {
          state._phase = 'dead';
          state._outEnabled = false;
          releaseSo(state);
          return true;
        }
        state._readTransfer = (b & 1) === 1;
        state._phase = 'addr';
        return false;
      }
      if (state._phase === 'addr') {
        state.ptr = b % MCP23017_REG_COUNT;
        if (state._readTransfer) {
          state._phase = 'read';
          state._txByte = readRegister(state, state.ptr);
          state._txBit = 0;
          state._outEnabled = true;
        } else {
          state._phase = 'write';
          state._outEnabled = false;
        }
        return false;
      }
      if (state._phase === 'write') {
        writeRegister(state, state.ptr, b);
        advancePointer(state);
        return true;
      }
      if (state._phase === 'read') {
        // SI is ignored while clocking data out.
        return false;
      }
      return false;
    },
  });
}

export default registerMcp23s17;
