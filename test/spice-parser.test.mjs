// SPDX-License-Identifier: MPL-2.0
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SpiceParseError,
  SpiceCycleError,
  parseSpiceLiteral,
  evaluateSpiceExpr,
  parseSpiceNetlist,
  parseSpiceNetlistAsync,
  SpiceCircuit,
} from '../src/spice-parser.js';

describe('SPICE numeric literals, SI suffixes & {expr} evaluator', () => {
  it('parses all SPICE3 SI suffixes and ignores trailing unit letters', () => {
    assert.equal(parseSpiceLiteral('1T'), 1e12);
    assert.equal(parseSpiceLiteral('2.5G'), 2.5e9);
    assert.equal(parseSpiceLiteral('10MEG'), 10e6);
    assert.equal(parseSpiceLiteral('1megHz'), 1e6);
    assert.equal(parseSpiceLiteral('4.7k'), 4700);
    assert.equal(parseSpiceLiteral('10kohm'), 10000);
    assert.equal(parseSpiceLiteral('100mil'), 2.54e-3);
    assert.equal(parseSpiceLiteral('5m'), 5e-3);
    assert.equal(parseSpiceLiteral('22uF'), 22e-6);
    assert.equal(parseSpiceLiteral('100n'), 100e-9);
    assert.equal(parseSpiceLiteral('47pF'), 47e-12);
    assert.equal(parseSpiceLiteral('1.5f'), 1.5e-15);
    assert.equal(parseSpiceLiteral('3.3V'), 3.3);
    assert.equal(parseSpiceLiteral('1.25e-3'), 1.25e-3);
  });

  it('evaluates {expr} math functions, precedence, power, and parameters', () => {
    const params = new Map([['r', 1000], ['c', 1e-6], ['vdd', 5]]);
    assert.ok(Math.abs(evaluateSpiceExpr('{1 / (2 * pi * r * c)}', params) - 159.154943) < 1e-4);
    assert.equal(evaluateSpiceExpr('{2 ^ 3 ^ 2}', params), 512); // right-associative
    assert.equal(evaluateSpiceExpr('{min(10, max(-3, abs(-7)))}', params), 7);
    assert.ok(Math.abs(evaluateSpiceExpr('{sqrt(16) + sin(pi/2) + cos(0) + log(exp(2))}', params) - 8) < 1e-12);
    assert.equal(evaluateSpiceExpr('{vdd > 3 ? 1k : 2k}', params), 1000);
  });

  it('throws SpiceCycleError on circular .param definitions', () => {
    const deck = `
Circular param test
.param a={b + 1}
.param b={a + 1}
V1 in 0 5
R1 in 0 {a}
.end
`.trim();
    assert.throws(
      () => parseSpiceNetlist(deck),
      (err) => err instanceof SpiceCycleError && err.code === 'CYCLE_ERROR' && err.cycle.length >= 2,
    );
  });
});

