// SPDX-License-Identifier: MPL-2.0
/**
 * Philips PCD8544 / Nokia 5110 84x48 monochrome LCD controller
 * (clean-room implementation from the PCD8544 product specification).
 *
 * Serial interface (mode 0): SCE active low frames the transfer, SDIN is
 * sampled on SCLK rising edges MSB first, and D/C is sampled on the eighth
 * SCLK edge (0 = command, 1 = display RAM data).  RES is active low and
 * initializes the instruction state to power-down/blank/bank 0/column 0.
 *
 * Instruction set:
 *   H=0: Function set (0x20|PD|V|H), Display control (0x08|D|E),
 *        Set Y/bank address (0x40|Y 0..5), Set X/column (0x80|X 0..83)
 *   H=1: Temperature control (0x04|TC), Bias system (0x10|BS),
 *        Set VOP (0x80|VOP), plus Function set / Write data in both modes
 *
 * DDRAM is 6 banks x 84 columns; a data byte writes eight vertical pixels
 * with bit 0 at the top row of the bank.  Horizontal (V=0) addressing
 * increments X after each byte and wraps X->0, Y->Y+1; vertical (V=1)
 * increments Y first and wraps Y->0, X->X+1.
 *
 * Display control D/E: 00 blank, 10 normal, 01 all-on, 11 inverse video.
 *
 * @module
 */

import { registerDevice } from '../devices.js';

export const PCD8544_WIDTH = 84;
export const PCD8544_HEIGHT = 48;
export const PCD8544_BANKS = 6;

function freshState() {
  return {
    drives: {},
    fb: new Uint8Array(PCD8544_BANKS * PCD8544_WIDTH),
    x: 0,
    y: 0,
    extended: false,     // H: 0 basic, 1 extended
    vertical: false,     // V: 0 horizontal, 1 vertical
    powerDown: true,     // PD: 1 power-down
    displayControl: 0,   // DB2 D, DB0 E
    displayOn: false,
    inverted: false,
    allOn: false,
    blank: true,
    tempCoeff: 0,        // TC1:TC0
    bias: 0,             // BS2:BS0
    vop: 0,              // VOP6:VOP0
    _sce: false,
    _sclk: false,
    _rst: true,
    _bit: 0,
    _byte: 0,
    _bitsBuf: 0,
  };
}

function resetChip(state) {
  const fresh = freshState();
  for (const key of Object.keys(fresh)) {
    if (key === 'drives') continue;
    state[key] = fresh[key];
  }
  state.fb.fill(0);
  state._bit = 0;
  state._byte = 0;
}

function syncDisplayFlags(state) {
  const d = (state.displayControl >> 2) & 1;
  const e = state.displayControl & 1;
  state.blank = d === 0 && e === 0;
  state.inverted = d === 1 && e === 1;
  state.allOn = d === 0 && e === 1;
  state.displayOn = !state.powerDown && !state.blank;
}

function writeData(state, b) {
  const y = state.y % PCD8544_BANKS;
  const x = state.x % PCD8544_WIDTH;
  state.fb[y * PCD8544_WIDTH + x] = b & 0xff;
  if (state.vertical) {
    state.y = (state.y + 1) % PCD8544_BANKS;
    if (state.y === 0) state.x = (state.x + 1) % PCD8544_WIDTH;
  } else {
    state.x = (state.x + 1) % PCD8544_WIDTH;
    if (state.x === 0) state.y = (state.y + 1) % PCD8544_BANKS;
  }
}

