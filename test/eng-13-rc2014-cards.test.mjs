// ENG-13 · RC2014-style card bus.
//
// Composes clock, Z80, ROM, RAM, MC6850 ACIA and swappable 74HC244 input /
// 74HC374 output cards through the existing Z80 extractor, machine and board
// adapter. Card order is permuted to prove composition is order-independent.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractZ80Machine } from '../src/z80-extract.js';
import { Z80Machine } from '../src/z80-machine.js';
import { createZ80Adapter } from '../src/z80-adapter.js';
import { BoardImpl } from '../src/board.js';
import { registerAllDevices } from '../src/register-all.js';
import { composeRc2014Circuit, circuitToNetlist, RC2014_CARD_NAMES } from '../src/rc2014-cards.js';

registerAllDevices();

const ORDER_A = ['clock', 'cpu', 'rom', 'ram', 'acia', 'input', 'output'];
const ORDER_B = ['output', 'input', 'acia', 'ram', 'rom', 'cpu', 'clock'];

const SERIAL_ECHO_ROM = Uint8Array.from([
  0x3e, 0x03, 0xd3, 0x80,       // LD A,3 / OUT ($80),A   master reset
  0x3e, 0x02, 0xd3, 0x80,       // LD A,2 / OUT ($80),A   ÷64
  0x21, 0x1f, 0x00,             // LD HL,msg
  0x7e, 0xb7, 0x28, 0x05,       // loop: LD A,(HL) / OR A / JR Z,echo
  0xd3, 0x81, 0x23, 0x18, 0xf7, // OUT ($81),A / INC HL / JR loop
  0xdb, 0x80, 0x0f, 0x30, 0xfb, // echo: IN A,($80) / RRCA / JR NC,echo
  0xdb, 0x81, 0xd3, 0x81,       // IN A,($81) / OUT ($81),A
  0x18, 0xf5,                    // JR echo
  0x5a, 0x38, 0x30, 0x21, 0x00, // "Z80!",0
]);

const SWITCH_TO_LED_ROM = Uint8Array.from([
  0xdb, 0x00, // IN A,($00)
  0xd3, 0x00, // OUT ($00),A
  0x18, 0xfa, // JR -6
]);

const READ_ONCE_ROM = Uint8Array.from([
  0xdb, 0x00, // IN A,($00)
  0xd3, 0x00, // OUT ($00),A
  0x76,       // HALT
]);

function litByte(board) {
  let value = 0;
  for (let i = 0; i < 8; i++) {
    if (board.ledBrightness(`led${i}`) > 0.5) value |= 1 << i;
  }
  return value;
}

function boardFor(circuit) {
  // The adapter drives simulated time directly; the board copy omits the
  // 4 MHz clock waveform source so the transient solver does not step every
  // edge for 40 ms of wall-clock LED averaging.
  const parts = circuit.parts.filter((p) => p.id !== 'clk1');
  const wires = circuit.wires.filter((w) => w.from !== 'clk1' && w.to !== 'clk1');
  const { nets } = circuitToNetlist({ parts, wires });
  const board = new BoardImpl(5.0);
  board.setNetlist(parts, nets);
  board.setPower(true);
  return board;
}

function runSwitchToLed(circuit, initialValue, nextValue) {
  const extraction = extractZ80Machine(circuit);
  assert.ok(extraction.ok, extraction.reasons.join('; '));
  const board = boardFor(circuit);
  const adapter = createZ80Adapter({
    config: {
      clockHz: circuit.clockHz,
      regions: extraction.regions,
      ports: extraction.ports,
    },
    rom: SWITCH_TO_LED_ROM,
  });
  adapter.attachBoard(board);
  const settle = () => { for (let k = 0; k < 20; k++) adapter.advanceNs(2_000_000); };
  settle();
  assert.equal(litByte(board), initialValue, 'DIP switches mirror to LEDs');
  board.partMap.get('dip_lo').params.switches = nextValue & 0xf;
  board.partMap.get('dip_hi').params.switches = (nextValue >> 4) & 0xf;
  settle();
  assert.equal(litByte(board), nextValue, 'flipped switches mirror to LEDs');
  return extraction;
}

