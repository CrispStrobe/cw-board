// nRF24L01+ goldens: full-duplex SPI (STATUS rides out under every
// command byte), the RF24-style two-radio flow across the air, channel
// isolation, and write-1-to-clear on the IRQ.
//
// Two corrections to the datasheet made when the three nRF24 models were
// reconciled (2026-12-19): a transmitter expecting an ACK sets RX_ADDR_P0 to
// its TX_ADDR (the ACK is heard on pipe 0; RF24's openWritingPipe does the
// same), and MAX_RT / OBSERVE_TX are read only after the SETUP_RETR retries
// have had their time (ARC retries, ARD apart). These tests used to read them
// ~50 us after the CE pulse, which a real chip cannot satisfy.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { registerNrf24 } from '../src/devices/nrf24.js';
import { resetAir } from '../src/air.js';

registerNrf24();

const net = (id, ...ts) => ({ id, terminals: ts.map(([part, terminal]) => ({ part, terminal })) });
const V = { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] };
const G = { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] };
const NRFT = ['vcc', 'gnd', 'ce', 'csn', 'sck', 'mosi', 'miso', 'irq'];

function rig(ids) {
    for (let ch = 0; ch < 128; ch++) resetAir(`nrf24:${ch}`);
    const board = new BoardImpl(5.0);
    const parts = [V, G];
    const nets = [net('nv', ['VCC', 'vcc']), net('ng', ['GND', 'gnd'])];
    const mcuTerms = [];
    ids.forEach((id, i) => {
        parts.push({ id, kind: 'nrf24l01', params: {}, terminals: NRFT });
        nets[0].terminals.push({ part: id, terminal: 'vcc' });
        nets[1].terminals.push({ part: id, terminal: 'gnd' });
        for (const t of ['ce', 'csn', 'sck', 'mosi', 'miso', 'irq']) {
            const pin = `P${i}.${['ce', 'csn', 'sck', 'mosi', 'miso', 'irq'].indexOf(t)}`;
            mcuTerms.push(pin);
            nets.push(net(`n_${id}_${t}`, ['MCU', pin], [id, t]));
        }
    });
    parts.push({ id: 'MCU', kind: 'mcu', params: {}, terminals: mcuTerms });
    board.setNetlist(parts, nets);
    let t = 0n;
    const advance = (us) => { t += BigInt(us) * 1_000n; board.advanceTo(t); };
    const tick = () => advance(2);
    const pinName = (i, t2) => `P${i}.${['ce', 'csn', 'sck', 'mosi', 'miso', 'irq'].indexOf(t2)}`;
    const pin = (i, t2, h) => { board.setPin(pinName(i, t2), 'pushpull', h); tick(); };
    ids.forEach((_, i) => {
        pin(i, 'csn', true); pin(i, 'sck', false); pin(i, 'ce', false);
        board.setPin(pinName(i, 'miso'), 'input', false);
        board.setPin(pinName(i, 'irq'), 'input', false);
    });
    // SPI mode 0 master: MOSI set, sample MISO, SCK rise, SCK fall.
    const xfer = (i, bytes) => {
        const out = [];
        pin(i, 'csn', false);
        for (const b of bytes) {
            let got = 0;
            for (let bit = 7; bit >= 0; bit--) {
                pin(i, 'mosi', !!((b >> bit) & 1));
                got = (got << 1) | (board.readAnalog(pinName(i, 'miso')) > 2.5 ? 1 : 0);
                pin(i, 'sck', true);
                pin(i, 'sck', false);
            }
            out.push(got);
        }
        pin(i, 'csn', true);
        return out;
    };
    const irqLow = (i) => board.readAnalog(pinName(i, 'irq')) < 2.5;
    return { board, xfer, pin, irqLow, advance };
}

const ADDR = [0xce, 0xcc, 0xce, 0xcc, 0xce];

