// Gate: every bench advertised as a real BoardImpl lab must export a factory
// from src/index.js, produce a BoardImpl with the named hardware parts, and
// carry a JSON-loadable circuit.  Behavioral-only JS oracles do not satisfy
// this gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as index from '../src/index.js';
import { BoardImpl } from '../src/board.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REQUIRED = {
  'LAB-16': { factory: 'createLab16PacketRadioBench', kinds: ['nrf24l01', 'mcu'] },
  'LAB-19': { factory: 'createLab19CompactFlashBench', kinds: ['compactflash8', 'mcu'] },
  'LAB-25': { factory: 'createLab25FirstOrderBench', kinds: ['opamp', 'resistor', 'capacitor'] },
  'LAB-26': { factory: 'createLab26HarmonicOscillatorBench', kinds: ['opamp', 'resistor', 'capacitor'] },
  'LAB-28': { factory: 'createLab28MotorSpeedBench', kinds: ['dc_motor_encoder', 'h_bridge', 'switch', 'resistor', 'mcu'] },
  'LAB-29': { factory: 'createLab29PidThermalBench', kinds: ['tmp36', 'resistor', 'vsource'] },
  'LAB-30': { factory: 'createLab30PlcBench', kinds: ['switch', 'relay', 'led', 'vsource'] },
  'LAB-31': { factory: 'createLab31CncStepperBench', kinds: ['stepper', 'h_bridge', 'switch', 'mcu'] },
  'LAB-32': { factory: 'createLab32LineFollowerBench', kinds: ['lm393', '74hc32', 'h_bridge', 'dc_motor'] },
};

test('LAB gate: real-board factories are exported and each builds a loadable BoardImpl bench', () => {
  for (const [lab, spec] of Object.entries(REQUIRED)) {
    assert.equal(typeof index[spec.factory], 'function', `${lab} factory exported from src/index.js`);
    assert.equal(index.REAL_LAB_BENCHES[lab].factory, spec.factory);
    const bench = index[spec.factory]();
    try {
      assert.ok(bench.board instanceof BoardImpl, `${lab} uses BoardImpl`);
      const kinds = new Set(bench.circuit.parts.map((p) => p.kind));
      for (const kind of spec.kinds) {
        assert.ok(kinds.has(kind), `${lab} circuit contains ${kind}`);
      }
      const fixture = JSON.parse(JSON.stringify(bench.circuit));
      assert.equal(fixture.vcc, bench.circuit.vcc);
      assert.ok(Array.isArray(fixture.parts) && Array.isArray(fixture.nets));
      const loaded = new BoardImpl(fixture.vcc);
      assert.doesNotThrow(() => loaded.setNetlist(fixture.parts, fixture.nets),
        `${lab} circuit fixture loads into a fresh BoardImpl`);
    } finally {
      if (typeof bench.dispose === 'function') bench.dispose();
    }
  }
  assert.equal(index.REAL_LAB_BENCHES['LAB-16'].hardware.includes('air.js'), true);
  assert.equal(index.REAL_LAB_BENCHES['LAB-19'].hardware.includes('compactflash8'), true);
  assert.equal(index.REAL_LAB_BENCHES['LAB-29'].hardware.includes('ThermalPlant'), true);
});

test('LAB gate: roadmap keeps real circuit benches distinct from behavioral JS oracles', () => {
  const roadmap = readFileSync(path.join(ROOT, 'docs/BREADBOARD-ROADMAP.md'), 'utf8');
  assert.match(roadmap, /Real BoardImpl circuit labs/);
  assert.match(roadmap, /Behavioral-only JavaScript oracles/);
  for (const spec of Object.values(REQUIRED)) {
    assert.ok(roadmap.includes(spec.factory), `roadmap names ${spec.factory}`);
  }
  for (const oracle of [
    'packet-radio.js',
    'compactflash.js',
    'differential-solver.js',
    'harmonic-oscillator.js',
    'motor-speed-regulator.js',
    'pid-controller.js',
    'plc-controller.js',
    'cnc-motion-controller.js',
    'line-follower.js',
  ]) {
    assert.ok(roadmap.includes(oracle), `roadmap lists oracle ${oracle}`);
  }
});
