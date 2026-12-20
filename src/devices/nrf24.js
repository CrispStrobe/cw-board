/**
 * nRF24L01+ — the air's third kind: ADDRESSED PACKETS. Clean-room from
 * the Nordic datasheet; the part every two-robot 2.4 GHz tutorial
 * wires, and the RF24 library's target.
 *
 * SPI is FULL-DUPLEX and CSN-framed, and the chip's signature move is
 * modeled exactly: while the command byte shifts in on MOSI, STATUS
 * shifts out on MISO — every transaction's first returned byte is the
 * status, which is how RF24 reads it for free. Commands: R/W_REGISTER,
 * R_RX_PAYLOAD, R_RX_PL_WID, W_TX_PAYLOAD, W_TX_PAYLOAD_NOACK,
 * W_ACK_PAYLOAD, FLUSH_TX/RX, REUSE_TX_PL, NOP. Registers modeled: CONFIG
 * (PWR_UP, PRIM_RX, CRC, mask bits), EN_AA, EN_RXADDR, SETUP_AW,
 * SETUP_RETR, RF_CH, RF_SETUP (rate, CONT_WAVE), STATUS
 * (write-1-to-clear), OBSERVE_TX (PLOS_CNT/ARC_CNT), RPD, RX_ADDR_P0..P5
 * (P0/P1 full width, P2-5 sharing P1's MSBytes per datasheet), TX_ADDR,
 * RX_PW_P0..5, FIFO_STATUS, DYNPD, FEATURE.
 *
 * The radio rides the air engine: space `nrf24:${RF_CH}` (channel is
 * the band — different channels never meet), packets broadcast with
 * the TX address and matched against each receiver's ENABLED pipes in
 * the kind layer, exactly per the air contract. While CE is high in TX
 * mode the FIFO head is sent; a PRIM_RX receiver with CE high and a
 * matching pipe, address width, data rate and CRC length gets the
 * payload, RX_DR, RX_P_NO and its IRQ pin LOW (active low, honoring the
 * mask bits).
 *
 * Enhanced ShockBurst timing follows SETUP_RETR: an unacknowledged
 * packet is resent every ARD until ARC retries are spent, then MAX_RT
 * sets, PLOS_CNT counts the loss and the payload STAYS at the FIFO head
 * (datasheet 7.4.2), so the next transmission resends it. The ACK is
 * heard on pipe 0, so RX_ADDR_P0 must equal TX_ADDR, as RF24's
 * openWritingPipe sets it. ACK payloads (W_ACK_PAYLOAD, EN_ACK_PAY) share
 * the TX FIFO and ride back on the ACK; dynamic payload widths
 * (FEATURE/DYNPD, which also require EN_AA on the pipe) are reported by
 * R_RX_PL_WID; W_TX_PAYLOAD_NOACK (EN_DYN_ACK) never waits. RPD latches on
 * a received packet or a continuous carrier and clears whenever RX mode
 * is entered or left. Delivery is instantaneous within each attempt; the
 * air has no RF loss.
 *
 * This model reconciles three that grew in parallel (master's #895, and
 * the scheduled-retry model of feat/uno-kit-nrf24-dynamic and
 * feat/orange-servo-model); test/nrf24.test.mjs carries both test sets.
 *
 * @module
 */

import { registerDevice } from '../devices.js';
import { joinAir, leaveAir, airOthers, airSend } from '../air.js';

const R_OUT = 50;
const R_OFF = 1e9;
// Input pins draw nothing here, on purpose. These models used to declare
// `ctx.conductance(pin, null, 1 / R_INPUT)` with R_INPUT = 1e6 — a call that
// names no second terminal, which stampTwoTerminal's air-leg guard declines,
// so it never stamped. 1 MOhm is not a CMOS input either (a 74HC draws 1 uA
// max). The ideal high-Z input IS the model, and GMIN keeps every pin a real
// node. See spec-updates/ideal-high-z-inputs.md.

