// SPDX-License-Identifier: MPL-2.0
/**
 * Microchip MCP23017 16-bit I2C GPIO Expander (clean-room implementation).
 *
 * Implements the BANK=0 register map per Microchip DS20001952:
 *   0x00 IODIRA    0x01 IODIRB    (1 = input [default 0xFF], 0 = output)
 *   0x02 IPOLA     0x03 IPOLB     (1 = invert input polarity in GPIO)
 *   0x04 GPINTENA  0x05 GPINTENB  (1 = enable interrupt-on-change)
 *   0x06 DEFVALA   0x07 DEFVALB   (default compare value when INTCON=1)
 *   0x08 INTCONA   0x09 INTCONB   (1 = compare vs DEFVAL, 0 = vs previous)
 *   0x0A IOCON     0x0B IOCON     (MIRROR[6], SEQOP[5], ODR[2], INTPOL[1])
 *   0x0C GPPUA     0x0D GPPUB     (1 = enable 100k internal pull-up on input)
 *   0x0E INTFA     0x0F INTFB     (read-only interrupt flag register)
 *   0x10 INTCAPA   0x11 INTCAPB   (read-only captured GPIO on interrupt)
 *   0x12 GPIOA     0x13 GPIOB     (read = port levels, write = OLAT)
 *   0x14 OLATA     0x15 OLATB     (output latch)
 *
 * 7-bit I2C address: 0x20 | (A2 << 2) | (A1 << 1) | A0, or params.address.
 *
 * @module
 */

import { registerDevice } from '../devices.js';
import { createI2CSlave, feedI2CSlave } from './i2c-slave.js';

const R_OUT = 50;
const R_OFF = 1e9;
const R_PULLUP = 100_000;
const R_RESET_PULLUP = 1_000_000;

export const MCP23017_REG = Object.freeze({
  IODIRA:   0x00,
  IODIRB:   0x01,
  IPOLA:    0x02,
  IPOLB:    0x03,
  GPINTENA: 0x04,
  GPINTENB: 0x05,
  DEFVALA:  0x06,
  DEFVALB:  0x07,
  INTCONA:  0x08,
  INTCONB:  0x09,
  IOCONA:   0x0A,
  IOCONB:   0x0B,
  GPPUA:    0x0C,
  GPPUB:    0x0D,
  INTFA:    0x0E,
  INTFB:    0x0F,
  INTCAPA:  0x10,
  INTCAPB:  0x11,
  GPIOA:    0x12,
  GPIOB:    0x13,
  OLATA:    0x14,
  OLATB:    0x15,
});

export const MCP23017_REG_COUNT = 0x16;
const REG_COUNT = MCP23017_REG_COUNT;

export const GPA_PINS = ['gpa0', 'gpa1', 'gpa2', 'gpa3', 'gpa4', 'gpa5', 'gpa6', 'gpa7'];
export const GPB_PINS = ['gpb0', 'gpb1', 'gpb2', 'gpb3', 'gpb4', 'gpb5', 'gpb6', 'gpb7'];

export function resetRegisters(state) {
  state.regs.fill(0);
  state.regs[MCP23017_REG.IODIRA] = 0xFF;
  state.regs[MCP23017_REG.IODIRB] = 0xFF;
  state.ptr = 0;
  state._first = true;
  state._prevRawA = null;
  state._prevRawB = null;
  state._rawA = 0;
  state._rawB = 0;
}

function driveEquals(a, b) {
  return a && b && a.vTh === b.vTh && a.rTh === b.rTh;
}

export function syncPortDrives(state, portPins, iodir, gppu, olat, vcc) {
  let changed = false;
  for (let i = 0; i < 8; i++) {
    const isInput = ((iodir >> i) & 1) === 1;
    let next;
    if (isInput) {
      const pullup = ((gppu >> i) & 1) === 1;
      next = pullup ? { vTh: vcc, rTh: R_PULLUP } : { vTh: 0, rTh: R_OFF };
    } else {
      const bit = (olat >> i) & 1;
      next = { vTh: bit ? vcc : 0, rTh: R_OUT };
    }
    const pin = portPins[i];
    if (!driveEquals(state.drives[pin], next)) {
      state.drives[pin] = next;
      changed = true;
    }
  }
  return changed;
}

