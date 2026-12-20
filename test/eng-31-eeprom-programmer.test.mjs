// ENG-31 · 28C256 EEPROM programmer.
//
// Reuses the edge-committed 28c256 board model in src/devices/bus-memory.js:
// a wired writer programs a pattern and reads it back, the verified bytes boot
// a second W65C02 fixture, and write protection, a stuck-high /WE and an
// address swap between programming and verification each produce a mismatch.
//
// TIMING APPROXIMATION (declared by the model and this fixture): a byte
// commits on the trailing edge of the write cycle. The 28C256's internal
// millisecond write time, /DATA polling and toggle-bit busy status are not
// modelled, so this fixture checks commit edges and readback, not a real
// programming delay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { registerAllDevices } from '../src/register-all.js';
import { M6502Machine } from '../src/m6502-machine.js';
import { assembleW65C02 } from '../src/m6502-assemble.js';

registerAllDevices();

const DIP28 = [
    'a14', 'a12', 'a7', 'a6', 'a5', 'a4', 'a3', 'a2', 'a1', 'a0',
    'd0', 'd1', 'd2', 'gnd', 'vcc', 'web', 'a13', 'a8', 'a9', 'a11',
    'oeb', 'a10', 'ceb', 'd7', 'd6', 'd5', 'd4', 'd3',
];
const net = (id, ...ts) => ({ id, terminals: ts.map(([part, terminal]) => ({ part, terminal })) });
const ADDR = Array.from({ length: 15 }, (_, i) => `a${i}`);
const DATA = Array.from({ length: 8 }, (_, i) => `d${i}`);

