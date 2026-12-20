// SPDX-License-Identifier: MPL-2.0
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { registerAllDevices } from '../src/register-all.js';
import { MCP23017_REG } from '../src/devices/mcp23017.js';
import { sht3xCrc8 } from '../src/devices/sht3x.js';
import { ContactBounceModel, createBouncingSwitch } from '../src/devices/bounce.js';

registerAllDevices();

const net = (id, ...ts) => ({
  id,
  terminals: ts.map(([part, terminal]) => ({ part, terminal })),
});

/**
 * Bit-banged I2C master helper over MCU open-drain pins (`sdaPin`, `sclPin`)
 * on a BoardImpl.
 */
function makeI2CMaster(board, { sdaPin = 'SDA', sclPin = 'SCL', sdaNet = 'nsda', threshold = 1.65 } = {}) {
  let t = 0n;
  const tick = (dt = 5_000n) => {
    t += dt;
    board.advanceTo(t);
  };
  const sda = (h) => { board.setPin(sdaPin, 'opendrain', h ? 1 : 0); tick(); };
  const scl = (h) => { board.setPin(sclPin, 'opendrain', h ? 1 : 0); tick(); };

  sda(1);
  scl(1);

  const start = () => { sda(1); scl(1); sda(0); scl(0); };
  const stop = () => { sda(0); scl(1); sda(1); };

  /** Write 8 bits and return true if slave ACKed (pulled SDA low on 9th clock). */
  const writeByte = (b) => {
    for (let i = 7; i >= 0; i--) {
      sda((b >> i) & 1);
      scl(1);
      scl(0);
    }
    sda(1); // release SDA for slave ACK
    scl(1);
    const ack = board.nodeVoltage(sdaNet) < threshold;
    scl(0);
    return ack;
  };

  /** Read 8 bits from slave, then send ACK (`sendAck=true`) or NACK (`false`). */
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
    tick,
    start,
    stop,
    writeByte,
    readByte,
    writeBytes(addr7, bytes) {
      start();
      const addrAck = writeByte((addr7 << 1) | 0);
      let allAck = addrAck;
      if (addrAck) {
        for (const b of bytes) {
          if (!writeByte(b)) {
            allAck = false;
            break;
          }
        }
      }
      stop();
      return allAck;
    },
    readBytes(addr7, count) {
      start();
      const addrAck = writeByte((addr7 << 1) | 1);
      const out = [];
      for (let i = 0; i < count; i++) {
        out.push(readByte(i < count - 1));
      }
      stop();
      return { ack: addrAck, bytes: out };
    },
    writeReg(addr7, reg, ...vals) {
      return this.writeBytes(addr7, [reg, ...vals]);
    },
    readRegs(addr7, reg, count = 1) {
      start();
      const wAck = writeByte((addr7 << 1) | 0);
      if (wAck) writeByte(reg);
      start(); // repeated START
      const rAck = writeByte((addr7 << 1) | 1);
      const out = [];
      for (let i = 0; i < count; i++) {
        out.push(readByte(i < count - 1));
      }
      stop();
      return { ack: wAck && rAck, bytes: out };
    },
  };
}

// ─── MCP23017 ───────────────────────────────────────────────────────────