export function computeIntDrive(active, iocon, vcc) {
  const odr = (iocon & 0x04) !== 0;
  const intpol = (iocon & 0x02) !== 0;
  if (odr) {
    // Open-drain active-low regardless of INTPOL (datasheet §3.5.6)
    return active ? { vTh: 0, rTh: R_OUT } : { vTh: 0, rTh: R_OFF };
  }
  // Push-pull: INTPOL=0 -> active-low, INTPOL=1 -> active-high
  const high = intpol ? active : !active;
  return { vTh: high ? vcc : 0, rTh: R_OUT };
}

export function syncIntDrives(state, vcc) {
  const iocon = state.regs[MCP23017_REG.IOCONA];
  const mirror = (iocon & 0x40) !== 0;
  const activeA = state.regs[MCP23017_REG.INTFA] !== 0;
  const activeB = state.regs[MCP23017_REG.INTFB] !== 0;
  const wantA = mirror ? (activeA || activeB) : activeA;
  const wantB = mirror ? (activeA || activeB) : activeB;

  let changed = false;
  const nextA = computeIntDrive(wantA, iocon, vcc);
  const nextB = computeIntDrive(wantB, iocon, vcc);
  if (!driveEquals(state.drives.inta, nextA)) {
    state.drives.inta = nextA;
    changed = true;
  }
  if (!driveEquals(state.drives.intb, nextB)) {
    state.drives.intb = nextB;
    changed = true;
  }
  return changed;
}

export function syncAllDrives(state) {
  const vcc = state._vcc;
  const cA = syncPortDrives(
    state,
    GPA_PINS,
    state.regs[MCP23017_REG.IODIRA],
    state.regs[MCP23017_REG.GPPUA],
    state.regs[MCP23017_REG.OLATA],
    vcc
  );
  const cB = syncPortDrives(
    state,
    GPB_PINS,
    state.regs[MCP23017_REG.IODIRB],
    state.regs[MCP23017_REG.GPPUB],
    state.regs[MCP23017_REG.OLATB],
    vcc
  );
  const cInt = syncIntDrives(state, vcc);
  return cA || cB || cInt;
}

export function sensePort(read, portPins, iodir, olat, threshold) {
  let raw = 0;
  for (let i = 0; i < 8; i++) {
    const isInput = ((iodir >> i) & 1) === 1;
    const bit = isInput ? (read(portPins[i]) > threshold ? 1 : 0) : ((olat >> i) & 1);
    if (bit) raw |= (1 << i);
  }
  return raw;
}

export function applyPolarity(raw, ipol, iodir) {
  // IPOL inverts the logic state of input pins only.
  return (raw ^ (ipol & iodir)) & 0xFF;
}