describe('nRF24L01+', () => {
    it('STATUS rides out under the command byte; registers read back', () => {
        const r = rig(['N0']);
        const [st] = r.xfer(0, [0xff]);                 // NOP
        assert.equal(st & 0x0e, 0x0e, 'empty RX → pipe bits 111');
        r.xfer(0, [0x20 | 0x05, 76]);                   // W RF_CH = 76
        const [, ch] = r.xfer(0, [0x05, 0x00]);         // R RF_CH
        assert.equal(ch, 76);
    });

    it('two radios: write, CE pulse, packet crosses; pipe, payload, IRQ, clear', () => {
        const r = rig(['NTX', 'NRX']);
        // RX: PWR_UP|PRIM_RX|EN_CRC, ch 76, pipe1 addr, width 5, CE high.
        r.xfer(1, [0x20 | 0x00, 0x0b]);
        r.xfer(1, [0x20 | 0x05, 76]);
        r.xfer(1, [0x20 | 0x0b, ...ADDR]);              // RX_ADDR_P1
        r.xfer(1, [0x20 | 0x12, 5]);                    // RX_PW_P1
        r.pin(1, 'ce', true);
        // TX: PWR_UP, ch 76, TX_ADDR, payload, CE pulse.
        r.xfer(0, [0x20 | 0x00, 0x0a]);
        r.xfer(0, [0x20 | 0x05, 76]);
        r.xfer(0, [0x20 | 0x10, ...ADDR]);              // TX_ADDR
        r.xfer(0, [0x20 | 0x0a, ...ADDR]);              // RX_ADDR_P0 = TX_ADDR (hears the ACK)
        r.xfer(0, [0xa0, ...[...'HELLO'].map((c) => c.charCodeAt(0))]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);

        const [strx] = r.xfer(1, [0xff]);
        assert.equal(strx & 0x40, 0x40, 'RX_DR set');
        assert.equal((strx >> 1) & 0x07, 1, 'pipe 1');
        assert.ok(r.irqLow(1), 'RX IRQ pin active low');
        const [sttx] = r.xfer(0, [0xff]);
        assert.equal(sttx & 0x20, 0x20, 'TX_DS on the sender');

        const rx = r.xfer(1, [0x61, 0, 0, 0, 0, 0]);    // R_RX_PAYLOAD
        assert.equal(String.fromCharCode(...rx.slice(1)), 'HELLO');

        r.xfer(1, [0x20 | 0x07, 0x70]);                 // write-1-to-clear
        assert.ok(!r.irqLow(1), 'IRQ released after clear');
    });

    it('different channels never meet; MAX_RT reports the silence', () => {
        const r = rig(['NTX', 'NRX']);
        r.xfer(1, [0x20 | 0x00, 0x0b]);
        r.xfer(1, [0x20 | 0x05, 42]);                   // RX tuned elsewhere
        r.xfer(1, [0x20 | 0x0b, ...ADDR]);
        r.xfer(1, [0x20 | 0x12, 5]);
        r.pin(1, 'ce', true);
        r.xfer(0, [0x20 | 0x00, 0x0a]);
        r.xfer(0, [0x20 | 0x05, 76]);
        r.xfer(0, [0x20 | 0x10, ...ADDR]);
        r.xfer(0, [0xa0, 1, 2, 3, 4, 5]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);
        r.advance(1500);                                // ARC=3 retries, ARD=250 us
        const [strx] = r.xfer(1, [0xff]);
        assert.equal(strx & 0x40, 0, 'nothing arrived across channels');
        const [sttx] = r.xfer(0, [0xff]);
        assert.equal(sttx & 0x10, 0x10, 'auto-ack silence → MAX_RT');
    });

    it('dynamic payloads: FEATURE/DYNPD + R_RX_PL_WID report exact variable lengths', () => {
        const r = rig(['NTX', 'NRX']);
        // Enable EN_DPL (0x04) and DPL_P0|DPL_P1 (0x03) on both radios.
        for (const i of [0, 1]) {
            r.xfer(i, [0x20 | 0x1d, 0x04]);             // FEATURE = EN_DPL
            r.xfer(i, [0x20 | 0x1c, 0x03]);             // DYNPD = P0|P1
            r.xfer(i, [0x20 | 0x05, 80]);               // RF_CH = 80
        }
        const [, feat] = r.xfer(1, [0x1d, 0]);
        const [, dynpd] = r.xfer(1, [0x1c, 0]);
        assert.equal(feat, 0x04);
        assert.equal(dynpd, 0x03);

        // RX on pipe 1 with RX_PW_P1 left at 0 (dynamic width only).
        r.xfer(1, [0x20 | 0x00, 0x0b]);
        r.xfer(1, [0x20 | 0x0b, ...ADDR]);
        r.pin(1, 'ce', true);

        // TX sends a 3-byte packet then an 11-byte packet.
        r.xfer(0, [0x20 | 0x00, 0x0a]);
        r.xfer(0, [0x20 | 0x10, ...ADDR]);
        r.xfer(0, [0x20 | 0x0a, ...ADDR]);              // RX_ADDR_P0 = TX_ADDR
        r.xfer(0, [0xa0, 0x41, 0x42, 0x43]);            // "ABC" (3 bytes)
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);
        r.xfer(0, [0x20 | 0x07, 0x70]);

        const [, w1] = r.xfer(1, [0x60, 0]);            // R_RX_PL_WID
        assert.equal(w1, 3, 'first dynamic payload width is 3');
        const p1 = r.xfer(1, [0x61, 0, 0, 0]);
        assert.equal(String.fromCharCode(...p1.slice(1)), 'ABC');

        const msg2 = [...'HELLO WORLD'].map((c) => c.charCodeAt(0));
        r.xfer(0, [0xa0, ...msg2]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);

        const [, w2] = r.xfer(1, [0x60, 0]);            // R_RX_PL_WID
        assert.equal(w2, 11, 'second dynamic payload width is 11');
        const p2 = r.xfer(1, [0x61, ...new Array(11).fill(0)]);
        assert.equal(String.fromCharCode(...p2.slice(1)), 'HELLO WORLD');
    });

    it('W_TX_PAYLOAD_NOACK: TX_DS without receiver when EN_DYN_ACK is set', () => {
        const r = rig(['NTX', 'NRX']);
        r.xfer(0, [0x20 | 0x00, 0x0a]);
        r.xfer(0, [0x20 | 0x05, 50]);
        r.xfer(0, [0x20 | 0x1d, 0x01]);                 // FEATURE = EN_DYN_ACK
        r.xfer(0, [0x20 | 0x10, ...ADDR]);

        // Send NOACK with no listening receiver → TX_DS, no MAX_RT, OBSERVE_TX stays 0.
        r.xfer(0, [0xb0, 0xde, 0xad, 0xbe, 0xef]);      // W_TX_PAYLOAD_NOACK
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);
        const [st] = r.xfer(0, [0xff]);
        assert.equal(st & 0x20, 0x20, 'NOACK sets TX_DS');
        assert.equal(st & 0x10, 0x00, 'NOACK never sets MAX_RT');
        const [, obs] = r.xfer(0, [0x08, 0]);           // OBSERVE_TX
        assert.equal(obs, 0, 'NOACK records zero retries / lost packets');

        // Still delivers to a listening receiver on the same channel.
        r.xfer(1, [0x20 | 0x00, 0x0b]);
        r.xfer(1, [0x20 | 0x05, 50]);
        r.xfer(1, [0x20 | 0x0b, ...ADDR]);
        r.xfer(1, [0x20 | 0x12, 4]);
        r.pin(1, 'ce', true);

        r.xfer(0, [0x20 | 0x07, 0x70]);
        r.xfer(0, [0xb0, 1, 2, 3, 4]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);
        const rx = r.xfer(1, [0x61, 0, 0, 0, 0]);
        assert.deepEqual(rx.slice(1), [1, 2, 3, 4]);
    });

    it('W_ACK_PAYLOAD: receiver piggybacks reply onto ACK back to transmitter', () => {
        const r = rig(['NTX', 'NRX']);
        // Enable EN_DPL | EN_ACK_PAY (0x06) and DYNPD P0|P1 on both radios.
        for (const i of [0, 1]) {
            r.xfer(i, [0x20 | 0x1d, 0x06]);
            r.xfer(i, [0x20 | 0x1c, 0x03]);
            r.xfer(i, [0x20 | 0x05, 90]);
        }
        // RX listens on pipe 1 and queues an ACK payload for pipe 1 (0xA8 | 1 = 0xA9).
        r.xfer(1, [0x20 | 0x00, 0x0b]);
        r.xfer(1, [0x20 | 0x0b, ...ADDR]);
        r.xfer(1, [0xa8 | 1, ...[...'PONG'].map((c) => c.charCodeAt(0))]);
        r.pin(1, 'ce', true);

        // TX sends "PING" to ADDR.
        r.xfer(0, [0x20 | 0x00, 0x0a]);
        r.xfer(0, [0x20 | 0x10, ...ADDR]);
        r.xfer(0, [0x20 | 0x0a, ...ADDR]);              // RX_ADDR_P0 = TX_ADDR
        r.xfer(0, [0xa0, ...[...'PING'].map((c) => c.charCodeAt(0))]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);

        // RX got PING and also TX_DS for sending the ACK payload.
        const [strx] = r.xfer(1, [0xff]);
        assert.equal(strx & 0x40, 0x40, 'RX got RX_DR');
        assert.equal(strx & 0x20, 0x20, 'RX got TX_DS for ACK payload');
        const rxData = r.xfer(1, [0x61, 0, 0, 0, 0]);
        assert.equal(String.fromCharCode(...rxData.slice(1)), 'PING');

        // TX got both TX_DS and RX_DR with "PONG" in its RX FIFO.
        const [sttx] = r.xfer(0, [0xff]);
        assert.equal(sttx & 0x20, 0x20, 'TX got TX_DS');
        assert.equal(sttx & 0x40, 0x40, 'TX got RX_DR for ACK payload');
        const [, ackLen] = r.xfer(0, [0x60, 0]);
        assert.equal(ackLen, 4, 'ACK payload length is 4');
        const ackData = r.xfer(0, [0x61, 0, 0, 0, 0]);
        assert.equal(String.fromCharCode(...ackData.slice(1)), 'PONG');
    });

    it('SETUP_RETR + OBSERVE_TX: tracks ARC_CNT, PLOS_CNT, and RF_CH reset', () => {
        const r = rig(['NTX']);
        r.xfer(0, [0x20 | 0x00, 0x0a]);
        r.xfer(0, [0x20 | 0x04, 0x25]);                 // SETUP_RETR: ARD=2, ARC=5
        r.xfer(0, [0x20 | 0x05, 60]);
        r.xfer(0, [0x20 | 0x10, ...ADDR]);

        // First failed TX → PLOS_CNT=1, ARC_CNT=5.
        r.xfer(0, [0xa0, 1, 2, 3]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);
        r.advance(5000);                                // ARC=5 retries, ARD=750 us
        const [, obs1] = r.xfer(0, [0x08, 0]);
        assert.equal((obs1 >> 4) & 0x0f, 1, 'PLOS_CNT incremented to 1');
        assert.equal(obs1 & 0x0f, 5, 'ARC_CNT matches SETUP_RETR ARC=5');

        // Second failed TX → PLOS_CNT=2, ARC_CNT=5.
        r.xfer(0, [0x20 | 0x07, 0x70]);
        r.xfer(0, [0xa0, 4, 5, 6]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);
        r.advance(5000);
        const [, obs2] = r.xfer(0, [0x08, 0]);
        assert.equal((obs2 >> 4) & 0x0f, 2, 'PLOS_CNT incremented to 2');

        // Writing RF_CH resets PLOS_CNT to 0 per datasheet.
        r.xfer(0, [0x20 | 0x05, 61]);
        const [, obs3] = r.xfer(0, [0x08, 0]);
        assert.equal((obs3 >> 4) & 0x0f, 0, 'RF_CH write resets PLOS_CNT');
    });

    it('RPD: carrier detect sets on received packet and clears when leaving RX', () => {
        const r = rig(['NTX', 'NRX']);
        r.xfer(1, [0x20 | 0x00, 0x0b]);
        r.xfer(1, [0x20 | 0x05, 70]);
        r.xfer(1, [0x20 | 0x0b, ...ADDR]);
        r.xfer(1, [0x20 | 0x12, 3]);
        r.pin(1, 'ce', true);

        const [, rpdBefore] = r.xfer(1, [0x09, 0]);
        assert.equal(rpdBefore, 0, 'RPD is 0 before any packet');

        r.xfer(0, [0x20 | 0x00, 0x0a]);
        r.xfer(0, [0x20 | 0x05, 70]);
        r.xfer(0, [0x20 | 0x10, ...ADDR]);
        r.xfer(0, [0xa0, 7, 8, 9]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);

        const [, rpdAfter] = r.xfer(1, [0x09, 0]);
        assert.equal(rpdAfter, 1, 'RPD latches 1 on received packet');

        r.pin(1, 'ce', false);
        const [, rpdIdle] = r.xfer(1, [0x09, 0]);
        assert.equal(rpdIdle, 0, 'RPD clears when leaving RX mode');
    });

    it('multi-pipe addressing (P0..P5) and channel retuning', () => {
        const r = rig(['NTX', 'NRX']);
        const baseP1 = [0x11, 0x22, 0x33, 0x44, 0x55];
        const p2Addr = [0xaa, 0x22, 0x33, 0x44, 0x55]; // LSByte=0xAA, MSBytes from P1
        // Enable pipes 0, 1, 2 (0x07) on RX, channel 30.
        r.xfer(1, [0x20 | 0x00, 0x0b]);
        r.xfer(1, [0x20 | 0x02, 0x07]);                 // EN_RXADDR = P0|P1|P2
        r.xfer(1, [0x20 | 0x05, 30]);
        r.xfer(1, [0x20 | 0x0b, ...baseP1]);            // RX_ADDR_P1
        r.xfer(1, [0x20 | 0x0c, 0xaa]);                 // RX_ADDR_P2 LSByte
        r.xfer(1, [0x20 | 0x13, 3]);                    // RX_PW_P2 = 3
        r.pin(1, 'ce', true);

        // TX sends to pipe 2 address on channel 30.
        r.xfer(0, [0x20 | 0x00, 0x0a]);
        r.xfer(0, [0x20 | 0x05, 30]);
        r.xfer(0, [0x20 | 0x10, ...p2Addr]);
        r.xfer(0, [0x20 | 0x0a, ...p2Addr]);            // RX_ADDR_P0 = TX_ADDR
        r.xfer(0, [0xa0, 0x10, 0x20, 0x30]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);

        const [st1] = r.xfer(1, [0xff]);
        assert.equal((st1 >> 1) & 0x07, 2, 'packet matched pipe 2');
        const p2data = r.xfer(1, [0x61, 0, 0, 0]);
        assert.deepEqual(p2data.slice(1), [0x10, 0x20, 0x30]);
        r.xfer(1, [0x20 | 0x07, 0x70]);

        // Retune RX from channel 30 to channel 99; old channel 30 must no longer reach RX.
        r.xfer(1, [0x20 | 0x05, 99]);
        r.xfer(0, [0x20 | 0x07, 0x70]);
        r.xfer(0, [0xa0, 0x01, 0x02, 0x03]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);
        const [stOld] = r.xfer(1, [0xff]);
        assert.equal(stOld & 0x40, 0, 'retuned RX no longer receives on old channel 30');

        // Retune TX to channel 99; now packets cross again.
        r.xfer(0, [0x20 | 0x05, 99]);
        r.xfer(0, [0x20 | 0x07, 0x70]);
        r.xfer(0, [0xa0, 0xde, 0xad, 0x01]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);
        const [stNew] = r.xfer(1, [0xff]);
        assert.equal(stNew & 0x40, 0x40, 'RX receives after both retune to channel 99');
    });
});
