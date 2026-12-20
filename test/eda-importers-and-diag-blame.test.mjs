// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BoardImpl } from '../src/board.js';
import { SpiceConvergenceError, SpiceSingularMatrixError } from '../src/spice-parser.js';
import {
  parseSExpr,
  importKicadSchematic,
  importAscSchematic,
  importEdaSchematic,
} from '../src/eda-importers.js';
import { runCircuitPreflight, buildSolverBlameDiagnostic } from '../src/preflight.js';

describe('EDA-IMPORTERS: KiCad .kicad_sch S-expression importer', () => {
  test('parseSExpr parses nested lists, quoted strings with escapes, and rejects malformed input', () => {
    const ast = parseSExpr('(kicad_sch (version 20231120) (property "Value" "4.7k\\"ref"))');
    assert.equal(ast.length, 1);
    assert.equal(ast[0][0], 'kicad_sch');
    assert.deepEqual(ast[0][1], ['version', '20231120']);
    assert.deepEqual(ast[0][2], ['property', 'Value', '4.7k"ref']);

    assert.throws(() => parseSExpr('(kicad_sch (unterminated'), /Unterminated list/);
    assert.throws(() => parseSExpr('(kicad_sch "unterminated'), /Unterminated string/);
  });

  test('imports KiCad LED + resistor + power rail schematic with wires, junctions, labels, and audit report', () => {
    const kicadSch = `
(kicad_sch (version 20231120) (generator eeschema)
  (lib_symbols
    (symbol "Device:R"
      (symbol "R_1_1"
        (pin passive line (at 0 3.81 270) (length 1.27) (name "~") (number "1"))
        (pin passive line (at 0 -3.81 90) (length 1.27) (name "~") (number "2"))
      )
    )
    (symbol "Device:LED"
      (symbol "LED_1_1"
        (pin passive line (at -3.81 0 0) (length 2.54) (name "K") (number "1"))
        (pin passive line (at 3.81 0 180) (length 2.54) (name "A") (number "2"))
      )
    )
    (symbol "power:+5V"
      (symbol "+5V_0_1"
        (pin power_in line (at 0 0 90) (length 0) (name "+5V") (number "1"))
      )
    )
    (symbol "power:GND"
      (symbol "GND_0_1"
        (pin power_in line (at 0 0 270) (length 0) (name "GND") (number "1"))
      )
    )
  )

  (symbol (lib_id "power:+5V") (at 100 50 0)
    (property "Reference" "#PWR01" (at 100 45 0))
    (property "Value" "+5V" (at 100 46 0))
  )
  (symbol (lib_id "Device:R") (at 100 60 0)
    (property "Reference" "R1" (at 102 60 0))
    (property "Value" "330" (at 102 62 0))
  )
  (symbol (lib_id "Device:LED") (at 110 70 0)
    (property "Reference" "D1" (at 110 66 0))
    (property "Value" "LED_RED" (at 110 74 0))
  )
  (symbol (lib_id "power:GND") (at 100 80 0)
    (property "Reference" "#PWR02" (at 100 85 0))
    (property "Value" "GND" (at 100 86 0))
  )
  (symbol (lib_id "Simulation_SPICE:VSIN") (at 140 60 0)
    (property "Reference" "V_AC" (at 142 60 0))
    (property "Value" "SINE(0 2.5 1k)" (at 142 62 0))
  )
  (symbol (lib_id "Connector:Conn_01x04") (at 160 60 0)
    (property "Reference" "J1" (at 160 55 0))
    (property "Value" "EXT_HDR" (at 160 65 0))
  )

  (wire (pts (xy 100 50) (xy 100 56.19)))
  (wire (pts (xy 100 63.81) (xy 113.81 63.81)))
  (wire (pts (xy 113.81 63.81) (xy 113.81 70)))
  (junction (at 113.81 63.81))
  (label "LED_ANODE" (at 113.81 63.81 0))
  (wire (pts (xy 106.19 70) (xy 106.19 80)))
  (wire (pts (xy 106.19 80) (xy 100 80)))
)`;

    const result = importKicadSchematic(kicadSch);
    assert.equal(result.format, 'kicad');

    // Every symbol (6 total) is accounted for in matched / approximated / unsupported — zero silent drops
    const totalAudited = result.report.matched.length
      + result.report.approximated.length
      + result.report.unsupported.length;
    assert.equal(totalAudited, 6);
    assert.equal(result.report.matched.length, 4);
    assert.equal(result.report.approximated.length, 1);
    assert.equal(result.report.unsupported.length, 1);

    assert.equal(result.report.approximated[0].ref, 'V_AC');
    assert.equal(result.report.approximated[0].kind, 'vsource');
    assert.equal(result.report.approximated[0].params.waveform, 'sine');
    assert.equal(result.report.approximated[0].params.amplitude, 2.5);
    assert.equal(result.report.approximated[0].params.frequency, 1000);

    assert.equal(result.report.unsupported[0].ref, 'J1');
    assert.equal(result.report.unsupported[0].sourceSymbol, 'Connector:Conn_01x04');
    assert.match(result.report.unsupported[0].reason, /Connector:Conn_01x04/);

    const r1 = result.parts.find(p => p.id === 'R1');
    const d1 = result.parts.find(p => p.id === 'D1');
    const pwr5 = result.parts.find(p => p.id === '#PWR01');
    assert.equal(r1.kind, 'resistor');
    assert.equal(r1.params.ohms, 330);
    assert.equal(d1.kind, 'led');
    assert.equal(pwr5.kind, 'vcc');
    assert.equal(pwr5.params.volts, 5);

    // Verify connectivity via wires, junction, and label
    const anodeNet = result.nets.find(n => n.id === 'LED_ANODE');
    assert.ok(anodeNet, 'expected named net LED_ANODE');
    assert.ok(anodeNet.terminals.some(t => t.part === 'R1' && t.terminal === 'b'));
    assert.ok(anodeNet.terminals.some(t => t.part === 'D1' && t.terminal === 'anode'));

    const gndNet = result.nets.find(n => n.id === 'GND');
    assert.ok(gndNet, 'expected GND net');
    assert.ok(gndNet.terminals.some(t => t.part === 'D1' && t.terminal === 'cathode'));
    assert.ok(gndNet.terminals.some(t => t.part === '#PWR02' && t.terminal === 'gnd'));
  });

  test('maps all standard KiCad passive, semiconductor, power, and SPICE source symbols', () => {
    const kicadSch = `
(kicad_sch (version 20231120)
  (symbol (lib_id "Device:R") (at 10 10 0) (property "Reference" "R1") (property "Value" "4k7"))
  (symbol (lib_id "Device:C") (at 20 10 0) (property "Reference" "C1") (property "Value" "100n"))
  (symbol (lib_id "Device:L") (at 30 10 0) (property "Reference" "L1") (property "Value" "10uH"))
  (symbol (lib_id "Device:D") (at 40 10 0) (property "Reference" "D1") (property "Value" "1N4148"))
  (symbol (lib_id "Device:LED") (at 50 10 0) (property "Reference" "D2") (property "Value" "LED"))
  (symbol (lib_id "Device:Q_NPN_BCE") (at 60 10 0) (property "Reference" "Q1") (property "Value" "2N2222"))
  (symbol (lib_id "Device:Q_PNP_CBE") (at 70 10 0) (property "Reference" "Q2") (property "Value" "2N2907"))
  (symbol (lib_id "Device:Q_NMOS_GSD") (at 80 10 0) (property "Reference" "M1") (property "Value" "2N7000"))
  (symbol (lib_id "Device:Q_PMOS_GDS") (at 90 10 0) (property "Reference" "M2") (property "Value" "BS250"))
  (symbol (lib_id "power:GND") (at 100 10 0) (property "Reference" "#PWR1") (property "Value" "GND"))
  (symbol (lib_id "power:+3V3") (at 110 10 0) (property "Reference" "#PWR2") (property "Value" "+3V3"))
  (symbol (lib_id "Simulation_SPICE:VDC") (at 120 10 0) (property "Reference" "V1") (property "Value" "12V"))
)`;
    const res = importKicadSchematic(kicadSch);
    assert.equal(res.report.matched.length, 12);
    assert.equal(res.report.unsupported.length, 0);

    const byId = new Map(res.parts.map(p => [p.id, p]));
    assert.equal(byId.get('R1').params.ohms, 4700);
    assert.ok(Math.abs(byId.get('C1').params.farads - 1e-7) < 1e-12);
    assert.ok(Math.abs(byId.get('L1').params.henrys - 1e-5) < 1e-12);
    assert.equal(byId.get('D1').kind, 'diode');
    assert.equal(byId.get('D2').kind, 'led');
    assert.equal(byId.get('Q1').kind, 'npn');
    assert.equal(byId.get('Q2').kind, 'pnp');
    assert.equal(byId.get('M1').kind, 'nmos');
    assert.equal(byId.get('M2').kind, 'pmos');
    assert.equal(byId.get('#PWR1').kind, 'gnd');
    assert.equal(byId.get('#PWR2').kind, 'vcc');
    assert.equal(byId.get('#PWR2').params.volts, 3.3);
    assert.equal(byId.get('V1').kind, 'vsource');
    assert.equal(byId.get('V1').params.volts, 12);
  });
});