export function evaluatePortInterrupt(state, isPortB, rawNow) {
  const iodir = state.regs[isPortB ? MCP23017_REG.IODIRB : MCP23017_REG.IODIRA];
  const ipol = state.regs[isPortB ? MCP23017_REG.IPOLB : MCP23017_REG.IPOLA];
  const gpinten = state.regs[isPortB ? MCP23017_REG.GPINTENB : MCP23017_REG.GPINTENA];
  const defval = state.regs[isPortB ? MCP23017_REG.DEFVALB : MCP23017_REG.DEFVALA];
  const intcon = state.regs[isPortB ? MCP23017_REG.INTCONB : MCP23017_REG.INTCONA];
  const intfIdx = isPortB ? MCP23017_REG.INTFB : MCP23017_REG.INTFA;
  const intcapIdx = isPortB ? MCP23017_REG.INTCAPB : MCP23017_REG.INTCAPA;
  const gpioIdx = isPortB ? MCP23017_REG.GPIOB : MCP23017_REG.GPIOA;

  const gpioVal = applyPolarity(rawNow, ipol, iodir);
  state.regs[gpioIdx] = gpioVal;

  const prevKey = isPortB ? '_prevRawB' : '_prevRawA';
  const prevRaw = state[prevKey];
  state[prevKey] = rawNow;
  if (prevRaw === null) {
    // First sample after reset establishes the baseline without false edges.
    return;
  }

  const enabledInputs = gpinten & iodir;
  if (enabledInputs === 0) return;

  let triggered = 0;
  for (let i = 0; i < 8; i++) {
    const mask = 1 << i;
    if ((enabledInputs & mask) === 0) continue;
    const bitNow = (rawNow >> i) & 1;
    const compareDefval = (intcon & mask) !== 0;
    if (compareDefval) {
      const bitDef = (defval >> i) & 1;
      if (bitNow !== bitDef) triggered |= mask;
    } else {
      const bitPrev = (prevRaw >> i) & 1;
      if (bitNow !== bitPrev) triggered |= mask;
    }
  }

  if (triggered !== 0) {
    // Capture GPIO only on the first interrupt event until cleared.
    if (state.regs[intfIdx] === 0) {
      state.regs[intcapIdx] = gpioVal;
    }
    state.regs[intfIdx] |= triggered;
  }
}

export function writeRegister(state, reg, val) {
  const b = val & 0xFF;
  switch (reg) {
    case MCP23017_REG.INTFA:
    case MCP23017_REG.INTFB:
    case MCP23017_REG.INTCAPA:
    case MCP23017_REG.INTCAPB:
      // Read-only registers
      return;
    case MCP23017_REG.IOCONA:
    case MCP23017_REG.IOCONB:
      // Shared IOCON register (BANK=0 kept; bit 0 is unimplemented)
      state.regs[MCP23017_REG.IOCONA] = b & 0x7E;
      state.regs[MCP23017_REG.IOCONB] = b & 0x7E;
      break;
    case MCP23017_REG.GPIOA:
    case MCP23017_REG.OLATA:
      // Writing GPIOA modifies OLATA (datasheet §3.5.10)
      state.regs[MCP23017_REG.OLATA] = b;
      break;
    case MCP23017_REG.GPIOB:
    case MCP23017_REG.OLATB:
      state.regs[MCP23017_REG.OLATB] = b;
      break;
    default:
      if (reg < REG_COUNT) {
        state.regs[reg] = b;
      }
      break;
  }
  syncAllDrives(state);
}

export function readRegister(state, reg) {
  if (reg >= REG_COUNT) return 0x00;
  const val = state.regs[reg];
  // Reading GPIO or INTCAP clears the corresponding port's interrupt flags.
  if (reg === MCP23017_REG.GPIOA || reg === MCP23017_REG.INTCAPA) {
    state.regs[MCP23017_REG.INTFA] = 0x00;
    syncIntDrives(state, state._vcc);
  } else if (reg === MCP23017_REG.GPIOB || reg === MCP23017_REG.INTCAPB) {
    state.regs[MCP23017_REG.INTFB] = 0x00;
    syncIntDrives(state, state._vcc);
  }
  return val;
}

export function advancePointer(state) {
  // SEQOP (IOCON bit 5): 0 = sequential auto-increment, 1 = disabled (byte mode)
  if ((state.regs[MCP23017_REG.IOCONA] & 0x20) === 0) {
    state.ptr = (state.ptr + 1) % REG_COUNT;
  }
}

