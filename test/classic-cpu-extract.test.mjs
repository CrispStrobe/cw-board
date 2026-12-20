import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    extractI8085Machine, extractCdp1802Machine, extractM6809Machine
} from '../src/classic-cpu-extract.js';
import { createCdp1802Adapter } from '../src/cdp1802-adapter.js';
import { createI8085Adapter } from '../src/i8085-adapter.js';
import { createM6809Adapter } from '../src/m6809-adapter.js';
import { M6809_TRAINER } from '../src/m6809-trainer.js';

const W = (from, fromTerminal, to, toTerminal) => ({ from, fromTerminal, to, toTerminal });

test('MC6809 extractor decodes RAM, 4K ROM, ACIA and PIA windows', () => {
    const parts = [
        { id: 'vcc1', kind: 'vcc' }, { id: 'gnd1', kind: 'gnd' },
        { id: 'cpu1', kind: 'm6809' }, { id: 'ram1', kind: '62256' },
        { id: 'rom1', kind: '28c256' }, { id: 'acia1', kind: 'mc6850' },
        { id: 'pia1', kind: 'mc6821' }, { id: 'nand1', kind: '74hc00' },
        { id: 'nand2', kind: '74hc00' },
    ];
    const wires = [
        W('cpu1', 'a15', 'ram1', 'csb'), W('cpu1', 'a15', 'acia1', 'cs1'),
        W('cpu1', 'a14', 'acia1', 'cs2b'), W('cpu1', 'a13', 'acia1', 'cs0'),
        W('cpu1', 'a0', 'acia1', 'rs'),
        W('cpu1', 'a15', 'pia1', 'cs0'), W('cpu1', 'a14', 'pia1', 'cs1'),
        W('cpu1', 'a13', 'pia1', 'cs2b'), W('cpu1', 'a0', 'pia1', 'rs0'),
        W('cpu1', 'a1', 'pia1', 'rs1'),
        W('vcc1', 'vcc', 'acia1', 'cs0'), // overridden below; keeps cs0 driven for a wrong map test? no: use a13 instead
    ];
    wires.pop();
    wires.push(
        W('cpu1', 'a15', 'nand1', '1a'), W('cpu1', 'a14', 'nand1', '1b'),
        W('nand1', '1y', 'nand1', '2a'), W('nand1', '1y', 'nand1', '2b'),
        W('cpu1', 'a13', 'nand1', '3a'), W('cpu1', 'a12', 'nand1', '3b'),
        W('nand1', '3y', 'nand1', '4a'), W('nand1', '3y', 'nand1', '4b'),
        W('nand1', '2y', 'nand2', '1a'), W('nand1', '4y', 'nand2', '1b'),
        W('nand2', '1y', 'rom1', 'ceb'),
    );
    const result = extractM6809Machine({ parts, wires });
    assert.equal(result.ok, true, result.reasons.join('; '));
    assert.deepEqual(result.regions.map(({ kind, start, end }) => [kind, start, end]), [
        ['ram', 0x0000, 0x7fff], ['rom', 0xf000, 0xffff],
    ]);
    assert.deepEqual(result.chips.map(({ kind, name, at, span }) => [kind, name, at, span]), [
        ['acia6850', 'acia1', 0xa000, 0x2000],
        ['pia', 'pia1', 0xc000, 0x2000],
    ]);
    // A floating chip select must refuse instead of silently decoding 0.
    const broken = extractM6809Machine({ parts, wires: wires.filter(w => !(
        w.to === 'rom1' && w.toTerminal === 'ceb')) });
    assert.equal(broken.ok, false);
    assert.match(broken.reasons.join(' '), /rom1\.ceb is undriven/);
});

