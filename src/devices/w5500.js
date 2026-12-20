// SPDX-License-Identifier: MPL-2.0
/**
 * WIZnet W5500 hardwired TCP/IP Ethernet controller with SPI host interface
 * and a virtual-socket bridge (clean-room implementation from the W5500
 * datasheet v1.1.0).
 *
 * SPI frames are the datasheet's variable/fixed-length format:
 *   2-byte big-endian offset address, 1 control byte
 *     control[7:3] BSB[4:0] block select
 *     control[2]   RWB      1 = write, 0 = read
 *     control[1:0] OM       00 variable length, 01/10/11 fixed 1/2/4 bytes
 * followed by data bytes clocked mode 0 (MOSI sampled rising, MISO shifted
 * falling).  BSB blocks are common (0), and for each socket n:
 * 1+4n = socket registers, 2+4n = TX buffer, 3+4n = RX buffer (4n+4 reserved).
 *
 * Common and socket registers follow the datasheet's address tables,
 * including VERSIONR (0x0039 -> 0x04), PHYCFGR link/speed/duplex status,
 * Sn_MR / Sn_CR commands (OPEN/LISTEN/CONNECT/DISCON/CLOSE/SEND/RECV),
 * Sn_SR socket states, Sn_IR W1C interrupts, big-endian pointer registers,
 * TX/RX buffer pointer arithmetic and configurable 1/2/4/8/16 KB buffers.
 *
 * The "virtual socket" layer connects sockets across W5500 instances that
 * share `params.network` (default "default"): TCP LISTEN/CONNECT pairs them,
 * SEND pushes bytes into the peer RX buffer and sets RECV, DISCON/CLOSE
 * propagates FIN/close state, and UDP SEND delivers to a matching open UDP
 * socket on the same virtual network.  This is a deterministic in-process
 * socket bridge, not a real Ethernet PHY.
 *
 * @module
 */

import { registerDevice } from '../devices.js';

const R_OUT = 50;
const R_OFF = 1e9;

export const W5500_COMMON = Object.freeze({
  MR: 0x0000,
  GAR: 0x0001,
  SUBR: 0x0005,
  SHAR: 0x0009,
  SIPR: 0x000f,
  INTLEVEL0: 0x0013,
  INTLEVEL1: 0x0014,
  IR: 0x0015,
  IMR: 0x0016,
  SIR: 0x0017,
  SIMR: 0x0018,
  RTR0: 0x0019,
  RTR1: 0x001a,
  RCR: 0x001b,
  PTIMER: 0x001c,
  PMAGIC: 0x001d,
  PHAR: 0x001e,
  PSID: 0x0024,
  PMRU: 0x0026,
  UIPR: 0x0028,
  UPORTR: 0x002c,
  PHYCFGR: 0x002e,
  VERSIONR: 0x0039,
});

export const W5500_SOCKET = Object.freeze({
  MR: 0x0000,
  CR: 0x0001,
  IR: 0x0002,
  SR: 0x0003,
  PORT: 0x0004,
  DHAR: 0x0006,
  DIPR: 0x000c,
  DPORT: 0x0010,
  MSSR: 0x0012,
  TOS: 0x0015,
  TTL: 0x0016,
  RXBUF_SIZE: 0x001e,
  TXBUF_SIZE: 0x001f,
  TX_FSR: 0x0020,
  TX_RD: 0x0022,
  TX_WR: 0x0024,
  RX_RSR: 0x0026,
  RX_RD: 0x0028,
  RX_WR: 0x002a,
  IMR: 0x002c,
  FRAG: 0x002d,
  KPALVTR: 0x002f,
});

export const W5500_SOCK_STATUS = Object.freeze({
  CLOSED: 0x00,
  INIT: 0x13,
  LISTEN: 0x14,
  SYNSENT: 0x15,
  SYNRECV: 0x16,
  ESTABLISHED: 0x17,
  FIN_WAIT: 0x18,
  CLOSING: 0x1a,
  TIME_WAIT: 0x1b,
  CLOSE_WAIT: 0x1c,
  LAST_ACK: 0x1d,
  UDP: 0x22,
  MACRAW: 0x42,
});