describe('ENG-13 — RC2014-style cards', () => {
  it('serial echo works in two card orders through the extracted ACIA port', () => {
    for (const order of [ORDER_A, ORDER_B]) {
      const circuit = composeRc2014Circuit({ order, clockHz: 4_000_000 });
      assert.deepEqual(circuit.order, order);
      const extracted = extractZ80Machine(circuit);
      assert.ok(extracted.ok, `${order.join(',')}: ${extracted.reasons.join('; ')}`);
      const acia = extracted.ports.find((p) => p.kind === 'acia6850');
      const input = extracted.ports.find((p) => p.kind === 'buffer');
      const output = extracted.ports.find((p) => p.kind === 'latch');
      assert.equal(acia.name, 'acia1');
      assert.equal(acia.at, 0x80);
      assert.equal(input.name, 'in1');
      assert.equal(input.at, 0x00);
      assert.equal(output.name, 'out1');
      assert.equal(output.at, 0x00);
      // IN buffer and OUT latch share the same decoded port range by direction.
      assert.equal(input.selectMask, output.selectMask);

      let out = '';
      const machine = new Z80Machine({
        clockHz: circuit.clockHz, regions: extracted.regions, ports: extracted.ports,
      }, { onSerial: (b) => { out += String.fromCharCode(b); } });
      machine.load(SERIAL_ECHO_ROM, 0);
      machine.advanceToMs(5);
      assert.equal(out, 'Z80!', `${order.join(',')}: boot serial`);
      machine.chips.acia1.rxPush(0x41);
      machine.advanceToMs(machine.tMs + 2);
      assert.equal(out, 'Z80!A', `${order.join(',')}: echoed RX to TX`);
    }
  });

  it('switch-to-LED transfer works in two card orders', () => {
    for (const order of [ORDER_A, ORDER_B]) {
      const circuit = composeRc2014Circuit({ order, switches: 0x05, clockHz: 4_000_000 });
      const extraction = runSwitchToLed(circuit, 0x05, 0xa5);
      assert.ok(extraction.ok);
    }
  });

  it('refuses overlapping output enables on the same decoded port', () => {
    const circuit = composeRc2014Circuit({ order: ORDER_A, duplicateOutput: true });
    const result = extractZ80Machine(circuit);
    assert.equal(result.ok, false);
    assert.match(result.reasons.join('; '), /contention/i);
    assert.match(result.reasons.join('; '), /out1/);
    assert.match(result.reasons.join('; '), /out2/);
  });

  it('removing the input card changes the guest read', () => {
    const withInput = composeRc2014Circuit({
      order: ORDER_A, switches: 0x25, clockHz: 4_000_000,
    });
    const boardA = boardFor(withInput);
    const extractA = extractZ80Machine(withInput);
    assert.ok(extractA.ok, extractA.reasons.join('; '));
    const adapterA = createZ80Adapter({
      config: { clockHz: withInput.clockHz, regions: extractA.regions, ports: extractA.ports },
      rom: READ_ONCE_ROM,
    });
    adapterA.attachBoard(boardA);
    for (let k = 0; k < 20; k++) adapterA.advanceNs(2_000_000);
    assert.equal(litByte(boardA), 0x25, 'input card supplies the DIP byte');

    const withoutInput = composeRc2014Circuit({
      order: ORDER_A.filter((n) => n !== 'input'),
      switches: 0x25,
      includeInput: false,
      clockHz: 4_000_000,
    });
    assert.ok(!withoutInput.parts.some((p) => p.id === 'in1'));
    const extractB = extractZ80Machine(withoutInput);
    assert.ok(extractB.ok, extractB.reasons.join('; '));
    assert.ok(!extractB.ports.some((p) => p.kind === 'buffer'));
    const boardB = boardFor(withoutInput);
    const adapterB = createZ80Adapter({
      config: { clockHz: withoutInput.clockHz, regions: extractB.regions, ports: extractB.ports },
      rom: READ_ONCE_ROM,
    });
    adapterB.attachBoard(boardB);
    for (let k = 0; k < 20; k++) adapterB.advanceNs(2_000_000);
    assert.equal(litByte(boardB), 0xff, 'missing input card floats the data bus high');
    assert.notEqual(litByte(boardB), 0x25, 'guest read changed when the input card was removed');
  });
});