describe('SPICE deck preprocessing, elements, sources & directives', () => {
  it('handles title line, full-line *, inline ; comments, + continuations, and .end', () => {
    const deck = `
RC Filter with continuations ; title comment
* Full line comment
.param Rval=2k
+ Cval=500n ; continued param
V1 in 0 DC 5
+ AC 1 45 ; AC stimulus
R1 in out {Rval} ; resistor
C1 out 0 {Cval}
.ac dec 20 10 100k
.options reltol=1e-4 abstol=1e-12
.end
* Everything after .end is ignored
R_IGNORED bad1 bad2 999
`.trim();
    const parsed = parseSpiceNetlist(deck);
    assert.equal(parsed.title, 'RC Filter with continuations ; title comment');
    assert.equal(parsed.elements.length, 3);
    assert.equal(parsed.params.rval, 2000);
    assert.equal(parsed.params.cval, 500e-9);
    assert.equal(parsed.elements[0].spec.dc, 5);
    assert.deepEqual(parsed.elements[0].spec.ac, { mag: 1, phase: 45 });
    assert.equal(parsed.elements[1].value, 2000);
    assert.equal(parsed.elements[2].value, 500e-9);
    assert.equal(parsed.analyses[0].type, 'ac');
    assert.equal(parsed.analyses[0].sweepType, 'dec');
    assert.equal(parsed.options.reltol, 1e-4);
  });

  it('parses V/I waveforms (SIN, PULSE, EXP, PWL) and controlled sources E/G/H/F', () => {
    const deck = `
All source types
Vsin s1 0 DC 1 SIN(0 2 1k 0 0 90)
Vpul s2 0 PULSE(0 5 1u 10n 10n 50u 100u)
Vexp s3 0 EXP(0 5 0 1m 5m 1m)
Vpwl s4 0 PWL(0 0 1m 5 2m 5 3m 0)
Isrc s5 0 DC 2m
E1 e_out 0 s1 0 10
G1 g_out 0 s1 0 2m
H1 h_out 0 Vsin 5k
F1 f_out 0 Vsin 3.5
.end
`.trim();
    const parsed = parseSpiceNetlist(deck);
    const byName = new Map(parsed.elements.map((e) => [e.name, e]));
    assert.equal(byName.get('Vsin').spec.waveform.type, 'sin');
    assert.equal(byName.get('Vsin').spec.waveform.phase, 90);
    assert.equal(byName.get('Vpul').spec.waveform.type, 'pulse');
    assert.equal(byName.get('Vpul').spec.waveform.per, 100e-6);
    assert.equal(byName.get('Vexp').spec.waveform.type, 'exp');
    assert.equal(byName.get('Vexp').spec.waveform.tau1, 1e-3);
    assert.equal(byName.get('Vpwl').spec.waveform.type, 'pwl');
    assert.equal(byName.get('Vpwl').spec.waveform.points.length, 4);
    assert.equal(byName.get('Isrc').spec.dc, 2e-3);
    assert.equal(byName.get('E1').value, 10);
    assert.equal(byName.get('G1').value, 2e-3);
    assert.equal(byName.get('H1').vctrl, 'Vsin');
    assert.equal(byName.get('H1').value, 5000);
    assert.equal(byName.get('F1').vctrl, 'Vsin');
    assert.equal(byName.get('F1').value, 3.5);
  });

  it('throws SpiceParseError with line number and elementIds on malformed syntax', () => {
    const deck = `
Bad resistor
V1 in 0 5
R1 in
.end
`.trim();
    assert.throws(
      () => parseSpiceNetlist(deck),
      (err) => err instanceof SpiceParseError
        && err.code === 'PARSE_ERROR'
        && err.line === 3
        && err.elementIds.includes('R1'),
    );
  });
});