describe('EDA-IMPORTERS: Standard SPICE .asc schematic importer', () => {
  test('imports .asc resistor voltage divider, builds nets by coordinates & FLAGs, and simulates on BoardImpl', () => {
    const asc = `
Version 4
SHEET 1 880 680
WIRE 0 96 160 96
WIRE 160 96 160 112
WIRE 160 192 160 224
WIRE 160 224 240 224
WIRE 160 224 160 240
WIRE 160 320 160 352
WIRE 0 176 0 352
WIRE 0 352 160 352
FLAG 0 352 0
FLAG 240 224 VOUT
SYMBOL voltage 0 80 R0
SYMATTR InstName V1
SYMATTR Value 10
SYMBOL res 144 96 R0
SYMATTR InstName R1
SYMATTR Value 10k
SYMBOL res 144 224 R0
SYMATTR InstName R2
SYMATTR Value 10k
`;

    const imported = importAscSchematic(asc);
    assert.equal(imported.format, 'asc');
    assert.equal(imported.report.matched.length, 3);
    assert.equal(imported.report.approximated.length, 0);
    assert.equal(imported.report.unsupported.length, 0);

    const voutNet = imported.nets.find(n => n.id === 'VOUT');
    assert.ok(voutNet, 'expected VOUT net from FLAG');
    assert.ok(voutNet.terminals.some(t => t.part === 'R1' && t.terminal === 'b'));
    assert.ok(voutNet.terminals.some(t => t.part === 'R2' && t.terminal === 'a'));

    // Simulate directly on BoardImpl: 10V split across 10k / 10k = 5.0V
    const board = new BoardImpl(5.0);
    board.setNetlist(imported.parts, imported.nets);
    const vout = board.nodeVoltage('VOUT');
    assert.ok(Math.abs(vout - 5.0) < 0.05, `expected VOUT ≈ 5.0 V, got ${vout}`);
  });

  test('maps standard .asc symbols and reports approximated & unsupported symbols without silent drops', () => {
    const asc = `
Version 4
SHEET 1 880 680
SYMBOL res 0 0 R0
SYMATTR InstName R1
SYMATTR Value 1k
SYMBOL cap 100 0 R0
SYMATTR InstName C1
SYMATTR Value 10u
SYMBOL ind 200 0 R0
SYMATTR InstName L1
SYMATTR Value 100u
SYMBOL voltage 300 0 R0
SYMATTR InstName V1
SYMATTR Value SINE(0 1 1k)
SYMBOL current 400 0 R0
SYMATTR InstName I1
SYMATTR Value 5m
SYMBOL diode 500 0 R0
SYMATTR InstName D1
SYMATTR Value 1N4148
SYMBOL npn 600 0 R0
SYMATTR InstName Q1
SYMATTR Value 2N2222
SYMBOL pnp 700 0 R0
SYMATTR InstName Q2
SYMATTR Value 2N2907
SYMBOL nmos 800 0 R0
SYMATTR InstName M1
SYMATTR Value NMOS
SYMBOL pmos 900 0 R0
SYMATTR InstName M2
SYMATTR Value PMOS
SYMBOL Opamps\\opamp 1000 0 R0
SYMATTR InstName U1
SYMATTR Value OPAMP
SYMBOL gnd 1100 0 R0
SYMATTR InstName G1
SYMBOL Custom\\FluxCapacitor 1200 0 R0
SYMATTR InstName X1
SYMATTR Value 1.21GW
`;

    const imported = importAscSchematic(asc);
    const total = imported.report.matched.length
      + imported.report.approximated.length
      + imported.report.unsupported.length;
    assert.equal(total, 13, 'every .asc symbol must appear in audit report');
    assert.equal(imported.report.matched.length, 10);
    assert.equal(imported.report.approximated.length, 2); // V1 (SINE) + U1 (opamp)
    assert.equal(imported.report.unsupported.length, 1);  // X1 (FluxCapacitor)

    assert.ok(imported.report.approximated.some(e => e.ref === 'V1' && e.kind === 'vsource'));
    assert.ok(imported.report.approximated.some(e => e.ref === 'U1' && e.kind === 'opamp'));
    assert.equal(imported.report.unsupported[0].ref, 'X1');
    assert.equal(imported.report.unsupported[0].sourceSymbol, 'Custom\\FluxCapacitor');
  });

  test('importEdaSchematic auto-detects KiCad vs .asc and rejects unknown text', () => {
    const kicadRes = importEdaSchematic('(kicad_sch (version 20231120) (symbol (lib_id "Device:R") (at 0 0 0) (property "Reference" "R1") (property "Value" "1k")))');
    assert.equal(kicadRes.format, 'kicad');
    assert.equal(kicadRes.parts.length, 1);

    const ascRes = importEdaSchematic('Version 4\nSHEET 1 880 680\nSYMBOL res 0 0 R0\nSYMATTR InstName R1\nSYMATTR Value 1k\n');
    assert.equal(ascRes.format, 'asc');
    assert.equal(ascRes.parts.length, 1);

    assert.throws(() => importEdaSchematic('not a schematic at all'), /Unable to auto-detect/);
  });
});

