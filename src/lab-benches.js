/**
 * Real BoardImpl benches for the breadboard laboratory tasks.
 *
 * Each factory builds a plain loadable circuit ({ vcc, parts, nets }), loads
 * it into a BoardImpl, powers it, and returns a small API around the real
 * electrical/mechanical state.  There are no standalone ORACLE models here:
 * the benches below exercise the board's own devices and solvers:
 *
 *   LAB-16  nRF24L01+ SPI radios over the shared air engine
 *   LAB-25  op-amp + R + C MNA first-order leaky integrator
 *   LAB-26  three op-amp + R + C MNA harmonic oscillator
 *   LAB-29  PID controller + ThermalPlant with a board TMP36 and heater
 *   LAB-31  two bipolar steppers through H-bridges, with physical limits
 *   LAB-32  LM393 comparators -> 74HC32 OR -> H-bridges -> DC motors
 *
 * The behavioural-only JavaScript reference modules (`packet-radio.js`,
 * `differential-solver.js`, `harmonic-oscillator.js`, `pid-controller.js`,
 * `cnc-motion-controller.js`, `line-follower.js`) remain useful oracles, but
 * are not what these factories run.  The lab*-real-*.test.mjs files under test/
 * drive these benches on BoardImpl.
 *
 * @module
 */

import { BoardImpl } from './board.js';
import { registerAllDevices } from './register-all.js';
import { resetAir } from './air.js';
import { ThermalPlant } from './devices/thermal-plant.js';
import { PidController } from './pid-controller.js';
import { CompactFlash8, CF_COMMAND, CF_ERROR, CF_PORT, CF_SECTOR_BYTES, CF_STATUS } from './compactflash.js';

let devicesReady = false;
function ensureDevices() {
  if (!devicesReady) {
    registerAllDevices();
    devicesReady = true;
  }
}

const term = (part, terminal) => ({ part, terminal });
const net = (id, ...pairs) => ({
  id,
  terminals: pairs.map(([part, terminal]) => term(part, terminal)),
});

function cloneParts(parts) {
  return parts.map((p) => ({
    id: p.id,
    kind: p.kind,
    params: p.params ? { ...p.params } : {},
    terminals: [...p.terminals],
  }));
}

function cloneNets(nets) {
  return nets.map((n) => ({
    id: n.id,
    terminals: n.terminals.map((t) => ({ part: t.part, terminal: t.terminal })),
  }));
}

function circuitOf(vcc, parts, nets) {
  return { vcc, parts: cloneParts(parts), nets: cloneNets(nets) };
}

function boardFromCircuit(circuit) {
  const board = new BoardImpl(circuit.vcc);
  board.setNetlist(cloneParts(circuit.parts), cloneNets(circuit.nets));
  return board;
}

function finite(name, value, { positive = false, nonNegative = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number`);
  }
  if (positive && value <= 0) throw new RangeError(`${name} must be positive`);
  if (nonNegative && value < 0) throw new RangeError(`${name} must be non-negative`);
  return value;
}

function integer(name, value) {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${name} must be a safe integer`);
  }
  return value;
}

function requireByte(value, name) {
  if (!Number.isInteger(value) || value < 0 || value > 0xff) {
    throw new RangeError(`${name} must be an integer byte 0..255`);
  }
  return value;
}

function requireBytes(payload, name = 'payload', max = 32) {
  if (!payload || typeof payload.length !== 'number') {
    throw new TypeError(`${name} must be a byte array or Uint8Array`);
  }
  if (payload.length > max) throw new RangeError(`${name} exceeds ${max} bytes`);
  return [...payload].map((b, i) => requireByte(b, `${name}[${i}]`));
}

function positiveInteger(name, value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return value;
}

function advanceBoardMs(board, ms, stepMs = 1) {
  finite('ms', ms, { positive: true });
  finite('stepMs', stepMs, { positive: true });
  let remainingNs = BigInt(Math.round(ms * 1e6));
  const stepNs = BigInt(Math.max(1, Math.round(stepMs * 1e6)));
  while (remainingNs > 0n) {
    const dt = remainingNs < stepNs ? remainingNs : stepNs;
    board.advanceTo(board.timeNs + dt);
    remainingNs -= dt;
  }
}

// ─── LAB-16: nRF24L01+ packet radio over air.js ───────────────────────────

const NRF_TERMINALS = ['vcc', 'gnd', 'ce', 'csn', 'sck', 'mosi', 'miso', 'irq'];
const NRF_SIGNALS = ['ce', 'csn', 'sck', 'mosi', 'miso', 'irq'];
const NRF_REG = Object.freeze({
  CONFIG: 0x00, EN_AA: 0x01, EN_RXADDR: 0x02, SETUP_AW: 0x03,
  SETUP_RETR: 0x04, RF_CH: 0x05, RF_SETUP: 0x06, STATUS: 0x07,
  OBSERVE_TX: 0x08, RPD: 0x09,
  RX_ADDR_P0: 0x0a, RX_ADDR_P1: 0x0b, TX_ADDR: 0x10,
  RX_PW_P0: 0x11, RX_PW_P1: 0x12, FIFO_STATUS: 0x17,
  DYNPD: 0x1c, FEATURE: 0x1d,
});

/**
 * LAB-16 real packet-radio bench: one BoardImpl with 2–3 nRF24L01+ parts
 * wired to MCU GPIO pins, exchanging packets through src/air.js.  The SPI
 * transactions are bit-banged through the board's real nets and pins.
 */
