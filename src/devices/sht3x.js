// SPDX-License-Identifier: MPL-2.0
/**
 * Sensirion SHT30 / SHT31 / SHT35 I2C Temperature & Humidity Sensor
 * (clean-room implementation from public Sensirion SHT3x-DIS datasheet).
 *
 * - 7-bit I2C address: 0x44 when ADDR pin is LOW (default), 0x45 when HIGH
 *   (or overridden via params.address / params.addr).
 * - Single-shot measurement commands (0x2C06, 0x2C0D, 0x2C10, 0x2400, 0x240B,
 *   0x2416) and periodic fetch (0xE000) return 6 bytes:
 *     [tempHi, tempLo, tempCrc8, rhHi, rhLo, rhCrc8]
 * - Sensirion CRC-8: polynomial 0x31 (x^8 + x^5 + x^4 + 1), init 0xFF.
 * - Temperature encoding: raw = round((T_C + 45) / 175 * 65535)
 * - Humidity encoding:    raw = round(RH_pct / 100 * 65535)
 * - Supports status read (0xF32D), clear status (0x3041), heater on/off
 *   (0x306D / 0x3066), periodic/break (0x3093), and soft reset (0x30A2).
 *
 * @module
 */

import { registerDevice } from '../devices.js';
import { createI2CSlave, feedI2CSlave } from './i2c-slave.js';
import { ambient } from '../world.js';

const R_OUT = 50;
const R_OFF = 1e9;
const R_RESET_PULLUP = 1_000_000;

const SINGLE_SHOT_CMDS = new Set([
  0x2C06, 0x2C0D, 0x2C10, // clock stretching enabled (high, med, low)
  0x2400, 0x240B, 0x2416, // clock stretching disabled (high, med, low)
]);

const PERIODIC_CMDS = new Set([
  0x2032, 0x2024, 0x202F, // 0.5 mps
  0x2130, 0x2126, 0x212D, // 1 mps
  0x2236, 0x2220, 0x222B, // 2 mps
  0x2334, 0x2322, 0x2329, // 4 mps
  0x2737, 0x2721, 0x272A, // 10 mps
]);

/**
 * Compute Sensirion CRC-8 (polynomial 0x31, initial value 0xFF, final XOR 0x00).
 * @param {ArrayLike<number>} bytes
 * @returns {number}
 */
export function sht3xCrc8(bytes) {
  let crc = 0xFF;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] & 0xFF;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x80) ? (((crc << 1) ^ 0x31) & 0xFF) : ((crc << 1) & 0xFF);
    }
  }
  return crc;
}

/**
 * Encode temperature in Celsius (-45..130 C) to SHT3x 16-bit raw word.
 * @param {number} tempC
 * @returns {number}
 */
export function encodeSht3xTemp(tempC) {
  const clamped = Math.max(-45, Math.min(130, Number(tempC) || 0));
  return Math.max(0, Math.min(65535, Math.round(((clamped + 45) / 175) * 65535)));
}

/**
 * Encode relative humidity in percent (0..100 %RH) to SHT3x 16-bit raw word.
 * @param {number} rhPct
 * @returns {number}
 */
export function encodeSht3xHumidity(rhPct) {
  const clamped = Math.max(0, Math.min(100, Number(rhPct) || 0));
  return Math.max(0, Math.min(65535, Math.round((clamped / 100) * 65535)));
}

function buildMeasurementFrame(tempC, rhPct) {
  const tRaw = encodeSht3xTemp(tempC);
  const rhRaw = encodeSht3xHumidity(rhPct);
  const tHi = (tRaw >> 8) & 0xFF;
  const tLo = tRaw & 0xFF;
  const rhHi = (rhRaw >> 8) & 0xFF;
  const rhLo = rhRaw & 0xFF;
  return [
    tHi, tLo, sht3xCrc8([tHi, tLo]),
    rhHi, rhLo, sht3xCrc8([rhHi, rhLo]),
  ];
}

function buildStatusFrame(statusReg) {
  const hi = (statusReg >> 8) & 0xFF;
  const lo = statusReg & 0xFF;
  return [hi, lo, sht3xCrc8([hi, lo])];
}

function readHumidity(part) {
  if (part.params?.humidity !== undefined) return Number(part.params.humidity);
  return ambient(part, 'humidity', 50);
}

function softReset(state) {
  // Datasheet default after reset: bit 15 (alert pending) = 1, bit 4 (reset detected) = 1
  state.status = 0x8010;
  state.heater = false;
  state.periodic = false;
  state._cmdBuf = [];
  state._txBuf = [];
  state._txIdx = 0;
}