describe('SPICE-DIAG-BLAME: Standardized diagnostic schema, typo nets, floating inputs & solver blame', () => {
  test('every preflight diagnostic has { severity, code, message, fix, hint, partIds, coords, time }', () => {
    const parts = [
      { id: 'V1', kind: 'vcc', params: { volts: 5 }, terminals: ['vcc'], coords: { x: 10, y: 20 } },
      { id: 'G1', kind: 'gnd', params: {}, terminals: ['gnd'], coords: { x: 10, y: 80 } },
      { id: 'D1', kind: 'led', params: { vf: 2.0 }, terminals: ['anode', 'cathode'], coords: { x: 50, y: 50 } },
    ];
    const nets = [
      { id: 'vcc', terminals: [{ part: 'V1', terminal: 'vcc' }, { part: 'D1', terminal: 'anode' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'D1', terminal: 'cathode' }] },
    ];

    const diags = runCircuitPreflight({ parts, nets });
    assert.ok(diags.length >= 1);
    for (const d of diags) {
      assert.ok(['error', 'warning', 'info'].includes(d.severity));
      assert.equal(typeof d.code, 'string');
      assert.equal(typeof d.message, 'string');
      assert.equal(typeof d.fix, 'string');
      assert.equal(d.hint, d.fix);
      assert.ok(Array.isArray(d.partIds));
      assert.ok(Array.isArray(d.coords));
      assert.equal(d.time, null);
    }
    const ledDiag = diags.find(d => d.code === 'LED_NO_CURRENT_LIMIT');
    assert.ok(ledDiag.coords.some(c => c.partId === 'D1' && c.x === 50 && c.y === 50));
  });

  test('detects TYPO_SIMILAR_NET_LABEL for single-endpoint net labels within edit distance <= 1', () => {
    const parts = [
      { id: 'V1', kind: 'vcc', params: { volts: 3.3 }, terminals: ['vcc'] },
      { id: 'G1', kind: 'gnd', params: {}, terminals: ['gnd'] },
      { id: 'R1', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
      { id: 'R2', kind: 'resistor', params: { ohms: 4700 }, terminals: ['a', 'b'] },
      { id: 'R3', kind: 'resistor', params: { ohms: 1000 }, terminals: ['a', 'b'] },
    ];
    const nets = [
      { id: 'VCC_3V3', terminals: [{ part: 'V1', terminal: 'vcc' }, { part: 'R1', terminal: 'a' }] },
      { id: 'VCC_3V', terminals: [{ part: 'R2', terminal: 'a' }] },
      { id: 'SDA', terminals: [{ part: 'R1', terminal: 'b' }, { part: 'R3', terminal: 'a' }] },
      { id: 'SDA1', terminals: [{ part: 'R2', terminal: 'b' }] },
      { id: 'GND', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'R3', terminal: 'b' }] },
    ];

    const diags = runCircuitPreflight({ parts, nets });
    const typos = diags.filter(d => d.code === 'TYPO_SIMILAR_NET_LABEL');
    assert.equal(typos.length, 2, `expected 2 typo warnings, got ${JSON.stringify(typos)}`);
    assert.ok(typos.every(d => d.severity === 'warning'));
    assert.ok(typos.some(d => /VCC_3V/.test(d.message) && /VCC_3V3/.test(d.message)));
    assert.ok(typos.some(d => /SDA1/.test(d.message) && /SDA/.test(d.message)));
    assert.ok(typos.every(d => d.fix.length > 0 && d.hint === d.fix));
  });

  test('detects FLOATING_INPUT_PIN on logic gates, comparators/opamps, and MCU high-Z inputs', () => {
    const parts = [
      { id: 'V1', kind: 'vcc', params: { volts: 5 }, terminals: ['vcc'] },
      { id: 'G1', kind: 'gnd', params: {}, terminals: ['gnd'] },
      { id: 'MCU', kind: 'mcu', params: {}, terminals: ['P1.0', 'P1.1'] },
      { id: 'U_AND', kind: 'gate_and', params: {}, terminals: ['a', 'b', 'out'] },
      { id: 'U_CMP', kind: 'lm393', params: {}, terminals: ['inp', 'inn', 'out'] },
      { id: 'R1', kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] },
    ];
    const nets = [
      { id: 'vcc', terminals: [{ part: 'V1', terminal: 'vcc' }, { part: 'U_AND', terminal: 'a' }, { part: 'U_CMP', terminal: 'inp' }] },
      { id: 'gnd', terminals: [{ part: 'G1', terminal: 'gnd' }, { part: 'R1', terminal: 'b' }] },
      { id: 'out1', terminals: [{ part: 'U_AND', terminal: 'out' }, { part: 'R1', terminal: 'a' }] },
      // U_AND.b is floating; U_CMP.inn is floating; MCU.P1.0 is floating high-Z input; MCU.P1.1 is input-pullup (OK)
    ];
    const pinStates = {
      'P1.0': { mode: 'input', driveHigh: false },
      'P1.1': { mode: 'input-pullup', driveHigh: true },
    };

    const diags = runCircuitPreflight({ parts, nets, pinStates });
    const floating = diags.filter(d => d.code === 'FLOATING_INPUT_PIN');
    assert.equal(floating.length, 3, `expected 3 floating input warnings, got ${JSON.stringify(floating)}`);
    assert.ok(floating.every(d => d.severity === 'warning'));

    const byPart = new Map(floating.map(d => [d.partIds[0], d]));
    assert.match(byPart.get('U_AND').message, /\bb\b/);
    assert.match(byPart.get('U_CMP').message, /\binn\b/);
    assert.match(byPart.get('MCU').message, /P1\.0/);
    assert.doesNotMatch(byPart.get('MCU').message, /P1\.1/);
  });

  test('buildSolverBlameDiagnostic produces structured E_NEWTON and E_NUMERIC culprit diagnostics', () => {
    const context = {
      parts: [
        { id: 'D1', kind: 'diode', params: { vf: 0.7 }, terminals: ['anode', 'cathode'], coords: { x: 120, y: 60 } },
        { id: 'R1', kind: 'resistor', params: { ohms: 1000 }, terminals: ['a', 'b'], coords: { x: 80, y: 60 } },
        { id: 'C_FLOAT', kind: 'capacitor', params: { farads: 1e-6 }, terminals: ['a', 'b'], coords: { x: 200, y: 90 } },
      ],
      nets: [
        { id: 'n_diode', terminals: [{ part: 'R1', terminal: 'b' }, { part: 'D1', terminal: 'anode' }] },
        { id: 'n_float', terminals: [{ part: 'C_FLOAT', terminal: 'b' }] },
      ],
    };

    const convErr = new SpiceConvergenceError('Newton iteration stalled', {
      nodeIds: ['n_diode'],
      details: { time: 1.25e-3, iterations: 100 },
    });
    const newtonDiag = buildSolverBlameDiagnostic(convErr, context);
    assert.equal(newtonDiag.severity, 'error');
    assert.equal(newtonDiag.code, 'E_NEWTON');
    assert.deepEqual(newtonDiag.partIds, ['D1']);
    assert.equal(newtonDiag.culprit.partId, 'D1');
    assert.equal(newtonDiag.culprit.pin, 'anode');
    assert.equal(newtonDiag.culprit.node, 'n_diode');
    assert.equal(newtonDiag.time, 1.25e-3);
    assert.deepEqual(newtonDiag.coords, [{ partId: 'D1', x: 120, y: 60 }]);
    assert.match(newtonDiag.message, /D1\.anode/);
    assert.match(newtonDiag.fix, /D1\.anode/);
    assert.equal(newtonDiag.hint, newtonDiag.fix);

    const singErr = new SpiceSingularMatrixError('Zero pivot at floating capacitor node', {
      nodeIds: ['n_float'],
      elementIds: ['C_FLOAT'],
      details: { pin: 'b' },
    });
    const numericDiag = buildSolverBlameDiagnostic(singErr, context);
    assert.equal(numericDiag.severity, 'error');
    assert.equal(numericDiag.code, 'E_NUMERIC');
    assert.deepEqual(numericDiag.partIds, ['C_FLOAT']);
    assert.equal(numericDiag.culprit.partId, 'C_FLOAT');
    assert.equal(numericDiag.culprit.pin, 'b');
    assert.equal(numericDiag.time, null);
    assert.deepEqual(numericDiag.coords, [{ partId: 'C_FLOAT', x: 200, y: 90 }]);
    assert.match(numericDiag.message, /C_FLOAT\.b/);
    assert.match(numericDiag.fix, /DC path to GND/i);
    assert.equal(numericDiag.hint, numericDiag.fix);
  });
});
