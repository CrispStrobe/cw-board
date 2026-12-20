// SPDX-License-Identifier: MPL-2.0
/**
 * Analog Devices ADXL345 3-axis digital accelerometer (clean-room from the
 * ADXL345 datasheet, Rev. 0).
 *
 * I2C slave at 0x53 (ALT ADDRESS/SDO low) or 0x1D (ALT ADDRESS high), with
 * a register pointer (first write byte, auto-increment on writes and reads).
 * The part powers up in standby (POWER_CTL Measure = 0); output registers
 * read zero until Measure is set.  DEVID (0x00) is fixed 0xE5.
 *
 * Acceleration inputs follow the orientation stimulus contract used by the
 * other accelerometers: params.ax/ay/az (or gx/gy/gz) in g, or an
 * orientation preset (flat/upright/left/right/facedown).  DATA_FORMAT picks
 * the range and 10-bit vs FULL_RES scaling (256 LSB/g at ±2 g; 10-bit
 * scaling halves per range step, FULL_RES keeps 256 LSB/g in all ranges).
 * OFSX/Y/Z offset registers (15.6 mg/LSB) are added to each axis, and
 * SELF_TEST adds the datasheet's positive/negative axis offset.
 *
 * INT1/INT2 are push-pull, active high by default (DATA_FORMAT.INT_INVERT
 * reverses polarity).  INT_ENABLE gates the pin; INT_MAP routes each source
 * to INT1 (0) or INT2 (1).  DATA_READY is set in measurement mode and is
 * cleared, together with watermark/overrun, by reading the data registers.
 *
 * FIFO registers and thresholds are stored and read back; the part has no
 * free-running sample clock in this bench model, so FIFO capture and tap
 * timing are not synthesized.  Stated explicitly rather than faking them.
 *
 * @module
 */

import { registerDevice } from '../devices.js';
import { createI2CSlave, feedI2CSlave } from './i2c-slave.js';

const R_OUT = 50;
const R_OFF = 1e9;

export const ADXL345_REG = Object.freeze({
  DEVID: 0x00,
  THRESH_TAP: 0x1d,
  OFSX: 0x1e,
  OFSY: 0x1f,
  OFSZ: 0x20,
  DUR: 0x21,
  LATENT: 0x22,
  WINDOW: 0x23,
  THRESH_ACT: 0x24,
  THRESH_INACT: 0x25,
  TIME_INACT: 0x26,
  ACT_INACT_CTL: 0x27,
  THRESH_FF: 0x28,
  TIME_FF: 0x29,
  TAP_AXES: 0x2a,
  ACT_TAP_STATUS: 0x2b,
  BW_RATE: 0x2c,
  POWER_CTL: 0x2d,
  INT_ENABLE: 0x2e,
  INT_MAP: 0x2f,
  INT_SOURCE: 0x30,
  DATA_FORMAT: 0x31,
  DATAX0: 0x32,
  DATAX1: 0x33,
  DATAY0: 0x34,
  DATAY1: 0x35,
  DATAZ0: 0x36,
  DATAZ1: 0x37,
  FIFO_CTL: 0x38,
  FIFO_STATUS: 0x39,
});

const REG_COUNT = 0x40;

const ORIENTATIONS = {
  flat:      { x: 0, y: 0, z: 1 },
  upright:   { x: 0, y: -1, z: 0 },
  left:      { x: -1, y: 0, z: 0 },
  right:     { x: 1, y: 0, z: 0 },
  facedown:  { x: 0, y: 0, z: -1 },
};

function resetState(state) {
  state.regs.fill(0);
  state.regs[ADXL345_REG.BW_RATE] = 0x0a; // datasheet reset value
  state.ptr = 0;
  state._first = true;
  state._dataReady = false;
  state._watermark = true; // INT_SOURCE reset value 0x02
  state._overrun = false;
  state._intOther = 0;
}

function getAcceleration(part) {
  const preset = ORIENTATIONS[part.params?.orientation] ?? ORIENTATIONS.flat;
  const pick = (p, g) => part.params?.[p] ?? part.params?.[g] ?? preset[p[1]];
  // ax/ay/az are the documented stimulus names; gx/gy/gz is the older
  // accelerometer bench convention.
  const x = part.params?.ax ?? part.params?.gx ?? preset.x;
  const y = part.params?.ay ?? part.params?.gy ?? preset.y;
  const z = part.params?.az ?? part.params?.gz ?? preset.z;
  void pick;
  return { x: Number(x) || 0, y: Number(y) || 0, z: Number(z) || 0 };
}