export function registerMcp23017() {
  registerDevice('mcp23017', {
    terminals: [
      'vcc', 'gnd', 'sda', 'scl',
      'a0', 'a1', 'a2', 'reset',
      'inta', 'intb',
      ...GPA_PINS,
      ...GPB_PINS,
    ],

    init(part) {
      const drives = {
        sda: { vTh: 0, rTh: R_OFF },
        reset: { vTh: 5.0, rTh: R_RESET_PULLUP },
        inta: { vTh: 5.0, rTh: R_OUT },
        intb: { vTh: 5.0, rTh: R_OUT },
      };
      for (const pin of GPA_PINS) drives[pin] = { vTh: 0, rTh: R_OFF };
      for (const pin of GPB_PINS) drives[pin] = { vTh: 0, rTh: R_OFF };

      const state = {
        drives,
        regs: new Uint8Array(REG_COUNT),
        ptr: 0,
        _first: true,
        _addr: part.params?.address ?? 0x20,
        _vcc: 5.0,
        _prevRawA: null,
        _prevRawB: null,
        _rawA: 0,
        _rawB: 0,
        _inReset: false,
      };
      resetRegisters(state);

      state._i2c = createI2CSlave({
        onAddress: (a7, rw) => {
          if (state._inReset) return false;
          const mine = a7 === state._addr;
          if (mine && rw === 0) state._first = true;
          return mine;
        },
        onWriteByte: (b) => {
          if (state._first) {
            state.ptr = b % REG_COUNT;
            state._first = false;
            return true;
          }
          writeRegister(state, state.ptr, b);
          advancePointer(state);
          return true;
        },
        onReadByte: () => {
          const v = readRegister(state, state.ptr);
          advancePointer(state);
          return v;
        },
      });
      return state;
    },

    reset(part, state) {
      resetRegisters(state);
      syncAllDrives(state);
    },

    update(part, state, read) {
      const vcc = read('vcc') || 5.0;
      const threshold = vcc * 0.5;
      state._vcc = vcc;

      // Keep weak pull-up on active-low RESET aligned with VCC so an unwired
      // RESET pin stays inactive while an external GND drive asserts reset.
      let changed = false;
      const wantResetPullup = { vTh: vcc, rTh: R_RESET_PULLUP };
      if (!driveEquals(state.drives.reset, wantResetPullup)) {
        state.drives.reset = wantResetPullup;
        changed = true;
      }

      const strapped = 0x20
        | (read('a0') > threshold ? 1 : 0)
        | ((read('a1') > threshold ? 1 : 0) << 1)
        | ((read('a2') > threshold ? 1 : 0) << 2);
      state._addr = part.params?.address ?? strapped;

      // Active-low hardware RESET pin (unconnected pin floats high internally)
      const resetConnected = typeof read.connected === 'function'
        ? read.connected('reset')
        : Boolean(part.terminals?.includes('reset'));
      const resetLow = resetConnected && read('reset') < threshold;
      if (resetLow) {
        if (!state._inReset) {
          state._inReset = true;
          resetRegisters(state);
        }
        if (syncAllDrives(state)) changed = true;
        if (state.drives.sda.rTh !== R_OFF) {
          state.drives.sda = { vTh: 0, rTh: R_OFF };
          changed = true;
        }
        return changed;
      }
      state._inReset = false;

      // Sense GPIOA and GPIOB input levels and evaluate interrupts
      state._rawA = sensePort(
        read, GPA_PINS,
        state.regs[MCP23017_REG.IODIRA],
        state.regs[MCP23017_REG.OLATA],
        threshold
      );
      state._rawB = sensePort(
        read, GPB_PINS,
        state.regs[MCP23017_REG.IODIRB],
        state.regs[MCP23017_REG.OLATB],
        threshold
      );
      evaluatePortInterrupt(state, false, state._rawA);
      evaluatePortInterrupt(state, true, state._rawB);

      // Process I2C bus edges
      const sclHigh = read('scl') > threshold;
      const sdaHigh = read('sda') > threshold;
      const driveLow = feedI2CSlave(state._i2c, sclHigh, sdaHigh);
      const sdaLowNow = state.drives.sda.rTh === R_OUT;
      if (driveLow !== sdaLowNow) {
        state.drives.sda = driveLow ? { vTh: 0, rTh: R_OUT } : { vTh: 0, rTh: R_OFF };
        changed = true;
      }

      if (syncAllDrives(state)) changed = true;
      return changed;
    },
  });
}
