// nRF24L01+ goldens: full-duplex SPI (STATUS rides out under every
// command byte), the RF24-style two-radio flow across the air, channel
// isolation, and write-1-to-clear on the IRQ.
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
    const advance = us => { t += BigInt(us) * 1_000n; board.advanceTo(t); };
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
        r.xfer(0, [0x20 | 0x0a, ...ADDR]);              // RX_ADDR_P0 receives ACK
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
        r.xfer(0, [0x20 | 0x0a, ...ADDR]);
        r.xfer(0, [0x24, 0x12]);                        // 2 retries spaced by 500 µs
        r.xfer(0, [0xa0, 1, 2, 3, 4, 5]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);
        const [strx] = r.xfer(1, [0xff]);
        assert.equal(strx & 0x40, 0, 'nothing arrived across channels');
        assert.equal(r.xfer(0, [0xff])[0] & 0x30, 0);
        r.advance(1300);
        const [sttx] = r.xfer(0, [0xff]);
        assert.equal(sttx & 0x10, 0x10, 'auto-ack silence → MAX_RT');
        assert.equal(r.xfer(0, [0x08, 0])[1], 0x12, 'one loss, two retries');
        assert.equal(r.xfer(0, [0x17, 0])[1] & 0x10, 0, 'MAX_RT leaves the TX FIFO head');
        r.xfer(0, [0x25, 76]);
        assert.equal(r.xfer(0, [0x08, 0])[1], 2, 'writing RF_CH clears the loss counter');
    });

    it('retries when the matching receiver enables ACK and enqueues the packet only once', () => {
        const r = rig(['NTX', 'NRX']);
        r.xfer(1, [0x20, 0x0f]);
        r.xfer(1, [0x2a, ...ADDR]);
        r.xfer(1, [0x31, 1]);
        r.xfer(1, [0x21, 0]);
        r.pin(1, 'ce', true);
        r.xfer(0, [0x20, 0x0e]);
        r.xfer(0, [0x2a, ...ADDR]);
        r.xfer(0, [0x30, ...ADDR]);
        r.xfer(0, [0x24, 0x31]);  // a single retry after 1 ms
        r.xfer(0, [0xa0, 73]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);
        assert.equal(r.xfer(0, [0xff])[0] & 0x30, 0);
        assert.equal(r.xfer(1, [0x61, 0])[1], 73);
        r.xfer(1, [0x21, 1]);
        r.advance(1000);
        assert.equal(r.xfer(0, [0xff])[0] & 0x30, 0x20);
        assert.equal(r.xfer(0, [0x08, 0])[1], 1);
        assert.equal(r.xfer(1, [0x17, 0])[1] & 1, 1, 'retry was acknowledged without another RX entry');
    });

    it('sends successive FIFO entries without a peer when ACK is disabled', () => {
        const r = rig(['NTX']);
        r.xfer(0, [0x20, 0x0e]);
        r.xfer(0, [0x21, 0]);
        r.xfer(0, [0xa0, 3]);
        r.xfer(0, [0xa0, 7]);
        r.xfer(0, [0xa0, 9]);
        r.xfer(0, [0xa0, 11]);
        assert.equal(r.xfer(0, [0x17, 0])[1] & 0x20, 0x20);
        assert.deepEqual(r.board.getDeviceState('NTX').txFifo.map(packet => packet.bytes), [[3], [7], [9]]);
        for (let remaining = 2; remaining >= 0; remaining--) {
            r.pin(0, 'ce', true); r.pin(0, 'ce', false);
            assert.equal(r.xfer(0, [0xff])[0] & 0x30, 0x20);
            assert.equal(r.board.getDeviceState('NTX').txFifo.length, remaining);
            r.xfer(0, [0x27, 0x20]);
        }
    });

    it('reports the width of each queued dynamic packet and preserves the next packet', () => {
        const r = rig(['NTX', 'NRX']);
        for (const radio of [0, 1]) {
            r.xfer(radio, [0x2a, ...ADDR]);
            r.xfer(radio, [0x3c, 1]);              // DYNPD pipe 0
            r.xfer(radio, [0x3d, 4]);              // FEATURE.EN_DPL
        }
        r.xfer(0, [0x30, ...ADDR]);
        r.xfer(0, [0x20, 0x0e]);
        r.xfer(1, [0x20, 0x0f]);
        r.pin(1, 'ce', true);
        const long = Array.from({length: 32}, (_, i) => i + 71);
        for (const packet of [[14], long]) {
            r.xfer(0, [0xa0, ...packet]);
            r.pin(0, 'ce', true); r.pin(0, 'ce', false);
            assert.equal(r.xfer(0, [0xff])[0] & 0x30, 0x20);
            r.xfer(0, [0x27, 0x20]);
        }
        assert.equal(r.xfer(1, [0x60, 0])[1], 1);
        assert.equal(r.xfer(1, [0x60, 0])[1], 1, 'a width read leaves the head queued');
        assert.deepEqual(r.xfer(1, [0x61, 0, 0]).slice(1), [14, 0]);
        assert.equal(r.xfer(1, [0x60, 0])[1], 32);
        assert.deepEqual(r.xfer(1, [0x61, ...Array(32).fill(0)]).slice(1), long);
        assert.equal(r.xfer(1, [0x60, 0])[1], 0);
        assert.equal(r.xfer(1, [0x17, 0])[1] & 1, 1);
        r.pin(1, 'ce', false);
        r.xfer(1, [0x3c, 0]);
        r.xfer(1, [0x31, 1]);              // static one-byte receiver
        r.pin(1, 'ce', true);
        r.xfer(0, [0x24, 0]);              // no retransmissions
        r.xfer(0, [0xa0, 14]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);
        r.advance(300);
        assert.equal(r.xfer(0, [0xff])[0] & 0x30, 0x10, 'static and dynamic peers cannot ACK the packet');
        assert.equal(r.xfer(1, [0x17, 0])[1] & 1, 1);
    });

    it('sends ACK data on a shared-prefix pipe and leaves it queued for NO_ACK', () => {
        const r = rig(['NTX', 'NRX']);
        const address = [0x42, 0x33, 0x44, 0x55];
        for (const index of [0, 1]) {
            r.xfer(index, [0x23, 2]);
            r.xfer(index, [0x26, 0x0e]);           // 2 Mbps
            r.xfer(index, [0x3c, 0x3f]);
            r.xfer(index, [0x3d, 7]);              // DPL, ACK payload and NO_ACK
        }
        r.xfer(0, [0x20, 0x0e]);
        r.xfer(0, [0x30, ...address]);
        r.xfer(0, [0x2a, ...address]);
        r.xfer(1, [0x20, 0x0f]);
        r.xfer(1, [0x22, 4]);
        r.xfer(1, [0x2b, 0x13, ...address.slice(1)]);
        r.xfer(1, [0x2c, 0x42]);
        r.xfer(1, [0xaa, 91, 92]);
        r.pin(1, 'ce', true);
        r.xfer(0, [0xb0, 14]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);
        assert.equal(r.xfer(0, [0xff])[0] & 0x70, 0x20);
        assert.equal(r.xfer(1, [0xff])[0] >> 1 & 7, 2);
        assert.equal(r.xfer(1, [0x61, 0])[1], 14);
        assert.equal(r.xfer(1, [0x17, 0])[1] & 0x10, 0, 'NO_ACK left the reply queued');
        r.xfer(0, [0x27, 0x70]);
        r.xfer(0, [0xa0, 15]);
        r.pin(0, 'ce', true); r.pin(0, 'ce', false);
        assert.equal(r.xfer(0, [0xff])[0] & 0x70, 0x60);
        assert.equal(r.xfer(0, [0x60, 0])[1], 2);
        assert.deepEqual(r.xfer(0, [0x61, 0, 0]).slice(1), [91, 92]);
        assert.equal(r.xfer(1, [0x17, 0])[1] & 0x10, 0x10);
        assert.equal(r.xfer(1, [0x09, 0])[1], 1, 'receiver observed RF energy');
    });

    it('detects an enabled continuous carrier on the listening channel', () => {
        const r = rig(['NTX', 'NRX']);
        r.xfer(0, [0x20, 0x02]);             // PTX powered up
        r.xfer(0, [0x26, 0x96]);             // CONT_WAVE and PLL_LOCK
        r.xfer(1, [0x20, 0x03]);             // PRX powered up
        r.pin(1, 'ce', true);
        assert.equal(r.xfer(1, [0x09, 0])[1], 0);
        r.pin(0, 'ce', true);
        assert.equal(r.xfer(1, [0x09, 0])[1], 1);
        r.pin(0, 'ce', false);
        assert.equal(r.xfer(1, [0x09, 0])[1], 1, 'RPD stays latched');
        r.pin(1, 'ce', false);
        r.pin(1, 'ce', true);
        assert.equal(r.xfer(1, [0x09, 0])[1], 0, 'a new RX session clears RPD');
    });

    it('drains queued ordinary packets while CE remains high', () => {
        const r = rig(['NTX']);
        r.xfer(0, [0x20, 0x0e]);
        r.xfer(0, [0x21, 0]);
        for (const byte of [1, 2, 3]) r.xfer(0, [0xa0, byte]);
        r.pin(0, 'ce', true);
        r.advance(750);
        assert.equal(r.xfer(0, [0x17, 0])[1] & 0x10, 0x10);
        r.pin(0, 'ce', false);
    });
});