export function createLab16PacketRadioBench({
  radioIds = ['TX', 'RX', 'OTHER'],
  channel = 76,
  railVolts = 5.0,
} = {}) {
  ensureDevices();
  if (!Array.isArray(radioIds) || radioIds.length < 1 || radioIds.length > 6) {
    throw new RangeError('radioIds must contain 1..6 radio ids');
  }
  const ids = radioIds.map(String);
  if (new Set(ids).size !== ids.length) throw new RangeError('radioIds must be unique');
  if (!Number.isInteger(channel) || channel < 0 || channel > 127) {
    throw new RangeError('channel must be an integer 0..127');
  }
  finite('railVolts', railVolts, { positive: true });

  const pinNames = {};
  const mcuTerms = [];
  for (let i = 0; i < ids.length; i++) {
    pinNames[ids[i]] = {};
    for (const s of NRF_SIGNALS) {
      const pin = `R${i}_${s.toUpperCase()}`;
      pinNames[ids[i]][s] = pin;
      mcuTerms.push(pin);
    }
  }

  const parts = [
    { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'MCU', kind: 'mcu', params: {}, terminals: mcuTerms },
  ];
  const nets = [];
  const vccTerms = [['VCC', 'vcc']];
  const gndTerms = [['GND', 'gnd']];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    parts.push({ id, kind: 'nrf24l01', params: {}, terminals: [...NRF_TERMINALS] });
    vccTerms.push([id, 'vcc']);
    gndTerms.push([id, 'gnd']);
    for (const s of NRF_SIGNALS) {
      nets.push(net(`n_${id}_${s}`, ['MCU', pinNames[id][s]], [id, s]));
    }
  }
  nets.push(net('vcc', ...vccTerms), net('gnd', ...gndTerms));

  // Fresh air for both the power-on channel and the requested channel so a
  // previous bench's radios cannot answer this bench's packets.
  resetAir('nrf24:2');
  resetAir(`nrf24:${channel}`);

  const circuit = circuitOf(railVolts, parts, nets);
  const board = boardFromCircuit(circuit);
  board.setPower(true);

  let now = 0n;
  const tickNs = 2_000n;
  const tick = () => { now += tickNs; board.advanceTo(now); };

  const requireRadio = (id) => {
    if (!Object.prototype.hasOwnProperty.call(pinNames, id)) {
      throw new RangeError(`unknown radio "${id}"`);
    }
    return pinNames[id];
  };
  const pin = (id, signal, high) => {
    const names = requireRadio(id);
    if (!NRF_SIGNALS.includes(signal)) throw new RangeError(`unknown nRF24 signal "${signal}"`);
    board.setPin(names[signal], 'pushpull', !!high);
    tick();
  };

  // Put every radio into a quiet SPI idle state, CE low, CSN high.
  for (const id of ids) {
    board.setPin(pinNames[id].miso, 'input', false);
    board.setPin(pinNames[id].irq, 'input', false);
    board.setPin(pinNames[id].mosi, 'pushpull', false);
    board.setPin(pinNames[id].sck, 'pushpull', false);
    board.setPin(pinNames[id].csn, 'pushpull', true);
    board.setPin(pinNames[id].ce, 'pushpull', false);
  }
  tick();

  const xfer = (id, bytes) => {
    const names = requireRadio(id);
    const source = requireBytes(bytes, 'SPI bytes', 64);
    pin(id, 'csn', false);
    const out = [];
    for (const byte of source) {
      let got = 0;
      for (let bit = 7; bit >= 0; bit--) {
        board.setPin(names.mosi, 'pushpull', !!((byte >> bit) & 1));
        tick();
        got = (got << 1) | (board.readAnalog(names.miso) > railVolts / 2 ? 1 : 0);
        pin(id, 'sck', true);
        pin(id, 'sck', false);
      }
      out.push(got);
    }
    pin(id, 'csn', true);
    return out;
  };

  const writeReg = (id, reg, data) => {
    const bytes = Array.isArray(data) || ArrayBuffer.isView(data) ? requireBytes(data, 'register data') : [requireByte(data, 'register value')];
    xfer(id, [0x20 | (reg & 0x1f), ...bytes]);
  };
  const readReg = (id, reg, length = 1) => {
    positiveInteger('length', length);
    return xfer(id, [reg & 0x1f, ...new Array(length).fill(0)]).slice(1);
  };
  const readStatus = (id) => {
    const [raw] = xfer(id, [0xff]);
    return {
      raw,
      rxDr: !!(raw & 0x40),
      txDs: !!(raw & 0x20),
      maxRt: !!(raw & 0x10),
      pipe: (raw >> 1) & 0x07,
      txFull: !!(raw & 0x01),
    };
  };
  const clearFlags = (id, mask = 0x70) => writeReg(id, NRF_REG.STATUS, mask & 0x70);

  const configureTx = (id, {
    channel: ch = channel,
    address = [0xe7, 0xe7, 0xe7, 0xe7, 0xe7],
    autoAck = true,
    retries = 3,
    retryDelay = 2,
  } = {}) => {
    requireRadio(id);
    if (!Number.isInteger(ch) || ch < 0 || ch > 127) throw new RangeError('channel must be an integer 0..127');
    const addr = requireBytes(address, 'address', 5);
    if (addr.length !== 5) throw new RangeError('address must be 5 bytes');
    if (!Number.isInteger(retries) || retries < 0 || retries > 15) throw new RangeError('retries must be 0..15');
    if (!Number.isInteger(retryDelay) || retryDelay < 0 || retryDelay > 15) throw new RangeError('retryDelay must be 0..15');
    pin(id, 'ce', false);
    writeReg(id, NRF_REG.CONFIG, 0x0a);            // EN_CRC | PWR_UP
    writeReg(id, NRF_REG.EN_AA, autoAck ? 0x01 : 0x00);
    writeReg(id, NRF_REG.SETUP_RETR, ((retryDelay & 0x0f) << 4) | (retries & 0x0f));
    writeReg(id, NRF_REG.RF_CH, ch);
    writeReg(id, NRF_REG.TX_ADDR, addr);
    writeReg(id, NRF_REG.RX_ADDR_P0, addr);
    writeReg(id, NRF_REG.EN_RXADDR, 0x01);
    clearFlags(id, 0x70);
    return { radio: id, role: 'tx', channel: ch, address: addr, autoAck, retries, retryDelay };
  };

  const configureRx = (id, {
    channel: ch = channel,
    address = [0xe7, 0xe7, 0xe7, 0xe7, 0xe7],
    pipe = 1,
    payloadWidth = 5,
    listening = true,
    autoAck = true,
  } = {}) => {
    requireRadio(id);
    if (!Number.isInteger(ch) || ch < 0 || ch > 127) throw new RangeError('channel must be an integer 0..127');
    if (!Number.isInteger(pipe) || pipe < 0 || pipe > 5) throw new RangeError('pipe must be 0..5');
    if (!Number.isInteger(payloadWidth) || payloadWidth < 1 || payloadWidth > 32) {
      throw new RangeError('payloadWidth must be 1..32');
    }
    const addr = requireBytes(address, 'address', 5);
    if (pipe < 2 && addr.length !== 5) throw new RangeError('address must be 5 bytes');
    pin(id, 'ce', false);
    writeReg(id, NRF_REG.CONFIG, 0x0b);            // EN_CRC | PWR_UP | PRIM_RX
    writeReg(id, NRF_REG.EN_AA, autoAck ? (1 << pipe) & 0x3f : 0);
    writeReg(id, NRF_REG.EN_RXADDR, (1 << pipe) & 0x3f);
    writeReg(id, NRF_REG.RF_CH, ch);
    if (pipe === 0) writeReg(id, NRF_REG.RX_ADDR_P0, addr);
    else if (pipe === 1) writeReg(id, NRF_REG.RX_ADDR_P1, addr);
    else writeReg(id, NRF_REG.RX_ADDR_P0 + pipe, addr[0]);
    writeReg(id, NRF_REG.RX_PW_P0 + pipe, payloadWidth);
    clearFlags(id, 0x70);
    if (listening) pin(id, 'ce', true);
    return { radio: id, role: 'rx', channel: ch, address: addr, pipe, payloadWidth, listening, autoAck };
  };

  const setCe = (id, high) => pin(id, 'ce', !!high);
  const irqActive = (id) => {
    const names = requireRadio(id);
    return board.readAnalog(names.irq) < railVolts / 2;
  };
  const readObserveTx = (id) => {
    const [, raw] = xfer(id, [NRF_REG.OBSERVE_TX, 0]);
    return { raw, retries: raw & 0x0f, lostPackets: (raw >> 4) & 0x0f };
  };

  const transmit = (id, payload) => {
    requireRadio(id);
    const bytes = requireBytes(payload, 'payload', 32);
    xfer(id, [0xa0, ...bytes]);                     // W_TX_PAYLOAD
    pin(id, 'ce', true);
    pin(id, 'ce', false);
    // Wait as RF24's write() does: until the IRQ reports TX_DS or MAX_RT.
    // Enhanced ShockBurst resends an unacknowledged packet every ARD until
    // ARC retries are spent, so MAX_RT arrives only after up to
    // 16 x 4 ms; reading STATUS at once saw a radio still retrying.
    const deadline = now + 70_000_000n;
    while (!irqActive(id) && now < deadline) { now += 10_000n; board.advanceTo(now); }
    const status = readStatus(id);
    const observe = readObserveTx(id);
    // RF24's write() flushes the TX FIFO after MAX_RT: the failed payload
    // stays at the FIFO head otherwise (datasheet 7.4.2) and the next
    // transmit would resend it.
    if (status.maxRt) xfer(id, [0xe1]);             // FLUSH_TX
    return { ...status, ...observe, irqActive: irqActive(id), payload: bytes };
  };

  const readPayload = (id, width = 5) => {
    requireRadio(id);
    if (!Number.isInteger(width) || width < 1 || width > 32) throw new RangeError('width must be 1..32');
    return xfer(id, [0x61, ...new Array(width).fill(0)]).slice(1);
  };

  const receivePayload = (id, width = 5) => {
    const status = readStatus(id);
    if (!status.rxDr) return null;
    const bytes = readPayload(id, width);
    clearFlags(id, 0x40);
    return bytes;
  };

  const dispose = () => {
    resetAir('nrf24:2');
    for (let ch = 0; ch < 128; ch++) resetAir(`nrf24:${ch}`);
  };

  return {
    board,
    circuit: circuitOf(railVolts, parts, nets),
    toCircuit: () => circuitOf(railVolts, parts, nets),
    radioIds: ids,
    pinNames,
    channel,
    pin,
    xfer,
    writeReg,
    readReg,
    readStatus,
    clearFlags,
    configureTx,
    configureRx,
    setCe,
    irqActive,
    readObserveTx,
    transmit,
    readPayload,
    receivePayload,
    dispose,
  };
}

// ─── LAB-19: real 8-bit CompactFlash card on a BoardImpl bus ──────────────

/**
 * LAB-19 real circuit bench: an MCU bit-banging an 8-bit CompactFlash card's
 * task-file pins on a BoardImpl. Every register access goes through the
 * drawn /CS, /RD, /WE, A0-A2 and D0-D7 nets; the compactflash8 device model
 * runs the shared CompactFlash8 sector/LBA/media state machine.
 */
export function createLab19CompactFlashBench({
  railVolts = 5.0,
  sectors = 8,
  image = null,
  present = true,
} = {}) {
  ensureDevices();
  finite('railVolts', railVolts, { positive: true });
  if (!Number.isInteger(sectors) || sectors < 1 || sectors > 0x10000) {
    throw new RangeError('sectors must be an integer 1..65536');
  }
  if (image !== null && image !== undefined) {
    if (!(image instanceof Uint8Array) && !Array.isArray(image)) {
      throw new TypeError('image must be a byte array or null');
    }
  }
  const mcuTerms = ['CS', 'RD', 'WR', 'A0', 'A1', 'A2', ...Array.from({ length: 8 }, (_, i) => `D${i}`)];
  const cfTerms = ['vcc', 'vss', 'csb', 'rdb', 'wrb', 'a0', 'a1', 'a2', ...Array.from({ length: 8 }, (_, i) => `d${i}`)];
  const parts = [
    { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'MCU', kind: 'mcu', params: {}, terminals: mcuTerms },
    { id: 'CF', kind: 'compactflash8', params: { sectors, present, ...(image !== null ? { image } : {}) }, terminals: cfTerms },
  ];
  const nets = [
    net('vcc', ['VCC', 'vcc'], ['CF', 'vcc']),
    net('gnd', ['GND', 'gnd'], ['CF', 'vss']),
    net('cs', ['MCU', 'CS'], ['CF', 'csb']),
    net('rd', ['MCU', 'RD'], ['CF', 'rdb']),
    net('wr', ['MCU', 'WR'], ['CF', 'wrb']),
  ];
  for (let i = 0; i < 3; i++) nets.push(net(`addr${i}`, ['MCU', `A${i}`], ['CF', `a${i}`]));
  for (let i = 0; i < 8; i++) nets.push(net(`data${i}`, ['MCU', `D${i}`], ['CF', `d${i}`]));

  const circuit = circuitOf(railVolts, parts, nets);
  const board = boardFromCircuit(circuit);
  board.setPower(true);
  let now = board.timeNs;
  const tick = () => { now += 2000n; board.advanceTo(now); };
  const pin = (name, high) => board.setPin(name, 'pushpull', !!high);
  const setAddr = reg => {
    for (let i = 0; i < 3; i++) pin(`A${i}`, (reg >> i) & 1);
  };
  const driveData = value => {
    for (let i = 0; i < 8; i++) pin(`D${i}`, (value >> i) & 1);
  };
  const releaseData = () => {
    for (let i = 0; i < 8; i++) board.setPin(`D${i}`, 'input', false);
  };
  pin('CS', true);
  pin('RD', true);
  pin('WR', true);
  setAddr(0);
  releaseData();
  tick();

  const card = () => board.getDeviceState('CF').card;

  const readPort = port => {
    if (!Number.isInteger(port) || port < 0 || port > 7) throw new RangeError('CompactFlash register must be 0..7');
    setAddr(port);
    releaseData();
    tick();
    pin('CS', false);
    pin('RD', false);
    tick();
    tick();
    let value = 0;
    for (let i = 0; i < 8; i++) {
      if (board.nodeVoltage(`data${i}`) > railVolts / 2) value |= 1 << i;
    }
    pin('RD', true);
    pin('CS', true);
    tick();
    return value;
  };

  const writePort = (port, value) => {
    if (!Number.isInteger(port) || port < 0 || port > 7) throw new RangeError('CompactFlash register must be 0..7');
    requireByte(value, 'CompactFlash data');
    setAddr(port);
    driveData(value);
    tick();
    pin('CS', false);
    pin('WR', false);
    tick();
    pin('WR', true);
    pin('CS', true);
    tick();
    releaseData();
    tick();
  };

  const setLba = lba => {
    if (!Number.isInteger(lba) || lba < 0 || lba > 0xffffff) throw new RangeError('LBA must be 0..0xffffff');
    writePort(CF_PORT.LBA0, lba & 0xff);
    writePort(CF_PORT.LBA1, (lba >> 8) & 0xff);
    writePort(CF_PORT.LBA2, (lba >> 16) & 0xff);
  };

  const command = cmd => {
    writePort(CF_PORT.STATUS_COMMAND, cmd);
    return readPort(CF_PORT.STATUS_COMMAND);
  };

  const writeSector = (lba, bytes) => {
    if (!bytes || bytes.length !== CF_SECTOR_BYTES) {
      throw new RangeError(`sector payload must be ${CF_SECTOR_BYTES} bytes`);
    }
    setLba(lba);
    const status = command(CF_COMMAND.WRITE_SECTORS);
    if (status & CF_STATUS.ERR) {
      return { ok: false, status, error: readPort(CF_PORT.ERROR), errorText: card().error };
    }
    for (const byte of bytes) writePort(CF_PORT.DATA, byte);
    const done = readPort(CF_PORT.STATUS_COMMAND);
    const ok = (done & CF_STATUS.ERR) === 0;
    return { ok, status: done, error: readPort(CF_PORT.ERROR), errorText: card().error };
  };

  const readSector = lba => {
    setLba(lba);
    const status = command(CF_COMMAND.READ_SECTORS);
    if (status & CF_STATUS.ERR) {
      return { ok: false, status, error: readPort(CF_PORT.ERROR), errorText: card().error, data: null };
    }
    const data = new Uint8Array(CF_SECTOR_BYTES);
    for (let i = 0; i < data.length; i++) data[i] = readPort(CF_PORT.DATA);
    const done = readPort(CF_PORT.STATUS_COMMAND);
    const ok = (done & CF_STATUS.ERR) === 0;
    return { ok, status: done, error: readPort(CF_PORT.ERROR), errorText: card().error, data };
  };

  const read = () => {
    const statusPort = readPort(CF_PORT.STATUS_COMMAND);
    return {
      present: card().present,
      status: card().status,
      error: card().error,
      errorRegister: card().lastErrorRegister,
      statusPort,
    };
  };

  return {
    board,
    circuit: circuitOf(railVolts, parts, nets),
    toCircuit: () => circuitOf(railVolts, parts, nets),
    railVolts,
    sectors,
    readPort,
    writePort,
    setLba,
    command,
    writeSector,
    readSector,
    read,
    card,
    image: () => card().image.slice(),
    eject() { card().eject(); tick(); return read(); },
    insert() { card().insert(); tick(); return read(); },
  };
}