function createSht3xModel() {
  return {
    terminals: ['vcc', 'gnd', 'sda', 'scl', 'addr', 'nreset', 'alert'],

    init(part) {
      const state = {
        drives: {
          sda: { vTh: 0, rTh: R_OFF },
          nreset: { vTh: 3.3, rTh: R_RESET_PULLUP },
          alert: { vTh: 0, rTh: R_OFF },
        },
        temperature: ambient(part, 'temperature', 25),
        humidity: readHumidity(part),
        status: 0x8010,
        heater: false,
        periodic: false,
        _addr: part.params?.address ?? part.params?.addr ?? 0x44,
        _cmdBuf: [],
        _txBuf: [],
        _txIdx: 0,
        _inReset: false,
      };

      state._i2c = createI2CSlave({
        onAddress: (a7, rw) => {
          if (state._inReset) return false;
          const mine = a7 === state._addr;
          if (!mine) return false;
          if (rw === 0) {
            state._cmdBuf = [];
          } else {
            state._txIdx = 0;
          }
          return true;
        },
        onWriteByte: (b) => {
          state._cmdBuf.push(b & 0xFF);
          if (state._cmdBuf.length < 2) return true;
          if (state._cmdBuf.length > 2) return false;

          const cmd = (state._cmdBuf[0] << 8) | state._cmdBuf[1];
          // Clear last-command-failed bit (bit 1) before executing
          state.status &= ~0x0002;

          if (SINGLE_SHOT_CMDS.has(cmd)) {
            state._txBuf = buildMeasurementFrame(state.temperature, state.humidity);
            state._txIdx = 0;
            return true;
          }
          if (PERIODIC_CMDS.has(cmd)) {
            state.periodic = true;
            return true;
          }
          switch (cmd) {
            case 0xE000: // Fetch Data (periodic mode)
              state._txBuf = buildMeasurementFrame(state.temperature, state.humidity);
              state._txIdx = 0;
              return true;
            case 0x3093: // Break / stop periodic mode
              state.periodic = false;
              return true;
            case 0x30A2: // Soft Reset
              softReset(state);
              return true;
            case 0x306D: // Heater Enable
              state.heater = true;
              state.status |= 0x2000;
              return true;
            case 0x3066: // Heater Disable
              state.heater = false;
              state.status &= ~0x2000;
              return true;
            case 0xF32D: // Read Status Register
              state._txBuf = buildStatusFrame(state.status);
              state._txIdx = 0;
              return true;
            case 0x3041: // Clear Status Register (preserve heater bit)
              state.status &= 0x2000;
              return true;
            default:
              // Unknown command: flag bit 1 and NACK
              state.status |= 0x0002;
              return false;
          }
        },
        onReadByte: () => {
          if (state._txIdx < state._txBuf.length) {
            return state._txBuf[state._txIdx++];
          }
          return 0xFF;
        },
      });

      return state;
    },

    reset(part, state) {
      softReset(state);
    },

    update(part, state, read) {
      const vcc = read('vcc') || 3.3;
      const threshold = vcc * 0.5;

      state.temperature = ambient(part, 'temperature', 25);
      state.humidity = readHumidity(part);

      let changed = false;
      if (state.drives.nreset.vTh !== vcc || state.drives.nreset.rTh !== R_RESET_PULLUP) {
        state.drives.nreset = { vTh: vcc, rTh: R_RESET_PULLUP };
        changed = true;
      }

      const strapped = read('addr') > threshold ? 0x45 : 0x44;
      state._addr = part.params?.address ?? part.params?.addr ?? strapped;

      const resetConnected = typeof read.connected === 'function'
        ? read.connected('nreset')
        : Boolean(part.terminals?.includes('nreset'));
      const resetLow = resetConnected && read('nreset') < threshold;
      if (resetLow) {
        if (!state._inReset) {
          state._inReset = true;
          softReset(state);
        }
        if (state.drives.sda.rTh !== R_OFF) {
          state.drives.sda = { vTh: 0, rTh: R_OFF };
          changed = true;
        }
        return changed;
      }
      state._inReset = false;

      const sclHigh = read('scl') > threshold;
      const sdaHigh = read('sda') > threshold;
      const driveLow = feedI2CSlave(state._i2c, sclHigh, sdaHigh);
      const sdaLowNow = state.drives.sda.rTh === R_OUT;
      if (driveLow !== sdaLowNow) {
        state.drives.sda = driveLow ? { vTh: 0, rTh: R_OUT } : { vTh: 0, rTh: R_OFF };
        changed = true;
      }
      return changed;
    },
  };
}

export function registerSht3x() {
  for (const kind of ['sht3x', 'sht30', 'sht31', 'sht35']) {
    registerDevice(kind, createSht3xModel());
  }
}
