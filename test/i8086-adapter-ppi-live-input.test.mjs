// AN 8255 INPUT PIN MUST BE SAMPLED WHEN THE CPU READS THE PORT, NOT ONLY AT
// THE START OF EACH advanceNs() CHUNK.
//
// An 8088 programmer pulses /OE on one PPI to make an EEPROM drive data onto
// another PPI's port A, then immediately executes IN. Between those edges
// there is no advanceNs() boundary. A boundary-only sync reads the stale bus
// value from before /OE asserted, so the readback byte looks wrong (or zero)
// even though the EEPROM and the port decode are wired correctly.
//
// THE STUB BOARD MAKES THE STALE VALUE AND THE LIVE VALUE OPPOSITE. A boundary
// sync before the program runs sees PA0 high; once the program drives the
// gate pin low, a read-time sample sees low. The program stores the IN result,
// so boundary-only sync stores 1 and the live read stores 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createI8086Adapter } from '../src/i8086-adapter.js';
import { BREADBOARD8086 } from '../src/i8086-machine.js';
import { assemble } from '../src/i8086-asm.js';

function romWith(source) {
    const { bytes } = assemble(source);
    const rom = new Uint8Array(0x8000).fill(0x90);
    rom.set(bytes, 0);
    // JMP F800:0000 at the 8086 reset vector.
    rom.set([0xea, 0x00, 0x00, 0x00, 0xf8], 0x7ff0);
    return rom;
}

test('a PPI input read samples the board after earlier ports changed in the same step', () => {
    const config = {
        ...BREADBOARD8086,
        regions: [
            { kind: 'ram', start: 0x00000, end: 0x0ffff },
            { kind: 'rom', start: 0xf8000, end: 0xfffff },
        ],
        chips: [
            { kind: 'ppi', name: 'ppi1', at: 0x80, span: 4 },
            { kind: 'ppi', name: 'ppi2', at: 0x90, span: 4 },
        ],
    };
    const adapter = createI8086Adapter({
        config,
        rom: romWith(`
            MOV AL, 80h
            MOV DX, 0093h
            OUT DX, AL        ; ppi2 control: all outputs -> clears PB0 low
            MOV DX, 0091h
            OUT DX, AL        ; PB0 remains low (gate asserted)
            MOV DX, 0080h
            IN AL, DX          ; reads ppi1 port A, wired through the gate
            MOV [0000h], AL
            HLT
        `),
    });

    const pins = new Map();
    let readTimeAdvances = 0;
    const board = {
        parts: [],
        nets: [],
        partMap: new Map(),
        setPin(pin, _mode, high) { pins.set(pin, !!high); },
        readPin(pin) {
            // The external data gate: PA0 follows ppi2.PB0. Before PB0 is
            // driven (at the pre-run boundary sync) the stale bus value is 1.
            if (pin === 'ppi1.PA0') return pins.get('ppi2.PB0') ?? true;
            return false;
        },
        advanceTo() {},
    };
    const advanceToProxy = new Proxy(board, {
        get(target, prop) {
            if (prop === 'advanceTo') {
                return () => { readTimeAdvances++; };
            }
            return target[prop];
        },
    });

    adapter.attachBoard(advanceToProxy);
    const before = readTimeAdvances;
    adapter.advanceNs(5_000_000);

    assert.equal(adapter.machine.mem[0], 0,
        'IN read the stale port value from before PB0 went low; the port was not '
        + 'sampled at the read');
    assert.equal(pins.get('ppi2.PB0'), false, 'the program really drove the gate low');
    assert.ok(readTimeAdvances > before + 1,
        'the read-time sample advances the board before reading the live input');
});