function axisRaw(part, state, axis, reg) {
  const power = state.regs[ADXL345_REG.POWER_CTL];
  const measure = (power & 0x08) !== 0;
  const sleeping = measure && (power & 0x04) !== 0;
  if (!measure || sleeping) return 0;
  const a = getAcceleration(part);
  let g = axis === 0 ? a.x : axis === 1 ? a.y : a.z;
  const fmt = state.regs[ADXL345_REG.DATA_FORMAT];
  if (fmt & 0x80) { // SELF_TEST
    g += axis === 0 ? 1.0 : axis === 1 ? -1.0 : 1.5;
  }
  // Offset registers are 15.6 mg/LSB (64 LSB/g).
  const offsReg = ADXL345_REG.OFSX + axis;
  const offs = state.regs[offsReg] >= 128 ? state.regs[offsReg] - 256 : state.regs[offsReg];
  g += offs * 0.0156;
  const range = fmt & 0x03;
  const fullRes = (fmt & 0x08) !== 0;
  const lsbPerG = fullRes ? 256 : (256 >> range);
  const raw = Math.round(g * lsbPerG);
  let clipped = Math.max(-32768, Math.min(32767, raw));
  // Clip data outside the selected range's output word, per datasheet.
  const max = fullRes ? (512 << range) : 512;
  if (clipped >= max) clipped = max - 1;
  if (clipped < -max) clipped = -max;
  const u16 = clipped < 0 ? clipped + 65536 : clipped;
  // DATAx0 is the least-significant byte, DATAx1 the most-significant (little-endian).
  return (reg & 1) ? ((u16 >> 8) & 0xff) : (u16 & 0xff);
}

function intSourceValue(state) {
  let v = state._intOther & 0xff;
  if (state._dataReady) v |= 0x80;
  if (state._watermark) v |= 0x02;
  if (state._overrun) v |= 0x01;
  return v;
}

function readReg(part, state, reg) {
  if (reg >= REG_COUNT) return 0;
  switch (reg) {
    case ADXL345_REG.DEVID: return 0xe5;
    case ADXL345_REG.ACT_TAP_STATUS: return 0x00;
    case ADXL345_REG.INT_SOURCE: {
      const v = intSourceValue(state);
      // Interrupt-source bits other than DATA_READY/watermark/overrun clear
      // when INT_SOURCE is read.
      state._intOther = 0;
      return v;
    }
    case ADXL345_REG.DATAX0: case ADXL345_REG.DATAX1:
      return axisRaw(part, state, 0, reg);
    case ADXL345_REG.DATAY0: case ADXL345_REG.DATAY1:
      return axisRaw(part, state, 1, reg);
    case ADXL345_REG.DATAZ0: case ADXL345_REG.DATAZ1:
      return axisRaw(part, state, 2, reg);
    case ADXL345_REG.FIFO_STATUS:
      return 0; // no sample clock/FIFO entries synthesized
    default:
      return state.regs[reg] ?? 0;
  }
}

function readRegWithSideEffects(part, state, reg) {
  const v = readReg(part, state, reg);
  if (reg >= ADXL345_REG.DATAX0 && reg <= ADXL345_REG.DATAZ1) {
    state._dataReady = false;
    state._watermark = false;
    state._overrun = false;
  }
  return v;
}

function writeReg(state, reg, val) {
  const b = val & 0xff;
  if (reg === ADXL345_REG.DEVID || reg === ADXL345_REG.ACT_TAP_STATUS
      || reg === ADXL345_REG.INT_SOURCE || reg === ADXL345_REG.FIFO_STATUS
      || (reg >= ADXL345_REG.DATAX0 && reg <= ADXL345_REG.DATAZ1)) {
    return;
  }
  if (reg === ADXL345_REG.POWER_CTL) {
    const wasMeasure = (state.regs[reg] & 0x08) !== 0;
    state.regs[reg] = b;
    const nowMeasure = (b & 0x08) !== 0;
    if (!wasMeasure && nowMeasure) state._dataReady = true;
    if (!nowMeasure) state._dataReady = false;
    return;
  }
  if (reg === ADXL345_REG.FIFO_CTL) {
    state.regs[reg] = b;
    // Datasheet: Samples=0 immediately sets watermark status.
    if ((b & 0x1f) === 0) state._watermark = true;
    return;
  }
  if (reg < REG_COUNT) state.regs[reg] = b;
}