export const W5500_IR = Object.freeze({
  CON: 0x01,
  DISCON: 0x02,
  RECV: 0x04,
  TIMEOUT: 0x08,
  SEND_OK: 0x10,
});

const SOCKET_REGS = 0x30;
const BUF_MAX = 16384;
/** Shared virtual networks: network id -> Set<W5500 state>. */
const VIRTUAL_NETS = new Map();

function virtualNet(part, state) {
  const key = String(part.params?.network ?? 'default');
  state._netKey = key;
  let set = VIRTUAL_NETS.get(key);
  if (!set) {
    set = new Set();
    VIRTUAL_NETS.set(key, set);
  }
  set.add(state);
  return set;
}

function socketBufSize(regVal) {
  const kb = regVal & 0xff;
  if (kb === 0) return 0;
  const bytes = kb * 1024;
  return Math.min(bytes, BUF_MAX);
}

function txBufSize(s) {
  return socketBufSize(s.regs[W5500_SOCKET.TXBUF_SIZE]);
}

function rxBufSize(s) {
  return socketBufSize(s.regs[W5500_SOCKET.RXBUF_SIZE]);
}

function get16(regs, off) {
  return ((regs[off] << 8) | regs[off + 1]) & 0xffff;
}

function set16(regs, off, val) {
  regs[off] = (val >> 8) & 0xff;
  regs[off + 1] = val & 0xff;
}

function freshSocket() {
  const regs = new Uint8Array(SOCKET_REGS);
  for (let i = 0; i < 6; i++) regs[W5500_SOCKET.DHAR + i] = 0xff;
  regs[W5500_SOCKET.TTL] = 0x80;
  regs[W5500_SOCKET.RXBUF_SIZE] = 0x02;
  regs[W5500_SOCKET.TXBUF_SIZE] = 0x02;
  regs[W5500_SOCKET.TXBUF_SIZE] = 0x02;
  return {
    regs,
    sr: W5500_SOCK_STATUS.CLOSED,
    ir: 0x00,
    imr: 0xff,
    txRd: 0,
    txWr: 0,
    rxRd: 0,
    rxWr: 0,
    txBuf: new Uint8Array(BUF_MAX),
    rxBuf: new Uint8Array(BUF_MAX),
    peer: null,
  };
}

function resetSockets(state) {
  for (const s of state.sockets) {
    if (s.peer) {
      const p = s.peer;
      if (p.sock && p.sock.peer?.state === state) p.sock.peer = null;
      s.peer = null;
    }
  }
  state.sockets = Array.from({ length: 8 }, () => freshSocket());
}

function resetCommon(state) {
  state.common.fill(0);
  set16(state.common, W5500_COMMON.RTR0, 0x07d0);
  state.common[W5500_COMMON.RCR] = 0x08;
  state.common[W5500_COMMON.PTIMER] = 0x28;
  state.common[W5500_COMMON.PMRU] = 0xff;
  state.common[W5500_COMMON.PMRU + 1] = 0xff;
  state.common[W5500_COMMON.PHYCFGR] = 0xb8; // 0b10111XXX config bits; link status live
}

function resetChip(part, state) {
  resetCommon(state);
  resetSockets(state);
  state.ptr = 0;
  state._phase = 'addr1';
  state._bit = 0;
  state._inByte = 0;
  state._outByte = 0;
  state._txBit = 0;
  state._cs = true;
  state._sck = false;
  virtualNet(part, state);
}

