// SPDX-License-Identifier: MPL-2.0
// BOARDS-32: STM32F103 Blue Pill, ESP32-DevKitC and ESP32-C3-DevKitC board
// models and their LabWired heavy-tier descriptors/bridge fixtures.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { registerAllDevices } from '../src/register-all.js';
import { getDevice } from '../src/devices.js';
import { LABWIRED_CATALOG } from '../src/labwired-catalog.js';
import {
  LABWIRED_CHIPS, STM32F103, STM32F103_CHIP_YAML, STM32F103_LABWIRED_PINS,
  ESP32_DEVKIT, ESP32_DEVKIT_LABWIRED_PINS,
  ESP32C3_DEVKIT, ESP32C3_DEVKIT_LABWIRED_PINS,
} from '../src/labwired-chips.js';
import { buildLabwiredSystem, labwiredAdapterOptionsFor } from '../src/labwired-bridge.js';
import { createLabwiredAdapter, chipArch } from '../src/labwired-adapter.js';

registerAllDevices();

const net = (id, ...members) => ({
  id,
  terminals: members.map((m) => {
    const i = m.indexOf('.');
    return { part: m.slice(0, i), terminal: m.slice(i + 1) };
  }),
});

function ledOnPad(kind, pad, gnd) {
  const board = new BoardImpl(5.0);
  board.setNetlist(
    [
      { id: 'U1', kind, params: {}, terminals: [pad, gnd] },
      { id: 'R1', kind: 'resistor', params: { ohms: 220 }, terminals: ['a', 'b'] },
      { id: 'LED1', kind: 'led', params: { vForward: 2.0 }, terminals: ['anode', 'cathode'] },
    ],
    [
      net('n_pin', `U1.${pad}`, 'R1.a'),
      net('n_mid', 'R1.b', 'LED1.anode'),
      net('n_gnd', 'LED1.cathode', `U1.${gnd}`),
    ],
  );
  return board;
}

const BOARDS = [
  { kind: 'stm32f103', pad: 'pa0', gnd: 'gnd', v3: '3v3', clockHz: 72_000_000 },
  { kind: 'esp32_devkit', pad: 'gpio2', gnd: 'gnd', v3: '3v3', clockHz: 240_000_000 },
  { kind: 'esp32c3_devkit', pad: 'gpio3', gnd: 'gnd', v3: '3v3', clockHz: 160_000_000 },
];

describe('BOARDS-32 registered board models', () => {
  it('aliases resolve to pin-complete 3.3 V MCU board surfaces', () => {
    for (const [kind, pins] of [
      ['stm32f103', ['pa0', 'pa15', 'pb0', 'pb15', 'pc13', '3v3', '5v', 'gnd', 'vbat', 'nrst']],
      ['blue_pill', ['pa0', 'pc13', '3v3', 'gnd']],
      ['esp32_devkit', ['gpio0', 'gpio2', 'gpio39', '3v3', '5v', 'gnd', 'en']],
      ['esp32_devkitc', ['gpio2', 'gpio33', '3v3', 'gnd']],
      ['esp32c3_devkit', ['gpio0', 'gpio10', 'gpio18', 'gpio21', '3v3', '5v', 'gnd', 'en']],
      ['esp32c3', ['gpio2', 'gpio8', 'gpio18', '3v3', 'gnd']],
    ]) {
      const model = getDevice(kind);
      assert.ok(model, `${kind} registered`);
      for (const p of pins) assert.ok(model.terminals.includes(p), `${kind} terminal ${p}`);
      assert.equal(model.vcc, 3.3);
      assert.equal(model.gpioFollowsPinStates, true);
    }
  });

  it('drives wired LEDs at 3.3 V from a GPIO pad and sources the 3V3/GND rails', () => {
    for (const { kind, pad, gnd } of BOARDS) {
      const board = ledOnPad(kind, pad, gnd);
      board.setPin(pad, 'pushpull', true);
      const vPin = board.nodeVoltage('n_pin');
      const vMid = board.nodeVoltage('n_mid');
      const mA = (vPin - vMid) / 220 * 1000;
      assert.ok(mA > 4 && mA < 7, `${kind}.${pad}: ${mA.toFixed(3)} mA`);
      assert.ok(Math.abs(vPin - (3.3 - 0.025 * mA)) < 0.005, `${kind}.${pad} ${vPin} V`);
      assert.ok(board.ledBrightness('LED1') > 0.1);
      board.setPin(pad, 'pushpull', false);
      assert.equal(board.ledBrightness('LED1'), 0);

      const rails = new BoardImpl(5.0);
      rails.setNetlist([
        { id: 'U1', kind, params: {}, terminals: ['3v3', 'gnd'] },
        { id: 'R1', kind: 'resistor', params: { ohms: 1000 }, terminals: ['a', 'b'] },
      ], [
        net('n3', 'U1.3v3', 'R1.a'),
        net('ng', 'R1.b', 'U1.gnd'),
      ]);
      assert.ok(Math.abs(rails.nodeVoltage('n3') - 3.3) < 0.02, `${kind} 3V3 rail`);
      assert.ok(Math.abs(rails.nodeVoltage('ng')) < 0.02, `${kind} GND rail`);
    }
  });
});