function syncIntPins(state, vcc) {
  const enabled = state.regs[ADXL345_REG.INT_ENABLE];
  const map = state.regs[ADXL345_REG.INT_MAP];
  const fmt = state.regs[ADXL345_REG.DATA_FORMAT];
  const activeLow = (fmt & 0x40) !== 0;
  const src = intSourceValue(state);
  const active = src & enabled & 0x1f;
  const activeDataReady = (src & 0x80) && (enabled & 0x80);
  const any = active !== 0 || activeDataReady;
  const int1 = any && (map === 0 || ((active | (activeDataReady ? 0x80 : 0)) & ~map) !== 0);
  const int2 = any && (map !== 0) && (((active | (activeDataReady ? 0x80 : 0)) & map) !== 0);
  let changed = false;
  for (const [pin, asserted] of [['int1', int1], ['int2', int2]]) {
    const level = asserted ? (activeLow ? 0 : vcc) : (activeLow ? vcc : 0);
    const want = { vTh: level, rTh: R_OUT };
    const cur = state.drives[pin];
    if (!cur || cur.vTh !== want.vTh || cur.rTh !== want.rTh) {
      state.drives[pin] = want;
      changed = true;
    }
  }
  return changed;
}

export function registerAdxl345() {
  registerDevice('adxl345', {
    terminals: [
      'vcc', 'gnd', 'sda', 'scl', 'cs', 'sdo', 'alt_address',
      'int1', 'int2', 'sdi', 'sclk', 'mosi', 'miso', 'sck', 'ncs',
    ],

    init(part) {
      const state = {
        drives: {
          sda: { vTh: 0, rTh: R_OFF },
          sdo: { vTh: 0, rTh: R_OFF },
          int1: { vTh: 0, rTh: R_OUT },
          int2: { vTh: 0, rTh: R_OUT },
        },
        regs: new Uint8Array(REG_COUNT),
        ptr: 0,
        _first: true,
        _dataReady: false,
        _watermark: true,
        _overrun: false,
        _intOther: 0,
        _spiCs: true,
        _spiSck: false,
        _spiBit: 0,
        _spiIn: 0,
        _spiPhase: 'addr',
        _spiRead: false,
        _spiMulti: false,
        _spiOut: 0,
        _spiTxBit: 0,
        _spiOutActive: false,
      };
      resetState(state);
      const handlers = {
        onAddress: (a7, rw) => {
          const altPin = pinConnected(state, part, 'alt_address') ? 'alt_address' : 'sdo';
          const alt = state._altHigh ? 1 : 0;
          const addr = part.params?.address ?? part.params?.addr
            ?? (alt ? 0x1d : 0x53);
          void altPin;
          const mine = a7 === addr;
          if (mine && rw === 0) state._first = true;
          return mine;
        },
        onWriteByte: (b) => {
          if (state._first) {
            state.ptr = b % REG_COUNT;
            state._first = false;
            return true;
          }
          writeReg(state, state.ptr, b);
          state.ptr = (state.ptr + 1) % REG_COUNT;
          return true;
        },
        onReadByte: () => {
          const v = readRegWithSideEffects(part, state, state.ptr);
          state.ptr = (state.ptr + 1) % REG_COUNT;
          return v;
        },
      };
      state.i2cHandlers = handlers;
      state._i2c = createI2CSlave(handlers);
      return state;
    },

    reset(part, state) {
      resetState(state);
      state.drives.sda = { vTh: 0, rTh: R_OFF };
      state.drives.sdo = { vTh: 0, rTh: R_OFF };
      state.drives.int1 = { vTh: 0, rTh: R_OUT };
      state.drives.int2 = { vTh: 0, rTh: R_OUT };
      state._spiCs = true;
      state._spiSck = false;
      state._spiOutActive = false;
    },

    update(part, state, read) {
      const vcc = read('vcc') || 3.3;
      const th = vcc * 0.5;
      const pin = (names) => {
        if (typeof read.connected === 'function') {
          for (const n of names) if (read.connected(n)) return n;
        }
        return names[0];
      };
      const altPin = pin(['alt_address', 'sdo']);
      state._altHigh = read(altPin) > th;

      const csPin = pin(['cs', 'ncs']);
      const csConnected = typeof read.connected === 'function'
        ? read.connected(csPin)
        : Boolean(part.terminals?.includes(csPin));
      const spiMode = csConnected && read(csPin) <= th;
      let changed = false;

      if (spiMode) {
        const sckPin = pin(['sclk', 'sck', 'scl']);
        const mosiPin = pin(['sdi', 'mosi', 'sda']);
        const misoPin = pin(['sdo', 'miso']);
        const sck = read(sckPin) > th;
        const mosi = read(mosiPin) > th;

        if (state._spiCs) {
          // CS falling: first byte is the command/address byte.
          state._spiCs = false;
          state._spiBit = 0;
          state._spiIn = 0;
          state._spiPhase = 'addr';
          state._spiOutActive = false;
          if (state.drives.misoPin === undefined) state.drives.misoPin = misoPin;
          if (state.drives[misoPin]) state.drives[misoPin] = { vTh: 0, rTh: R_OFF };
        }
        if (sck && !state._spiSck) {
          state._spiIn = ((state._spiIn << 1) | (mosi ? 1 : 0)) & 0xff;
          state._spiBit++;
          if (state._spiBit === 8) {
            const b = state._spiIn;
            state._spiBit = 0;
            state._spiIn = 0;
            if (state._spiPhase === 'addr') {
              state._spiRead = (b & 0x80) !== 0;
              state._spiMulti = (b & 0x40) !== 0;
              state.ptr = (b & 0x3f) % REG_COUNT;
              if (state._spiRead) {
                state._spiPhase = 'read';
                state._spiOut = readRegWithSideEffects(part, state, state.ptr);
                state._spiTxBit = 0;
                state._spiOutActive = true;
              } else {
                state._spiPhase = 'write';
                state._spiOutActive = false;
              }
            } else if (state._spiPhase === 'write') {
              writeReg(state, state.ptr, b);
              if (state._spiMulti) state.ptr = (state.ptr + 1) % REG_COUNT;
              else state._spiPhase = 'done';
            }
          }
        }
        if (!sck && state._spiSck) {
          // Falling edge: shift out the next read bit on SDO/MISO.
          if (state._spiOutActive && state._spiPhase === 'read' && state._spiTxBit < 8) {
            const bit = (state._spiOut >> (7 - state._spiTxBit)) & 1;
            state._spiTxBit++;
            const want = { vTh: bit ? vcc : 0, rTh: R_OUT };
            if (!state.drives[misoPin] || state.drives[misoPin].vTh !== want.vTh
                || state.drives[misoPin].rTh !== want.rTh) {
              state.drives[misoPin] = want;
              changed = true;
            }
            if (state._spiTxBit === 8) {
              if (state._spiMulti) {
                state.ptr = (state.ptr + 1) % REG_COUNT;
                state._spiOut = readRegWithSideEffects(part, state, state.ptr);
                state._spiTxBit = 0;
              } else {
                state._spiOutActive = false;
              }
            }
          }
        }
        state._spiSck = sck;
        if (syncIntPins(state, vcc)) changed = true;
        return changed;
      }

      if (!state._spiCs) {
        // Leaving SPI: release SDO and restart the I2C slave framing.
        state._spiCs = true;
        state._spiOutActive = false;
        for (const drv of Object.values(state.drives)) {
          if (drv && drv.rTh === R_OUT && drv !== state.drives.sda) {
            // int pins are refreshed below; sdo/miso released
          }
        }
        if (state.drives.sdo) state.drives.sdo = { vTh: 0, rTh: R_OFF };
        if (state.drives.miso) state.drives.miso = { vTh: 0, rTh: R_OFF };
        state._spiSck = false;
      }

      const sclPin = pin(['scl', 'sclk', 'sck']);
      const sdaPin = pin(['sda', 'sdi', 'mosi']);
      const driveLow = feedI2CSlave(state._i2c, read(sclPin) > th, read(sdaPin) > th);
      const nowLow = state.drives.sda.rTh === R_OUT;
      if (driveLow !== nowLow) {
        state.drives.sda = driveLow ? { vTh: 0, rTh: R_OUT } : { vTh: 0, rTh: R_OFF };
        changed = true;
      }
      if (syncIntPins(state, vcc)) changed = true;
      return changed;
    },
  });
}

function pinConnected(state, part, terminal) {
  void state;
  return Boolean(part?.terminals?.includes(terminal));
}

export default registerAdxl345;