// ─── LAB-25: op-amp + R + C MNA first-order decay ─────────────────────────

/**
 * LAB-25 leaky op-amp integrator: VIN -> RIN -> virtual-ground summing node,
 * with RF || CF from output back to the summing node.  With VIN = 0 the
 * capacitor's initial voltage decays with tau = RF * CF.
 */
export function createLab25FirstOrderBench({
  timeConstantSec = 0.002,
  resistanceOhms = 10000,
  initialVolts = 1.0,
  inputVolts = 0.0,
  railLow = 0.0,
  railHigh = 3.3,
  gain = 1e6,
  outputResistanceOhms = 0,
  transientProfile = null,
} = {}) {
  ensureDevices();
  finite('timeConstantSec', timeConstantSec, { positive: true });
  finite('resistanceOhms', resistanceOhms, { positive: true });
  finite('initialVolts', initialVolts);
  finite('inputVolts', inputVolts);
  finite('railLow', railLow);
  finite('railHigh', railHigh);
  if (!(railLow < railHigh)) throw new RangeError('railLow must be below railHigh');
  if (initialVolts < railLow || initialVolts > railHigh) {
    throw new RangeError('initialVolts must lie within the op-amp rails');
  }
  finite('gain', gain, { positive: true });
  finite('outputResistanceOhms', outputResistanceOhms, { nonNegative: true });

  const farads = timeConstantSec / resistanceOhms;
  const opampParams = {
    gain, railLow, railHigh, rout: outputResistanceOhms,
  };

  const parts = [
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'VIN', kind: 'vsource', params: { volts: inputVolts }, terminals: ['pos', 'neg'] },
    { id: 'U1', kind: 'opamp', params: opampParams, terminals: ['inp', 'inn', 'out'] },
    { id: 'RIN', kind: 'resistor', params: { ohms: resistanceOhms }, terminals: ['a', 'b'] },
    { id: 'RF', kind: 'resistor', params: { ohms: resistanceOhms }, terminals: ['a', 'b'] },
    { id: 'CF', kind: 'capacitor', params: { farads }, terminals: ['a', 'b'] },
  ];
  const nets = [
    net('gnd', ['GND', 'gnd'], ['VIN', 'neg'], ['U1', 'inp']),
    net('vin', ['VIN', 'pos'], ['RIN', 'a']),
    net('inn', ['RIN', 'b'], ['RF', 'a'], ['CF', 'b'], ['U1', 'inn']),
    net('out', ['U1', 'out'], ['RF', 'b'], ['CF', 'a']),
  ];

  const circuit = circuitOf(railHigh, parts, nets);
  const board = new BoardImpl(circuit.vcc);
  if (transientProfile) {
    if (!transientProfile.id) throw new RangeError('transientProfile requires an id');
    board.configureTransientAnalysis(transientProfile.id, transientProfile.options);
  }
  board.setNetlist(cloneParts(parts), cloneNets(nets));
  board.setPower(true);
  board.capVoltages.set('CF', initialVolts);
  board.capCurrents.set('CF', 0);

  const read = () => ({
    timeSec: Number(board.timeNs) / 1e9,
    inputVolts: board.nodeVoltage('vin'),
    outputVolts: board.nodeVoltage('out'),
    summingVolts: board.nodeVoltage('inn'),
    capacitorVolts: board.getCapVoltage('CF'),
    saturated: board.nodeVoltage('out') <= railLow + 1e-6 || board.nodeVoltage('out') >= railHigh - 1e-6,
  });
  const analyticVoltageAt = (timeSec) => {
    finite('timeSec', timeSec, { nonNegative: true });
    const steady = -inputVolts;
    return steady + (initialVolts - steady) * Math.exp(-timeSec / timeConstantSec);
  };
  const advance = (seconds, stepSeconds = null) => {
    finite('seconds', seconds, { positive: true });
    if (stepSeconds === null) {
      board.advanceTo(board.timeNs + BigInt(Math.round(seconds * 1e9)));
    } else {
      finite('stepSeconds', stepSeconds, { positive: true });
      let remaining = BigInt(Math.round(seconds * 1e9));
      const step = BigInt(Math.max(1, Math.round(stepSeconds * 1e9)));
      while (remaining > 0n) {
        const dt = remaining < step ? remaining : step;
        board.advanceTo(board.timeNs + dt);
        remaining -= dt;
      }
    }
    return read();
  };
  const setInput = (volts) => {
    finite('volts', volts);
    board.setControl('VIN', volts);
    return read();
  };

  return {
    board,
    circuit: circuitOf(railHigh, parts, nets),
    toCircuit: () => circuitOf(railHigh, parts, nets),
    timeConstantSec,
    capacitanceFarads: farads,
    initialVolts,
    railLow,
    railHigh,
    read,
    advance,
    setInput,
    analyticVoltageAt,
  };
}

// ─── LAB-26: op-amp + R + C MNA harmonic oscillator ───────────────────────

/**
 * LAB-26 analog computer oscillator: two inverting op-amp integrators and one
 * unity-gain inverter.  With RX*CX = RV*CV = 1/omega the state equations are
 * x' = omega*v and v' = -omega*x - 2*zeta*omega*v, where v is the velocity
 * scaled by omega (both state variables are capacitor voltages).
 */
export function createLab26HarmonicOscillatorBench({
  frequencyHz = 200,
  resistanceOhms = 10000,
  initialPositionVolts = 1.0,
  initialVelocityVolts = 0.0,
  damping = 0.0,
  railVolts = 10.0,
  gain = 1e6,
  outputResistanceOhms = 100,
  transientProfile = null,
} = {}) {
  ensureDevices();
  finite('frequencyHz', frequencyHz, { positive: true });
  finite('resistanceOhms', resistanceOhms, { positive: true });
  finite('initialPositionVolts', initialPositionVolts);
  finite('initialVelocityVolts', initialVelocityVolts);
  finite('damping', damping, { nonNegative: true });
  if (damping >= 1) throw new RangeError('damping must be below 1');
  finite('railVolts', railVolts, { positive: true });
  finite('gain', gain, { positive: true });
  finite('outputResistanceOhms', outputResistanceOhms, { nonNegative: true });
  if (Math.abs(initialPositionVolts) > railVolts || Math.abs(initialVelocityVolts) > railVolts) {
    throw new RangeError('initial state must lie within the op-amp rails');
  }

  const omega = 2 * Math.PI * frequencyHz;
  const farads = 1 / (omega * resistanceOhms);
  const dampingOhms = damping > 0 ? resistanceOhms / (2 * damping) : 1e12;
  const ampParams = {
    railLow: -railVolts, railHigh: railVolts, gain,
    rout: outputResistanceOhms,
  };
  const opamp = (id) => ({
    id, kind: 'opamp', params: { ...ampParams }, terminals: ['inp', 'inn', 'out'],
  });

  const parts = [
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    opamp('UX'), opamp('UV'), opamp('UI'),
    { id: 'RX', kind: 'resistor', params: { ohms: resistanceOhms }, terminals: ['a', 'b'] },
    { id: 'CX', kind: 'capacitor', params: { farads }, terminals: ['a', 'b'] },
    { id: 'RV', kind: 'resistor', params: { ohms: resistanceOhms }, terminals: ['a', 'b'] },
    { id: 'RD', kind: 'resistor', params: { ohms: dampingOhms }, terminals: ['a', 'b'] },
    { id: 'CV', kind: 'capacitor', params: { farads }, terminals: ['a', 'b'] },
    { id: 'RINV', kind: 'resistor', params: { ohms: resistanceOhms }, terminals: ['a', 'b'] },
    { id: 'RFB', kind: 'resistor', params: { ohms: resistanceOhms }, terminals: ['a', 'b'] },
  ];
  const nets = [
    net('gnd', ['GND', 'gnd'], ['UX', 'inp'], ['UV', 'inp'], ['UI', 'inp']),
    net('v_inv', ['UI', 'out'], ['RFB', 'b'], ['RX', 'a']),
    net('sumi', ['UI', 'inn'], ['RINV', 'b'], ['RFB', 'a']),
    net('sumx', ['UX', 'inn'], ['RX', 'b'], ['CX', 'b']),
    net('x', ['UX', 'out'], ['CX', 'a'], ['RV', 'a']),
    net('sumv', ['UV', 'inn'], ['RV', 'b'], ['RD', 'a'], ['CV', 'b']),
    net('v', ['UV', 'out'], ['CV', 'a'], ['RD', 'b'], ['RINV', 'a']),
  ];

  const circuit = circuitOf(railVolts, parts, nets);
  const board = new BoardImpl(circuit.vcc);
  if (transientProfile) {
    if (!transientProfile.id) throw new RangeError('transientProfile requires an id');
    board.configureTransientAnalysis(transientProfile.id, transientProfile.options);
  }
  board.setNetlist(cloneParts(parts), cloneNets(nets));
  board.setPower(true);
  board.capVoltages.set('CX', initialPositionVolts);
  board.capVoltages.set('CV', initialVelocityVolts);
  board.capCurrents.set('CX', 0);
  board.capCurrents.set('CV', 0);

  let dampingNow = damping;
  const read = () => ({
    timeSec: Number(board.timeNs) / 1e9,
    positionVolts: board.nodeVoltage('x'),
    velocityVolts: board.nodeVoltage('v'),
    invertedVelocityVolts: board.nodeVoltage('v_inv'),
    capacitorVolts: {
      CX: board.getCapVoltage('CX'),
      CV: board.getCapVoltage('CV'),
    },
  });
  const analyticAt = (timeSec) => {
    finite('timeSec', timeSec, { nonNegative: true });
    const zeta = dampingNow;
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const envelope = Math.exp(-zeta * omega * timeSec);
    if (zeta === 0) {
      return {
        positionVolts: initialPositionVolts * Math.cos(omega * timeSec)
          + initialVelocityVolts * Math.sin(omega * timeSec),
        velocityVolts: -initialPositionVolts * Math.sin(omega * timeSec)
          + initialVelocityVolts * Math.cos(omega * timeSec),
      };
    }
    const root = Math.sqrt(1 - zeta * zeta);
    const cos = Math.cos(wd * timeSec);
    const sin = Math.sin(wd * timeSec);
    return {
      positionVolts: envelope * (
        initialPositionVolts * cos
        + ((initialVelocityVolts + zeta * initialPositionVolts) / root) * sin
      ),
      velocityVolts: envelope * (
        initialVelocityVolts * cos
        - ((initialPositionVolts + zeta * initialVelocityVolts) / root) * sin
      ),
    };
  };
  const advance = (seconds, stepSeconds = null) => {
    finite('seconds', seconds, { positive: true });
    if (stepSeconds === null) {
      board.advanceTo(board.timeNs + BigInt(Math.round(seconds * 1e9)));
    } else {
      finite('stepSeconds', stepSeconds, { positive: true });
      let remaining = BigInt(Math.round(seconds * 1e9));
      const step = BigInt(Math.max(1, Math.round(stepSeconds * 1e9)));
      while (remaining > 0n) {
        const dt = remaining < step ? remaining : step;
        board.advanceTo(board.timeNs + dt);
        remaining -= dt;
      }
    }
    return read();
  };
  const setDamping = (zeta) => {
    finite('zeta', zeta, { nonNegative: true });
    if (zeta >= 1) throw new RangeError('damping must be below 1');
    dampingNow = zeta;
    board.setPartParam('RD', 'ohms', zeta > 0 ? resistanceOhms / (2 * zeta) : 1e12);
    return read();
  };

  return {
    board,
    circuit: circuitOf(railVolts, parts, nets),
    toCircuit: () => circuitOf(railVolts, parts, nets),
    frequencyHz,
    omega,
    periodSec: 1 / frequencyHz,
    capacitanceFarads: farads,
    read,
    advance,
    analyticAt,
    setDamping,
    get damping() { return dampingNow; },
  };
}