function freshState(part) {
  const state = {
    drives: {
      miso: { vTh: 0, rTh: R_OFF },
      intn: { vTh: 3.3, rTh: R_OUT },
    },
    common: new Uint8Array(0x3a),
    sockets: Array.from({ length: 8 }, () => freshSocket()),
    _netKey: 'default',
    _vcc: 3.3,
    _cs: true,
    _sck: false,
    _phase: 'addr1',
    _bit: 0,
    _inByte: 0,
    _outByte: 0,
    _txBit: 0,
    _readRemaining: 0,
    _writeRemaining: 0,
    _bsb: 0,
    _offset: 0,
    _write: false,
    _om: 0,
    _dead: false,
  };
  resetCommon(state);
  virtualNet(part, state);
  return state;
}

function socketIrq(state, n, bit) {
  const s = state.sockets[n];
  if ((s.imr & bit) !== 0) s.ir |= bit;
}

function commonIrq(state) {
  const ir = state.common[W5500_COMMON.IR] & state.common[W5500_COMMON.IMR];
  if (ir !== 0) return true;
  const simr = state.common[W5500_COMMON.SIMR];
  for (let n = 0; n < 8; n++) {
    if ((simr & (1 << n)) && state.sockets[n].ir !== 0) return true;
  }
  return false;
}

function updateSir(state) {
  let sir = 0;
  for (let n = 0; n < 8; n++) {
    if (state.sockets[n].ir !== 0) sir |= (1 << n);
  }
  state.common[W5500_COMMON.SIR] = sir;
}

function ipEquals(common, off, bytes) {
  return common[off] === bytes[0] && common[off + 1] === bytes[1]
    && common[off + 2] === bytes[2] && common[off + 3] === bytes[3];
}

function parseIp(bytes) {
  return [bytes[0] & 0xff, bytes[1] & 0xff, bytes[2] & 0xff, bytes[3] & 0xff];
}

function socketIp(state, s) {
  return parseIp(s.regs.subarray(W5500_SOCKET.DIPR, W5500_SOCKET.DIPR + 4));
}

function localIp(state) {
  return parseIp(state.common.subarray(W5500_COMMON.SIPR, W5500_COMMON.SIPR + 4));
}

function peerSocketAddressMatches(peerState, proto, port, dstIp) {
  const myIp = localIp(peerState);
  const allZero = myIp.every((b) => b === 0);
  if (!allZero && (myIp[0] !== dstIp[0] || myIp[1] !== dstIp[1]
      || myIp[2] !== dstIp[2] || myIp[3] !== dstIp[3])) {
    if (!(dstIp[0] === 0 && dstIp[1] === 0 && dstIp[2] === 0 && dstIp[3] === 0)) {
      return false;
    }
  }
  return true;
}

function deliverRx(peerState, idx, bytes) {
  const ps = peerState.sockets[idx];
  const size = rxBufSize(ps);
  if (size <= 0) return false;
  let off = ps.rxWr % size;
  for (const b of bytes) {
    ps.rxBuf[off] = b;
    off = (off + 1) % size;
  }
  ps.rxWr = (ps.rxWr + bytes.length) & 0xffff;
  socketIrq(peerState, idx, W5500_IR.RECV);
  updateSir(peerState);
  return true;
}

function txPayload(s) {
  const size = txBufSize(s);
  const len = (s.txWr - s.txRd) & 0xffff;
  if (size <= 0 || len === 0) return [];
  const out = [];
  let off = s.txRd % size;
  for (let i = 0; i < len; i++) {
    out.push(s.txBuf[off]);
    off = (off + 1) % size;
  }
  return out;
}

function findVirtualPeers(state, proto, dstPort, dstIp) {
  const net = VIRTUAL_NETS.get(state._netKey) ?? new Set([state]);
  const matches = [];
  for (const peerState of net) {
    if (!peerState?.sockets) continue;
    for (let i = 0; i < 8; i++) {
      const ps = peerState.sockets[i];
      const mode = ps.regs[W5500_SOCKET.MR] & 0x0f;
      const localPort = get16(ps.regs, W5500_SOCKET.PORT);
      if (localPort !== dstPort) continue;
      if (proto === 'udp') {
        if (ps.sr !== W5500_SOCK_STATUS.UDP || mode !== 0x02) continue;
      } else {
        if (ps.sr !== W5500_SOCK_STATUS.LISTEN || mode !== 0x01) continue;
      }
      if (!peerSocketAddressMatches(peerState, proto, dstPort, dstIp)) continue;
      matches.push({ state: peerState, idx: i, sock: ps });
    }
  }
  return matches;
}

