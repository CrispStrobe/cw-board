// SPDX-License-Identifier: MPL-2.0
// Remaining PARTS-MAKER devices: MCP23S17, PCD8544, ADXL345, DS1621, W5500.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { registerAllDevices } from '../src/register-all.js';
import { getDevice } from '../src/devices.js';
import { MCP23S17_REG } from '../src/devices/mcp23s17.js';
import { pcd8544Pixel, pcd8544RAMBit, PCD8544_WIDTH } from '../src/devices/pcd8544.js';
import { ADXL345_REG } from '../src/devices/adxl345.js';
import { DS1621_CMD, encodeDs1621Temp, decodeDs1621Temp } from '../src/devices/ds1621.js';
import {
  W5500_COMMON, W5500_SOCKET, W5500_SOCK_STATUS, W5500_IR,
} from '../src/devices/w5500.js';

registerAllDevices();

const net = (id, ...ts) => ({
  id,
  terminals: ts.map(([part, terminal]) => ({ part, terminal })),
});

let clock = 0n;
const tick = (board, dt = 10_000n) => {
  clock += dt;
  board.advanceTo(clock);
};

function makeI2CMaster(board, { sdaPin = 'SDA', sclPin = 'SCL', sdaNet = 'nsda', threshold = 1.65 } = {}) {
  const clockTick = () => tick(board, 5_000n);
  const sda = (h) => { board.setPin(sdaPin, 'opendrain', h ? 1 : 0); clockTick(); };
  const scl = (h) => { board.setPin(sclPin, 'opendrain', h ? 1 : 0); clockTick(); };
  sda(1); scl(1);
  const start = () => { sda(1); scl(1); sda(0); scl(0); };
  const stop = () => { sda(0); scl(1); sda(1); };
  const writeByte = (b) => {
    for (let i = 7; i >= 0; i--) {
      sda((b >> i) & 1);
      scl(1);
      scl(0);
    }
    sda(1);
    scl(1);
    const ack = board.nodeVoltage(sdaNet) < threshold;
    scl(0);
    return ack;
  };
  const readByte = (sendAck = false) => {
    sda(1);
    let v = 0;
    for (let i = 7; i >= 0; i--) {
      scl(1);
      if (board.nodeVoltage(sdaNet) > threshold) v |= (1 << i);
      scl(0);
    }
    sda(sendAck ? 0 : 1);
    scl(1);
    scl(0);
    sda(1);
    return v;
  };
  return {
    tick: clockTick,
    start,
    stop,
    writeByte,
    readByte,
    writeBytes(addr7, bytes) {
      start();
      const ack = writeByte((addr7 << 1) | 0);
      let allAck = ack;
      if (ack) {
        for (const b of bytes) {
          if (!writeByte(b)) { allAck = false; break; }
        }
      }
      stop();
      return allAck;
    },
    readBytes(addr7, count) {
      start();
      const ack = writeByte((addr7 << 1) | 1);
      const bytes = [];
      for (let i = 0; i < count; i++) bytes.push(readByte(i < count - 1));
      stop();
      return { ack, bytes };
    },
    writeReg(addr7, reg, ...vals) {
      return this.writeBytes(addr7, [reg, ...vals]);
    },
    readRegs(addr7, reg, count = 1) {
      start();
      const wAck = writeByte((addr7 << 1) | 0);
      if (wAck) writeByte(reg);
      start();
      const rAck = writeByte((addr7 << 1) | 1);
      const bytes = [];
      for (let i = 0; i < count; i++) bytes.push(readByte(i < count - 1));
      stop();
      return { ack: wAck && rAck, bytes };
    },
  };
}

/**
 * Generic SPI mode-0 master over MCU pins. `wire` maps U1 terminals to MCU
 * pin names: {cs:'CS', sck:'SCK', mosi:'MOSI'}; optional `miso` puts the
 * slave output on `nmiso` for sampling. `extraNets` wires the remaining
 * pins (DC, RST, reset, data pins, ...).
 */
function makeSpiRig({
  kind, terminals, params = {}, mcuPins = [], extraNets = [],
  vcc = 3.3, misoTerm = null,
  csTerm = 'cs', sckTerm = 'sck', mosiTerm = 'mosi',
}) {
  clock = 0n;
  const board = new BoardImpl(vcc);
  const pins = ['CS', 'SCK', 'MOSI', ...mcuPins];
  const parts = [
    { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'MCU', kind: 'mcu', params: {}, terminals: pins },
    { id: 'U1', kind, params, terminals },
  ];
  const nets = [
    net('nv', ['VCC', 'vcc'], ['U1', 'vcc']),
    net('ng', ['GND', 'gnd'], ['U1', 'gnd']),
    net('ncs', ['MCU', 'CS'], ['U1', csTerm]),
    net('nsck', ['MCU', 'SCK'], ['U1', sckTerm]),
    net('nmosi', ['MCU', 'MOSI'], ['U1', mosiTerm]),
    ...extraNets,
  ];
  if (misoTerm) nets.push(net('nmiso', ['U1', misoTerm]));
  board.setNetlist(parts, nets);
  board.setPin('CS', 'pushpull', 1);
  board.setPin('SCK', 'pushpull', 0);
  board.setPin('MOSI', 'pushpull', 0);
  for (const p of mcuPins) board.setPin(p, 'input', 0);
  tick(board);
  const cs = (v) => { board.setPin('CS', 'pushpull', v ? 1 : 0); tick(board); };
  const sck = (v) => { board.setPin('SCK', 'pushpull', v ? 1 : 0); tick(board); };
  const mosi = (v) => { board.setPin('MOSI', 'pushpull', v ? 1 : 0); tick(board); };
  const transferByte = (b, sample = false) => {
    let out = 0;
    for (let i = 7; i >= 0; i--) {
      mosi((b >> i) & 1); tick(board);
      sck(1); tick(board);
      if (sample && board.nodeVoltage('nmiso') > vcc * 0.5) out |= (1 << i);
      sck(0); tick(board);
    }
    return out;
  };
  return { board, cs, sck, mosi, transferByte };
}

// ─── MCP23S17 ────────────────────────────────────────────────────────────