// ─── LAB-29: PID + ThermalPlant on a real heater / TMP36 board ────────────

/**
 * LAB-29 closed-loop thermal bench.  The BoardImpl contains a controlled
 * heater source + power resistor and a real TMP36 sensor on its output net.
 * The PID reads the sensor's board voltage, sets the heater voltage, measures
 * the actual board heater power, and steps the named ThermalPlant with it.
 * (The resistive heater's power is V^2/R, so the actuator maps a 0..1 power
 * command to sqrt(duty)*rail.)
 */
export function createLab29PidThermalBench({
  ambientC = 25.0,
  initialC = null,
  maxRiseC = 100.0,
  tauSec = 1.0,
  fanCoolingFactor = 2.0,
  setpointC = 55.0,
  gains = { kp: 0.05, ki: 0.05, kd: 0.0 },
  outputMin = 0.0,
  outputMax = 1.0,
  dtSec = 0.05,
  railVolts = 5.0,
  heaterOhms = 100.0,
} = {}) {
  ensureDevices();
  finite('ambientC', ambientC);
  if (initialC !== null) finite('initialC', initialC);
  finite('maxRiseC', maxRiseC, { positive: true });
  finite('tauSec', tauSec, { positive: true });
  finite('fanCoolingFactor', fanCoolingFactor, { nonNegative: true });
  finite('setpointC', setpointC);
  finite('outputMin', outputMin);
  finite('outputMax', outputMax);
  if (!(outputMin < outputMax)) throw new RangeError('outputMin must be below outputMax');
  if (outputMin < 0 || outputMax > 1) throw new RangeError('actuator limits must lie within 0..1');
  finite('dtSec', dtSec, { positive: true });
  finite('railVolts', railVolts, { positive: true });
  finite('heaterOhms', heaterOhms, { positive: true });

  const parts = [
    { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'TS', kind: 'tmp36', params: {}, terminals: ['vcc', 'out', 'gnd'] },
    { id: 'VACT', kind: 'vsource', params: { volts: 0 }, terminals: ['pos', 'neg'] },
    { id: 'RH', kind: 'resistor', params: { ohms: heaterOhms }, terminals: ['a', 'b'] },
    { id: 'RADC', kind: 'resistor', params: { ohms: 100000 }, terminals: ['a', 'b'] },
  ];
  const nets = [
    net('vcc', ['VCC', 'vcc'], ['TS', 'vcc']),
    net('gnd', ['GND', 'gnd'], ['TS', 'gnd'], ['VACT', 'neg'], ['RH', 'b'], ['RADC', 'b']),
    net('heat', ['VACT', 'pos'], ['RH', 'a']),
    net('sensor_out', ['TS', 'out'], ['RADC', 'a']),
  ];

  const circuit = circuitOf(railVolts, parts, nets);
  const board = boardFromCircuit(circuit);
  board.setPower(true);
  const plant = new ThermalPlant({
    ambientC, initialC: initialC ?? ambientC, maxRiseC, tauSec,
    fanCoolingFactor, sensorMode: 'tmp36',
  });
  const controller = new PidController({
    ...gains,
    setpoint: setpointC,
    outputMin,
    outputMax,
    dt: dtSec,
  });
  board.setTemperature(plant.tempC);

  const maxPowerW = (railVolts * railVolts) / heaterOhms;
  let nowNs = 0n;
  let elapsedSec = 0;
  let trace = [];

  const readSensor = () => {
    const volts = board.nodeVoltage('sensor_out');
    return {
      volts,
      celsius: (volts - 0.5) / 0.01,
    };
  };
  const readHeater = () => {
    const heatVolts = board.nodeVoltage('heat');
    const current = board.branchCurrent('RH', 'a');
    const powerW = Math.abs(heatVolts * current);
    return {
      heatVolts,
      current,
      powerW,
      duty: powerW / maxPowerW,
    };
  };

  const step = (dt = dtSec) => {
    finite('dt', dt, { positive: true });
    const before = readSensor();
    const command = controller.update(before.celsius, dt);
    const requestedDuty = Math.max(0, Math.min(1, command.output));
    const driveVolts = Math.sqrt(requestedDuty) * railVolts;
    board.setControl('VACT', driveVolts);
    const heater = readHeater();
    plant.step(dt, heater.duty, 0);
    board.setTemperature(plant.tempC);
    nowNs += BigInt(Math.max(1, Math.round(dt * 1e9)));
    board.advanceTo(nowNs);
    elapsedSec += dt;
    const after = readSensor();
    const sample = {
      timeSec: elapsedSec,
      setpointC,
      measuredC: before.celsius,
      sensorVolts: after.volts,
      plantC: plant.tempC,
      command: command.output,
      requestedDuty,
      driveVolts,
      heaterVolts: heater.heatVolts,
      heaterCurrentA: heater.current,
      heaterPowerW: heater.powerW,
      heaterDuty: heater.duty,
      errorC: command.error,
      p: command.p,
      i: command.i,
      d: command.d,
      saturated: command.saturated,
    };
    trace.push(sample);
    return sample;
  };

  const run = (durationSec, { dt = dtSec } = {}) => {
    finite('durationSec', durationSec, { positive: true });
    finite('dt', dt, { positive: true });
    const steps = Math.round(durationSec / dt);
    if (steps < 1 || Math.abs(steps * dt - durationSec) > 1e-9) {
      throw new RangeError('durationSec must be a positive integer multiple of dt');
    }
    trace = [];
    let peakC = -Infinity;
    let saturationCount = 0;
    let firstSaturationSec = null;
    let lastSaturationSec = null;
    for (let i = 0; i < steps; i++) {
      const s = step(dt);
      peakC = Math.max(peakC, s.plantC);
      if (s.saturated) {
        saturationCount++;
        if (firstSaturationSec === null) firstSaturationSec = s.timeSec;
        lastSaturationSec = s.timeSec;
      }
    }
    const band = 0.02 * Math.abs(setpointC) || 0.02;
    let settlingTimeSec = 0;
    for (const s of trace) {
      if (Math.abs(s.measuredC - setpointC) > band) settlingTimeSec = s.timeSec;
    }
    const tailCount = Math.min(20, trace.length);
    const tail = trace.slice(-tailCount);
    const steadyStateErrorC = Math.abs(
      setpointC - tail.reduce((sum, s) => sum + s.measuredC, 0) / tailCount,
    );
    const final = trace.at(-1);
    return {
      trace,
      samples: trace,
      steps,
      peakC,
      overshoot: Math.max(0, (peakC - setpointC) / Math.max(1e-9, Math.abs(setpointC))),
      settlingTimeSec,
      steadyStateErrorC,
      saturationCount,
      firstSaturationSec,
      lastSaturationSec,
      final,
      plant,
      controller,
    };
  };

  return {
    board,
    plant,
    controller,
    circuit: circuitOf(railVolts, parts, nets),
    toCircuit: () => circuitOf(railVolts, parts, nets),
    railVolts,
    heaterOhms,
    maxPowerW,
    dtSec,
    readSensor,
    readHeater,
    step,
    run,
    setSetpoint: (value) => {
      finite('setpointC', value);
      controller.setSetpoint(value);
      return value;
    },
  };
}

// ─── LAB-31: two steppers, H-bridges, physical limit switches ─────────────