function makeMcp23017Rig({ a0 = 0, a1 = 0, a2 = 0, params = {} } = {}) {
  const board = new BoardImpl(5.0);
  const gpa = Array.from({ length: 8 }, (_, i) => `gpa${i}`);
  const gpb = Array.from({ length: 8 }, (_, i) => `gpb${i}`);

  const parts = [
    { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'R_SDA', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
    { id: 'R_SCL', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
    {
      id: 'MCU', kind: 'mcu', params: {},
      terminals: ['SDA', 'SCL', 'EXT_A0', 'EXT_A1', 'EXT_B0', 'RST'],
    },
    {
      id: 'U1', kind: 'mcp23017', params,
      terminals: ['vcc', 'gnd', 'sda', 'scl', 'a0', 'a1', 'a2', 'reset', 'inta', 'intb', ...gpa, ...gpb],
    },
  ];

  const vccTerms = [['VCC', 'vcc'], ['U1', 'vcc'], ['R_SDA', 'a'], ['R_SCL', 'a']];
  const gndTerms = [['GND', 'gnd'], ['U1', 'gnd']];
  (a0 ? vccTerms : gndTerms).push(['U1', 'a0']);
  (a1 ? vccTerms : gndTerms).push(['U1', 'a1']);
  (a2 ? vccTerms : gndTerms).push(['U1', 'a2']);

  const nets = [
    net('nv', ...vccTerms),
    net('ng', ...gndTerms),
    net('nsda', ['MCU', 'SDA'], ['U1', 'sda'], ['R_SDA', 'b']),
    net('nscl', ['MCU', 'SCL'], ['U1', 'scl'], ['R_SCL', 'b']),
    net('nrst', ['MCU', 'RST'], ['U1', 'reset']),
    net('ninta', ['U1', 'inta']),
    net('nintb', ['U1', 'intb']),
    net('ngpa0', ['MCU', 'EXT_A0'], ['U1', 'gpa0']),
    net('ngpa1', ['MCU', 'EXT_A1'], ['U1', 'gpa1']),
    net('ngpb0', ['MCU', 'EXT_B0'], ['U1', 'gpb0']),
  ];
  for (let i = 2; i < 8; i++) nets.push(net(`ngpa${i}`, ['U1', `gpa${i}`]));
  for (let i = 1; i < 8; i++) nets.push(net(`ngpb${i}`, ['U1', `gpb${i}`]));

  board.setNetlist(parts, nets);
  board.setPin('RST', 'pushpull', 1);
  board.setPin('EXT_A0', 'input', 0);
  board.setPin('EXT_A1', 'input', 0);
  board.setPin('EXT_B0', 'input', 0);

  const i2c = makeI2CMaster(board, { threshold: 2.5 });
  return { board, i2c };
}

describe('MCP23017 16-bit I2C GPIO expander', () => {
  it('supports address strapping via A0/A1/A2 pins (0x20..0x27) and params.address override', () => {
    // A0=1, A1=0, A2=1 -> 0x20 | 0b101 = 0x25
    const { i2c } = makeMcp23017Rig({ a0: 1, a1: 0, a2: 1 });
    assert.equal(i2c.readRegs(0x20, MCP23017_REG.IODIRA, 1).ack, false, 'wrong address NACKs');
    const r = i2c.readRegs(0x25, MCP23017_REG.IODIRA, 2);
    assert.equal(r.ack, true);
    assert.deepEqual(r.bytes, [0xFF, 0xFF], 'power-on IODIRA/B default to 0xFF (all inputs)');

    // params.address overrides hardware strap pins
    const { i2c: i2c2 } = makeMcp23017Rig({ a0: 0, a1: 0, a2: 0, params: { address: 0x27 } });
    assert.equal(i2c2.readRegs(0x20, MCP23017_REG.IODIRA, 1).ack, false);
    assert.equal(i2c2.readRegs(0x27, MCP23017_REG.IODIRA, 1).ack, true);
  });

  it('drives GPA and GPB outputs when configured via IODIRA/B and OLATA/B', () => {
    const { board, i2c } = makeMcp23017Rig();
    // Configure GPA2..GPA7 as outputs, GPB1..GPB7 as outputs
    assert.equal(i2c.writeReg(0x20, MCP23017_REG.IODIRA, 0x03), true);
    assert.equal(i2c.writeReg(0x20, MCP23017_REG.IODIRB, 0x01), true);

    // Write OLATA = 0b1010_0100 (GPA7, GPA5, GPA2 high; GPA6, GPA4, GPA3 low)
    assert.equal(i2c.writeReg(0x20, MCP23017_REG.OLATA, 0xA4), true);
    // Write GPIOB = 0b0101_0010 (writing GPIOB modifies OLATB)
    assert.equal(i2c.writeReg(0x20, MCP23017_REG.GPIOB, 0x52), true);
    i2c.tick();

    assert.ok(board.nodeVoltage('ngpa2') > 4.5, 'gpa2 high');
    assert.ok(board.nodeVoltage('ngpa3') < 0.5, 'gpa3 low');
    assert.ok(board.nodeVoltage('ngpa5') > 4.5, 'gpa5 high');
    assert.ok(board.nodeVoltage('ngpa6') < 0.5, 'gpa6 low');
    assert.ok(board.nodeVoltage('ngpa7') > 4.5, 'gpa7 high');

    assert.ok(board.nodeVoltage('ngpb1') > 4.5, 'gpb1 high');
    assert.ok(board.nodeVoltage('ngpb2') < 0.5, 'gpb2 low');
    assert.ok(board.nodeVoltage('ngpb4') > 4.5, 'gpb4 high');
    assert.ok(board.nodeVoltage('ngpb6') > 4.5, 'gpb6 high');

    const olatB = i2c.readRegs(0x20, MCP23017_REG.OLATB, 1);
    assert.equal(olatB.bytes[0], 0x52);
  });

  it('reads inputs with internal pull-ups (GPPUA) and polarity inversion (IPOLA)', () => {
    const { board, i2c } = makeMcp23017Rig();
    // Enable pull-up on GPA0 and GPA1; drive EXT_A0 low, leave EXT_A1 open (pulled high)
    assert.equal(i2c.writeReg(0x20, MCP23017_REG.GPPUA, 0x03), true);
    board.setPin('EXT_A0', 'opendrain', 0); // pulled low
    board.setPin('EXT_A1', 'opendrain', 1); // released -> GPPUA pulls high
    i2c.tick();

    const rawRead = i2c.readRegs(0x20, MCP23017_REG.GPIOA, 1);
    assert.equal(rawRead.bytes[0] & 0x03, 0x02, 'GPA0=0, GPA1=1 without inversion');

    // Invert polarity on GPA0 and GPA1 via IPOLA
    assert.equal(i2c.writeReg(0x20, MCP23017_REG.IPOLA, 0x03), true);
    i2c.tick();
    const invRead = i2c.readRegs(0x20, MCP23017_REG.GPIOA, 1);
    assert.equal(invRead.bytes[0] & 0x03, 0x01, 'GPA0=1, GPA1=0 with IPOLA=0x03');
  });

  it('sets INTF, captures INTCAP, drives INTA/INTB, and clears on GPIO/INTCAP read', () => {
    const { board, i2c } = makeMcp23017Rig();
    // Pull up GPA0/GPA1 and establish steady baseline (both high)
    i2c.writeReg(0x20, MCP23017_REG.GPPUA, 0x03);
    board.setPin('EXT_A0', 'opendrain', 1);
    board.setPin('EXT_A1', 'opendrain', 1);
    i2c.tick();

    // Enable interrupt-on-change on GPA0 (INTCONA=0 -> compare vs previous)
    i2c.writeReg(0x20, MCP23017_REG.GPINTENA, 0x01);
    i2c.tick();
    assert.ok(board.nodeVoltage('ninta') > 4.5, 'INTA idle high (active-low default)');

    // Pull GPA0 low -> triggers interrupt on bit 0
    board.setPin('EXT_A0', 'opendrain', 0);
    i2c.tick();
    assert.ok(board.nodeVoltage('ninta') < 0.5, 'INTA asserted low on GPA0 change');

    const intf = i2c.readRegs(0x20, MCP23017_REG.INTFA, 1);
    assert.equal(intf.bytes[0], 0x01, 'INTFA records bit 0');

    // Release GPA0 before reading INTCAPA: INTCAPA must retain captured state (bit0=0, bit1=1)
    board.setPin('EXT_A0', 'opendrain', 1);
    i2c.tick();
    const intcap = i2c.readRegs(0x20, MCP23017_REG.INTCAPA, 1);
    assert.equal(intcap.bytes[0] & 0x03, 0x02, 'INTCAPA captured GPA0=0, GPA1=1 at interrupt time');

    // Reading INTCAPA clears INTFA and releases INTA
    i2c.tick();
    assert.ok(board.nodeVoltage('ninta') > 4.5, 'INTA de-asserted after INTCAPA read');
    assert.equal(i2c.readRegs(0x20, MCP23017_REG.INTFA, 1).bytes[0], 0x00);

    // Test DEFVAL + INTCON + IOCON MIRROR (bit 6) + INTPOL active-high (bit 1) on Port B
    i2c.writeReg(0x20, MCP23017_REG.IOCONA, 0x42); // MIRROR=1, INTPOL=1
    i2c.writeReg(0x20, MCP23017_REG.GPPUB, 0x01);
    i2c.writeReg(0x20, MCP23017_REG.DEFVALB, 0x01); // expect GPB0=1
    i2c.writeReg(0x20, MCP23017_REG.INTCONB, 0x01); // compare vs DEFVAL
    i2c.writeReg(0x20, MCP23017_REG.GPINTENB, 0x01);
    board.setPin('EXT_B0', 'opendrain', 1);
    i2c.tick();
    assert.ok(board.nodeVoltage('ninta') < 0.5 && board.nodeVoltage('nintb') < 0.5, 'idle low when INTPOL=1');

    // Pull GPB0 low (differs from DEFVALB=1) -> both INTA and INTB go high (MIRROR=1)
    board.setPin('EXT_B0', 'opendrain', 0);
    i2c.tick();
    assert.ok(board.nodeVoltage('ninta') > 4.5, 'INTA mirrored high');
    assert.ok(board.nodeVoltage('nintb') > 4.5, 'INTB asserted high');

    // Hardware active-low RESET restores default registers
    board.setPin('RST', 'pushpull', 0);
    i2c.tick();
    board.setPin('RST', 'pushpull', 1);
    i2c.tick();
    assert.equal(i2c.readRegs(0x20, MCP23017_REG.IODIRA, 1).bytes[0], 0xFF);
    assert.equal(i2c.readRegs(0x20, MCP23017_REG.IOCONA, 1).bytes[0], 0x00);
    assert.equal(i2c.readRegs(0x20, MCP23017_REG.INTFB, 1).bytes[0], 0x00);
  });
});

// ─── SHT3x ──────────────────────────────────────────────────────────────

function makeSht3xRig({ addrHigh = false, params = {} } = {}) {
  const board = new BoardImpl(3.3);
  const vccTerms = [['VCC', 'vcc'], ['U1', 'vcc'], ['R_SDA', 'a'], ['R_SCL', 'a']];
  const gndTerms = [['GND', 'gnd'], ['U1', 'gnd']];
  (addrHigh ? vccTerms : gndTerms).push(['U1', 'addr']);

  board.setNetlist([
    { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'R_SDA', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
    { id: 'R_SCL', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
    { id: 'MCU', kind: 'mcu', params: {}, terminals: ['SDA', 'SCL'] },
    { id: 'U1', kind: 'sht3x', params, terminals: ['vcc', 'gnd', 'sda', 'scl', 'addr'] },
  ], [
    net('nv', ...vccTerms),
    net('ng', ...gndTerms),
    net('nsda', ['MCU', 'SDA'], ['U1', 'sda'], ['R_SDA', 'b']),
    net('nscl', ['MCU', 'SCL'], ['U1', 'scl'], ['R_SCL', 'b']),
  ]);

  const i2c = makeI2CMaster(board, { threshold: 1.65 });
  return { board, i2c };
}

describe('SHT3x I2C temperature & humidity sensor', () => {
  it('computes exact Sensirion CRC-8 (poly 0x31, init 0xFF)', () => {
    // Official Sensirion datasheet check vector: CRC([0xBE, 0xEF]) == 0x92
    assert.equal(sht3xCrc8([0xBE, 0xEF]), 0x92);
    assert.equal(sht3xCrc8([0x00, 0x00]), 0x81);
    assert.equal(sht3xCrc8([0xFF, 0xFF]), 0xAC);
  });

  it('measures temperature & RH with valid CRC-8 at default address 0x44', () => {
    const { board, i2c } = makeSht3xRig({ addrHigh: false, params: { temperature: 23.5, humidity: 61.2 } });

    // Single-shot high repeatability with clock stretching (0x2C06)
    assert.equal(i2c.writeBytes(0x44, [0x2C, 0x06]), true);
    const res = i2c.readBytes(0x44, 6);
    assert.equal(res.ack, true);
    assert.equal(res.bytes.length, 6);

    const [tHi, tLo, tCrc, rhHi, rhLo, rhCrc] = res.bytes;
    assert.equal(tCrc, sht3xCrc8([tHi, tLo]), 'temperature CRC-8 matches');
    assert.equal(rhCrc, sht3xCrc8([rhHi, rhLo]), 'humidity CRC-8 matches');

    const tempC = -45 + 175 * (((tHi << 8) | tLo) / 65535);
    const rhPct = 100 * (((rhHi << 8) | rhLo) / 65535);
    assert.ok(Math.abs(tempC - 23.5) < 0.02, `expected ~23.5 C, got ${tempC}`);
    assert.ok(Math.abs(rhPct - 61.2) < 0.02, `expected ~61.2 %RH, got ${rhPct}`);

    // Update ambient parameters and trigger single-shot no-clock-stretch (0x2400)
    board.setPartParam('U1', 'temperature', -10.0);
    board.setPartParam('U1', 'humidity', 88.5);
    i2c.tick();
    assert.equal(i2c.writeBytes(0x44, [0x24, 0x00]), true);
    const res2 = i2c.readBytes(0x44, 6);
    assert.equal(res2.bytes[2], sht3xCrc8([res2.bytes[0], res2.bytes[1]]));
    assert.equal(res2.bytes[5], sht3xCrc8([res2.bytes[3], res2.bytes[4]]));
    const temp2 = -45 + 175 * (((res2.bytes[0] << 8) | res2.bytes[1]) / 65535);
    const rh2 = 100 * (((res2.bytes[3] << 8) | res2.bytes[4]) / 65535);
    assert.ok(Math.abs(temp2 - (-10.0)) < 0.02, `expected -10.0 C, got ${temp2}`);
    assert.ok(Math.abs(rh2 - 88.5) < 0.02, `expected 88.5 %RH, got ${rh2}`);

    // Status register & heater control
    assert.equal(i2c.writeBytes(0x44, [0x30, 0x6D]), true); // heater ON
    assert.equal(i2c.writeBytes(0x44, [0xF3, 0x2D]), true); // read status
    const st = i2c.readBytes(0x44, 3);
    assert.equal(st.bytes[2], sht3xCrc8([st.bytes[0], st.bytes[1]]));
    assert.notEqual(((st.bytes[0] << 8) | st.bytes[1]) & 0x2000, 0, 'heater bit set in status');

    // Invalid command NACKs
    assert.equal(i2c.writeBytes(0x44, [0xDE, 0xAD]), false, 'unknown command NACKs');
  });

  it('responds at alternate address 0x45 when ADDR pin is tied HIGH', () => {
    const { i2c } = makeSht3xRig({ addrHigh: true, params: { temperature: 40.0, humidity: 25.0 } });

    assert.equal(i2c.writeBytes(0x44, [0x2C, 0x06]), false, '0x44 NACKs when ADDR=HIGH');
    assert.equal(i2c.writeBytes(0x45, [0x2C, 0x06]), true, '0x45 ACKs when ADDR=HIGH');

    const res = i2c.readBytes(0x45, 6);
    assert.equal(res.ack, true);
    const [tHi, tLo, tCrc, rhHi, rhLo, rhCrc] = res.bytes;
    assert.equal(tCrc, sht3xCrc8([tHi, tLo]));
    assert.equal(rhCrc, sht3xCrc8([rhHi, rhLo]));
    const tempC = -45 + 175 * (((tHi << 8) | tLo) / 65535);
    const rhPct = 100 * (((rhHi << 8) | rhLo) / 65535);
    assert.ok(Math.abs(tempC - 40.0) < 0.02);
    assert.ok(Math.abs(rhPct - 25.0) < 0.02);
  });
});

// ─── SW-BOUNCE ──────────────────────────────────────────────────────────

describe('ContactBounceModel and bouncing switch fixture (SW-BOUNCE)', () => {
  it('defaults to bounceMs=0 for instantaneous backward-compatible switching', () => {
    const m = new ContactBounceModel();
    assert.equal(m.bounceMs, 0);
    const edges = m.press(10);
    assert.deepEqual(edges, [{ tMs: 10, state: true }]);
    assert.equal(m.stateAt(9.99), false);
    assert.equal(m.stateAt(10), true);
    assert.equal(m.isSettled(10), true);
  });

  it('generates deterministic chatter pulse trains during bounceMs and settles cleanly', () => {
    const a = new ContactBounceModel({ bounceMs: 8, bounceEdges: 7, seed: 42 });
    const b = new ContactBounceModel({ bounceMs: 8, bounceEdges: 7, seed: 42 });

    const edgesA = a.press(10);
    const edgesB = b.press(10);
    assert.deepEqual(edgesA, edgesB, 'identical seeds produce bit-exact bounce trains');
    assert.equal(edgesA.length, 7);
    assert.equal(edgesA[0].tMs, 10);
    assert.equal(edgesA[0].state, true);
    assert.equal(edgesA[edgesA.length - 1].tMs, 18);
    assert.equal(edgesA[edgesA.length - 1].state, true);

    // Strictly increasing timestamps and alternating states
    for (let i = 1; i < edgesA.length; i++) {
      assert.ok(edgesA[i].tMs > edgesA[i - 1].tMs, 'strictly increasing edge times');
      assert.equal(edgesA[i].state, !edgesA[i - 1].state, 'alternating chatter states');
    }

    assert.equal(a.isSettled(15), false);
    assert.equal(a.isSettled(18), true);
    assert.equal(a.stateAt(25), true);

    // Release transition also chatters and settles to false
    const rel = a.release(30);
    assert.equal(rel.length, 7);
    assert.equal(rel[0].state, false);
    assert.equal(rel[rel.length - 1].tMs, 38);
    assert.equal(rel[rel.length - 1].state, false);
    assert.equal(a.stateAt(40), false);
  });

  it('drives a button circuit with measurable bounce chatter filtered cleanly by software debounce', () => {
    const board = new BoardImpl(5.0);
    board.setNetlist([
      { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
      { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
      { id: 'R1', kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] },
      { id: 'SW1', kind: 'button', params: { bounceMs: 6 }, terminals: ['a', 'b'] },
    ], [
      net('nv', ['VCC', 'vcc'], ['R1', 'a']),
      net('ng', ['GND', 'gnd'], ['SW1', 'b']),
      net('nbtn', ['R1', 'b'], ['SW1', 'a']),
    ]);

    const sw = createBouncingSwitch(board, 'SW1', { bounceEdges: 7, seed: 7 });
    board.advanceTo(0n);
    assert.ok(board.nodeVoltage('nbtn') > 4.5, 'unpressed button pulled high');

    // Press at t = 2 ms, release at t = 35 ms; sample every 0.5 ms with a 10 ms debounce window
    const sampleStepNs = 500_000n; // 0.5 ms
    const debounceTicks = 20;      // 10 ms stable requirement
    let rawFallingEdges = 0;
    let prevRawLow = false;

    let debouncedLow = false;
    let stableCount = 0;
    let debouncedPresses = 0;
    let debouncedReleases = 0;

    let pressedTriggered = false;
    let releasedTriggered = false;

    for (let tNs = 0n; tNs <= 60_000_000n; tNs += sampleStepNs) {
      if (!pressedTriggered && tNs >= 2_000_000n) {
        sw.press(2_000_000n);
        pressedTriggered = true;
      }
      if (!releasedTriggered && tNs >= 35_000_000n) {
        sw.release(35_000_000n);
        releasedTriggered = true;
      }

      sw.stepTo(tNs, () => {
        const lowNow = board.nodeVoltage('nbtn') < 2.5;
        if (lowNow && !prevRawLow) rawFallingEdges++;
        prevRawLow = lowNow;
      });

      const sampleLow = board.nodeVoltage('nbtn') < 2.5;
      if (sampleLow !== debouncedLow) {
        stableCount++;
        if (stableCount >= debounceTicks) {
          debouncedLow = sampleLow;
          stableCount = 0;
          if (debouncedLow) debouncedPresses++;
          else debouncedReleases++;
        }
      } else {
        stableCount = 0;
      }
    }

    assert.ok(rawFallingEdges >= 3, `expected measurable contact bounce edges, saw ${rawFallingEdges}`);
    assert.equal(debouncedPresses, 1, 'software debouncer sees exactly 1 press');
    assert.equal(debouncedReleases, 1, 'software debouncer sees exactly 1 release');
  });
});
