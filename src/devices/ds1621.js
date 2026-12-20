// SPDX-License-Identifier: MPL-2.0
/**
 * Maxim/Dallas DS1621 digital thermometer and thermostat (clean-room from
 * the DS1621 datasheet).
 *
 * I2C slave at 0b1001 A2 A1 A0 (0x48..0x4F, params.address overrides).
 * Temperature is a signed 9-bit value in the datasheet's 16-bit layout:
 * MSB = signed integer degrees, LSB bit 7 = half-degree (0.5 °C), lower
 * seven bits of LSB are zero.
 *
 * Commands:
 *   0xAA Read Temperature (2 bytes; MSB then half-degree byte)
 *   0xA1 Access TH (write two bytes / read two bytes)
 *   0xA2 Access TL (write two bytes / read two bytes)
 *   0xAC Access Config (write/read one byte)
 *   0xA8 Read Counter, 0xA9 Read Slope (one byte)
 *   0xEE Start Convert T, 0x22 Stop Convert T
 *
 * Config/status: DONE(7) THF(6) TLF(5) NVB(4) 1(3) 0(2) POL(1) 1SHOT(0).
 * THF latches when temperature >= TH, TLF latches when temperature <= TL;
 * writing 0 to those bits clears them.  NVB is always 0 (no EEPROM write
 * delay modeled).  TOUT is a push-pull thermostat with hysteresis: it
 * becomes active when temperature >= TH and stays active until temperature
 * falls below TL.  POL=0 is active-low (power-up default), POL=1 active-high.
 *
 * Conversion is instantaneous in this bench model: in continuous mode the
 * temperature follows the ambient/world value while running; Stop Convert T
 * freezes it; 1SHOT performs one conversion and returns DONE=1/idle.
 *
 * @module
 */

import { registerDevice } from '../devices.js';
import { createI2CSlave, feedI2CSlave } from './i2c-slave.js';
import { ambient } from '../world.js';

const R_OUT = 50;
const R_OFF = 1e9;

export const DS1621_CMD = Object.freeze({
  READ_TEMP: 0xaa,
  ACCESS_TH: 0xa1,
  ACCESS_TL: 0xa2,
  READ_COUNTER: 0xa8,
  READ_SLOPE: 0xa9,
  ACCESS_CONFIG: 0xac,
  START_CONVERT: 0xee,
  STOP_CONVERT: 0x22,
});

/** Encode a temperature in °C into the DS1621 16-bit (MSB, half-degree) form. */
export function encodeDs1621Temp(tempC) {
  const half = Math.max(-256, Math.min(255, Math.round(Number(tempC) * 2)));
  const u16 = (half * 128) & 0xffff;
  return { msb: (u16 >> 8) & 0xff, lsb: u16 & 0xff };
}

/** Decode the DS1621 16-bit temperature bytes to °C. */
export function decodeDs1621Temp(msb, lsb) {
  let raw = (((msb & 0xff) << 8) | (lsb & 0xff));
  if (raw & 0x8000) raw -= 0x10000;
  return raw / 256;
}

function thresholdBytes(tempC) {
  const { msb, lsb } = encodeDs1621Temp(tempC);
  return [msb, lsb];
}

function thresholdFromBytes(msb, lsb) {
  let raw = ((msb & 0xff) << 8) | (lsb & 0xff);
  if (raw & 0x8000) raw -= 0x10000;
  return raw / 256;
}

function freshState(part) {
  const temp = Number(ambient(part, 'temperature', 25));
  return {
    drives: {
      sda: { vTh: 0, rTh: R_OFF },
      tout: { vTh: Number.isFinite(temp) ? 0 : 0, rTh: R_OUT },
    },
    // Datasheet defaults (nonvolatile memory factory settings): TH=80 °C,
    // TL=75 °C, continuous conversion, Tout active low.
    th: 80,
    tl: 75,
    pol: 0,
    oneShot: 0,
    done: true,
    thf: false,
    tlf: false,
    running: true,
    lastTemp: Number.isFinite(temp) ? temp : 25,
    toutActive: false,
    counter: 0,
    slope: 0x10,
    _command: null,
    _writeIdx: 0,
    _writeBuf: [],
    _readIdx: 0,
  };
}

function refreshStatus(state, part) {
  const temp = Number(ambient(part, 'temperature', 25));
  state.lastTemp = Number.isFinite(temp) ? temp : 0;
  // Latch flags; configuration writes can clear them.
  if (state.lastTemp >= state.th) state.thf = true;
  if (state.lastTemp <= state.tl) state.tlf = true;
  if (state.lastTemp >= state.th) state.toutActive = true;
  else if (state.lastTemp < state.tl) state.toutActive = false;
  state.done = true;
}

function configValue(state) {
  return ((state.done ? 1 : 0) << 7)
    | ((state.thf ? 1 : 0) << 6)
    | ((state.tlf ? 1 : 0) << 5)
    | 0x08 // fixed bit 3 = 1, bit 2 = 0 (datasheet mask 0x0C=0x08)
    | ((state.pol & 1) << 1)
    | (state.oneShot & 1);
}

function startConvert(part, state) {
  if (state.oneShot) {
    refreshStatus(state, part);
    state.running = false;
  } else {
    state.running = true;
    refreshStatus(state, part);
  }
}

function stopConvert(state) {
  state.running = false;
  state.done = true;
}