function makeMcp23s17Rig({ a0 = 0, a1 = 0, a2 = 0, params = {} } = {}) {
  const gpa = Array.from({ length: 8 }, (_, i) => `gpa${i}`);
  const gpb = Array.from({ length: 8 }, (_, i) => `gpb${i}`);
  const terminals = ['vcc', 'gnd', 'cs', 'sck', 'si', 'so', 'reset',
    'a0', 'a1', 'a2', 'inta', 'intb', ...gpa, ...gpb];
  const extraNets = [
    net('nrst', ['MCU', 'RST'], ['U1', 'reset']),
    net('ninta', ['U1', 'inta']),
    net('nintb', ['U1', 'intb']),
    net('ngpa0', ['MCU', 'EXT_A0'], ['U1', 'gpa0']),
    net('ngpa1', ['MCU', 'EXT_A1'], ['U1', 'gpa1']),
    net('ngpb0', ['MCU', 'EXT_B0'], ['U1', 'gpb0']),
  ];
  for (let i = 2; i < 8; i++) extraNets.push(net(`ngpa${i}`, ['U1', `gpa${i}`]));
  for (let i = 1; i < 8; i++) extraNets.push(net(`ngpb${i}`, ['U1', `gpb${i}`]));
  if (a0) extraNets.push(net('na0', ['VCC', 'vcc'], ['U1', 'a0']));
  else extraNets.push(net('na0', ['GND', 'gnd'], ['U1', 'a0']));
  if (a1) extraNets.push(net('na1', ['VCC', 'vcc'], ['U1', 'a1']));
  else extraNets.push(net('na1', ['GND', 'gnd'], ['U1', 'a1']));
  if (a2) extraNets.push(net('na2', ['VCC', 'vcc'], ['U1', 'a2']));
  else extraNets.push(net('na2', ['GND', 'gnd'], ['U1', 'a2']));
  const rig = makeSpiRig({
    kind: 'mcp23s17', terminals, params,
    mcuPins: ['RST', 'EXT_A0', 'EXT_A1', 'EXT_B0'],
    extraNets, misoTerm: 'so', csTerm: 'cs', sckTerm: 'sck', mosiTerm: 'si',
  });
  rig.board.setPin('RST', 'pushpull', 1);
  rig.board.setPin('EXT_A0', 'input', 0);
  rig.board.setPin('EXT_A1', 'input', 0);
  rig.board.setPin('EXT_B0', 'input', 0);
  tick(rig.board);
  return rig;
}

function mcp23sTransfer(rig, opcode, reg, data = [], readCount = 0) {
  const { cs, transferByte } = rig;
  cs(0);
  transferByte(opcode);
  transferByte(reg);
  for (const b of data) transferByte(b);
  const out = [];
  for (let i = 0; i < readCount; i++) out.push(transferByte(0, true));
  cs(1);
  return out;
}

describe('MCP23S17 SPI 16-bit GPIO expander', () => {
  it('straps the SPI hardware address A2:A0 and ignores wrong-address opcodes', () => {
    const rig = makeMcp23s17Rig({ a0: 1, a1: 0, a2: 1 }); // address 5
    // Wrong address 0: setting IODIRA must not take effect.
    mcp23sTransfer(rig, 0x40, MCP23S17_REG.IODIRA, [0x00]);
    const wrong = mcp23sTransfer(rig, 0x40 | (5 << 1) | 1, MCP23S17_REG.IODIRA, [], 1);
    assert.deepEqual(wrong, [0xff], 'wrong-address write ignored; default IODIR=0xFF');
    assert.deepEqual(mcp23sTransfer(rig, 0x40 | (5 << 1), MCP23S17_REG.IODIRA, [0x00]), []);
    assert.deepEqual(mcp23sTransfer(rig, 0x40 | (5 << 1) | 1, MCP23S17_REG.IODIRA, [], 2), [0x00, 0xff]);
  });

  it('drives GPA/GPB outputs from OLAT and reads registers with auto-increment', () => {
    const rig = makeMcp23s17Rig();
    const opWrite = 0x40;
    const opRead = 0x41;
    // Auto-increment bursts: IODIRB follows IODIRA, then a separate frame for OLATB after OLATA.
    rig.cs(0);
    rig.transferByte(opWrite);
    rig.transferByte(MCP23S17_REG.IODIRA);
    rig.transferByte(0x03); // GPA2..7 outputs
    rig.transferByte(0x01); // IODIRB: GPB1..7 outputs
    rig.cs(1);
    rig.cs(0);
    rig.transferByte(opWrite);
    rig.transferByte(MCP23S17_REG.OLATA);
    rig.transferByte(0xa4);
    rig.transferByte(0x52);
    rig.cs(1);
    tick(rig.board);
    assert.ok(rig.board.nodeVoltage('ngpa2') > 2.5, 'gpa2 high');
    assert.ok(rig.board.nodeVoltage('ngpa5') > 2.5, 'gpa5 high');
    assert.ok(rig.board.nodeVoltage('ngpa6') < 0.5, 'gpa6 low');
    assert.ok(rig.board.nodeVoltage('ngpb1') > 2.5, 'gpb1 high');
    assert.ok(rig.board.nodeVoltage('ngpb2') < 0.5, 'gpb2 low');

    const read = mcp23sTransfer(rig, opRead, MCP23S17_REG.OLATA, [], 2);
    assert.deepEqual(read, [0xa4, 0x52]);
  });

  it('reads inputs with pull-ups and raises/clears INTA with INTF/INTCAP', () => {
    const rig = makeMcp23s17Rig();
    const write = (reg, ...vals) => mcp23sTransfer(rig, 0x40, reg, vals);
    write(MCP23S17_REG.GPPUA, 0x03);
    rig.board.setPin('EXT_A0', 'opendrain', 1);
    rig.board.setPin('EXT_A1', 'opendrain', 1);
    tick(rig.board);
    const raw = mcp23sTransfer(rig, 0x41, MCP23S17_REG.GPIOA, [], 1);
    assert.equal(raw[0] & 0x03, 0x03);
    write(MCP23S17_REG.GPINTENA, 0x01);
    tick(rig.board);
    assert.ok(rig.board.nodeVoltage('ninta') > 2.5, 'INTA idle high');
    rig.board.setPin('EXT_A0', 'opendrain', 0);
    tick(rig.board);
    assert.ok(rig.board.nodeVoltage('ninta') < 0.5, 'INTA asserted low');
    const intf = mcp23sTransfer(rig, 0x41, MCP23S17_REG.INTFA, [], 1);
    assert.equal(intf[0], 0x01);
    const intcap = mcp23sTransfer(rig, 0x41, MCP23S17_REG.INTCAPA, [], 1);
    assert.equal(intcap[0] & 0x03, 0x02);
    tick(rig.board);
    assert.ok(rig.board.nodeVoltage('ninta') > 2.5, 'INTA released after INTCAP read');
  });

  it('resets registers and releases outputs on active-low RESET pin', () => {
    const rig = makeMcp23s17Rig();
    mcp23sTransfer(rig, 0x40, MCP23S17_REG.IODIRA, [0x00]);
    mcp23sTransfer(rig, 0x40, MCP23S17_REG.OLATA, [0xff]);
    tick(rig.board);
    assert.ok(rig.board.nodeVoltage('ngpa2') > 2.5);
    rig.board.setPin('RST', 'pushpull', 0);
    tick(rig.board);
    assert.ok(rig.board.nodeVoltage('ngpa2') < 0.1, 'output released during reset');
    rig.board.setPin('RST', 'pushpull', 1);
    tick(rig.board);
    const regs = mcp23sTransfer(rig, 0x41, MCP23S17_REG.IODIRA, [], 2);
    assert.deepEqual(regs, [0xff, 0xff]);
  });
});