function command(state, b) {
  // Function set is executable in either instruction set.
  if ((b & 0xf8) === 0x20) {
    state.powerDown = ((b >> 2) & 1) === 1;
    state.vertical = ((b >> 1) & 1) === 1;
    state.extended = (b & 1) === 1;
    syncDisplayFlags(state);
    return;
  }
  if (!state.extended) {
    if ((b & 0xf8) === 0x08) {
      state.displayControl = b & 0x07;
      syncDisplayFlags(state);
      return;
    }
    if ((b & 0xf8) === 0x40) {
      state.y = b & 0x07;
      return;
    }
    if ((b & 0x80) === 0x80) {
      state.x = (b & 0x7f) % PCD8544_WIDTH;
      return;
    }
    // NOP 0x00 and reserved basic-set opcodes are ignored.
    return;
  }
  // Extended instruction set.
  if ((b & 0xf8) === 0x00 && (b & 0x04) === 0x04) {
    state.tempCoeff = b & 0x03;
    return;
  }
  if ((b & 0xf8) === 0x10) {
    state.bias = b & 0x07;
    return;
  }
  if ((b & 0x80) === 0x80) {
    state.vop = b & 0x7f;
    return;
  }
}

function pickPin(read, names) {
  if (typeof read.connected === 'function') {
    for (const n of names) {
      if (read.connected(n)) return n;
    }
  }
  return names[0];
}

/**
 * Raw DDRAM pixel bit (1 = ink written), independent of display mode.
 * @param {object} state
 * @param {number} x 0..83
 * @param {number} y 0..47
 */
export function pcd8544RAMBit(state, x, y) {
  if (!(x >= 0 && x < PCD8544_WIDTH && y >= 0 && y < PCD8544_HEIGHT)) return 0;
  const bank = y >> 3;
  const bit = y & 7;
  return (state.fb[bank * PCD8544_WIDTH + x] >> bit) & 1;
}

/**
 * Rendered optical pixel after power-down/display-control handling.
 * @param {object} state
 * @param {number} x
 * @param {number} y
 * @returns {0|1}
 */
export function pcd8544Pixel(state, x, y) {
  if (state.powerDown || state.blank) return 0;
  if (state.allOn) return 1;
  const bit = pcd8544RAMBit(state, x, y);
  return state.inverted ? (bit ? 0 : 1) : bit;
}

export function registerPcd8544() {
  registerDevice('pcd8544', {
    terminals: [
      'vcc', 'gnd', 'sce', 'rst', 'dc', 'sdin', 'sclk', 'bl',
      'cs', 'res', 'mosi', 'sck',
    ],

    init() {
      return freshState();
    },

    reset(part, state) {
      resetChip(state);
      state._rst = true;
      state._sce = false;
      state._sclk = false;
    },

    update(part, state, read) {
      const vcc = read('vcc') || 3.3;
      const th = vcc * 0.5;
      const rstPin = pickPin(read, ['rst', 'res']);
      const scePin = pickPin(read, ['sce', 'cs']);
      const sclkPin = pickPin(read, ['sclk', 'sck']);
      const sdinPin = pickPin(read, ['sdin', 'mosi']);

      const rst = read(rstPin) > th;
      if (!rst) {
        if (state._rst) {
          resetChip(state);
        }
        state._rst = false;
        state._sce = false;
        state._sclk = false;
        return false;
      }
      state._rst = true;

      const sce = read(scePin) > th; // active low
      const sclk = read(sclkPin) > th;
      if (sce) {
        // SCE high initializes the serial interface and resets bit framing.
        state._bit = 0;
        state._byte = 0;
        state._sce = true;
        state._sclk = sclk;
        return false;
      }
      if (state._sce) {
        // Falling SCE enables the interface; fresh byte boundary.
        state._bit = 0;
        state._byte = 0;
      }
      state._sce = false;

      if (sclk && !state._sclk) {
        state._byte = ((state._byte << 1) | (read(sdinPin) > th ? 1 : 0)) & 0xff;
        state._bit++;
        if (state._bit === 8) {
          // D/C is read during the eighth SCLK rising edge.
          const isData = read('dc') > th;
          if (isData) writeData(state, state._byte);
          else command(state, state._byte);
          state._bit = 0;
          state._byte = 0;
        }
      }
      state._sclk = sclk;
      return false; // write-only panel: no bus output to drive
    },
  });
}

export default registerPcd8544;