const H_BRIDGE_TERMINALS = ['vcc', 'gnd', 'en1', 'in1', 'in2', 'out1', 'out2', 'en2', 'in3', 'in4', 'out3', 'out4'];
const BIPOLAR_STEPPER_TERMINALS = ['coil_a1', 'coil_a2', 'coil_b1', 'coil_b2'];
const LIMIT_NAMES = ['xMin', 'xMax', 'yMin', 'yMax'];

function planLine(dx, dy) {
  let x = 0;
  let y = 0;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  const sequence = [];
  let err = ax - ay;
  while (x < ax || y < ay) {
    const e2 = 2 * err;
    if (e2 > -ay && x < ax) {
      err -= ay;
      x++;
      sequence.push({ axis: 'x', direction: Math.sign(dx) });
    } else if (y < ay) {
      err += ax;
      y++;
      sequence.push({ axis: 'y', direction: Math.sign(dy) });
    } else {
      break;
    }
  }
  return sequence;
}

/**
 * LAB-31 CNC stepper bench: two bipolar steppers, each driven by a real
 * L293D-style h_bridge on MCU pins, plus four physical switch + pull-up limit
 * sensors read back from the board's own nets.
 */
export function createLab31CncStepperBench({
  railVolts = 12.0,
  stepsPerRev = 200,
  coilR = 200,
  settleMs = 0.2,
} = {}) {
  ensureDevices();
  finite('railVolts', railVolts, { positive: true });
  positiveInteger('stepsPerRev', stepsPerRev);
  finite('coilR', coilR, { positive: true });
  finite('settleMs', settleMs, { positive: true });

  const axisPins = {
    x: { a1: 'AX1', a2: 'AX2', b1: 'BX1', b2: 'BX2' },
    y: { a1: 'AY1', a2: 'AY2', b1: 'BY1', b2: 'BY2' },
  };
  const mcuTerms = [];
  for (const ax of ['x', 'y']) {
    for (const pin of Object.values(axisPins[ax])) mcuTerms.push(pin);
  }

  const parts = [
    { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'MCU', kind: 'mcu', params: {}, terminals: mcuTerms },
  ];
  const nets = [];
  const vccTerms = [['VCC', 'vcc']];
  const gndTerms = [['GND', 'gnd']];
  for (const ax of ['x', 'y']) {
    const H = `H${ax.toUpperCase()}`;
    const M = `M${ax.toUpperCase()}`;
    parts.push({ id: H, kind: 'h_bridge', params: {}, terminals: [...H_BRIDGE_TERMINALS] });
    parts.push({
      id: M, kind: 'stepper',
      params: { wiring: 'bipolar', stepsPerRev, coilR },
      terminals: [...BIPOLAR_STEPPER_TERMINALS],
    });
    vccTerms.push([H, 'vcc'], [H, 'en1'], [H, 'en2']);
    gndTerms.push([H, 'gnd']);
    const p = axisPins[ax];
    nets.push(
      net(`in_${ax}_a1`, ['MCU', p.a1], [H, 'in1']),
      net(`in_${ax}_a2`, ['MCU', p.a2], [H, 'in2']),
      net(`in_${ax}_b1`, ['MCU', p.b1], [H, 'in3']),
      net(`in_${ax}_b2`, ['MCU', p.b2], [H, 'in4']),
      net(`coil_${ax}_a1`, [H, 'out1'], [M, 'coil_a1']),
      net(`coil_${ax}_a2`, [H, 'out2'], [M, 'coil_a2']),
      net(`coil_${ax}_b1`, [H, 'out3'], [M, 'coil_b1']),
      net(`coil_${ax}_b2`, [H, 'out4'], [M, 'coil_b2']),
    );
    for (const suffix of ['Min', 'Max']) {
      const swId = `LIM_${ax.toUpperCase()}${suffix.toUpperCase()}`;
      const rId = `RPU_${ax.toUpperCase()}${suffix.toUpperCase()}`;
      const netId = `lim_${ax}_${suffix.toLowerCase()}`;
      parts.push(
        { id: swId, kind: 'switch', params: {}, terminals: ['a', 'b'] },
        { id: rId, kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] },
      );
      nets.push(net(netId, [swId, 'a'], [rId, 'b']));
      gndTerms.push([swId, 'b']);
      vccTerms.push([rId, 'a']);
    }
  }
  nets.push(net('vcc', ...vccTerms), net('gnd', ...gndTerms));

  const circuit = circuitOf(railVolts, parts, nets);
  const board = boardFromCircuit(circuit);
  board.setPower(true);

  let now = 0n;
  const stepNs = BigInt(Math.max(1, Math.round(settleMs * 1e6)));
  const tick = () => { now += stepNs; board.advanceTo(now); };
  const setPin = (pin, high) => { board.setPin(pin, 'pushpull', !!high); };

  // Full-step sequence: A+, B+, A-, B-.  Only one coil is energised at a time.
  const PHASES = [
    { A: 'P', B: 'off' },
    { A: 'off', B: 'P' },
    { A: 'N', B: 'off' },
    { A: 'off', B: 'N' },
  ];
  const phaseByAxis = { x: 0, y: 0 };
  const driveOff = (axis) => {
    for (const pin of Object.values(axisPins[axis])) setPin(pin, false);
    tick();
  };
  const driveOn = (axis, phase) => {
    const p = axisPins[axis];
    const d = PHASES[((phase % 4) + 4) % 4];
    if (d.A === 'P') { setPin(p.a2, false); setPin(p.a1, true); }
    else if (d.A === 'N') { setPin(p.a1, false); setPin(p.a2, true); }
    else { setPin(p.a1, false); setPin(p.a2, false); }
    if (d.B === 'P') { setPin(p.b2, false); setPin(p.b1, true); }
    else if (d.B === 'N') { setPin(p.b1, false); setPin(p.b2, true); }
    else { setPin(p.b1, false); setPin(p.b2, false); }
    tick();
  };

  for (const ax of ['x', 'y']) driveOff(ax);
  for (const ax of ['x', 'y']) {
    phaseByAxis[ax] = 0;
    driveOn(ax, 0);
  }

  const requireAxis = (axis) => {
    if (axis !== 'x' && axis !== 'y') throw new RangeError('axis must be "x" or "y"');
    return axis;
  };
  const requireDirection = (direction) => {
    if (direction !== 1 && direction !== -1) throw new RangeError('direction must be 1 or -1');
    return direction;
  };
  const readPosition = () => ({
    x: board.getDeviceState('MX').stepCount,
    y: board.getDeviceState('MY').stepCount,
  });
  const readAxisStates = () => {
    const mx = board.getDeviceState('MX');
    const my = board.getDeviceState('MY');
    return {
      x: { stepCount: mx.stepCount, angleDeg: mx.angle, lastPhase: mx._lastPhase },
      y: { stepCount: my.stepCount, angleDeg: my.angle, lastPhase: my._lastPhase },
    };
  };
  const limitPartId = (name) => {
    if (!LIMIT_NAMES.includes(name)) throw new RangeError(`unknown limit "${name}"`);
    const axis = name[0].toUpperCase();
    const suffix = name.slice(1).toUpperCase();
    return `LIM_${axis}${suffix}`;
  };
  const readLimits = () => {
    const out = {};
    for (const name of LIMIT_NAMES) {
      const axis = name[0];
      const suffix = name.slice(1).toLowerCase();
      const volts = board.nodeVoltage(`lim_${axis}_${suffix}`);
      out[name] = volts < railVolts / 2;
    }
    return out;
  };
  const setLimit = (name, active) => {
    if (typeof active !== 'boolean') throw new RangeError(`limit "${name}" must be boolean`);
    const partId = limitPartId(name);
    board.setControl(partId, active ? 1 : 0);
    tick();
    return readLimits();
  };

  const pulse = (axis, direction) => {
    requireAxis(axis);
    requireDirection(direction);
    const limits = readLimits();
    const limitName = `${axis}${direction > 0 ? 'Max' : 'Min'}`;
    if (limits[limitName]) {
      return {
        moved: false, halted: true, reason: `limit:${limitName}`, limit: limitName,
        axis, direction, delta: 0, position: readPosition(), axisStates: readAxisStates(),
      };
    }
    phaseByAxis[axis] = (phaseByAxis[axis] + direction + 4) % 4;
    driveOff(axis);
    driveOn(axis, phaseByAxis[axis]);
    return {
      moved: true, halted: false, reason: null, limit: null,
      axis, direction, delta: direction, position: readPosition(), axisStates: readAxisStates(),
    };
  };

  const moveTo = ({ x, y } = {}) => {
    integer('target x', x);
    integer('target y', y);
    const start = readPosition();
    const dx = x - start.x;
    const dy = y - start.y;
    const plan = planLine(dx, dy);
    const events = [];
    let halted = false;
    let haltReason = null;
    for (const step of plan) {
      const event = pulse(step.axis, step.direction);
      events.push(event);
      if (event.halted) {
        halted = true;
        haltReason = event.reason;
        break;
      }
    }
    return {
      events,
      steps: events.length,
      done: !halted,
      halted,
      haltReason,
      position: readPosition(),
      axisStates: readAxisStates(),
      planned: { x: Math.abs(dx), y: Math.abs(dy), total: plan.length },
      start,
      target: { x, y },
    };
  };

  return {
    board,
    circuit: circuitOf(railVolts, parts, nets),
    toCircuit: () => circuitOf(railVolts, parts, nets),
    railVolts,
    stepsPerRev,
    readPosition,
    readAxisStates,
    readLimits,
    setLimit,
    pulse,
    moveTo,
  };
}

// ─── LAB-32: comparator + OR + H-bridge line follower ─────────────────────

/**
 * LAB-32 line-follower bench built only from board hardware: three analogue
 * sensor voltage sources into LM393 open-collector comparators, a 74HC32 OR
 * gate combining the comparator bits into each H-bridge's forward input, and
 * two DC motors.  The inner wheel is braked (both bridge outputs low) when
 * the line is on its side; both motors run when the line is centred, and both
 * stop when the line is lost.
 */