// ─── PCD8544 ─────────────────────────────────────────────────────────────

function makePcd8544Rig() {
  const terminals = ['vcc', 'gnd', 'cs', 'sck', 'mosi', 'dc', 'rst'];
  const rig = makeSpiRig({
    kind: 'pcd8544', terminals,
    mcuPins: ['DC', 'RST'],
    extraNets: [
      net('ndc', ['MCU', 'DC'], ['U1', 'dc']),
      net('nrst', ['MCU', 'RST'], ['U1', 'rst']),
    ],
    vcc: 3.3, csTerm: 'cs', sckTerm: 'sck', mosiTerm: 'mosi',
  });
  rig.board.setPin('DC', 'pushpull', 0);
  rig.board.setPin('RST', 'pushpull', 1);
  tick(rig.board);
  const send = (bytes, dc) => {
    rig.board.setPin('DC', 'pushpull', dc ? 1 : 0);
    tick(rig.board);
    for (const b of bytes) rig.transferByte(b);
  };
  const cmd = (bytes) => {
    rig.cs(0);
    send(bytes, false);
    rig.cs(1);
  };
  const data = (bytes) => {
    rig.cs(0);
    send(bytes, true);
    rig.cs(1);
  };
  return { ...rig, cmd, data };
}

describe('PCD8544 Nokia 5110 SPI LCD', () => {
  it('resets to power-down/blank and decodes function/display/address commands', () => {
    const rig = makePcd8544Rig();
    const st = rig.board.getDeviceState('U1');
    assert.equal(st.powerDown, true);
    assert.equal(st.displayOn, false);
    assert.equal(st.blank, true);
    // Reset pulse clears everything.
    rig.board.setPin('RST', 'pushpull', 0);
    tick(rig.board);
    rig.board.setPin('RST', 'pushpull', 1);
    tick(rig.board);
    const st2 = rig.board.getDeviceState('U1');
    assert.equal(st2.powerDown, true);
    assert.equal(st2.extended, false);
  });

  it('writes bank/column GDDRAM and handles horizontal/vertical auto-increment', () => {
    const rig = makePcd8544Rig();
    // extended: H=1 active (0x21), bias=3 (0x13), VOP=0x40 (0xC0)
    // basic: H=0 active (0x20), display normal (0x0C)
    rig.cmd([0x21, 0x13, 0xc0, 0x20, 0x0c]);
    let st = rig.board.getDeviceState('U1');
    assert.equal(st.extended, false);
    assert.equal(st.powerDown, false);
    assert.equal(st.bias, 3);
    assert.equal(st.vop, 0x40);
    assert.equal(st.displayOn, true);
    assert.equal(st.displayControl & 0x04, 0x04);

    rig.cmd([0x80 | 10, 0x40 | 2]);
    rig.data([0xa5, 0x3c]);
    st = rig.board.getDeviceState('U1');
    assert.equal(st.fb[2 * PCD8544_WIDTH + 10], 0xa5);
    assert.equal(st.fb[2 * PCD8544_WIDTH + 11], 0x3c);
    for (let bit = 0; bit < 8; bit++) {
      assert.equal(pcd8544RAMBit(st, 10, 2 * 8 + bit), (0xa5 >> bit) & 1);
    }
    assert.equal(pcd8544Pixel(st, 10, 16), 1);
    assert.equal(pcd8544Pixel(st, 10, 19), 0);

    // Horizontal wrap: starting X=83,Y=0, two bytes wrap to X=0,Y=1.
    rig.cmd([0x80 | 83, 0x40 | 0]);
    rig.data([0x11, 0x22]);
    st = rig.board.getDeviceState('U1');
    assert.equal(st.fb[0 * PCD8544_WIDTH + 83], 0x11);
    assert.equal(st.fb[1 * PCD8544_WIDTH + 0], 0x22);

    // Vertical addressing: Y increments first, wraps Y->0 and bumps X.
    rig.cmd([0x22]); // function set V=1, H=0, active
    rig.cmd([0x80 | 5, 0x40 | 5]);
    rig.data([0x01, 0x02]);
    st = rig.board.getDeviceState('U1');
    assert.equal(st.fb[5 * PCD8544_WIDTH + 5], 0x01);
    assert.equal(st.fb[0 * PCD8544_WIDTH + 6], 0x02);
  });

  it('implements all-on, inverse, blank display modes and ignores data when deselected', () => {
    const rig = makePcd8544Rig();
    rig.cmd([0x20, 0x0c]);
    rig.cmd([0x80 | 1, 0x40 | 0]);
    rig.data([0x01]);
    let st = rig.board.getDeviceState('U1');
    assert.equal(pcd8544Pixel(st, 1, 0), 1);
    // all-on: D=0 E=1 -> 0x08|0x01 = 0x09
    rig.cmd([0x09]);
    st = rig.board.getDeviceState('U1');
    assert.equal(st.allOn, true);
    assert.equal(pcd8544Pixel(st, 20, 20), 1);
    // inverse: D=1 E=1 -> 0x0D; bit set becomes dark? optical inverse
    rig.cmd([0x0d]);
    st = rig.board.getDeviceState('U1');
    assert.equal(pcd8544Pixel(st, 1, 0), 0);
    assert.equal(pcd8544Pixel(st, 20, 20), 1);
    // blank: 0x08
    rig.cmd([0x08]);
    st = rig.board.getDeviceState('U1');
    assert.equal(pcd8544Pixel(st, 1, 0), 0);
    assert.equal(st.displayOn, false);
    // Deselected SCE high ignores clocks/data
    rig.cs(0);
    rig.board.setPin('DC', 'pushpull', 0);
    rig.transferByte(0x80 | 2);
    rig.transferByte(0x40 | 0);
    rig.transferByte(0x0c);
    rig.cs(1);
    const before = rig.board.getDeviceState('U1').fb.slice();
    rig.cs(1);
    rig.transferByte(0xff);
    tick(rig.board);
    assert.deepEqual(rig.board.getDeviceState('U1').fb, before);
  });
});