const REG = {
    CONFIG: 0x00, EN_AA: 0x01, EN_RXADDR: 0x02, SETUP_AW: 0x03,
    SETUP_RETR: 0x04, RF_CH: 0x05, RF_SETUP: 0x06, STATUS: 0x07, OBSERVE_TX: 0x08,
    RPD: 0x09, RX_ADDR_P0: 0x0a, TX_ADDR: 0x10, RX_PW_P0: 0x11, FIFO_STATUS: 0x17,
    DYNPD: 0x1c, FEATURE: 0x1d,
};
const ACK_WAIT_NS = 250_000n;
const receivedPayloads = new WeakMap();

export function registerNrf24() {

    registerDevice('nrf24l01', {
        terminals: ['vcc', 'gnd', 'ce', 'csn', 'sck', 'mosi', 'miso', 'irq'],

        init() {
            const state = {
                drives: {
                    miso: { vTh: 0, rTh: R_OFF },
                    irq: { vTh: 5, rTh: R_OUT },       // active low, idle high
                },
                regs: powerOnRegs(),
                addrs: {
                    p0: [0xe7, 0xe7, 0xe7, 0xe7, 0xe7],
                    p1: [0xc2, 0xc2, 0xc2, 0xc2, 0xc2],
                    p2: 0xc3, p3: 0xc4, p4: 0xc5, p5: 0xc6,
                    tx: [0xe7, 0xe7, 0xe7, 0xe7, 0xe7],
                },
                txFifo: [], rxFifo: [],                 // [{pipe, bytes}]
                _csn: true, _sck: false, _ce: false,
                _cmd: null, _byteIdx: 0, _inByte: 0, _bit: 0,
                _outByte: 0, _multi: [],
                _ch: null, _member: null,
                _wakeNs: null, _retry: null, _retries: 0, _lost: 0, _rpd: false, _reuse: false,
            };
            joinChannel(state);
            return state;
        },

        reset(_part, state) {
            cancelRetry(state);
        },

        update(_part, state, read, tNs) {
            const vcc = read('vcc') || 5.0;
            const th = vcc * 0.5;
            const csn = read('csn') > th;
            const sck = read('sck') > th;
            const ce = read('ce') > th;
            let changed = false;

            // Channel follows RF_CH live: retunes move the member.
            if (state._ch !== state.regs[REG.RF_CH]) joinChannel(state);

            if (csn && !state._csn) {                   // transaction end
                if (state._multi.length && state.txFifo.length < 3 && payloadCommand(state, state._cmd)) {
                    const command = state._cmd;
                    state.txFifo.push({
                        bytes: state._multi, noAck: command === 0xb0,
                        ackPipe: (command & 0xf8) === 0xa8 ? command & 7 : null,
                    });
                    state._reuse = false;
                }
                state._cmd = null;
                state.drives.miso = { vTh: 0, rTh: R_OFF };
                changed = true;
            }
            if (!csn && state._csn) {                   // transaction start
                state._cmd = null; state._byteIdx = 0; state._bit = 0; state._inByte = 0;
                state._outByte = status(state);         // STATUS rides out first
                state.drives.miso = { vTh: (state._outByte & 0x80) ? vcc : 0, rTh: R_OUT };
                changed = true;
            }

            if (!csn) {
                if (sck && !state._sck) {               // rising: sample MOSI
                    state._inByte = ((state._inByte << 1) | (read('mosi') > th ? 1 : 0)) & 0xff;
                    state._bit++;
                    if (state._bit === 8) {
                        state._bit = 0;
                        this._byte(state, state._inByte);
                        state._inByte = 0;
                    }
                }
                if (!sck && state._sck) {               // falling: next MISO bit
                    const bit = 7 - state._bit;
                    const level = (state._outByte >> bit) & 1;
                    const want = { vTh: level ? vcc : 0, rTh: R_OUT };
                    if (state.drives.miso.vTh !== want.vTh) { state.drives.miso = want; changed = true; }
                }
            }
            state._csn = csn; state._sck = sck;

            const cfg = state.regs[REG.CONFIG];
            // RPD clears whenever RX mode is entered or left (CE edges in
            // PRIM_RX; CONFIG leaving PRIM_RX clears it in writeReg).
            if (ce !== state._ce && (cfg & 0x03) === 0x03) state._rpd = false;
            if (!ce && state._ce && !state._retry) state._wakeNs = null;
            state._ce = ce;
            if (state._retry && tNs >= state._wakeNs) {
                if (state._retries === state._retry.limit) {
                    state._lost = Math.min(15, state._lost + 1);
                    state._stFlags = (state._stFlags || 0) | 0x10;
                    cancelRetry(state);
                } else {
                    state._retries++;
                    transmit(state, tNs);
                }
                changed = true;
            }
            if (!state._retry && state._wakeNs !== null && tNs >= state._wakeNs) state._wakeNs = null;
            if (ce && !state._retry && state._wakeNs == null && !(status(state) & 0x10)) {
                if ((cfg & 0x03) === 0x02 && !(state.regs[REG.RF_SETUP] & 0x80) &&
                    regularHead(state)) {
                    const setup = state.regs[REG.SETUP_RETR];
                    state._retries = 0;
                    state._retry = {limit: setup & 15, delayNs: BigInt((setup >> 4) + 1) * ACK_WAIT_NS};
                    transmit(state, tNs);
                    changed = true;
                }
            }
            // IRQ: active low while any unmasked flag is set.
            const st = status(state);
            const irqActive = ((st & 0x40) && !(cfg & 0x40))
                || ((st & 0x20) && !(cfg & 0x20))
                || ((st & 0x10) && !(cfg & 0x10));
            const irqLevel = irqActive ? 0 : vcc;
            if (state.drives.irq.vTh !== irqLevel) {
                state.drives.irq = { vTh: irqLevel, rTh: R_OUT };
                changed = true;
            }
            return changed;
        },

        _byte(state, b) {
            if (state._cmd === null) {                  // command byte
                state._cmd = b; state._byteIdx = 0; state._multi = [];
                if ((b & 0xe0) === 0x00) {              // R_REGISTER
                    state._outByte = readReg(state, b & 0x1f, 0);
                } else if (b === 0x60) {                // R_RX_PL_WID
                    state._outByte = state.rxFifo[0]?.bytes.length ?? 0;
                } else if (b === 0x61) {                // R_RX_PAYLOAD
                    const pkt = state.rxFifo[0];
                    state._outByte = pkt ? (pkt.bytes[0] ?? 0) : 0;
                } else if (b === 0xe1) { state.txFifo = []; state._reuse = false; cancelRetry(state); state._outByte = 0; }
                else if (b === 0xe2) { state.rxFifo = []; state._outByte = 0; }
                else if (b === 0xe3) { state._reuse = regularHead(state); state._outByte = 0; }
                else state._outByte = 0;
                return;
            }
            const cmd = state._cmd;
            state._byteIdx++;
            if ((cmd & 0xe0) === 0x20) {                // W_REGISTER
                writeReg(state, cmd & 0x1f, state._byteIdx - 1, b);
                state._outByte = 0;
            } else if ((cmd & 0xe0) === 0x00) {         // R_REGISTER continues
                state._outByte = readReg(state, cmd & 0x1f, state._byteIdx);
            } else if (payloadCommand(state, cmd)) {
                if (state._multi.length < 32) state._multi.push(b);
                state._outByte = 0;
            } else if (cmd === 0x61) {                  // R_RX_PAYLOAD continues
                const pkt = state.rxFifo[0];
                state._outByte = pkt ? (pkt.bytes[state._byteIdx] ?? 0) : 0;
                // Datasheet: payload is removed once fully read; model:
                // remove when the last expected byte has shifted out.
                if (pkt && state._byteIdx >= pkt.bytes.length) {
                    // RX_DR remains until written clear. Further clocks in
                    // this frame cannot consume the next FIFO entry.
                    state.rxFifo.shift();
                    state._cmd = 0xff;
                }
            }
        },
    });
}