export function createLab32LineFollowerBench({
  railVolts = 5.0,
  motorParams = {
    kV: 0.05, kT: 0.05, J: 2e-6, windingR: 5, windingH: 0, loadTorque: 0.002,
  },
  advanceMs = 1.0,
} = {}) {
  ensureDevices();
  finite('railVolts', railVolts, { positive: true });
  finite('advanceMs', advanceMs, { positive: true });
  const motor = { ...motorParams };

  const thresholdVolts = railVolts / 2;
  const parts = [
    { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'SENSOR_L', kind: 'vsource', params: { volts: 0 }, terminals: ['pos', 'neg'] },
    { id: 'SENSOR_C', kind: 'vsource', params: { volts: 0 }, terminals: ['pos', 'neg'] },
    { id: 'SENSOR_R', kind: 'vsource', params: { volts: 0 }, terminals: ['pos', 'neg'] },
    { id: 'VREF', kind: 'vsource', params: { volts: thresholdVolts }, terminals: ['pos', 'neg'] },
    {
      id: 'U1', kind: 'lm393', params: {},
      terminals: ['1_pos', '1_neg', '1_out', '2_pos', '2_neg', '2_out', 'vcc', 'gnd'],
    },
    {
      id: 'U2', kind: 'lm393', params: {},
      terminals: ['1_pos', '1_neg', '1_out', '2_pos', '2_neg', '2_out', 'vcc', 'gnd'],
    },
    {
      id: 'OR1', kind: '74hc32', params: {},
      terminals: ['1a', '1b', '1y', '2a', '2b', '2y', 'gnd', '3y', '3a', '3b', '4y', '4a', '4b', 'vcc'],
    },
    { id: 'BRIDGE', kind: 'h_bridge', params: {}, terminals: [...H_BRIDGE_TERMINALS] },
    { id: 'MOTOR_L', kind: 'dc_motor', params: { ...motor }, terminals: ['a', 'b'] },
    { id: 'MOTOR_R', kind: 'dc_motor', params: { ...motor }, terminals: ['a', 'b'] },
    { id: 'RPU_L', kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] },
    { id: 'RPU_C', kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] },
    { id: 'RPU_R', kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] },
  ];

  const nets = [
    net('vcc',
      ['VCC', 'vcc'], ['U1', 'vcc'], ['U2', 'vcc'], ['OR1', 'vcc'], ['BRIDGE', 'vcc'],
      ['BRIDGE', 'en1'], ['BRIDGE', 'en2'], ['RPU_L', 'a'], ['RPU_C', 'a'], ['RPU_R', 'a']),
    net('gnd',
      ['GND', 'gnd'], ['U1', 'gnd'], ['U2', 'gnd'], ['OR1', 'gnd'],
      ['OR1', '3a'], ['OR1', '3b'], ['OR1', '3y'], ['OR1', '4a'], ['OR1', '4b'], ['OR1', '4y'],
      ['BRIDGE', 'gnd'], ['BRIDGE', 'in2'], ['BRIDGE', 'in4'],
      ['VREF', 'neg'], ['SENSOR_L', 'neg'], ['SENSOR_C', 'neg'], ['SENSOR_R', 'neg'],
      ['U2', '2_pos'], ['U2', '2_neg']),
    net('sensor_l', ['SENSOR_L', 'pos'], ['U1', '1_pos']),
    net('sensor_c', ['SENSOR_C', 'pos'], ['U1', '2_pos']),
    net('sensor_r', ['SENSOR_R', 'pos'], ['U2', '1_pos']),
    net('vref', ['VREF', 'pos'], ['U1', '1_neg'], ['U1', '2_neg'], ['U2', '1_neg']),
    net('bit_l', ['U1', '1_out'], ['RPU_L', 'b'], ['OR1', '2b']),
    net('bit_c', ['U1', '2_out'], ['RPU_C', 'b'], ['OR1', '1a'], ['OR1', '2a']),
    net('bit_r', ['U2', '1_out'], ['RPU_R', 'b'], ['OR1', '1b']),
    net('left_in1', ['OR1', '1y'], ['BRIDGE', 'in1']),
    net('right_in1', ['OR1', '2y'], ['BRIDGE', 'in3']),
    net('motor_l_a', ['BRIDGE', 'out1'], ['MOTOR_L', 'a']),
    net('motor_l_b', ['BRIDGE', 'out2'], ['MOTOR_L', 'b']),
    net('motor_r_a', ['BRIDGE', 'out3'], ['MOTOR_R', 'a']),
    net('motor_r_b', ['BRIDGE', 'out4'], ['MOTOR_R', 'b']),
  ];

  const circuit = circuitOf(railVolts, parts, nets);
  const board = boardFromCircuit(circuit);
  board.setPower(true);

  const setSensors = ({ left = 0, center = 0, right = 0 } = {}) => {
    for (const [name, value] of [['left', left], ['center', center], ['right', right]]) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > railVolts) {
        throw new RangeError(`sensor "${name}" must be a finite voltage in 0..${railVolts}`);
      }
    }
    board.setControl('SENSOR_L', left);
    board.setControl('SENSOR_C', center);
    board.setControl('SENSOR_R', right);
    board.advanceTo(board.timeNs + BigInt(Math.max(1, Math.round(0.0001 * 1e9))));
    return read();
  };

  const high = (id) => board.nodeVoltage(id) > thresholdVolts;
  const read = () => {
    const bits = { left: high('bit_l'), center: high('bit_c'), right: high('bit_r') };
    const ml = board.getDeviceState('MOTOR_L');
    const mr = board.getDeviceState('MOTOR_R');
    const leftForward = high('left_in1');
    const rightForward = high('right_in1');
    const leftMode = leftForward ? 'forward' : 'brake';
    const rightMode = rightForward ? 'forward' : 'brake';
    let mode;
    if (!bits.left && !bits.center && !bits.right) mode = 'lost-line';
    else if (bits.left && !bits.center && !bits.right) mode = 'left';
    else if (bits.right && !bits.center && !bits.left) mode = 'right';
    else mode = 'straight';
    return {
      timeSec: Number(board.timeNs) / 1e9,
      sensors: {
        left: board.nodeVoltage('sensor_l'),
        center: board.nodeVoltage('sensor_c'),
        right: board.nodeVoltage('sensor_r'),
      },
      comparatorBits: bits,
      mode,
      bridges: {
        left: {
          in1High: leftForward,
          in2High: false,
          forward: leftForward,
          mode: leftMode,
          out1Volts: board.nodeVoltage('motor_l_a'),
          out2Volts: board.nodeVoltage('motor_l_b'),
        },
        right: {
          in1High: rightForward,
          in2High: false,
          forward: rightForward,
          mode: rightMode,
          out1Volts: board.nodeVoltage('motor_r_a'),
          out2Volts: board.nodeVoltage('motor_r_b'),
        },
      },
      motors: {
        left: { velocity: ml.velocity, omega: ml.omega, direction: ml.direction, angle: ml.angle },
        right: { velocity: mr.velocity, omega: mr.omega, direction: mr.direction, angle: mr.angle },
      },
    };
  };

  const advance = (ms = advanceMs, stepMs = advanceMs) => {
    finite('ms', ms, { positive: true });
    finite('stepMs', stepMs, { positive: true });
    advanceBoardMs(board, ms, stepMs);
    return read();
  };

  return {
    board,
    circuit: circuitOf(railVolts, parts, nets),
    toCircuit: () => circuitOf(railVolts, parts, nets),
    railVolts,
    thresholdVolts,
    setSensors,
    read,
    advance,
  };
}


// ─── LAB-28: dc_motor_encoder + h_bridge speed loop ───────────────────────

const ENCODER_QUADRATURE = [[1, 0], [1, 1], [0, 1], [0, 0]];

function encoderSlot(a, b) {
  const ia = a ? 1 : 0;
  const ib = b ? 1 : 0;
  return ENCODER_QUADRATURE.findIndex(([x, y]) => x === ia && y === ib);
}

/**
 * LAB-28 real motor-speed bench: a `dc_motor_encoder` driven by an `h_bridge`
 * from MCU PWM/direction pins, with its quadrature A/B outputs wired through
 * physical feedback switches to MCU input pins.  The bench samples the real
 * MCU-side encoder pins, decodes quadrature transitions, and runs a bounded
 * PI controller from that measured speed when asked.
 */