function closePeerLink(state, idx) {
  const s = state.sockets[idx];
  if (s.peer) {
    const { state: ps, idx: pi, sock: pSock } = s.peer;
    if (pSock?.peer && pSock.peer.state === state && pSock.peer.idx === idx) {
      pSock.peer = null;
    }
    s.peer = null;
    void ps; void pi;
  }
}

function executeCommand(part, state, n, cmd) {
  const s = state.sockets[n];
  const mr = s.regs[W5500_SOCKET.MR] & 0x0f;
  switch (cmd) {
    case 0x01: { // OPEN
      closePeerLink(state, n);
      s.txRd = 0; s.txWr = 0; s.rxRd = 0; s.rxWr = 0; s.ir = 0;
      if (mr === 0x01) s.sr = W5500_SOCK_STATUS.INIT;
      else if (mr === 0x02) s.sr = W5500_SOCK_STATUS.UDP;
      else if (mr === 0x04 && n === 0) s.sr = W5500_SOCK_STATUS.MACRAW;
      else s.sr = W5500_SOCK_STATUS.CLOSED;
      updateSir(state);
      break;
    }
    case 0x02: { // LISTEN
      if (mr === 0x01 && s.sr === W5500_SOCK_STATUS.INIT) {
        s.sr = W5500_SOCK_STATUS.LISTEN;
      }
      break;
    }
    case 0x04: { // CONNECT
      if (mr !== 0x01 || s.sr !== W5500_SOCK_STATUS.INIT) break;
      const dstPort = get16(s.regs, W5500_SOCKET.DPORT);
      const dstIp = socketIp(state, s);
      const matches = findVirtualPeers(state, 'tcp', dstPort, dstIp)
        .filter((m) => !(m.state === state && m.idx === n));
      if (!matches.length) {
        socketIrq(state, n, W5500_IR.TIMEOUT);
        s.sr = W5500_SOCK_STATUS.CLOSED;
        updateSir(state);
        break;
      }
      const peer = matches[0];
      // A listener that already has an accepted connection cannot accept a second one here.
      const listener = peer.sock;
      if (listener.peer) {
        socketIrq(state, n, W5500_IR.TIMEOUT);
        s.sr = W5500_SOCK_STATUS.CLOSED;
        updateSir(state);
        break;
      }
      s.peer = { state: peer.state, idx: peer.idx, sock: listener };
      listener.peer = { state, idx: n, sock: s };
      s.sr = W5500_SOCK_STATUS.ESTABLISHED;
      listener.sr = W5500_SOCK_STATUS.ESTABLISHED;
      // Server registers indicate the connected peer's IP and port.
      const clientIp = localIp(state);
      const clientPort = get16(s.regs, W5500_SOCKET.PORT);
      listener.regs.set(clientIp, W5500_SOCKET.DIPR);
      set16(listener.regs, W5500_SOCKET.DPORT, clientPort);
      socketIrq(state, n, W5500_IR.CON);
      socketIrq(peer.state, peer.idx, W5500_IR.CON);
      updateSir(state);
      updateSir(peer.state);
      break;
    }
    case 0x08: { // DISCON
      if (s.peer) {
        const peerRef = s.peer;
        const peerSock = peerRef.sock;
        if (peerSock) {
          peerSock.sr = W5500_SOCK_STATUS.CLOSE_WAIT;
          socketIrq(peerRef.state, peerRef.idx, W5500_IR.DISCON);
          peerSock.peer = null;
          updateSir(peerRef.state);
        }
        s.peer = null;
      }
      if (s.sr !== W5500_SOCK_STATUS.CLOSED) s.sr = W5500_SOCK_STATUS.CLOSED;
      updateSir(state);
      break;
    }
    case 0x10: { // CLOSE
      if (s.peer) {
        const peerRef = s.peer;
        const peerSock = peerRef.sock;
        if (peerSock) {
          peerSock.sr = W5500_SOCK_STATUS.CLOSED;
          peerSock.peer = null;
          updateSir(peerRef.state);
        }
        s.peer = null;
      }
      s.sr = W5500_SOCK_STATUS.CLOSED;
      updateSir(state);
      break;
    }
    case 0x20:
    case 0x21: { // SEND / SEND_MAC
      const payload = txPayload(s);
      if (mr === 0x01) { // TCP
        if (s.sr === W5500_SOCK_STATUS.ESTABLISHED && s.peer?.sock
            && s.peer.sock.sr === W5500_SOCK_STATUS.ESTABLISHED) {
          if (payload.length) deliverRx(s.peer.state, s.peer.idx, payload);
          s.txRd = s.txWr;
          socketIrq(state, n, W5500_IR.SEND_OK);
          updateSir(state);
        }
      } else if (mr === 0x02 || mr === 0x04) { // UDP / MACRAW-ish
        if (mr === 0x02) {
          const dstPort = get16(s.regs, W5500_SOCKET.DPORT);
          const dstIp = socketIp(state, s);
          const peers = findVirtualPeers(state, 'udp', dstPort, dstIp)
            .filter((m) => !(m.state === state && m.idx === n));
          if (peers.length) deliverRx(peers[0].state, peers[0].idx, payload);
        }
        s.txRd = s.txWr;
        socketIrq(state, n, W5500_IR.SEND_OK);
        updateSir(state);
      }
      break;
    }
    case 0x22: { // SEND_KEEP
      if (mr === 0x01 && s.sr === W5500_SOCK_STATUS.ESTABLISHED) {
        socketIrq(state, n, W5500_IR.SEND_OK);
        updateSir(state);
      }
      break;
    }
    case 0x40: { // RECV — host has already committed Sn_RX_RD; keep it simple
      updateSir(state);
      break;
    }
    default:
      break;
  }
  s.regs[W5500_SOCKET.CR] = 0; // self-clearing
}