function powerOnRegs() {
    const r = new Array(REG.FEATURE + 1).fill(0);
    r[REG.CONFIG] = 0x08;
    r[REG.EN_AA] = 0x3f;
    r[REG.EN_RXADDR] = 0x03;
    r[REG.SETUP_AW] = 0x03;
    r[REG.SETUP_RETR] = 0x03;
    r[REG.RF_CH] = 0x02;
    r[REG.RF_SETUP] = 0x0e;
    r[REG.FIFO_STATUS] = 0x11;
    return r;
}

function status(state) {
    // Flags (RX_DR/TX_DS/MAX_RT) live in _stFlags; the pipe number
    // reflects the RX FIFO head; TX_FULL when three payloads queue.
    const pipe = state.rxFifo.length ? (state.rxFifo[0].pipe & 0x07) : 0x07;
    return (state._stFlags || 0) | (pipe << 1) | (state.txFifo.length >= 3 ? 1 : 0);
}

function readReg(state, reg, idx) {
    if (reg === REG.STATUS) return status(state);
    if (reg === REG.OBSERVE_TX) return (state._lost << 4) | state._retries;
    if (reg === REG.RPD) {
        const listening = state._ce && (state.regs[REG.CONFIG] & 3) === 3;
        const carrier = listening && airOthers(state._member).some(({state: peer}) =>
            peer._ce && (peer.regs[REG.CONFIG] & 3) === 2 && (peer.regs[REG.RF_SETUP] & 0x80));
        if (carrier) state._rpd = true;
        return Number(state._rpd);
    }
    if (reg === REG.RX_ADDR_P0) return state.addrs.p0[idx] ?? 0;
    if (reg === REG.RX_ADDR_P0 + 1) return state.addrs.p1[idx] ?? 0;
    if (reg >= REG.RX_ADDR_P0 + 2 && reg <= REG.RX_ADDR_P0 + 5) {
        return state.addrs[`p${reg - REG.RX_ADDR_P0}`];
    }
    if (reg === REG.TX_ADDR) return state.addrs.tx[idx] ?? 0;
    if (reg === REG.FIFO_STATUS) {
        return (state.rxFifo.length ? 0 : 0x01) | (state.rxFifo.length >= 3 ? 0x02 : 0)
            | (state.txFifo.length ? 0 : 0x10) | (state.txFifo.length >= 3 ? 0x20 : 0) | (state._reuse ? 0x40 : 0);
    }
    return state.regs[reg] ?? 0;
}