function readBytesForCommand(part, state, cmd) {
  switch (cmd) {
    case DS1621_CMD.READ_TEMP: {
      const { msb, lsb } = encodeDs1621Temp(state.lastTemp);
      return [msb, lsb];
    }
    case DS1621_CMD.ACCESS_TH:
      return thresholdBytes(state.th);
    case DS1621_CMD.ACCESS_TL:
      return thresholdBytes(state.tl);
    case DS1621_CMD.ACCESS_CONFIG:
      return [configValue(state)];
    case DS1621_CMD.READ_COUNTER:
      return [state.counter & 0xff];
    case DS1621_CMD.READ_SLOPE:
      return [state.slope & 0xff];
    default:
      return [0];
  }
}

export function registerDs1621() {
  registerDevice('ds1621', {
    terminals: ['vcc', 'gnd', 'sda', 'scl', 'a0', 'a1', 'a2', 'tout'],

    init(part) {
      const state = freshState(part);
      refreshStatus(state, part);
      const handlers = {
        onAddress: (a7, rw) => {
          const base = part.params?.address ?? part.params?.addr ?? 0x48;
          if (rw === 0) state._addrPins = 0;
          // Address strapping is sampled in update().
          if (a7 !== state._addr) return false;
          if (rw === 1) state._readIdx = 0;
          return true;
        },
        onWriteByte: (b) => {
          if (state._command === null) {
            const cmd = b & 0xff;
            if (cmd === DS1621_CMD.READ_TEMP || cmd === DS1621_CMD.READ_COUNTER
                || cmd === DS1621_CMD.READ_SLOPE) {
              state._command = cmd;
              return true;
            }
            if (cmd === DS1621_CMD.ACCESS_TH || cmd === DS1621_CMD.ACCESS_TL
                || cmd === DS1621_CMD.ACCESS_CONFIG) {
              state._command = cmd;
              state._writeIdx = 0;
              state._writeBuf = [];
              return true;
            }
            if (cmd === DS1621_CMD.START_CONVERT) {
              state._command = cmd;
              startConvert(part, state);
              return true;
            }
            if (cmd === DS1621_CMD.STOP_CONVERT) {
              state._command = cmd;
              stopConvert(state);
              return true;
            }
            // Unknown command: NACK it (visible failure rather than ignore).
            return false;
          }
          if (state._command === DS1621_CMD.ACCESS_CONFIG) {
            const bval = b & 0xff;
            state.pol = (bval >> 1) & 1;
            state.oneShot = bval & 1;
            if ((bval & 0x40) === 0) state.thf = false;
            if ((bval & 0x20) === 0) state.tlf = false;
            return true;
          }
          if (state._command === DS1621_CMD.ACCESS_TH || state._command === DS1621_CMD.ACCESS_TL) {
            state._writeBuf.push(b & 0xff);
            state._writeIdx++;
            if (state._writeIdx === 2) {
              const val = thresholdFromBytes(state._writeBuf[0], state._writeBuf[1]);
              if (state._command === DS1621_CMD.ACCESS_TH) state.th = val;
              else state.tl = val;
            }
            return true;
          }
          // Data after data-only commands is acknowledged but ignored.
          return true;
        },
        onReadByte: () => {
          if (state._command === null) return 0xff;
          const bytes = readBytesForCommand(part, state, state._command);
          const i = state._readIdx;
          if (i < bytes.length) {
            state._readIdx++;
            return bytes[i];
          }
          // Continuous read repeats the last byte as a benign fill (the
          // protocol defines exact lengths; this avoids inventing values).
          state._readIdx++;
          return 0x00;
        },
        onStop: () => {
          state._command = null;
          state._writeIdx = 0;
          state._writeBuf = [];
          state._readIdx = 0;
        },
      };
      state._addr = part.params?.address ?? part.params?.addr ?? 0x48;
      state._addrPins = 0;
      state._ctxPart = part;
      state._i2c = createI2CSlave(handlers);
      state._handlers = handlers;
      return state;
    },

    reset(part, state) {
      const fresh = freshState(part);
      for (const key of Object.keys(fresh)) state[key] = fresh[key];
      refreshStatus(state, part);
    },

    update(part, state, read) {
      const vcc = read('vcc') || 5.0;
      const th = vcc * 0.5;
      let changed = false;
      const a2 = read('a2') > th ? 1 : 0;
      const a1 = read('a1') > th ? 1 : 0;
      const a0 = read('a0') > th ? 1 : 0;
      state._addr = part.params?.address ?? part.params?.addr
        ?? (0x48 | (a2 << 2) | (a1 << 1) | a0);

      if (state.running) refreshStatus(state, part);

      const driveLow = feedI2CSlave(state._i2c, read('scl') > th, read('sda') > th);
      const nowLow = state.drives.sda.rTh === R_OUT;
      if (driveLow !== nowLow) {
        state.drives.sda = driveLow ? { vTh: 0, rTh: R_OUT } : { vTh: 0, rTh: R_OFF };
        changed = true;
      }

      const outActive = state.toutActive;
      const toutVoltage = state.pol ? (outActive ? vcc : 0) : (outActive ? 0 : vcc);
      const want = { vTh: toutVoltage, rTh: R_OUT };
      const cur = state.drives.tout;
      if (!cur || cur.vTh !== want.vTh || cur.rTh !== want.rTh) {
        state.drives.tout = want;
        changed = true;
      }
      return changed;
    },
  });
}

export default registerDs1621;