describe('Nested parameterized .subckt/.ends and async .include/.lib', () => {
  it('flattens nested parameterized subcircuits with scoped nodes and params', () => {
    const deck = `
Nested RC ladder
.subckt rc_stage in out gnd params: R=1k C=100n
R1 in out {R}
C1 out gnd {C}
.ends rc_stage

.subckt two_stage a b gnd params: Rstage=2k Cstage=50n
X1 a mid gnd rc_stage R={Rstage} C={Cstage}
X2 mid b gnd rc_stage R={Rstage * 2} C={Cstage / 2}
.ends two_stage

V1 in 0 5
Xtop in out 0 two_stage Rstage=1k Cstage=200n
.op
.end
`.trim();
    const parsed = parseSpiceNetlist(deck);
    const byName = new Map(parsed.elements.map((e) => [e.name, e]));
    assert.equal(byName.get('Xtop.X1.R1').value, 1000);
    assert.equal(byName.get('Xtop.X1.C1').value, 200e-9);
    assert.equal(byName.get('Xtop.X2.R1').value, 2000);
    assert.equal(byName.get('Xtop.X2.C1').value, 100e-9);
    // Internal node `mid` is scoped to `Xtop.mid` and shared between X1 and X2
    assert.equal(byName.get('Xtop.X1.R1').nodes[1], 'Xtop.mid');
    assert.equal(byName.get('Xtop.X2.R1').nodes[0], 'Xtop.mid');
    // Port `0` stays global ground `'0'`
    assert.equal(byName.get('Xtop.X1.C1').nodes[1], '0');
  });

  it('detects recursive .subckt cycles with SpiceCycleError', () => {
    const deck = `
Recursive subckt
.subckt A p1 p2
X1 p1 p2 B
.ends A
.subckt B p1 p2
X1 p1 p2 A
.ends B
V1 in 0 1
Xroot in 0 A
.end
`.trim();
    assert.throws(
      () => parseSpiceNetlist(deck),
      (err) => err instanceof SpiceCycleError && err.code === 'CYCLE_ERROR',
    );
  });

  it('resolves .include and .lib/.endl process corners asynchronously', async () => {
    const vfs = {
      'models/corners.lib': `
* Process corners
.lib TT
.model DPROC D(IS=1e-14 N=1.0 RS=1)
.param RLOAD=1k
.endl TT

.lib FF
.model DPROC D(IS=1e-12 N=1.0 RS=0.5)
.param RLOAD=800
.endl FF

.lib SS
.model DPROC D(IS=1e-16 N=1.1 RS=2)
.param RLOAD=1.2k
.endl SS
`,
      'subckts/clamp.inc': `
.subckt diode_clamp a k
D1 a k DPROC
.ends diode_clamp
`,
    };

    const makeDeck = (corner) => `
Corner test ${corner}
.lib "models/corners.lib" ${corner}
.include "subckts/clamp.inc"
V1 in 0 5
R1 in out {RLOAD}
X1 out 0 diode_clamp
.op
.end
`.trim();

    const resolver = async (path) => {
      if (!(path in vfs)) throw new Error(`Not found: ${path}`);
      return vfs[path];
    };

    const ff = await parseSpiceNetlistAsync(makeDeck('FF'), { includeResolver: resolver });
    const ss = await parseSpiceNetlistAsync(makeDeck('SS'), { includeResolver: resolver });
    assert.equal(ff.params.rload, 800);
    assert.equal(ss.params.rload, 1200);
    assert.equal(ff.models.get('dproc').params.is, 1e-12);
    assert.equal(ss.models.get('dproc').params.is, 1e-16);
  });

  it('detects circular .include with SpiceCycleError', async () => {
    const vfs = {
      'a.inc': '.include "b.inc"\nR1 in 0 1k',
      'b.inc': '.include "a.inc"\nR2 in 0 2k',
    };
    const deck = `
Circular include
.include "a.inc"
V1 in 0 5
.end
`.trim();
    await assert.rejects(
      () => parseSpiceNetlistAsync(deck, { includeResolver: async (p) => vfs[p] }),
      (err) => err instanceof SpiceCycleError && err.code === 'CYCLE_ERROR',
    );
  });
});

describe('Programmatic SpiceCircuit builder', () => {
  it('generates valid SPICE3 netlist text that round-trips through parseSpiceNetlist', () => {
    const circuit = new SpiceCircuit('Builder RC')
      .param('R1val', '2k')
      .vsource('V1', 'in', '0', { dc: 5, ac: 1 })
      .resistor('R1', 'in', 'out', '{R1val}')
      .capacitor('C1', 'out', '0', '100n')
      .ac('dec', 10, 10, '100k')
      .measure('ac f3db WHEN VDB(out)=-3 FALL=1');

    const text = circuit.toNetlist();
    assert.match(text, /^Builder RC/m);
    assert.match(text, /V1 in 0 DC 5 AC 1/);
    assert.match(text, /\.end$/m);

    const parsed = circuit.parse();
    assert.equal(parsed.elements.length, 3);
    assert.equal(parsed.elements[1].value, 2000);
    assert.equal(parsed.analyses[0].type, 'ac');
    assert.equal(parsed.measures[0].name, 'f3db');
  });
});
