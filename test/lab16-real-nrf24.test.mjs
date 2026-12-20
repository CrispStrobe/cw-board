// LAB-16: real nRF24L01+ radios on a BoardImpl, exchanging addressed packets
// over src/air.js through bit-banged SPI pins (no PacketRadioChannel shortcut).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import {
  createLab16PacketRadioBench,
  REAL_LAB_BENCHES,
} from '../src/index.js';

const ADDR_A = [0xce, 0xcc, 0xce, 0xcc, 0xce];
const ADDR_B = [0x11, 0x22, 0x33, 0x44, 0x55];
const ascii = (bytes) => bytes.map((b) => String.fromCharCode(b)).join('');

test('LAB-16: real nRF24L01+ SPI radios exchange addressed packets through air.js', () => {
  const bench = createLab16PacketRadioBench({ radioIds: ['TX', 'RX', 'OTHER'], channel: 76 });
  try {
    assert.ok(bench.board instanceof BoardImpl);
    assert.equal(REAL_LAB_BENCHES['LAB-16'].factory, 'createLab16PacketRadioBench');
    const kinds = bench.circuit.parts.map((p) => p.kind);
    assert.equal(kinds.filter((k) => k === 'nrf24l01').length, 3, 'three real radio parts');
    assert.ok(kinds.includes('mcu'), 'MCU owns the SPI/CE/IRQ pins');

    bench.configureRx('RX', { channel: 76, address: ADDR_A, pipe: 1, payloadWidth: 5 });
    bench.configureRx('OTHER', { channel: 76, address: ADDR_B, pipe: 1, payloadWidth: 5 });
    bench.configureTx('TX', { channel: 76, address: ADDR_A, autoAck: true, retries: 4 });

    const payload = [...'HELLO'].map((c) => c.charCodeAt(0));
    const tx = bench.transmit('TX', payload);
    assert.equal(tx.txDs, true, 'sender got hardware TX_DS');
    assert.equal(tx.maxRt, false, 'auto-ack succeeded');
    assert.equal(tx.retries, 0, 'no retries were needed');

    const rxStatus = bench.readStatus('RX');
    assert.equal(rxStatus.rxDr, true, 'addressed receiver has RX_DR');
    assert.equal(rxStatus.pipe, 1, 'payload arrived on pipe 1');
    assert.equal(bench.irqActive('RX'), true, 'RX IRQ is asserted active-low');
    assert.equal(ascii(bench.readPayload('RX', 5)), 'HELLO');

    const ignored = bench.readStatus('OTHER');
    assert.equal(ignored.rxDr, false, 'other address does not receive the packet');
    assert.equal(bench.irqActive('OTHER'), false);
    assert.equal(bench.receivePayload('OTHER', 5), null);

    bench.clearFlags('RX', 0x40);
    assert.equal(bench.irqActive('RX'), false, 'write-1-to-clear releases RX IRQ');
  } finally {
    bench.dispose();
  }
});

test('LAB-16: a missing receiver produces bounded SETUP_RETR retries and recovers', () => {
  const bench = createLab16PacketRadioBench({ radioIds: ['TX', 'RX', 'OTHER'], channel: 76 });
  try {
    bench.configureRx('RX', { channel: 76, address: ADDR_A, pipe: 1, payloadWidth: 5, listening: false });
    bench.configureRx('OTHER', { channel: 76, address: ADDR_B, pipe: 1, payloadWidth: 5 });
    bench.configureTx('TX', { channel: 76, address: ADDR_A, autoAck: true, retries: 3, retryDelay: 1 });

    const dropped = bench.transmit('TX', [1, 2, 3, 4, 5]);
    assert.equal(dropped.maxRt, true, 'no acknowledgement -> MAX_RT');
    assert.equal(dropped.txDs, false, 'TX_DS is not set on a missed packet');
    assert.equal(dropped.retries, 3, 'ARC_CNT equals the programmed SETUP_RETR retry bound');
    assert.equal(dropped.lostPackets, 1, 'PLOS_CNT records one lost packet');
    assert.equal(bench.readStatus('RX').rxDr, false, 'a muted receiver did not accept the frame');
    assert.equal(bench.readStatus('OTHER').rxDr, false, 'a different address ignored the frame');

    bench.setCe('RX', true);
    bench.clearFlags('TX', 0x70);
    const recovered = bench.transmit('TX', [6, 7, 8, 9, 10]);
    assert.equal(recovered.txDs, true, 'receiver back on air acknowledges');
    assert.equal(recovered.maxRt, false);
    assert.deepEqual(bench.receivePayload('RX', 5), [6, 7, 8, 9, 10]);
    assert.equal(bench.readStatus('OTHER').rxDr, false, 'non-destination stays silent');
  } finally {
    bench.dispose();
  }
});

test('LAB-16: channel tuning keeps a different RF channel out of the link', () => {
  const bench = createLab16PacketRadioBench({ radioIds: ['TX', 'RX'], channel: 76 });
  try {
    bench.configureRx('RX', { channel: 42, address: ADDR_A, pipe: 1, payloadWidth: 5 });
    bench.configureTx('TX', { channel: 76, address: ADDR_A, autoAck: true, retries: 2 });
    const tx = bench.transmit('TX', [0xde, 0xad, 0xbe, 0xef]);
    assert.equal(tx.maxRt, true, 'different RF channel never acknowledges');
    assert.equal(tx.retries, 2);
    assert.equal(bench.readStatus('RX').rxDr, false, 'nothing arrived on channel 42');
    assert.equal(bench.irqActive('RX'), false, 'RX IRQ stays quiet');
    const fifo = bench.readReg('RX', 0x17)[0];
    assert.equal(fifo & 0x01, 0x01, 'RX FIFO reports empty (FIFO_STATUS.RX_EMPTY)');
  } finally {
    bench.dispose();
  }
});