export function createLab28MotorSpeedBench({
  railVolts = 12.0,
  carrierHz = 100,
  dtSec = 0.02,
  windowSec = 0.08,
  substepSec = 0.001,
  motorParams = {
    kV: 0.05, kT: 0.05, J: 2e-5, windingR: 5, windingH: 0,
    pulsesPerRev: 8, loadTorque: 0.002,
  },
} = {}) {
  ensureDevices();
  finite('railVolts', railVolts, { positive: true });
  finite('carrierHz', carrierHz, { positive: true });
  finite('dtSec', dtSec, { positive: true });
  finite('windowSec', windowSec, { positive: true });
  finite('substepSec', substepSec, { positive: true });
  const motor = {
    kV: 0.05, kT: 0.05, J: 2e-5, windingR: 5, windingH: 0,
    pulsesPerRev: 8, loadTorque: 0.002,
    ...motorParams,
  };
  positiveInteger('motorParams.pulsesPerRev', motor.pulsesPerRev);
  finite('motorParams.loadTorque', motor.loadTorque, { nonNegative: true });
  finite('motorParams.kV', motor.kV, { positive: true });
  finite('motorParams.kT', motor.kT, { positive: true });
  finite('motorParams.J', motor.J, { positive: true });
  finite('motorParams.windingR', motor.windingR, { positive: true });

  const parts = [
    { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'MCU', kind: 'mcu', params: {}, terminals: ['DRIVE', 'DIR', 'ENC_A', 'ENC_B'] },
    { id: 'HBR', kind: 'h_bridge', params: {}, terminals: [...H_BRIDGE_TERMINALS] },
    {
      id: 'MOTOR', kind: 'dc_motor_encoder', params: { ...motor },
      terminals: ['a', 'b', 'enc_a', 'enc_b'],
    },
    { id: 'FB_A', kind: 'switch', params: {}, terminals: ['a', 'b'] },
    { id: 'FB_B', kind: 'switch', params: {}, terminals: ['a', 'b'] },
    { id: 'RPD_A', kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] },
    { id: 'RPD_B', kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] },
  ];
  const nets = [
    net('vcc', ['VCC', 'vcc'], ['HBR', 'vcc'], ['HBR', 'en1']),
    net('gnd', ['GND', 'gnd'], ['HBR', 'gnd'], ['RPD_A', 'b'], ['RPD_B', 'b']),
    net('drive', ['MCU', 'DRIVE'], ['HBR', 'in1']),
    net('dir', ['MCU', 'DIR'], ['HBR', 'in2']),
    net('motor_a', ['HBR', 'out1'], ['MOTOR', 'a']),
    net('motor_b', ['HBR', 'out2'], ['MOTOR', 'b']),
    net('enc_motor_a', ['MOTOR', 'enc_a'], ['FB_A', 'a']),
    net('enc_motor_b', ['MOTOR', 'enc_b'], ['FB_B', 'a']),
    net('enc_a_mcu', ['MCU', 'ENC_A'], ['FB_A', 'b'], ['RPD_A', 'a']),
    net('enc_b_mcu', ['MCU', 'ENC_B'], ['FB_B', 'b'], ['RPD_B', 'a']),
  ];

  const circuit = circuitOf(railVolts, parts, nets);
  const board = boardFromCircuit(circuit);
  board.setPower(true);
  board.setPin('DRIVE', 'pushpull', false);
  board.setPin('DIR', 'pushpull', false);
  board.setPin('ENC_A', 'input', false);
  board.setPin('ENC_B', 'input', false);
  board.setControl('FB_A', 1);
  board.setControl('FB_B', 1);

  let now = board.timeNs;
  const tick = (ns) => {
    now += ns;
    board.advanceTo(now);
  };
  tick(100000n);
  let tSec = Number(now) / 1e9;

  const edgesPerRev = motor.pulsesPerRev * 4;
  const edgeAngle = 2 * Math.PI / edgesPerRev;
  const logicThreshold = 2.5;
  let feedbackConnected = true;
  let edgeHistory = [];
  let decodedCount = 0;
  let driveState = { duty: 0, direction: 'forward' };
  let controller = {
    mode: 'closed', targetOmega: 50, kp: 0.01, ki: 0.15, dtSec,
    integral: 0, output: 0, saturated: false, lastCommand: null,
  };

  const readEncoderPins = () => {
    const va = board.nodeVoltage('enc_a_mcu');
    const vb = board.nodeVoltage('enc_b_mcu');
    return {
      aVolts: va, bVolts: vb,
      a: va > logicThreshold, b: vb > logicThreshold,
    };
  };
  let prevPins = readEncoderPins();

  const sampleEncoder = () => {
    const pins = readEncoderPins();
    if (pins.a !== prevPins.a || pins.b !== prevPins.b) {
      const from = encoderSlot(prevPins.a, prevPins.b);
      const to = encoderSlot(pins.a, pins.b);
      let delta = to - from;
      if (delta === 3) delta = -1;
      else if (delta === -3) delta = 1;
      if (delta === 1 || delta === -1) {
        decodedCount += delta;
        edgeHistory.push({ timeSec: tSec, direction: delta });
      }
      prevPins = pins;
    }
    const cutoff = tSec - windowSec - 0.02;
    while (edgeHistory.length && edgeHistory[0].timeSec < cutoff) edgeHistory.shift();
  };

  const measuredOmega = () => {
    if (!feedbackConnected || edgeHistory.length < 2) return 0;
    const recent = edgeHistory.slice(-8);
    const last = recent[recent.length - 1];
    if (tSec - last.timeSec > Math.max(0.15, windowSec * 2)) return 0;
    const span = last.timeSec - recent[0].timeSec;
    if (!(span > 1e-9)) return 0;
    const net = recent.slice(1).reduce((acc, e) => acc + e.direction, 0);
    return net * edgeAngle / span;
  };

  const setDrive = (duty, direction = 'forward') => {
    finite('duty', duty);
    if (duty < 0 || duty > 1) throw new RangeError('duty must lie within 0..1');
    if (direction !== 'forward' && direction !== 'reverse') {
      throw new RangeError('direction must be "forward" or "reverse"');
    }
    if (direction === 'forward') {
      board.setPin('DIR', 'pushpull', false);
      if (duty <= 0) board.setPin('DRIVE', 'pushpull', false);
      else if (duty >= 1) board.setPin('DRIVE', 'pushpull', true);
      else board.setPwm('DRIVE', duty * 100, { hz: carrierHz });
    } else {
      board.setPin('DRIVE', 'pushpull', false);
      if (duty <= 0) board.setPin('DIR', 'pushpull', false);
      else if (duty >= 1) board.setPin('DIR', 'pushpull', true);
      else board.setPwm('DIR', duty * 100, { hz: carrierHz });
    }
    driveState = { duty, direction };
    return driveState;
  };

  const setLoadTorque = (torque) => {
    finite('torque', torque, { nonNegative: true });
    motor.loadTorque = torque;
    board.setPartParam('MOTOR', 'loadTorque', torque);
    return torque;
  };

  const setFeedback = (connected) => {
    if (typeof connected !== 'boolean') throw new RangeError('connected must be boolean');
    feedbackConnected = connected;
    board.setControl('FB_A', connected ? 1 : 0);
    board.setControl('FB_B', connected ? 1 : 0);
    prevPins = readEncoderPins();
    edgeHistory = [];
    return read();
  };

  const read = () => {
    const st = board.getDeviceState('MOTOR');
    const pins = readEncoderPins();
    return {
      timeSec: tSec,
      feedbackConnected,
      drive: { ...driveState },
      mcuPins: pins,
      encoder: {
        decodedCount,
        deviceCount: st.count,
        angleRad: st.angle,
        pulsesPerRev: motor.pulsesPerRev,
        edgesPerRev,
      },
      measuredOmega: measuredOmega(),
      motor: {
        velocity: st.velocity,
        omega: st.omega,
        direction: st.direction,
        angleRad: st.angle,
        loadTorque: board.getPartParam('MOTOR', 'loadTorque'),
      },
      bridge: {
        out1Volts: board.nodeVoltage('motor_a'),
        out2Volts: board.nodeVoltage('motor_b'),
      },
      controller: {
        mode: controller.mode,
        targetOmega: controller.targetOmega,
        kp: controller.kp,
        ki: controller.ki,
        dtSec: controller.dtSec,
        integral: controller.integral,
        output: controller.output,
        saturated: controller.saturated,
        lastCommand: controller.lastCommand,
      },
    };
  };

  const advance = (seconds, { substepSec: stepSec = substepSec } = {}) => {
    finite('seconds', seconds, { positive: true });
    finite('substepSec', stepSec, { positive: true });
    let remaining = BigInt(Math.round(seconds * 1e9));
    const step = BigInt(Math.max(1, Math.round(stepSec * 1e9)));
    while (remaining > 0n) {
      const dt = remaining < step ? remaining : step;
      tick(dt);
      tSec = Number(now) / 1e9;
      sampleEncoder();
      remaining -= dt;
    }
    return read();
  };

  const configureController = ({
    mode = 'closed',
    targetOmega = 50,
    kp = 0.01,
    ki = 0.15,
    dtSec: controlDt = dtSec,
    resetIntegral = true,
  } = {}) => {
    if (mode !== 'closed' && mode !== 'open') throw new RangeError('mode must be "closed" or "open"');
    finite('targetOmega', targetOmega);
    finite('kp', kp, { nonNegative: true });
    finite('ki', ki, { nonNegative: true });
    finite('dtSec', controlDt, { positive: true });
    controller = {
      mode, targetOmega, kp, ki, dtSec: controlDt,
      integral: resetIntegral ? 0 : controller.integral,
      output: controller.output, saturated: false, lastCommand: null,
    };
    return { ...controller };
  };

  const stepController = () => {
    if (controller.mode === 'open') {
      setDrive(0, 'forward');
      controller.output = 0;
      controller.saturated = false;
      return { ...controller };
    }
    const measured = feedbackConnected ? measuredOmega() : 0;
    const error = controller.targetOmega - measured;
    const raw = controller.kp * error + controller.integral;
    const output = Math.max(0, Math.min(1, raw));
    const saturated = raw > 1 || raw < 0;
    if (!((raw > 1 && error > 0) || (raw < 0 && error < 0))) {
      controller.integral = Math.max(0, Math.min(1,
        controller.integral + controller.ki * error * controller.dtSec));
    }
    setDrive(output, 'forward');
    controller.output = output;
    controller.saturated = saturated;
    const command = {
      timeSec: tSec,
      measuredOmega: measured,
      error,
      raw,
      output,
      integral: controller.integral,
      saturated,
      feedbackConnected,
    };
    controller.lastCommand = command;
    return command;
  };

  const runControlled = (durationSec, {
    dtSec: controlDt = controller.dtSec,
    substepSec: stepSec = substepSec,
  } = {}) => {
    finite('durationSec', durationSec, { positive: true });
    finite('dtSec', controlDt, { positive: true });
    finite('substepSec', stepSec, { positive: true });
    controller.dtSec = controlDt;
    const samples = [];
    let remaining = BigInt(Math.round(durationSec * 1e9));
    const controlNs = BigInt(Math.max(1, Math.round(controlDt * 1e9)));
    const stepNs = BigInt(Math.max(1, Math.round(stepSec * 1e9)));
    while (remaining > 0n) {
      const interval = remaining < controlNs ? remaining : controlNs;
      const command = stepController();
      let left = interval;
      while (left > 0n) {
        const dt = left < stepNs ? left : stepNs;
        tick(dt);
        tSec = Number(now) / 1e9;
        sampleEncoder();
        left -= dt;
      }
      remaining -= interval;
      const state = read();
      samples.push({
        timeSec: tSec,
        command,
        measuredOmega: state.measuredOmega,
        motor: state.motor,
        drive: state.drive,
        feedbackConnected: state.feedbackConnected,
        controller: state.controller,
        mcuPins: state.mcuPins,
      });
    }
    return { samples, final: read() };
  };

  return {
    board,
    circuit: circuitOf(railVolts, parts, nets),
    toCircuit: () => circuitOf(railVolts, parts, nets),
    railVolts,
    carrierHz,
    setDrive,
    setLoadTorque,
    setFeedback,
    disconnectFeedback: () => setFeedback(false),
    reconnectFeedback: () => setFeedback(true),
    read,
    advance,
    measuredOmega,
    configureController,
    stepController,
    runControlled,
  };
}

// ─── LAB-30: PLC scan with physical switches, relays and LEDs ─────────────

/**
 * LAB-30 real PLC bench: two physical input switches (START/STOP) with
 * pull-downs, two relays whose coils are driven by the PLC output update and
 * whose contacts switch real LEDs (RUN, IDLE on the RUN relay; ALARM on the
 * conflict relay).  The scan phases sample the board input nets, execute the
 * latch rungs, then write coil sources and advance the board so the relays
 * and LEDs settle.
 */