function programmerRig({ params = {}, stuckWe = null } = {}) {
    const addrPins = ADDR.map((_, i) => `PA${i}`);
    const dataPins = DATA.map((_, i) => `PD${i}`);
    const mcuList = [
        ...addrPins, 'CS', 'OE', ...(stuckWe ? [] : ['WE']), ...dataPins,
    ];
    const parts = [
        { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
        { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
        { id: 'ROM', kind: '28c256', params, terminals: DIP28 },
        { id: 'MCU', kind: 'mcu', params: {}, terminals: mcuList },
    ];
    const nets = [
        net('vcc', ['VCC', 'vcc'], ['ROM', 'vcc']),
        net('gnd', ['GND', 'gnd'], ['ROM', 'gnd']),
        net('cs', ['MCU', 'CS'], ['ROM', 'ceb']),
        net('oe', ['MCU', 'OE'], ['ROM', 'oeb']),
    ];
    if (stuckWe === 'high') nets.push(net('we', ['VCC', 'vcc'], ['ROM', 'web']));
    else if (stuckWe === 'low') nets.push(net('we', ['GND', 'gnd'], ['ROM', 'web']));
    else nets.push(net('we', ['MCU', 'WE'], ['ROM', 'web']));
    for (let i = 0; i < 15; i++) {
        nets.push(net(`a${i}`, ['MCU', addrPins[i]], ['ROM', ADDR[i]]));
    }
    for (let i = 0; i < 8; i++) {
        nets.push(net(`d${i}`, ['MCU', dataPins[i]], ['ROM', DATA[i]]));
    }
    const board = new BoardImpl(5.0);
    board.setNetlist(parts, nets);
    let t = 0n;
    const tick = () => { t += 10_000n; board.advanceTo(t); };
    const set = (pin, value) => board.setPin(pin, 'pushpull', !!value);
    const setWe = (value) => { if (!stuckWe) set('WE', value); };
    let swap = null;
    const rig = {
        board,
        tick,
        setSwap(pair) { swap = pair; },
        addr(address) {
            let mapped = address;
            if (swap) {
                const [i, j] = swap;
                const bi = (address >> i) & 1, bj = (address >> j) & 1;
                if (bi !== bj) mapped = address ^ (1 << i) ^ (1 << j);
            }
            for (let i = 0; i < 15; i++) set(addrPins[i], (mapped >> i) & 1);
        },
        idle() {
            set('CS', 1); set('OE', 1); setWe(1);
            for (let i = 0; i < 8; i++) board.setPin(`PD${i}`, 'input', false);
            tick();
        },
        beginWrite(address, value) {
            rig.addr(address);
            for (let i = 0; i < 8; i++) set(`PD${i}`, (value >> i) & 1);
            set('OE', 1); set('CS', 0); setWe(0);
            tick(); tick();
        },
        endWrite() {
            setWe(1); set('CS', 1);
            tick();
        },
        write(address, value) {
            rig.beginWrite(address, value);
            rig.endWrite();
        },
        read(address) {
            rig.addr(address);
            for (let i = 0; i < 8; i++) board.setPin(`PD${i}`, 'input', false);
            setWe(1); set('CS', 0); set('OE', 0);
            tick(); tick();
            let byte = 0;
            for (let i = 0; i < 8; i++) if (board.nodeVoltage(`d${i}`) > 2.5) byte |= 1 << i;
            set('CS', 1); set('OE', 1);
            return byte;
        },
        memory() { return board.getDeviceState('ROM').mem; },
    };
    rig.idle();
    return rig;
}

const patternOf = (n) => Array.from({ length: n }, (_, i) => (0x11 * (i + 1) + 3) & 0xff);

test('ENG-31: programs a pattern on the write trailing edge and reads every byte back', () => {
    const rig = programmerRig();
    const pattern = patternOf(32);
    rig.beginWrite(5, pattern[5]);
    assert.equal(rig.memory()[5], 0xff, 'untouched while /WE is still low (no trailing edge yet)');
    rig.endWrite();
    assert.equal(rig.memory()[5], pattern[5], 'the byte commits when the cycle ends');
    for (const at of [0x0000, 0x0007, 0x001f, 0x7ffc, 0x7fff]) {
        const value = (0x40 + at) & 0xff;
        rig.write(at, value);
        assert.equal(rig.read(at), value, `readback at $${at.toString(16)}`);
    }
    for (let i = 0; i < pattern.length; i++) rig.write(i, pattern[i]);
    for (let i = 0; i < pattern.length; i++) {
        assert.equal(rig.read(i), pattern[i], `pattern readback at ${i}`);
    }
});

test('ENG-31: exported verified bytes boot a second W65C02 fixture', () => {
    const source = `lda #$5a
sta $0020
lda #$a5
sta $0021
ldx #$00
inc $0022
stp
`;
    const assembled = assembleW65C02(source, { origin: 0x8000 });
    const image = new Uint8Array(0x8000).fill(0xff);
    image.set(assembled.bytes, 0);
    image[0x7ffc] = assembled.entry & 0xff;
    image[0x7ffd] = (assembled.entry >> 8) & 0xff;

    const rig = programmerRig();
    const written = [];
    for (let i = 0; i < image.length; i++) {
        if (image[i] !== 0xff) { rig.write(i, image[i]); written.push(i); }
    }
    assert.ok(written.length >= 10, 'the image has programmed bytes');
    for (const at of written) assert.equal(rig.read(at), image[at], `verify $${at.toString(16)}`);
    for (const at of [0x0000, 0x0100, 0x7ffb]) {
        if (image[at] !== 0xff) continue;
        assert.equal(rig.read(at), 0xff, `erased byte $${at.toString(16)} stays 0xff`);
    }
    const transferred = rig.memory().slice();
    assert.deepEqual(transferred, image, 'exported bytes equal the verified image');

    const machine = new M6502Machine({
        clockHz: 1_000_000,
        regions: [
            { kind: 'ram', start: 0x0000, end: 0x3fff },
            { kind: 'rom', start: 0x8000, end: 0xffff },
        ],
        chips: [],
    }, {});
    machine.loadRom(Uint8Array.from(transferred));
    machine.mem[0xfffc] = 0x00;
    machine.mem[0xfffd] = 0x80;
    machine.reset();
    for (let i = 0; i < 100 && !machine.cpu.stopped; i++) machine.step();
    assert.equal(machine.cpu.stopped, true, 'the transferred image executes to STP');
    assert.equal(machine.mem[0x0020], 0x5a);
    assert.equal(machine.mem[0x0021], 0xa5);
});

test('ENG-31: read-only write protection makes the intended pattern differ', () => {
    const original = patternOf(32);
    const rig = programmerRig({ params: { readOnly: true, contents: original } });
    const intended = patternOf(32).map((v) => v ^ 0xff);
    for (let i = 0; i < intended.length; i++) rig.write(i, intended[i]);
    const readback = intended.map((_, i) => rig.read(i));
    assert.deepEqual(readback, original, 'the protected image is unchanged');
    assert.notDeepEqual(readback, intended, 'readback mismatches the intended pattern');
});

test('ENG-31: a stuck-high /WE makes programming silently fail verification', () => {
    const intended = patternOf(16);
    const rig = programmerRig({ stuckWe: 'high' });
    for (let i = 0; i < intended.length; i++) rig.write(i, intended[i]);
    const readback = intended.map((_, i) => rig.read(i));
    assert.deepEqual(readback, new Array(intended.length).fill(0xff), 'the erased part never programmed');
    assert.notDeepEqual(readback, intended, 'verification reports the mismatch');
});

test('ENG-31: an address swap between programming and verification mismatches both ways', () => {
    const pattern = patternOf(16);
    const swap = [1, 2];   // PA1 and PA2 exchanged

    const programCorrect = programmerRig();
    for (let i = 0; i < pattern.length; i++) programCorrect.write(i, pattern[i]);
    programCorrect.setSwap(swap);
    const verifySwapped = pattern.map((_, i) => programCorrect.read(i));
    assert.notDeepEqual(verifySwapped, pattern, 'swapped verification reads the wrong addresses');
    assert.ok(pattern.some((v, i) => verifySwapped[i] !== v));

    const programSwapped = programmerRig();
    programSwapped.setSwap(swap);
    for (let i = 0; i < pattern.length; i++) programSwapped.write(i, pattern[i]);
    programSwapped.setSwap(null);
    const verifyFixed = pattern.map((_, i) => programSwapped.read(i));
    assert.notDeepEqual(verifyFixed, pattern, 'correct verification catches swapped programming');
    assert.ok(pattern.some((v, i) => verifyFixed[i] !== v));
});