test('8085 extractor follows the 74HC373 address latch and reports I/O buffers', () => {
    const parts = [
        { id: 'vcc1', kind: 'vcc' }, { id: 'gnd1', kind: 'gnd' },
        { id: 'cpu1', kind: 'i8085' }, { id: 'latch1', kind: '74hc373' },
        { id: 'ram1', kind: '62256' }, { id: 'rom1', kind: '28c256' },
        { id: 'nand1', kind: '74hc00' }, { id: 'in1', kind: '74hc244' },
        { id: 'out1', kind: '74hc374' },
    ];
    const wires = [];
    for (let bit = 0; bit < 8; bit++) {
        wires.push(W('cpu1', `ad${bit}`, 'latch1', `d${bit}`));
        wires.push(W('latch1', `q${bit}`, 'ram1', `a${bit}`));
        wires.push(W('latch1', `q${bit}`, 'rom1', `a${bit}`));
    }
    for (let bit = 8; bit < 15; bit++) {
        wires.push(W('cpu1', `a${bit}`, 'ram1', `a${bit}`));
        wires.push(W('cpu1', `a${bit}`, 'rom1', `a${bit}`));
    }
    parts.push({id: 'or1', kind: '74hc32'});
    wires.push(
        W('cpu1', 'ale', 'latch1', 'le'), W('gnd1', 'gnd', 'latch1', 'oeb'),
        W('cpu1', 'a15', 'or1', '1a'), W('cpu1', 'iom', 'or1', '1b'),
        W('or1', '1y', 'rom1', 'ceb'),
        W('cpu1', 'a15', 'nand1', '1a'), W('cpu1', 'a15', 'nand1', '1b'),
        W('nand1', '1y', 'or1', '2a'), W('cpu1', 'iom', 'or1', '2b'),
        W('or1', '2y', 'ram1', 'csb'),
    );
    const result = extractI8085Machine({ parts, wires });
    assert.equal(result.ok, true, result.reasons.join('; '));
    assert.deepEqual(result.regions.map(({ kind, start, end }) => [kind, start, end]), [
        ['ram', 0x8000, 0xffff], ['rom', 0x0000, 0x7fff],
    ]);
    assert.deepEqual(result.ports.map(({ kind, name }) => [kind, name]), [
        ['latch', 'out1'], ['buffer', 'in1'],
    ]);
    const unlatched = extractI8085Machine({ parts, wires: wires.filter(w => !w.to.startsWith('latch1') && !w.from.startsWith('latch1')) });
    assert.equal(unlatched.ok, false);
    assert.match(unlatched.reasons.join(' '), /74HC373/);
    for (const [terminal, reason] of [['le', /ALE must reach/], ['oeb', /oeb must be held low/]]) {
        const broken = extractI8085Machine({parts, wires: wires.filter(w => w.to !== 'latch1' || w.toTerminal !== terminal)});
        assert.equal(broken.ok, false);
        assert.match(broken.reasons.join(' '), reason);
    }
});

test('CDP1802 extractor maps the 256-byte ELF page and checks the latch wiring', () => {
    const parts = [
        { id: 'vcc1', kind: 'vcc' }, { id: 'gnd1', kind: 'gnd' },
        { id: 'cpu1', kind: 'cdp1802' }, { id: 'ram1', kind: '62256' },
    ];
    const wires = [];
    for (let bit = 0; bit < 8; bit++) wires.push(W('cpu1', `ma${bit}`, 'ram1', `a${bit}`));
    wires.push(W('ram1', 'csb', 'gnd1', 'gnd'));
    const result = extractCdp1802Machine({ parts, wires });
    assert.equal(result.ok, true, result.reasons.join('; '));
    assert.deepEqual(result.regions.map(({ kind, start, end }) => [kind, start, end]), [
        ['ram', 0x0000, 0x00ff],
    ]);
    assert.equal(result.config.memoryBytes, 256);

    const addressWires = wires.slice(0, -1);
    for (const selectWires of [
        [],
        [W('ram1', 'csb', 'vcc1', 'vcc')],
        [wires.at(-1), W('ram1', 'csb', 'vcc1', 'vcc')]
    ]) {
        const refused = extractCdp1802Machine({parts, wires: [...addressWires, ...selectWires]});
        assert.equal(refused.ok, false);
        assert.match(refused.reasons.join('; '), /csb must be tied low/);
    }
});