function readCommon(part, state, off) {
  const c = state.common;
  switch (off) {
    case W5500_COMMON.SIR:
      updateSir(state);
      return c[W5500_COMMON.SIR];
    case W5500_COMMON.VERSIONR:
      return 0x04;
    case W5500_COMMON.PHYCFGR: {
      const cfg = c[W5500_COMMON.PHYCFGR] & 0xf8;
      // Duplex/speed/link status: full-duplex 100 Mbps link up unless PHY
      // power-down mode (OPMDC=110) is selected.
      const powerDown = ((cfg >> 3) & 0x07) === 0x06;
      const status = powerDown ? 0 : 0x07;
      return cfg | status;
    }
    default:
      return off < c.length ? c[off] : 0;
  }
}

function writeCommon(part, state, off, b) {
  const c = state.common;
  if (off === W5500_COMMON.VERSIONR) return;
  if (off === W5500_COMMON.SIR) return;
  if (off === W5500_COMMON.MR) {
    if (b & 0x80) {
      // Software reset: reset every internal register (not the SPI pins).
      resetCommon(state);
      resetSockets(state);
      return;
    }
    c[off] = b & 0x7f;
    return;
  }
  if (off === W5500_COMMON.PHYCFGR) {
    c[off] = b & 0xf8;
    return;
  }
  if (off < c.length) c[off] = b & 0xff;
}