// ─── ADXL345 ─────────────────────────────────────────────────────────────

function makeAdxl345Rig({ params = {}, altHigh = false } = {}) {
  clock = 0n;
  const board = new BoardImpl(3.3);
  const terminals = ['vcc', 'gnd', 'sda', 'scl', 'cs', 'sdo', 'alt_address', 'int1', 'int2'];
  const parts = [
    { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'R_SDA', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
    { id: 'R_SCL', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
    { id: 'MCU', kind: 'mcu', params: {}, terminals: ['SDA', 'SCL', 'ALT'] },
    { id: 'U1', kind: 'adxl345', params, terminals },
  ];
  const vcc = [['VCC', 'vcc'], ['U1', 'vcc'], ['R_SDA', 'a'], ['R_SCL', 'a'], ['U1', 'cs']];
  const gnd = [['GND', 'gnd'], ['U1', 'gnd']];
  if (!altHigh) gnd.push(['U1', 'alt_address']);
  const nets = [
    net('nv', ...vcc),
    net('ng', ...gnd),
    net('nsda', ['MCU', 'SDA'], ['U1', 'sda'], ['R_SDA', 'b']),
    net('nscl', ['MCU', 'SCL'], ['U1', 'scl'], ['R_SCL', 'b']),
    net('nint1', ['U1', 'int1']),
    net('nint2', ['U1', 'int2']),
  ];
  if (altHigh) {
    nets.push(net('nv_alt', ['VCC', 'vcc'], ['U1', 'alt_address']));
  }
  board.setNetlist(parts, nets);
  board.setPin('ALT', 'input', 0);
  const i2c = makeI2CMaster(board, { threshold: 1.65 });
  return { board, i2c };
}

function readAxisBytes(i2c, addr, reg, count = 6) {
  const r = i2c.readRegs(addr, reg, count);
  assert.equal(r.ack, true, `I2C read at 0x${reg.toString(16)}`);
  return r.bytes;
}

describe('ADXL345 3-axis accelerometer', () => {
  it('identifies DEVID, selects address 0x53/0x1D and NACKs the other address', () => {
    const low = makeAdxl345Rig();
    const dev = readAxisBytes(low.i2c, 0x53, ADXL345_REG.DEVID, 1);
    assert.deepEqual(dev, [0xe5]);
    assert.equal(low.i2c.readRegs(0x1d, ADXL345_REG.DEVID, 1).ack, false);
    const high = makeAdxl345Rig({ altHigh: true });
    assert.equal(high.i2c.readRegs(0x53, ADXL345_REG.DEVID, 1).ack, false);
    assert.deepEqual(readAxisBytes(high.i2c, 0x1d, ADXL345_REG.DEVID, 1), [0xe5]);
  });

  it('stays standby until POWER_CTL.Measure; reads scaled XYZ in full-res and 10-bit modes', () => {
    const { i2c } = makeAdxl345Rig({ params: { ax: 0.5, ay: -0.25, az: 1.0 } });
    assert.deepEqual(readAxisBytes(i2c, 0x53, ADXL345_REG.DATAX0, 6), [0, 0, 0, 0, 0, 0]);
    assert.equal(i2c.writeReg(0x53, ADXL345_REG.POWER_CTL, 0x08), true);
    // default DATA_FORMAT 0: ±2 g 10-bit, 256 LSB/g.
    let b = readAxisBytes(i2c, 0x53, ADXL345_REG.DATAX0, 6);
    assert.deepEqual(b, [0x80, 0x00, 0xc0, 0xff, 0x00, 0x01]);
    // FULL_RES + ±16g still 256 LSB/g and same counts.
    i2c.writeReg(0x53, ADXL345_REG.DATA_FORMAT, 0x0b);
    assert.deepEqual(readAxisBytes(i2c, 0x53, ADXL345_REG.DATAX0, 6), b);
    // ±4 g 10-bit: 128 LSB/g -> X=64, Y=-32, Z=128.
    i2c.writeReg(0x53, ADXL345_REG.DATA_FORMAT, 0x01);
    b = readAxisBytes(i2c, 0x53, ADXL345_REG.DATAX0, 6);
    assert.deepEqual(b, [0x40, 0x00, 0xe0, 0xff, 0x80, 0x00]);
    // OFSX=+16 (15.6 mg/LSB) adds 0.2496 g -> rounds to 32 counts @128 LSB/g.
    i2c.writeReg(0x53, ADXL345_REG.OFSX, 16);
    b = readAxisBytes(i2c, 0x53, ADXL345_REG.DATAX0, 2);
    assert.deepEqual(b, [0x60, 0x00]);
  });

  it('DATA_READY drives INT1/INT2 with mapping/polarity and clears on data read', () => {
    const { board, i2c } = makeAdxl345Rig({ params: { ax: 0, ay: 0, az: 1 } });
    i2c.writeReg(0x53, ADXL345_REG.INT_ENABLE, 0x80);
    i2c.writeReg(0x53, ADXL345_REG.POWER_CTL, 0x08);
    i2c.tick();
    assert.ok(board.nodeVoltage('nint1') > 2.5, 'INT1 high in measurement ready');
    assert.ok(board.nodeVoltage('nint2') < 0.5, 'INT2 idle low');
    const src = readAxisBytes(i2c, 0x53, ADXL345_REG.INT_SOURCE, 1);
    assert.equal(src[0] & 0x80, 0x80);
    // Route DATA_READY to INT2.
    i2c.writeReg(0x53, ADXL345_REG.INT_MAP, 0x80);
    i2c.tick();
    assert.ok(board.nodeVoltage('nint1') < 0.5);
    assert.ok(board.nodeVoltage('nint2') > 2.5);
    // Active-low interrupts via DATA_FORMAT.INT_INVERT (bit6).
    i2c.writeReg(0x53, ADXL345_REG.DATA_FORMAT, 0x40);
    i2c.tick();
    assert.ok(board.nodeVoltage('nint2') < 0.5, 'active-low asserted');
    // Reading data clears DATA_READY and releases the interrupt.
    readAxisBytes(i2c, 0x53, ADXL345_REG.DATAX0, 6);
    i2c.tick();
    assert.ok(board.nodeVoltage('nint2') > 2.5, 'active-low inactive high');
    const src2 = readAxisBytes(i2c, 0x53, ADXL345_REG.INT_SOURCE, 1);
    assert.equal(src2[0] & 0x80, 0);
  });
  it('also speaks 4-wire SPI with R/W+MB command byte (DEVID and multi-byte data read)', () => {
    const terminals = ['vcc', 'gnd', 'cs', 'sclk', 'sdi', 'sdo', 'int1', 'int2'];
    const rig = makeSpiRig({
      kind: 'adxl345', terminals, params: { ax: 0.5, ay: -0.25, az: 1 },
      csTerm: 'cs', sckTerm: 'sclk', mosiTerm: 'sdi', misoTerm: 'sdo',
      extraNets: [net('nint1', ['U1', 'int1']), net('nint2', ['U1', 'int2'])],
      vcc: 3.3,
    });
    rig.cs(0);
    rig.transferByte(0x80);
    const dev = rig.transferByte(0, true);
    rig.cs(1);
    assert.equal(dev, 0xe5);
    // Write POWER_CTL=0x08 (single byte write).
    rig.cs(0);
    rig.transferByte(0x00 | ADXL345_REG.POWER_CTL);
    rig.transferByte(0x08);
    rig.cs(1);
    // Multi-byte read from DATAX0 (bit7=1, bit6=1): six bytes little-endian.
    rig.cs(0);
    rig.transferByte(0xc0 | ADXL345_REG.DATAX0);
    const bytes = [];
    for (let i = 0; i < 6; i++) bytes.push(rig.transferByte(0, true));
    rig.cs(1);
    assert.deepEqual(bytes, [0x80, 0x00, 0xc0, 0xff, 0x00, 0x01]);
  });

});

// ─── DS1621 ──────────────────────────────────────────────────────────────

function makeDs1621Rig({ a0 = 0, a1 = 0, a2 = 0, params = {} } = {}) {
  clock = 0n;
  const board = new BoardImpl(5.0);
  const terminals = ['vcc', 'gnd', 'sda', 'scl', 'a0', 'a1', 'a2', 'tout'];
  const parts = [
    { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'R_SDA', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
    { id: 'R_SCL', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
    { id: 'R_TOUT', kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] },
    { id: 'MCU', kind: 'mcu', params: {}, terminals: ['SDA', 'SCL', 'A0', 'A1', 'A2'] },
    { id: 'U1', kind: 'ds1621', params, terminals },
  ];
  const vcc = [['VCC', 'vcc'], ['U1', 'vcc'], ['R_SDA', 'a'], ['R_SCL', 'a'], ['R_TOUT', 'a']];
  const gnd = [['GND', 'gnd'], ['U1', 'gnd']];
  for (const [bit, val] of [[0, a0], [1, a1], [2, a2]]) {
    (val ? vcc : gnd).push(['U1', `a${bit}`]);
  }
  const nets = [
    net('nv', ...vcc),
    net('ng', ...gnd),
    net('nsda', ['MCU', 'SDA'], ['U1', 'sda'], ['R_SDA', 'b']),
    net('nscl', ['MCU', 'SCL'], ['U1', 'scl'], ['R_SCL', 'b']),
    net('ntout', ['U1', 'tout'], ['R_TOUT', 'b']),
  ];
  board.setNetlist(parts, nets);
  const i2c = makeI2CMaster(board, { threshold: 2.5 });
  return { board, i2c };
}

function dsReadBytes(i2c, addr, cmd, count) {
  const r = i2c.readRegs(addr, cmd, count);
  assert.equal(r.ack, true, `DS1621 command 0x${cmd.toString(16)} read ack`);
  return r.bytes;
}

describe('DS1621 thermometer + thermostat', () => {
  it('straps 0x48..0x4F addresses, decodes 9-bit temperatures including negatives', () => {
    const rig = makeDs1621Rig({ a0: 1, a1: 0, a2: 1, params: { temperature: -25.5 } });
    assert.equal(rig.i2c.readRegs(0x48, DS1621_CMD.READ_TEMP, 2).ack, false);
    const bytes = dsReadBytes(rig.i2c, 0x4d, DS1621_CMD.READ_TEMP, 2);
    assert.equal(decodeDs1621Temp(bytes[0], bytes[1]), -25.5);
    assert.deepEqual(bytes, [0xe6, 0x80]);
    const plus = makeDs1621Rig({ params: { temperature: 25.5 } });
    assert.deepEqual(dsReadBytes(plus.i2c, 0x48, DS1621_CMD.READ_TEMP, 2), [0x19, 0x80]);
    const enc125 = encodeDs1621Temp(125);
    assert.equal(decodeDs1621Temp(enc125.msb, enc125.lsb), 125);
  });

  it('reads/writes TH/TL and config, clears flags, and controls TOUT hysteresis/polarity', () => {
    const { board, i2c } = makeDs1621Rig({ params: { temperature: 25 } });
    const writeThreshold = (cmd, temp) => {
      const { msb, lsb } = encodeDs1621Temp(temp);
      assert.equal(i2c.writeBytes(0x48, [cmd, msb, lsb]), true);
    };
    writeThreshold(DS1621_CMD.ACCESS_TH, 30);
    writeThreshold(DS1621_CMD.ACCESS_TL, 20);
    assert.deepEqual(dsReadBytes(i2c, 0x48, DS1621_CMD.ACCESS_TH, 2), [0x1e, 0x00]);
    assert.deepEqual(dsReadBytes(i2c, 0x48, DS1621_CMD.ACCESS_TL, 2), [0x14, 0x00]);
    // Clear latched flags and keep active-low continuous mode.
    i2c.writeBytes(0x48, [DS1621_CMD.ACCESS_CONFIG, 0x00]);
    const cfg = dsReadBytes(i2c, 0x48, DS1621_CMD.ACCESS_CONFIG, 1)[0];
    assert.equal(cfg & 0x08, 0x08, 'fixed config bit3');
    assert.equal(cfg & 0x02, 0, 'POL active low');
    assert.equal(cfg & 0x01, 0, 'continuous mode');
    i2c.tick();
    assert.ok(board.nodeVoltage('ntout') > 4.5, 'Tout inactive high at 25C');

    board.setPartParam('U1', 'temperature', 31);
    i2c.tick();
    assert.ok(board.nodeVoltage('ntout') < 0.5, 'Tout active low above TH');
    assert.equal(dsReadBytes(i2c, 0x48, DS1621_CMD.ACCESS_CONFIG, 1)[0] & 0x40, 0x40, 'THF set');
    // Hysteresis: dropping to 25 stays active.
    board.setPartParam('U1', 'temperature', 25);
    i2c.tick();
    assert.ok(board.nodeVoltage('ntout') < 0.5, 'Tout holds through hysteresis');
    // Below TL releases.
    board.setPartParam('U1', 'temperature', 19.5);
    i2c.tick();
    assert.ok(board.nodeVoltage('ntout') > 4.5, 'Tout released below TL');
    assert.equal(dsReadBytes(i2c, 0x48, DS1621_CMD.ACCESS_CONFIG, 1)[0] & 0x20, 0x20, 'TLF set');
    // Polarities: POL=1 makes Tout active high.
    i2c.writeBytes(0x48, [DS1621_CMD.ACCESS_CONFIG, 0x42]); // POL=1, clear TLF? bit5=0? 0x42 clears TLF and sets POL
    board.setPartParam('U1', 'temperature', 35);
    i2c.tick();
    assert.ok(board.nodeVoltage('ntout') > 4.5, 'active-high Tout asserts high');
    // Writing 0 to THF clears the latch when temperature is no longer above TH.
    board.setPartParam('U1', 'temperature', 25);
    i2c.tick();
    i2c.writeBytes(0x48, [DS1621_CMD.ACCESS_CONFIG, 0x02]);
    assert.equal(dsReadBytes(i2c, 0x48, DS1621_CMD.ACCESS_CONFIG, 1)[0] & 0x40, 0);
  });

  it('supports Stop/Start Convert T and one-shot mode', () => {
    const { board, i2c } = makeDs1621Rig({ params: { temperature: 25 } });
    assert.equal(i2c.writeBytes(0x48, [DS1621_CMD.STOP_CONVERT]), true);
    board.setPartParam('U1', 'temperature', 40);
    i2c.tick();
    assert.deepEqual(dsReadBytes(i2c, 0x48, DS1621_CMD.READ_TEMP, 2), [0x19, 0x00], 'stopped holds 25C');
    assert.equal(i2c.writeBytes(0x48, [DS1621_CMD.START_CONVERT]), true);
    i2c.tick();
    assert.deepEqual(dsReadBytes(i2c, 0x48, DS1621_CMD.READ_TEMP, 2), [0x28, 0x00], 'started reads 40C');
    // One-shot: set config 1SHOT=1 (bit0), stop, start performs one conversion and goes idle.
    i2c.writeBytes(0x48, [DS1621_CMD.STOP_CONVERT]);
    i2c.writeBytes(0x48, [DS1621_CMD.ACCESS_CONFIG, 0x01]);
    board.setPartParam('U1', 'temperature', 30);
    i2c.tick();
    assert.deepEqual(dsReadBytes(i2c, 0x48, DS1621_CMD.READ_TEMP, 2), [0x28, 0x00], 'stopped still 40C');
    i2c.writeBytes(0x48, [DS1621_CMD.START_CONVERT]);
    i2c.tick();
    assert.deepEqual(dsReadBytes(i2c, 0x48, DS1621_CMD.READ_TEMP, 2), [0x1e, 0x00], 'one-shot converted 30C');
    board.setPartParam('U1', 'temperature', 50);
    i2c.tick();
    assert.deepEqual(dsReadBytes(i2c, 0x48, DS1621_CMD.READ_TEMP, 2), [0x1e, 0x00], 'one-shot returns idle');
    // Counter/slope read commands are answered.
    assert.equal(dsReadBytes(i2c, 0x48, DS1621_CMD.READ_COUNTER, 1).length, 1);
    assert.equal(dsReadBytes(i2c, 0x48, DS1621_CMD.READ_SLOPE, 1)[0], 0x10);
  });
});

// ─── W5500 ───────────────────────────────────────────────────────────────

function makeW5500Rig({ params = {} } = {}) {
  const terminals = ['vcc', 'gnd', 'cs', 'sclk', 'mosi', 'miso', 'intn', 'reset'];
  const extraNets = [
    net('nint', ['U1', 'intn']),
    net('nrst', ['MCU', 'RST'], ['U1', 'reset']),
  ];
  const rig = makeSpiRig({
    kind: 'w5500', terminals, params,
    mcuPins: ['RST'], extraNets, misoTerm: 'miso', vcc: 3.3,
    csTerm: 'cs', sckTerm: 'sclk', mosiTerm: 'mosi',
  });
  rig.board.setPin('RST', 'pushpull', 1);
  tick(rig.board);
  const frame = (bsb, write, offset, data = [], readCount = 0, om = 0) => {
    const ctrl = ((bsb & 0x1f) << 3) | (write ? 0x04 : 0x00) | (om & 3);
    rig.cs(0);
    rig.transferByte((offset >> 8) & 0xff);
    rig.transferByte(offset & 0xff);
    rig.transferByte(ctrl);
    for (const b of data) rig.transferByte(b);
    const out = [];
    for (let i = 0; i < readCount; i++) out.push(rig.transferByte(0, true));
    rig.cs(1);
    return out;
  };
  const readCommon = (off, n = 1) => frame(0, false, off, [], n);
  const writeCommon = (off, bytes) => frame(0, true, off, Array.isArray(bytes) ? bytes : [bytes]);
  const sockB = (n) => 1 + 4 * n;
  const txB = (n) => 2 + 4 * n;
  const rxB = (n) => 3 + 4 * n;
  const readSock = (n, off, count = 1) => frame(sockB(n), false, off, [], count);
  const writeSock = (n, off, bytes) => frame(sockB(n), true, off, Array.isArray(bytes) ? bytes : [bytes]);
  const rd16 = (n, off) => { const b = readSock(n, off, 2); return (b[0] << 8) | b[1]; };
  const wr16 = (n, off, v) => writeSock(n, off, [(v >> 8) & 0xff, v & 0xff]);
  return {
    ...rig, frame, readCommon, writeCommon, readSock, writeSock, rd16, wr16,
    sockB, txB, rxB,
  };
}

function w5500SetIp(rig, bytes) {
  rig.writeCommon(W5500_COMMON.SIPR, bytes);
}
function w5500SetMac(rig, bytes) {
  rig.writeCommon(W5500_COMMON.SHAR, bytes);
}
function w5500UdpOpen(rig, sock, port, localIp) {
  w5500SetMac(rig, [0x02, 0, 0, 0, 0, sock + 1]);
  w5500SetIp(rig, localIp);
  rig.writeSock(sock, W5500_SOCKET.MR, 0x02);
  rig.wr16(sock, W5500_SOCKET.PORT, port);
  rig.writeSock(sock, W5500_SOCKET.CR, 0x01);
  assert.equal(rig.readSock(sock, W5500_SOCKET.SR)[0], W5500_SOCK_STATUS.UDP);
}
function w5500TcpOpen(rig, sock, port, localIp) {
  w5500SetMac(rig, [0x02, 0, 0, 0, 0, sock + 1]);
  w5500SetIp(rig, localIp);
  rig.writeSock(sock, W5500_SOCKET.MR, 0x01);
  rig.wr16(sock, W5500_SOCKET.PORT, port);
  rig.writeSock(sock, W5500_SOCKET.CR, 0x01);
  assert.equal(rig.readSock(sock, W5500_SOCKET.SR)[0], W5500_SOCK_STATUS.INIT);
}

describe('W5500 SPI Ethernet controller + virtual sockets', () => {
  it('reports VERSIONR=0x04 and reads/writes common and socket registers', () => {
    const rig = makeW5500Rig();
    assert.deepEqual(rig.readCommon(W5500_COMMON.VERSIONR, 1), [0x04]);
    rig.writeCommon(W5500_COMMON.GAR, [192, 168, 1, 1]);
    rig.writeCommon(W5500_COMMON.SUBR, [255, 255, 255, 0]);
    rig.writeCommon(W5500_COMMON.SHAR, [1, 2, 3, 4, 5, 6]);
    rig.writeCommon(W5500_COMMON.SIPR, [192, 168, 1, 10]);
    assert.deepEqual(rig.readCommon(W5500_COMMON.GAR, 4), [192, 168, 1, 1]);
    assert.deepEqual(rig.readCommon(W5500_COMMON.SHAR, 6), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(rig.readCommon(W5500_COMMON.SIPR, 4), [192, 168, 1, 10]);
    assert.deepEqual(rig.readCommon(W5500_COMMON.RTR0, 2), [0x07, 0xd0]);
    assert.equal(rig.readCommon(W5500_COMMON.RCR, 1)[0], 0x08);
    const phy = rig.readCommon(W5500_COMMON.PHYCFGR, 1)[0];
    assert.equal(phy & 0xf8, 0xb8);
    assert.equal(phy & 0x07, 0x07, 'duplex/speed/link up');

    rig.writeSock(2, W5500_SOCKET.MR, 0x02);
    rig.wr16(2, W5500_SOCKET.PORT, 5000);
    assert.equal(rig.rd16(2, W5500_SOCKET.PORT), 5000);
    rig.writeSock(2, W5500_SOCKET.CR, 0x01);
    assert.equal(rig.readSock(2, W5500_SOCKET.SR)[0], W5500_SOCK_STATUS.UDP);
    assert.equal(rig.rd16(2, W5500_SOCKET.TX_FSR), 2048);
    // Fixed 1-byte operation mode reads VERSIONR too.
    assert.deepEqual(rig.frame(0, false, W5500_COMMON.VERSIONR, [], 1, 1), [0x04]);
    // Software reset via MR.RST restores defaults.
    rig.writeCommon(W5500_COMMON.GAR, [1, 2, 3, 4]);
    rig.writeCommon(W5500_COMMON.MR, 0x80);
    assert.deepEqual(rig.readCommon(W5500_COMMON.GAR, 4), [0, 0, 0, 0]);
    assert.deepEqual(rig.readCommon(W5500_COMMON.RTR0, 2), [0x07, 0xd0]);
    assert.equal(rig.readSock(2, W5500_SOCKET.SR)[0], W5500_SOCK_STATUS.CLOSED);
    // Hardware RSTn low resets the chip too.
    rig.writeCommon(W5500_COMMON.GAR, [9, 8, 7, 6]);
    rig.board.setPin('RST', 'pushpull', 0);
    tick(rig.board);
    rig.board.setPin('RST', 'pushpull', 1);
    tick(rig.board);
    assert.deepEqual(rig.readCommon(W5500_COMMON.GAR, 4), [0, 0, 0, 0]);
    assert.deepEqual(rig.readCommon(W5500_COMMON.VERSIONR, 1), [0x04]);
  });

  it('opens UDP sockets, transfers a datagram, sets SEND_OK/RECV/INTn and clears on RECV', () => {
    const a = makeW5500Rig();
    const b = makeW5500Rig();
    w5500UdpOpen(a, 0, 5000, [192, 168, 1, 10]);
    w5500UdpOpen(b, 0, 6000, [192, 168, 1, 11]);
    // Enable socket interrupts only on A.
    a.writeCommon(W5500_COMMON.SIMR, 0x01);
    // Write TX payload at offset 0, set TX_WR=5, dest IP/port, SEND.
    a.frame(a.txB(0), true, 0, [0x11, 0x22, 0x33, 0x44, 0x55]);
    a.wr16(0, W5500_SOCKET.TX_WR, 5);
    assert.equal(a.rd16(0, W5500_SOCKET.TX_FSR), 2043);
    a.writeSock(0, W5500_SOCKET.DIPR, [192, 168, 1, 11]);
    a.wr16(0, W5500_SOCKET.DPORT, 6000);
    a.writeSock(0, W5500_SOCKET.CR, 0x20);
    assert.equal(a.readSock(0, W5500_SOCKET.IR)[0] & W5500_IR.SEND_OK, W5500_IR.SEND_OK);
    assert.equal(a.rd16(0, W5500_SOCKET.TX_FSR), 2048);
    assert.equal(a.readCommon(W5500_COMMON.SIR, 1)[0] & 1, 1);
    tick(a.board);
    assert.ok(a.board.nodeVoltage('nint') < 0.5, 'INTn asserts low on socket interrupt');
    // B received 5 bytes and raised RECV IR.
    assert.equal(b.rd16(0, W5500_SOCKET.RX_RSR), 5);
    assert.equal(b.readSock(0, W5500_SOCKET.IR)[0] & W5500_IR.RECV, W5500_IR.RECV);
    const payload = b.frame(b.rxB(0), false, 0, [], 5);
    assert.deepEqual(payload, [0x11, 0x22, 0x33, 0x44, 0x55]);
    // Consume RX with RX_RD + RECV, clear IR by writing 1.
    b.wr16(0, W5500_SOCKET.RX_RD, 5);
    b.writeSock(0, W5500_SOCKET.CR, 0x40);
    assert.equal(b.rd16(0, W5500_SOCKET.RX_RSR), 0);
    // W1C Sn_IR and SIR clear, INTn releases.
    b.writeSock(0, W5500_SOCKET.IR, 0x04);
    assert.equal(b.readSock(0, W5500_SOCKET.IR)[0] & 0x04, 0);
    a.writeSock(0, W5500_SOCKET.IR, 0x10);
    a.writeSock(0, W5500_SOCKET.IR, 0x10);
    assert.equal(a.readCommon(W5500_COMMON.SIR, 1)[0], 0);
    assert.ok(a.board.nodeVoltage('nint') > 2.5, 'INTn releases with SIR clear');
  });

  it('handles TCP LISTEN/CONNECT handshake, bidirectional SEND/RECV, DISCON/CLOSE', () => {
    const server = makeW5500Rig();
    const client = makeW5500Rig();
    w5500TcpOpen(server, 0, 7000, [192, 168, 1, 11]);
    server.writeSock(0, W5500_SOCKET.CR, 0x02); // LISTEN
    assert.equal(server.readSock(0, W5500_SOCKET.SR)[0], W5500_SOCK_STATUS.LISTEN);
    w5500TcpOpen(client, 0, 40000, [192, 168, 1, 10]);
    client.writeSock(0, W5500_SOCKET.DIPR, [192, 168, 1, 11]);
    client.wr16(0, W5500_SOCKET.DPORT, 7000);
    client.writeSock(0, W5500_SOCKET.CR, 0x04); // CONNECT
    assert.equal(client.readSock(0, W5500_SOCKET.SR)[0], W5500_SOCK_STATUS.ESTABLISHED);
    assert.equal(server.readSock(0, W5500_SOCKET.SR)[0], W5500_SOCK_STATUS.ESTABLISHED);
    assert.equal(client.readSock(0, W5500_SOCKET.IR)[0] & W5500_IR.CON, W5500_IR.CON);
    assert.equal(server.readSock(0, W5500_SOCKET.IR)[0] & W5500_IR.CON, W5500_IR.CON);
    assert.deepEqual(server.readSock(0, W5500_SOCKET.DIPR, 4), [192, 168, 1, 10]);
    assert.equal(server.rd16(0, W5500_SOCKET.DPORT), 40000);

    // Client -> Server payload "hello"
    client.frame(client.txB(0), true, 0, [0x68, 0x65, 0x6c, 0x6c, 0x6f]);
    client.wr16(0, W5500_SOCKET.TX_WR, 5);
    client.writeSock(0, W5500_SOCKET.CR, 0x20);
    assert.equal(client.readSock(0, W5500_SOCKET.IR)[0] & W5500_IR.SEND_OK, W5500_IR.SEND_OK);
    assert.equal(server.rd16(0, W5500_SOCKET.RX_RSR), 5);
    assert.deepEqual(server.frame(server.rxB(0), false, 0, [], 5), [0x68, 0x65, 0x6c, 0x6c, 0x6f]);
    server.wr16(0, W5500_SOCKET.RX_RD, 5);
    server.writeSock(0, W5500_SOCKET.CR, 0x40);
    assert.equal(server.rd16(0, W5500_SOCKET.RX_RSR), 0);

    // Server -> Client reply "ok"
    server.frame(server.txB(0), true, 0, [0x6f, 0x6b]);
    server.wr16(0, W5500_SOCKET.TX_WR, 2);
    server.writeSock(0, W5500_SOCKET.CR, 0x20);
    assert.equal(client.rd16(0, W5500_SOCKET.RX_RSR), 2);
    assert.deepEqual(client.frame(client.rxB(0), false, 0, [], 2), [0x6f, 0x6b]);

    // Disconnect: client CLOSED, server CLOSE_WAIT with DISCON IR.
    client.writeSock(0, W5500_SOCKET.CR, 0x08);
    assert.equal(client.readSock(0, W5500_SOCKET.SR)[0], W5500_SOCK_STATUS.CLOSED);
    assert.equal(server.readSock(0, W5500_SOCKET.SR)[0], W5500_SOCK_STATUS.CLOSE_WAIT);
    assert.equal(server.readSock(0, W5500_SOCKET.IR)[0] & W5500_IR.DISCON, W5500_IR.DISCON);
    server.writeSock(0, W5500_SOCKET.CR, 0x10);
    assert.equal(server.readSock(0, W5500_SOCKET.SR)[0], W5500_SOCK_STATUS.CLOSED);
  });

  it('times out CONNECT with no listener and ignores reserved blocks / unknown addresses', () => {
    const rig = makeW5500Rig();
    w5500TcpOpen(rig, 1, 41000, [192, 168, 1, 10]);
    rig.writeSock(1, W5500_SOCKET.DIPR, [192, 168, 9, 9]);
    rig.wr16(1, W5500_SOCKET.DPORT, 9999);
    rig.writeSock(1, W5500_SOCKET.CR, 0x04);
    assert.equal(rig.readSock(1, W5500_SOCKET.SR)[0], W5500_SOCK_STATUS.CLOSED);
    assert.equal(rig.readSock(1, W5500_SOCKET.IR)[0] & W5500_IR.TIMEOUT, W5500_IR.TIMEOUT);
    // Reserved BSB block 4 reads zeros and writes nothing.
    assert.deepEqual(rig.frame(4, false, 0, [], 2), [0, 0]);
    rig.frame(4, true, 0, [0xaa, 0xbb]);
    assert.deepEqual(rig.readCommon(W5500_COMMON.GAR, 2), [0, 0]);
  });
});