export function createLab30PlcBench({
  railVolts = 5.0,
  settleMs = 10.0,
  relaySwitchTimeMs = 5.0,
  pullDownOhms = 10000,
  ledResistorOhms = 220,
} = {}) {
  ensureDevices();
  finite('railVolts', railVolts, { positive: true });
  finite('settleMs', settleMs, { positive: true });
  finite('relaySwitchTimeMs', relaySwitchTimeMs, { nonNegative: true });
  finite('pullDownOhms', pullDownOhms, { positive: true });
  finite('ledResistorOhms', ledResistorOhms, { positive: true });

  const parts = [
    { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
    { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
    { id: 'SW_START', kind: 'switch', params: {}, terminals: ['a', 'b'] },
    { id: 'SW_STOP', kind: 'switch', params: {}, terminals: ['a', 'b'] },
    { id: 'RPD_START', kind: 'resistor', params: { ohms: pullDownOhms }, terminals: ['a', 'b'] },
    { id: 'RPD_STOP', kind: 'resistor', params: { ohms: pullDownOhms }, terminals: ['a', 'b'] },
    { id: 'DRIVE_RUN', kind: 'vsource', params: { volts: 0 }, terminals: ['pos', 'neg'] },
    { id: 'DRIVE_ALARM', kind: 'vsource', params: { volts: 0 }, terminals: ['pos', 'neg'] },
    {
      id: 'K_RUN', kind: 'relay',
      params: { switchTimeMs: relaySwitchTimeMs },
      terminals: ['coil_a', 'coil_b', 'com', 'nc', 'no'],
    },
    {
      id: 'K_ALARM', kind: 'relay',
      params: { switchTimeMs: relaySwitchTimeMs },
      terminals: ['coil_a', 'coil_b', 'com', 'nc', 'no'],
    },
    { id: 'LED_RUN', kind: 'led', params: {}, terminals: ['anode', 'cathode'] },
    { id: 'LED_IDLE', kind: 'led', params: {}, terminals: ['anode', 'cathode'] },
    { id: 'LED_ALARM', kind: 'led', params: {}, terminals: ['anode', 'cathode'] },
    { id: 'RLED_RUN', kind: 'resistor', params: { ohms: ledResistorOhms }, terminals: ['a', 'b'] },
    { id: 'RLED_IDLE', kind: 'resistor', params: { ohms: ledResistorOhms }, terminals: ['a', 'b'] },
    { id: 'RLED_ALARM', kind: 'resistor', params: { ohms: ledResistorOhms }, terminals: ['a', 'b'] },
    { id: 'RPD_RUN_NO', kind: 'resistor', params: { ohms: 100000 }, terminals: ['a', 'b'] },
    { id: 'RPD_RUN_NC', kind: 'resistor', params: { ohms: 100000 }, terminals: ['a', 'b'] },
    { id: 'RPD_ALARM_NO', kind: 'resistor', params: { ohms: 100000 }, terminals: ['a', 'b'] },
    { id: 'RPD_ALARM_NC', kind: 'resistor', params: { ohms: 100000 }, terminals: ['a', 'b'] },
  ];
  const nets = [
    net('vcc',
      ['VCC', 'vcc'], ['SW_START', 'a'], ['SW_STOP', 'a'],
      ['K_RUN', 'com'], ['K_ALARM', 'com']),
    net('gnd',
      ['GND', 'gnd'], ['RPD_START', 'b'], ['RPD_STOP', 'b'],
      ['DRIVE_RUN', 'neg'], ['DRIVE_ALARM', 'neg'],
      ['K_RUN', 'coil_b'], ['K_ALARM', 'coil_b'],
      ['RLED_RUN', 'b'], ['RLED_IDLE', 'b'], ['RLED_ALARM', 'b'],
      ['RPD_RUN_NO', 'b'], ['RPD_RUN_NC', 'b'], ['RPD_ALARM_NO', 'b'], ['RPD_ALARM_NC', 'b']),
    net('in_start', ['SW_START', 'b'], ['RPD_START', 'a']),
    net('in_stop', ['SW_STOP', 'b'], ['RPD_STOP', 'a']),
    net('coil_run', ['DRIVE_RUN', 'pos'], ['K_RUN', 'coil_a']),
    net('coil_alarm', ['DRIVE_ALARM', 'pos'], ['K_ALARM', 'coil_a']),
    net('run_no', ['K_RUN', 'no'], ['LED_RUN', 'anode'], ['RPD_RUN_NO', 'a']),
    net('led_run_c', ['LED_RUN', 'cathode'], ['RLED_RUN', 'a']),
    net('run_nc', ['K_RUN', 'nc'], ['LED_IDLE', 'anode'], ['RPD_RUN_NC', 'a']),
    net('led_idle_c', ['LED_IDLE', 'cathode'], ['RLED_IDLE', 'a']),
    net('alarm_no', ['K_ALARM', 'no'], ['LED_ALARM', 'anode'], ['RPD_ALARM_NO', 'a']),
    net('led_alarm_c', ['LED_ALARM', 'cathode'], ['RLED_ALARM', 'a']),
    net('alarm_nc', ['K_ALARM', 'nc'], ['RPD_ALARM_NC', 'a']),
  ];

  const circuit = circuitOf(railVolts, parts, nets);
  const board = boardFromCircuit(circuit);
  board.setPower(true);
  board.setControl('SW_START', 0);
  board.setControl('SW_STOP', 0);
  board.setControl('DRIVE_RUN', 0);
  board.setControl('DRIVE_ALARM', 0);
  let now = board.timeNs;
  const tick = (ns) => { now += ns; board.advanceTo(now); };
  tick(100000n);

  let inputImage = { start: false, stop: false };
  let pendingOutputs = null;
  let phase = 'idle';
  let latched = { run: false, alarm: false };

  const inputName = (name) => {
    const key = String(name).toLowerCase();
    if (key !== 'start' && key !== 'stop') throw new RangeError('input name must be "start" or "stop"');
    return key;
  };
  const inputPart = { start: 'SW_START', stop: 'SW_STOP' };

  const readInputs = () => ({
    start: board.nodeVoltage('in_start') > railVolts / 2,
    stop: board.nodeVoltage('in_stop') > railVolts / 2,
  });
  const readOutputs = () => {
    const kRun = board.getDeviceState('K_RUN');
    const kAlarm = board.getDeviceState('K_ALARM');
    const led = (id) => board.ledBrightnessNow(id) > 0.02;
    return {
      run: !!kRun?.energized,
      alarm: !!kAlarm?.energized,
      coils: {
        runVolts: board.nodeVoltage('coil_run'),
        alarmVolts: board.nodeVoltage('coil_alarm'),
      },
      relays: {
        run: !!kRun?.energized,
        alarm: !!kAlarm?.energized,
      },
      leds: {
        run: led('LED_RUN'),
        idle: led('LED_IDLE'),
        alarm: led('LED_ALARM'),
      },
      ledBrightness: {
        run: board.ledBrightnessNow('LED_RUN'),
        idle: board.ledBrightnessNow('LED_IDLE'),
        alarm: board.ledBrightnessNow('LED_ALARM'),
      },
    };
  };
  const read = () => ({
    timeSec: Number(board.timeNs) / 1e9,
    phase,
    inputs: readInputs(),
    inputImage: { ...inputImage },
    latched: { ...latched },
    outputs: readOutputs(),
  });

  const setInput = (name, value) => {
    const key = inputName(name);
    if (typeof value !== 'boolean') throw new RangeError(`input "${key}" must be boolean`);
    board.setControl(inputPart[key], value ? 1 : 0);
    return read();
  };

  const sampleInputs = () => {
    inputImage = readInputs();
    pendingOutputs = null;
    phase = 'sampled';
    return { ...inputImage };
  };
  const executeProgram = () => {
    if (phase !== 'sampled') {
      throw new Error('executeProgram requires sampleInputs() first');
    }
    const { start, stop } = inputImage;
    // Stop is normally closed in a relay latch; stop priority wins a
    // simultaneous start/stop request, and the conflict is visible on ALARM.
    const nextRun = (start || latched.run) && !stop;
    const nextAlarm = start && stop;
    pendingOutputs = { run: nextRun, alarm: nextAlarm };
    phase = 'executed';
    return { ...pendingOutputs };
  };
  const updateOutputs = () => {
    if (phase !== 'executed' || !pendingOutputs) {
      throw new Error('updateOutputs requires executeProgram() first');
    }
    board.setControl('DRIVE_RUN', pendingOutputs.run ? railVolts : 0);
    board.setControl('DRIVE_ALARM', pendingOutputs.alarm ? railVolts : 0);
    tick(BigInt(Math.max(1, Math.round(settleMs * 1e6))));
    latched = { ...pendingOutputs };
    pendingOutputs = null;
    phase = 'updated';
    return read();
  };
  const scan = () => {
    const inputs = sampleInputs();
    const command = executeProgram();
    const physical = updateOutputs();
    return { inputs, command, ...physical };
  };
  const reset = () => {
    board.setControl('SW_START', 0);
    board.setControl('SW_STOP', 0);
    board.setControl('DRIVE_RUN', 0);
    board.setControl('DRIVE_ALARM', 0);
    tick(BigInt(Math.max(1, Math.round(settleMs * 1e6))));
    inputImage = { start: false, stop: false };
    pendingOutputs = null;
    latched = { run: false, alarm: false };
    phase = 'idle';
    return read();
  };

  return {
    board,
    circuit: circuitOf(railVolts, parts, nets),
    toCircuit: () => circuitOf(railVolts, parts, nets),
    railVolts,
    setInput,
    read,
    readInputs,
    readOutputs,
    sampleInputs,
    executeProgram,
    updateOutputs,
    scan,
    reset,
  };
}

export const REAL_LAB_BENCHES = Object.freeze({
  'LAB-16': Object.freeze({ factory: 'createLab16PacketRadioBench', hardware: ['nrf24l01', 'mcu', 'air.js'] }),
  'LAB-19': Object.freeze({ factory: 'createLab19CompactFlashBench', hardware: ['compactflash8', 'mcu'] }),
  'LAB-25': Object.freeze({ factory: 'createLab25FirstOrderBench', hardware: ['opamp', 'resistor', 'capacitor'] }),
  'LAB-26': Object.freeze({ factory: 'createLab26HarmonicOscillatorBench', hardware: ['opamp', 'resistor', 'capacitor'] }),
  'LAB-28': Object.freeze({ factory: 'createLab28MotorSpeedBench', hardware: ['dc_motor_encoder', 'h_bridge', 'switch', 'mcu'] }),
  'LAB-29': Object.freeze({ factory: 'createLab29PidThermalBench', hardware: ['tmp36', 'vsource', 'resistor', 'ThermalPlant', 'PidController'] }),
  'LAB-30': Object.freeze({ factory: 'createLab30PlcBench', hardware: ['switch', 'relay', 'led', 'vsource'] }),
  'LAB-31': Object.freeze({ factory: 'createLab31CncStepperBench', hardware: ['stepper', 'h_bridge', 'switch', 'mcu'] }),
  'LAB-32': Object.freeze({ factory: 'createLab32LineFollowerBench', hardware: ['lm393', '74hc32', 'h_bridge', 'dc_motor'] }),
});