function readSocket(part, state, n, off) {
  const s = state.sockets[n];
  if (off >= SOCKET_REGS) return 0;
  switch (off) {
    case W5500_SOCKET.CR: return 0;
    case W5500_SOCKET.IR: return s.ir;
    case W5500_SOCKET.SR: return s.sr;
    case W5500_SOCKET.TX_FSR: {
      const size = txBufSize(s);
      const used = (s.txWr - s.txRd) & 0xffff;
      return (Math.max(0, size - Math.min(used, size)) >> 8) & 0xff;
    }
    case W5500_SOCKET.TX_FSR + 1: {
      const size = txBufSize(s);
      const used = (s.txWr - s.txRd) & 0xffff;
      return Math.max(0, size - Math.min(used, size)) & 0xff;
    }
    case W5500_SOCKET.TX_RD: return (s.txRd >> 8) & 0xff;
    case W5500_SOCKET.TX_RD + 1: return s.txRd & 0xff;
    case W5500_SOCKET.TX_WR: return (s.txWr >> 8) & 0xff;
    case W5500_SOCKET.TX_WR + 1: return s.txWr & 0xff;
    case W5500_SOCKET.RX_RSR: {
      const size = rxBufSize(s);
      const got = (s.rxWr - s.rxRd) & 0xffff;
      const v = size > 0 ? Math.min(got, size) : 0;
      return (v >> 8) & 0xff;
    }
    case W5500_SOCKET.RX_RSR + 1: {
      const size = rxBufSize(s);
      const got = (s.rxWr - s.rxRd) & 0xffff;
      const v = size > 0 ? Math.min(got, size) : 0;
      return v & 0xff;
    }
    case W5500_SOCKET.RX_RD: return (s.rxRd >> 8) & 0xff;
    case W5500_SOCKET.RX_RD + 1: return s.rxRd & 0xff;
    case W5500_SOCKET.RX_WR: return (s.rxWr >> 8) & 0xff;
    case W5500_SOCKET.RX_WR + 1: return s.rxWr & 0xff;
    case W5500_SOCKET.IMR: return s.imr;
    default: return s.regs[off] ?? 0;
  }
}

function writeSocket(part, state, n, off, b) {
  const s = state.sockets[n];
  if (off >= SOCKET_REGS) return;
  switch (off) {
    case W5500_SOCKET.CR:
      executeCommand(part, state, n, b & 0xff);
      return;
    case W5500_SOCKET.IR:
      s.ir &= ~(b & 0x1f);
      updateSir(state);
      return;
    case W5500_SOCKET.SR:
      return; // read-only status
    case W5500_SOCKET.TX_WR:
      s.txWr = ((b << 8) | (s.txWr & 0x00ff)) & 0xffff;
      return;
    case W5500_SOCKET.TX_WR + 1:
      s.txWr = ((s.txWr & 0xff00) | b) & 0xffff;
      return;
    case W5500_SOCKET.TX_RD:
    case W5500_SOCKET.TX_FSR:
    case W5500_SOCKET.TX_FSR + 1:
    case W5500_SOCKET.RX_RSR:
    case W5500_SOCKET.RX_RSR + 1:
    case W5500_SOCKET.RX_WR:
    case W5500_SOCKET.RX_WR + 1:
      return; // read-only
    case W5500_SOCKET.RX_RD:
      s.rxRd = ((b << 8) | (s.rxRd & 0x00ff)) & 0xffff;
      return;
    case W5500_SOCKET.RX_RD + 1:
      s.rxRd = ((s.rxRd & 0xff00) | b) & 0xffff;
      return;
    case W5500_SOCKET.IMR:
      s.imr = b & 0xff;
      return;
    default:
      s.regs[off] = b & 0xff;
  }
}

function decodeBlock(bsb) {
  if (bsb === 0) return { type: 'common', socket: -1 };
  const idx = bsb - 1;
  const socket = Math.floor(idx / 4);
  const kind = idx % 4;
  if (socket < 0 || socket > 7) return { type: 'reserved', socket: -1 };
  if (kind === 0) return { type: 'socket', socket };
  if (kind === 1) return { type: 'tx', socket };
  if (kind === 2) return { type: 'rx', socket };
  return { type: 'reserved', socket: -1 };
}

