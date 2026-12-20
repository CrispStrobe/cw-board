// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BoardImpl } from '../src/board.js';
import { NetlistBuilder } from '../src/builder.js';
import { createRemoteControl, JSONRPC_VERSION, RPC_ERROR } from '../src/rcontrol.js';
import { parseVcd } from '../src/vcd.js';

function makeBenchBoard() {
  const board = new BoardImpl(5.0);
  const { parts, nets } = new NetlistBuilder()
    .vcc('V1')
    .gnd('G1')
    .mcu('MCU', ['P1.0', 'P1.1', 'A0'])
    .resistor('R1', 330)
    .led('LED1', 2.0, 'red')
    .vsource('VIN', 1.25)
    .wire('MCU.P1.0', 'R1.a')
    .wire('R1.b', 'LED1.anode')
    .wire('LED1.cathode', 'G1.gnd')
    .wire('VIN.pos', 'MCU.A0')
    .wire('VIN.neg', 'G1.gnd')
    .build();
  board.setNetlist(parts, nets);
  return board;
}

describe('HIL-RCONTROL: JSON-RPC 2.0 board/pin/sim/vcd/preflight API', () => {
  test('board.info and pin.list report architecture, time, and pins', async () => {
    const board = makeBenchBoard();
    const rc = createRemoteControl(board, { architecture: 'avr-atmega328p', clockHz: 16_000_000 });

    const infoRes = await rc.handleRequest({ jsonrpc: '2.0', id: 1, method: 'board.info' });
    assert.equal(infoRes.jsonrpc, JSONRPC_VERSION);
    assert.equal(infoRes.id, 1);
    assert.equal(infoRes.result.architecture, 'avr-atmega328p');
    assert.equal(infoRes.result.timeNs, 0);
    assert.equal(infoRes.result.vcc, 5.0);
    assert.equal(infoRes.result.powered, true);
    assert.deepEqual(infoRes.result.pins, ['P1.0', 'P1.1', 'A0']);

    const listRes = await rc.handleRequest({ jsonrpc: '2.0', id: 2, method: 'pin.list' });
    assert.equal(listRes.result.pins.length, 3);
    const a0 = listRes.result.pins.find(p => p.pin === 'A0');
    assert.ok(Math.abs(a0.voltage - 1.25) < 0.05, `expected A0 near 1.25V, got ${a0.voltage}`);
  });

  test('pin.write and pin.read drive digital and analog stimulus and update the board', async () => {
    const board = makeBenchBoard();
    const rc = createRemoteControl(board, { clockHz: 16_000_000 });

    // Drive digital HIGH on P1.0 -> lights LED1 through R1
    const wHigh = await rc.handleRequest({
      jsonrpc: '2.0',
      id: 'w1',
      method: 'pin.write',
      params: { pin: 'P1.0', value: 1, mode: 'pushpull' },
    });
    assert.equal(wHigh.result.digital, 1);
    assert.ok(wHigh.result.voltage > 4.0);

    const rHigh = await rc.handleRequest({
      jsonrpc: '2.0',
      id: 'r1',
      method: 'pin.read',
      params: { pin: 'P1.0' },
    });
    assert.equal(rHigh.result.digital, 1);
    assert.ok(board.ledBrightnessNow('LED1') > 0.2, 'LED1 should illuminate when P1.0 is HIGH');

    // Drive analog voltage on A0 (updates connected vsource VIN in MNA)
    const wAnalog = await rc.handleRequest({
      jsonrpc: '2.0',
      id: 'w2',
      method: 'pin.write',
      params: { pin: 'A0', voltage: 3.3 },
    });
    assert.ok(Math.abs(wAnalog.result.voltage - 3.3) < 0.05);

    const rAnalog = await rc.handleRequest({
      jsonrpc: '2.0',
      id: 'r2',
      method: 'pin.read',
      params: { pin: 'A0' },
    });
    assert.ok(Math.abs(rAnalog.result.voltage - 3.3) < 0.05);
    assert.equal(rAnalog.result.digital, 1);

    // Drive analog stimulus on a pin with no vsource (fallback analog override)
    const wOverride = await rc.handleRequest({
      jsonrpc: '2.0',
      id: 'w3',
      method: 'pin.write',
      params: { pin: 'P1.1', voltage: 2.15 },
    });
    assert.equal(wOverride.result.mode, 'analog');
    assert.equal(wOverride.result.voltage, 2.15);
  });

  test('sim.step advances simulation by cycles or microseconds and invokes onStep', async () => {
    const board = makeBenchBoard();
    const stepLog = [];
    const rc = createRemoteControl(board, {
      clockHz: 16_000_000,
      onStep: (deltaNs) => { stepLog.push(deltaNs); },
    });

    // 16 cycles at 16 MHz = 1000 ns = 1 us
    const step1 = await rc.handleRequest({
      jsonrpc: '2.0',
      id: 10,
      method: 'sim.step',
      params: { cycles: 16 },
    });
    assert.equal(step1.result.deltaNs, 1000);
    assert.equal(step1.result.timeNs, 1000);
    assert.equal(step1.result.timeUs, 1);
    assert.equal(step1.result.cycles, 16);

    // Advance by 50 us = 50,000 ns
    const step2 = await rc.handleRequest({
      jsonrpc: '2.0',
      id: 11,
      method: 'sim.step',
      params: { us: 50 },
    });
    assert.equal(step2.result.deltaNs, 50_000);
    assert.equal(step2.result.timeNs, 51_000);
    assert.deepEqual(stepLog, [1000n, 50_000n]);
  });

  test('vcd.snapshot exports valid IEEE-1364 VCD parseable by parseVcd()', async () => {
    const board = makeBenchBoard();
    const rc = createRemoteControl(board, { clockHz: 1_000_000, vcdScope: 'hil_bench' });

    await rc.handleRequest({ jsonrpc: '2.0', id: 1, method: 'pin.write', params: { pin: 'P1.0', value: 0 } });
    await rc.handleRequest({ jsonrpc: '2.0', id: 2, method: 'sim.step', params: { us: 10 } });
    await rc.handleRequest({ jsonrpc: '2.0', id: 3, method: 'pin.write', params: { pin: 'P1.0', value: 1 } });
    await rc.handleRequest({ jsonrpc: '2.0', id: 4, method: 'pin.write', params: { pin: 'A0', voltage: 2.5 } });
    await rc.handleRequest({ jsonrpc: '2.0', id: 5, method: 'sim.step', params: { us: 20 } });
    await rc.handleRequest({ jsonrpc: '2.0', id: 6, method: 'pin.write', params: { pin: 'P1.0', value: 0 } });

    const snap = await rc.handleRequest({
      jsonrpc: '2.0',
      id: 7,
      method: 'vcd.snapshot',
      params: { pins: ['P1.0', 'A0'] },
    });
    assert.equal(snap.result.timescale, '1ns');
    assert.ok(snap.result.signalCount >= 2);
    assert.ok(snap.result.eventCount >= 3);
    assert.match(snap.result.vcd, /\$scope module hil_bench \$end/);

    const parsed = parseVcd(snap.result.vcd);
    const p10Samples = parsed.samples.filter(s => s.name === 'P1.0');
    assert.deepEqual(
      p10Samples.map(s => [s.timeNs, s.value]),
      [[0, 0], [10_000, 1], [30_000, 0]],
    );
    const a0Real = parsed.samples.find(s => s.name === 'A0_v');
    assert.ok(a0Real, 'expected analog real channel A0_v in VCD');
    assert.ok(Math.abs(a0Real.value - 2.5) < 0.05);
  });

  test('preflight.check runs circuit preflight on board or supplied circuit', async () => {
    const board = makeBenchBoard();
    const rc = createRemoteControl(board);

    const okRes = await rc.handleRequest({ jsonrpc: '2.0', id: 1, method: 'preflight.check' });
    assert.equal(okRes.result.ok, true);
    assert.equal(okRes.result.errorCount, 0);

    // Check a faulty circuit passed explicitly
    const badCircuit = new NetlistBuilder()
      .vcc('V1')
      .gnd('G1')
      .led('D_BAD')
      .wire('V1.vcc', 'D_BAD.anode')
      .wire('D_BAD.cathode', 'G1.gnd')
      .build();

    const badRes = await rc.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'preflight.check',
      params: { circuit: badCircuit },
    });
    assert.equal(badRes.result.ok, false);
    assert.equal(badRes.result.errorCount, 1);
    assert.equal(badRes.result.diagnostics[0].code, 'LED_NO_CURRENT_LIMIT');
  });

  test('handleLine NDJSON streaming helper, notifications, batches, and JSON-RPC error codes', async () => {
    const board = makeBenchBoard();
    const rc = createRemoteControl(board);

    // Blank lines ignored
    assert.equal(await rc.handleLine('   \n'), null);

    // Parse error on malformed JSON
    const parseErr = JSON.parse(await rc.handleLine('{bad json'));
    assert.equal(parseErr.error.code, RPC_ERROR.PARSE_ERROR);
    assert.equal(parseErr.id, null);

    // Notification (no id) executes side effect and returns null
    const notif = await rc.handleLine(JSON.stringify({
      jsonrpc: '2.0',
      method: 'pin.write',
      params: { pin: 'P1.0', value: 1 },
    }));
    assert.equal(notif, null);
    assert.equal(board.readPin('P1.0'), 1);

    // Unknown method
    const unknown = JSON.parse(await rc.handleLine(JSON.stringify({
      jsonrpc: '2.0',
      id: 0,
      method: 'no.such.method',
    })));
    assert.equal(unknown.id, 0);
    assert.equal(unknown.error.code, RPC_ERROR.METHOD_NOT_FOUND);

    // Invalid params
    const badParams = await rc.handleRequest({
      jsonrpc: '2.0',
      id: 99,
      method: 'sim.step',
      params: { cycles: -5 },
    });
    assert.equal(badParams.error.code, RPC_ERROR.INVALID_PARAMS);

    // Batch request mixing request + notification
    const batchOut = await rc.handleRequest([
      { jsonrpc: '2.0', id: 'a', method: 'pin.read', params: { pin: 'P1.0' } },
      { jsonrpc: '2.0', method: 'sim.step', params: { us: 5 } },
      { jsonrpc: '2.0', id: 'b', method: 'board.info' },
    ]);
    assert.equal(Array.isArray(batchOut), true);
    assert.equal(batchOut.length, 2);
    assert.equal(batchOut[0].id, 'a');
    assert.equal(batchOut[0].result.digital, 1);
    assert.equal(batchOut[1].id, 'b');
    assert.equal(batchOut[1].result.timeUs, 5);
  });
});