function writeReg(state, reg, idx, b) {
    if (reg === REG.STATUS) {                           // write 1 to clear
        state._stFlags = (state._stFlags || 0) & ~(b & 0x70);
        return;
    }
    if (reg === REG.RX_ADDR_P0) { if (idx < 5) state.addrs.p0[idx] = b; return; }
    if (reg === REG.RX_ADDR_P0 + 1) { if (idx < 5) state.addrs.p1[idx] = b; return; }
    if (reg >= REG.RX_ADDR_P0 + 2 && reg <= REG.RX_ADDR_P0 + 5) {
        state.addrs[`p${reg - REG.RX_ADDR_P0}`] = b; return;
    }
    if (reg === REG.TX_ADDR) { if (idx < 5) state.addrs.tx[idx] = b; return; }
    if (idx !== 0 || reg === REG.OBSERVE_TX || reg === REG.RPD ||
        (reg > REG.FIFO_STATUS && reg !== REG.DYNPD && reg !== REG.FEATURE)) return;
    if (reg === REG.DYNPD) b &= 0x3f;
    if (reg === REG.FEATURE) b &= 7;
    if (reg === REG.RF_CH) {
        state._lost = 0;
        if (state.regs[reg] !== b) cancelRetry(state);
    }
    if (reg === REG.CONFIG && (b & 0x03) !== 0x02) cancelRetry(state);
    if (reg === REG.CONFIG && (b & 0x03) !== 0x03) state._rpd = false;
    state.regs[reg] = b;
}

function joinChannel(state) {
    if (state._member) leaveAir(state._member);
    state._ch = state.regs[REG.RF_CH];
    state._member = joinAir(`nrf24:${state._ch}`, {
        state,
        addr: () => state.addrs.tx.map((x) => x.toString(16)).join(''),
        deliver: (pkt) => receive(state, pkt),
    });
}

function pipeAddr(state, pipe) {
    if (pipe === 0) return state.addrs.p0;
    if (pipe === 1) return state.addrs.p1;
    return [state.addrs[`p${pipe}`], ...state.addrs.p1.slice(1)];
}

function payloadCommand(state, command) {
    if (command === 0xa0) return true;
    if (command === 0xb0) return Boolean(state.regs[REG.FEATURE] & 1);
    return command !== null && (command & 0xf8) === 0xa8 &&
        (command & 7) < 6 && Boolean(state.regs[REG.FEATURE] & 2);
}