function readBlockByte(part, state, bsb, offset) {
  const block = decodeBlock(bsb);
  if (block.type === 'common') return readCommon(part, state, offset);
  if (block.type === 'socket') return readSocket(part, state, block.socket, offset);
  if (block.type === 'tx') {
    const s = state.sockets[block.socket];
    const size = txBufSize(s);
    if (size <= 0) return 0;
    return s.txBuf[offset % size];
  }
  if (block.type === 'rx') {
    const s = state.sockets[block.socket];
    const size = rxBufSize(s);
    if (size <= 0) return 0;
    return s.rxBuf[offset % size];
  }
  return 0;
}

function writeBlockByte(part, state, bsb, offset, b) {
  const block = decodeBlock(bsb);
  if (block.type === 'common') writeCommon(part, state, offset, b);
  else if (block.type === 'socket') writeSocket(part, state, block.socket, offset, b);
  else if (block.type === 'tx') {
    const s = state.sockets[block.socket];
    const size = txBufSize(s);
    if (size > 0) s.txBuf[offset % size] = b & 0xff;
  } else if (block.type === 'rx') {
    const s = state.sockets[block.socket];
    const size = rxBufSize(s);
    if (size > 0) s.rxBuf[offset % size] = b & 0xff;
  }
}

function omByteLimit(om) {
  if (om === 0) return Infinity;
  if (om === 1) return 1;
  if (om === 2) return 2;
  return 4;
}

function loadReadByte(part, state) {
  state._outByte = readBlockByte(part, state, state._bsb, state._offset);
  state._offset = (state._offset + 1) & 0xffff;
  state._txBit = 0;
}

function handleByte(part, state, b, vcc) {
  if (state._phase === 'addr1') {
    state._offset = (b << 8) & 0xff00;
    state._phase = 'addr2';
    return;
  }
  if (state._phase === 'addr2') {
    state._offset = ((state._offset & 0xff00) | b) & 0xffff;
    state._phase = 'ctrl';
    return;
  }
  if (state._phase === 'ctrl') {
    state._bsb = (b >> 3) & 0x1f;
    state._write = ((b >> 2) & 1) === 1;
    state._om = b & 0x03;
    state._dead = (state._bsb % 4 === 0 && state._bsb !== 0) || state._bsb > 0x1f;
    if (state._write) {
      state._phase = 'data';
      state._readRemaining = 0;
      state._writeRemaining = omByteLimit(state._om);
    } else {
      state._phase = 'data';
      state._readRemaining = omByteLimit(state._om);
      state._writeRemaining = 0;
      if (!state._dead) {
        state._outByte = readBlockByte(part, state, state._bsb, state._offset);
        state._offset = (state._offset + 1) & 0xffff;
        state._txBit = 0;
      } else {
        state._outByte = 0;
        state._txBit = 0;
      }
    }
    return;
  }
  if (state._phase === 'data') {
    if (state._write) {
      if (!state._dead && state._writeRemaining > 0) {
        writeBlockByte(part, state, state._bsb, state._offset, b);
        state._offset = (state._offset + 1) & 0xffff;
        state._writeRemaining--;
      }
    } else if (!state._dead) {
      // In read mode the incoming byte is a dummy; MISO was already shifted.
      if (state._readRemaining !== Infinity) state._readRemaining = Math.max(0, state._readRemaining);
    }
  }
}

function emitMiso(state, vcc) {
  if (!state._write && state._phase === 'data' && !state._dead
      && state._txBit < 8) {
    const bit = (state._outByte >> (7 - state._txBit)) & 1;
    state._txBit++;
    return bit ? vcc : 0;
  }
  return 0;
}