describe('BOARDS-32 LabWired descriptors & bridge', () => {
  it('uses the pinned catalog YAML and declares every GPIO port in the descriptor', () => {
    assert.equal(STM32F103_CHIP_YAML, LABWIRED_CATALOG.stm32f103.chipYaml);
    assert.equal(STM32F103.clockHz, 72_000_000);
    assert.equal(chipArch(STM32F103.chipYaml), 'arm');
    assert.deepEqual(STM32F103_LABWIRED_PINS.PA0, { peripheral: 'gpioa', pin: 0 });
    assert.deepEqual(STM32F103_LABWIRED_PINS.PB15, { peripheral: 'gpiob', pin: 15 });
    assert.deepEqual(STM32F103_LABWIRED_PINS.PC13, { peripheral: 'gpioc', pin: 13 });
    for (const [pin, def] of Object.entries(STM32F103_LABWIRED_PINS)) {
      assert.match(STM32F103_CHIP_YAML, new RegExp(`id: "?${def.peripheral}"?\\b`), pin);
    }
    assert.equal(LABWIRED_CHIPS.stm32f103, STM32F103);
    assert.equal(LABWIRED_CHIPS.blue_pill, STM32F103);

    assert.equal(ESP32C3_DEVKIT.chipYaml, LABWIRED_CATALOG.esp32c3.chipYaml);
    assert.equal(ESP32C3_DEVKIT.clockHz, 160_000_000);
    assert.equal(chipArch(ESP32C3_DEVKIT.chipYaml), 'riscv');
    assert.deepEqual(ESP32C3_DEVKIT_LABWIRED_PINS.gpio2, { peripheral: 'gpio', pin: 2 });
    assert.deepEqual(ESP32C3_DEVKIT_LABWIRED_PINS.gpio21, { peripheral: 'gpio', pin: 21 });
    for (const n of [11, 12, 13, 14, 15, 16, 17]) {
      assert.equal(ESP32C3_DEVKIT_LABWIRED_PINS[`gpio${n}`], undefined, `gpio${n} absent on C3`);
    }
    assert.equal(LABWIRED_CHIPS.esp32c3, ESP32C3_DEVKIT);
    assert.equal(LABWIRED_CHIPS.esp32c3_devkit, ESP32C3_DEVKIT);

    assert.equal(LABWIRED_CHIPS.esp32, ESP32_DEVKIT);
    assert.equal(ESP32_DEVKIT.chipYaml, LABWIRED_CATALOG.esp32.chipYaml);
    assert.deepEqual(ESP32_DEVKIT_LABWIRED_PINS.gpio2, { peripheral: 'gpio', pin: 2 });
  });

  const fixtures = [
    {
      kind: 'stm32f103', chipKind: 'stm32f103', mcu: 'U1',
      blinkPad: 'pa0', uart: ['pa9', 'pa10'], i2c: ['pb6', 'pb7'],
      mcuTerminals: ['pa0', 'pa9', 'pa10', 'pb6', 'pb7'],
    },
    {
      kind: 'esp32_devkit', chipKind: 'esp32_devkit', mcu: 'U1',
      blinkPad: 'gpio2', uart: ['gpio1', 'gpio3'], i2c: ['gpio21', 'gpio22'],
      mcuTerminals: ['gpio2', 'gpio1', 'gpio3', 'gpio21', 'gpio22'],
    },
    {
      kind: 'esp32c3_devkit', chipKind: 'esp32c3_devkit', mcu: 'U1',
      blinkPad: 'gpio3', uart: ['gpio20', 'gpio21'], i2c: ['gpio8', 'gpio9'],
      mcuTerminals: ['gpio3', 'gpio20', 'gpio21', 'gpio8', 'gpio9'],
    },
  ];

  for (const f of fixtures) {
    it(`${f.kind}: blink/UART/I2C fixtures project to the heavy-tier manifest with no refusals`, () => {
      // blink: pad -> 220R -> LED -> ground rail
      const blink = {
        parts: [
          { id: 'U1', kind: f.kind, params: {}, terminals: f.mcuTerminals },
          { id: 'R1', kind: 'resistor', params: { ohms: 220 }, terminals: ['a', 'b'] },
          { id: 'LED1', kind: 'led', params: {}, terminals: ['anode', 'cathode'] },
          { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
        ],
        nets: [
          net('sig', `U1.${f.blinkPad}`, 'R1.a'),
          net('mid', 'R1.b', 'LED1.anode'),
          net('gnd', 'LED1.cathode', 'GND.gnd', `U1.${f.blinkPad}`),
        ],
      };
      const built = buildLabwiredSystem({ netlist: blink, chipKind: f.chipKind });
      assert.equal(built.ok, true, JSON.stringify(built.refusals));
      assert.deepEqual(built.refusals, []);
      assert.equal(built.chipYaml, LABWIRED_CHIPS[f.chipKind].chipYaml);
      assert.equal(built.clockHz, LABWIRED_CHIPS[f.chipKind].clockHz);
      assert.ok(built.chipYaml.includes(f.kind.includes('stm32') ? 'arch: "arm"' : 'arch: '));
      assert.ok(built.systemYaml.includes('board_io:'));
      const out = built.bindings.filter((b) => b.signal === 'output');
      assert.ok(out.some((b) => b.id === 'LED1' && b.kind === 'led'), 'LED1 output binding');
      assert.ok(built.attachments.some((a) => a.role === 'indicator'));

      // UART + I2C sensor fixture: both are digital pad attachments, all pins bound.
      const uartI2c = {
        parts: [
          { id: 'U1', kind: f.kind, params: {}, terminals: f.mcuTerminals },
          { id: 'SENSOR', kind: 'sht3x', params: {}, terminals: ['vcc', 'gnd', 'sda', 'scl', 'addr', 'nreset', 'alert'] },
          { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
          { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
        ],
        nets: [
          net('tx', `U1.${f.uart[0]}`),
          net('rx', `U1.${f.uart[1]}`),
          net('sda', `U1.${f.i2c[0]}`, 'SENSOR.sda'),
          net('scl', `U1.${f.i2c[1]}`, 'SENSOR.scl'),
          net('vcc', 'SENSOR.vcc', 'VCC.vcc'),
          net('gnd', 'SENSOR.gnd', 'GND.gnd'),
        ],
      };
      const bridge = buildLabwiredSystem({ netlist: uartI2c, chipKind: f.chipKind });
      assert.equal(bridge.ok, true, JSON.stringify(bridge.refusals));
      assert.deepEqual(bridge.refusals, []);
      for (const pad of [...f.uart, ...f.i2c]) {
        const header = Object.keys(LABWIRED_CHIPS[f.chipKind].pins)
          .find((k) => k.toLowerCase() === pad.toLowerCase());
        assert.ok(header, `${pad} is a known header pin`);
        assert.ok(bridge.attachments.some((a) => a.pin === header), `${pad} attached`);
      }
      // Options are ready for the adapter and keep the chip architecture.
      const opts = labwiredAdapterOptionsFor({ netlist: blink, chipKind: f.chipKind, firmware: Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1, 0, ...new Array(44).fill(0)]) });
      assert.equal(opts.clockHz, LABWIRED_CHIPS[f.chipKind].clockHz);
      assert.equal(chipArch(opts.chipYaml),
        f.kind.includes('stm32') ? 'arm' : f.kind.includes('esp32c3') ? 'riscv' : 'xtensa-lx6');
    });
  }

  it('createLabwiredAdapter constructs a WasmSimulator for the STM32F103 and ESP32-C3 manifests', () => {
    const elf = Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1, 0, ...new Array(44).fill(0)]);
    for (const f of fixtures.slice(0, 1).concat(fixtures.slice(2))) {
      const built = [];
      const wasm = {
        WasmSimulator: {
          new_from_config: (sys, chip, fw) => {
            built.push({ sys, chip, fw });
            return {
              get_pc: () => 0, step_single() {}, step_batch() {},
              read_logic_edges: () => ({ cursor: 0, dropped: 0, nowCycle: 0, edges: [] }),
              watch_logic_signals: () => [], get_register_names: () => [],
            };
          },
        },
      };
      const opts = labwiredAdapterOptionsFor({
        netlist: {
          parts: [{ id: 'U1', kind: f.kind, params: {}, terminals: f.mcuTerminals }],
          nets: [{ id: 'tx', terminals: [{ part: 'U1', terminal: f.uart[0] }] }],
        },
        chipKind: f.chipKind,
        firmware: elf,
      });
      const adapter = createLabwiredAdapter({ wasm, ...opts });
      assert.equal(built.length, 1);
      assert.equal(built[0].chip, LABWIRED_CHIPS[f.chipKind].chipYaml);
      assert.ok(built[0].sys.includes('board_io:'));
      adapter.resetToProgram();
      assert.equal(built.length, 2, 'reset rebuilds the machine');
    }
  });
});