function regularHead(state) {
    return state.txFifo.length > 0 && state.txFifo[0].ackPipe == null;
}

function addressWidth(state) {
    return (state.regs[REG.SETUP_AW] & 3) + 2;
}

function crcWidth(state) {
    const config = state.regs[REG.CONFIG];
    return config & 8 || state.regs[REG.EN_AA] ? (config & 4 ? 2 : 1) : 0;
}

function dynamicPayload(state, pipe) {
    const mask = 1 << pipe;
    return Boolean((state.regs[REG.FEATURE] & 0x04) &&
        (state.regs[REG.DYNPD] & mask) && (state.regs[REG.EN_AA] & mask));
}

function receive(state, pkt) {
    const cfg = state.regs[REG.CONFIG];
    if (!(cfg & 0x02) || !(cfg & 0x01) || !state._ce) return;   // not listening
    state._rpd = true;
    const width = addressWidth(state);
    if (width !== pkt.to.length || (state.regs[REG.RF_SETUP] & 0x28) !== pkt.rate || crcWidth(state) !== pkt.crc) return;
    const en = state.regs[REG.EN_RXADDR];
    for (let pipe = 0; pipe < 6; pipe++) {
        if (!(en & (1 << pipe))) continue;
        const a = pipeAddr(state, pipe);
        if (a.slice(0, width).join(',') !== pkt.to.join(',')) continue;
        const dynamic = dynamicPayload(state, pipe);
        if (pkt.dynamic !== dynamic || (!dynamic && state.regs[REG.RX_PW_P0 + pipe] !== pkt.bytes.length)) return;
        if (!pkt.received.has(state) && state.rxFifo.length < 3) {
            state.rxFifo.push({ pipe, bytes: pkt.bytes });
            state._stFlags = (state._stFlags || 0) | 0x40;      // RX_DR
            pkt.received.add(state);
        }
        if (!pkt.noAck && pkt.received.has(state) && (state.regs[REG.EN_AA] & (1 << pipe))) {
            pkt.acknowledged = true;
            if (dynamic && (state.regs[REG.FEATURE] & 2) && !pkt.reply) {
                const payload = state.txFifo.find(entry => entry.ackPipe === pipe);
                if (payload) pkt.reply = {state, payload};
            }
        }
        return;
    }
}

function cancelRetry(state) {
    state._retry = null;
    state._wakeNs = null;
}

function transmit(state, now) {
    const payload = state.txFifo[0];
    if (!receivedPayloads.has(payload)) receivedPayloads.set(payload, new WeakSet());
    const pkt = {
        to: state.addrs.tx.slice(0, addressWidth(state)), bytes: payload.bytes,
        dynamic: dynamicPayload(state, 0), noAck: payload.noAck,
        rate: state.regs[REG.RF_SETUP] & 0x28, crc: crcWidth(state),
        received: receivedPayloads.get(payload), acknowledged: false,
    };
    airSend(state._member, pkt);
    const expectsAck = !payload.noAck && (state.regs[REG.EN_AA] & 1);
    if (!expectsAck || (pkt.acknowledged && state.addrs.p0.slice(0, pkt.to.length).join(',') === pkt.to.join(','))) {
        if (expectsAck && pkt.reply) {
            const {state: peer, payload: reply} = pkt.reply;
            peer.txFifo.splice(peer.txFifo.indexOf(reply), 1);
            peer._stFlags = (peer._stFlags || 0) | 0x20;
            if ((state.regs[REG.FEATURE] & 2) && state.rxFifo.length < 3) {
                state.rxFifo.push({pipe: 0, bytes: reply.bytes});
                state._stFlags = (state._stFlags || 0) | 0x40;
            }
        }
        if (!state._reuse) state.txFifo.shift();
        state._stFlags = (state._stFlags || 0) | 0x20;
        cancelRetry(state);
        if (state._ce) state._wakeNs = now + ACK_WAIT_NS;
    } else {
        state._wakeNs = now + (state._retries < state._retry.limit ? state._retry.delayNs : ACK_WAIT_NS);
    }
}

export default registerNrf24;