export function registerW5500() {
  registerDevice('w5500', {
    terminals: [
      'vcc', 'gnd', 'cs', 'sclk', 'mosi', 'miso', 'intn', 'reset',
      'scsn', 'sck', 'si', 'so',
    ],

    init(part) {
      return freshState(part);
    },

    reset(part, state) {
      resetChip(part, state);
      virtualNet(part, state);
      state.drives.miso = { vTh: 0, rTh: R_OFF };
      state.drives.intn = { vTh: 3.3, rTh: R_OUT };
    },

    update(part, state, read) {
      const vcc = read('vcc') || 3.3;
      const th = vcc * 0.5;
      state._vcc = vcc;
      let changed = false;

      const csPin = read.connected?.('cs') ? 'cs' : (read.connected?.('scsn') ? 'scsn' : 'cs');
      const sckPin = read.connected?.('sclk') ? 'sclk' : (read.connected?.('sck') ? 'sck' : 'sclk');
      const mosiPin = read.connected?.('mosi') ? 'mosi' : (read.connected?.('si') ? 'si' : 'mosi');

      // Active-low RSTn pin with internal pull-up: hold the chip in reset and
      // release the serial/interrupt outputs until it goes high again.
      const resetConnected = typeof read.connected === 'function' && read.connected('reset');
      if (resetConnected) {
        const rstHigh = read('reset') > th;
        if (!rstHigh) {
          if (!state._inReset) {
            state._inReset = true;
            resetChip(part, state);
            state.drives.miso = { vTh: 0, rTh: R_OFF };
            state.drives.intn = { vTh: vcc, rTh: R_OUT };
            changed = true;
          }
          return changed;
        }
        if (state._inReset) {
          state._inReset = false;
        }
      }

      const cs = read(csPin) > th;
      const sck = read(sckPin) > th;
      const mosiHigh = read(mosiPin) > th;

      if (cs) {
        if (!state._cs) {
          // Deselect: abort any data phase and release MISO.
          state._phase = 'addr1';
          state._bit = 0;
          state._inByte = 0;
          state._dead = false;
          if (state.drives.miso.rTh !== R_OFF) {
            state.drives.miso = { vTh: 0, rTh: R_OFF };
            changed = true;
          }
        }
        state._cs = true;
        state._sck = sck;
        // Update interrupt pin even when deselecting.
        const irq = commonIrq(state);
        const want = { vTh: irq ? 0 : vcc, rTh: R_OUT };
        if (state.drives.intn.vTh !== want.vTh || state.drives.intn.rTh !== want.rTh) {
          state.drives.intn = want;
          changed = true;
        }
        return changed;
      }

      if (state._cs) {
        // CS falling edge: frame starts.
        state._phase = 'addr1';
        state._bit = 0;
        state._inByte = 0;
        state._offset = 0;
        state._dead = false;
        state._outByte = 0;
        state._txBit = 0;
        state._sck = sck;
        state._cs = false;
      }

      if (sck && !state._sck) {
        state._inByte = ((state._inByte << 1) | (mosiHigh ? 1 : 0)) & 0xff;
        state._bit++;
        if (state._bit === 8) {
          const b = state._inByte;
          state._bit = 0;
          state._inByte = 0;
          handleByte(part, state, b, vcc);
        }
      }
      if (!sck && state._sck) {
        const level = emitMiso(state, vcc);
        const want = { vTh: level, rTh: R_OUT };
        if (state.drives.miso.vTh !== level || state.drives.miso.rTh !== R_OUT) {
          state.drives.miso = want;
          changed = true;
        }
        // After eight MISO bits, load the next read byte for the next frame.
        if (!state._write && state._phase === 'data' && !state._dead
            && state._txBit === 8) {
          if (state._readRemaining !== Infinity) {
            state._readRemaining--;
          }
          if (state._readRemaining > 0 || state._readRemaining === Infinity) {
            state._outByte = readBlockByte(part, state, state._bsb, state._offset);
            state._offset = (state._offset + 1) & 0xffff;
            state._txBit = 0;
          } else {
            state._dead = true;
          }
        }
      }
      state._sck = sck;

      const irq = commonIrq(state);
      const want = { vTh: irq ? 0 : vcc, rTh: R_OUT };
      if (state.drives.intn.vTh !== want.vTh || state.drives.intn.rTh !== want.rTh) {
        state.drives.intn = want;
        changed = true;
      }
      return changed;
    },
  });
}

export default registerW5500;