test('CDP1802 adapter drives Q and samples EF1 on an attached front panel', () => {
    const pins = new Map();
    const board = {
        getParts: () => [{ id: 'cpu1', kind: 'cdp1802' }],
        readPin: (pin) => pins.get(pin) ? 1 : 0,
        setPin: (pin, mode, level) => pins.set(pin, !!(mode === 'pushpull' && level)),
        advanceTo: () => {},
    };
    const rom = Uint8Array.from([0x34, 0x06, 0x7b, 0x7a, 0x30, 0x02, 0x00]);
    // 0000 B1 -> IDL if EF1 high; 0002 SEQ; 0003 REQ; 0004 BR 0002; 0006 IDL.
    const adapter = createCdp1802Adapter({ clockHz: 1_000_000, rom });
    adapter.attachBoard(board);
    adapter.advanceNs(100_000);
    assert.ok(adapter.machine.qEvents.length >= 6, 'open EF1 loops SEQ/REQ');
    pins.set('cpu1.ef1', true);
    // Return to the EF1 branch at 0000 by resetting and running with EF1 high.
    adapter.reset();
    adapter.advanceNs(100_000);
    assert.equal(adapter.machine.waiting, true, 'closed EF1 branches to IDL');
    assert.equal(adapter.machine.r[0], 7, 'the correct IDL advanced R0');
    assert.equal(pins.get('cpu1.q'), false, 'Q output pin is published low');
});

test('8085 adapter bridges I/O writes to a 74HC374 and reads a 74HC244', () => {
    const pins = new Map([
        ['in1.1a0', true], ['in1.2a3', true],
    ]);
    const board = {
        getParts: () => [{ id: 'cpu1', kind: 'i8085' }, { id: 'out1', kind: '74hc374' }, { id: 'in1', kind: '74hc244' }],
        readPin: (pin) => !!pins.get(pin),
        setPin: (pin, mode, level) => pins.set(pin, !!(mode === 'pushpull' && level)),
        advanceTo: () => {},
    };
    // MVI A,81h; OUT 42h; IN 42h; HLT
    const rom = Uint8Array.from([0x3e, 0x81, 0xd3, 0x42, 0xdb, 0x42, 0x76]);
    const adapter = createI8085Adapter({ clockHz: 1_000_000, rom });
    adapter.attachBoard(board);
    adapter.advanceNs(10_000);
    assert.equal(adapter.machine.ioOutputs[0x42], 0x81);
    assert.equal(pins.get('out1.q0'), true, 'Q0 follows the OUT 42h value');
    assert.equal(pins.get('out1.q7'), true, 'Q7 follows the OUT 42h value');
    assert.equal(pins.get('out1.q1'), false);
    assert.equal(adapter.machine.ioInputs[0x42], 0x81, 'IN 42h samples 1a0 and 2a3 from the buffer');
});


test('MC6809 PIA reads the new input level on the first instruction and detaches cleanly', () => {
    const transitions = new Map();
    const board = {
        readPin: pin => pin === 'pia1.PA0',
        setPin: (pin, mode, level) => transitions.set(pin, mode === 'pushpull' && level),
        advanceTo() {}
    };
    const rom = new Uint8Array(0x1000);
    rom.set([0x86, 0x04, 0xb7, 0xa0, 0x11, 0xb6, 0xa0, 0x10]);
    rom.set([0xf0, 0x00], 0xffe);
    const config = {...M6809_TRAINER, chips: [{kind: 'pia', name: 'pia1', at: 0xa010}]};
    const adapter = createM6809Adapter({config, rom});
    adapter.attachBoard(board);
    adapter.step(); // LDA #$04
    adapter.step(); // STA $A011 (CRA selects data register)
    adapter.step(); // LDA $A010 (first data read)
    assert.equal(adapter.machine.a, 1);
    adapter.detachBoard();
    assert.equal(adapter.board, null);
    const pia = adapter.machine.chips.pia1;
    pia.write(0, 1);
    assert.deepEqual([...transitions], []);
});
