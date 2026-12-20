// LAB-01: 28C256 EEPROM programmer. Write a pattern and read it back, locate
// a stuck address bit by its aliasing pairs, prove write protection keeps
// the image intact, then transfer a verified W65C02 image to a second
// circuit and boot it.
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

function programmerRig({ params = {}, stuckAddressLine = null } = {}) {
    const addrPins = ADDR.map((_, i) => `PA${i}`);
    const dataPins = DATA.map((_, i) => `PD${i}`);
    const mcuList = [
        ...addrPins.filter((_, i) => i !== stuckAddressLine),
        'CS', 'OE', 'WE', ...dataPins,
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
        net('we', ['MCU', 'WE'], ['ROM', 'web']),
    ];
    for (let i = 0; i < 15; i++) {
        if (i === stuckAddressLine) nets.push(net(`stuck_a${i}`, ['GND', 'gnd'], ['ROM', ADDR[i]]));
        else nets.push(net(`a${i}`, ['MCU', addrPins[i]], ['ROM', ADDR[i]]));
    }
    for (let i = 0; i < 8; i++) {
        nets.push(net(`d${i}`, ['MCU', dataPins[i]], ['ROM', DATA[i]]));
    }
    const board = new BoardImpl(5.0);
    board.setNetlist(parts, nets);
    let t = 0n;
    const tick = () => { t += 10_000n; board.advanceTo(t); };
    const set = (pin, value) => board.setPin(pin, 'pushpull', !!value);
    const rig = {
        board,
        tick,
        addr(address) {
            for (let i = 0; i < 15; i++) if (i !== stuckAddressLine) set(addrPins[i], (address >> i) & 1);
        },
        idle() {
            set('CS', 1); set('OE', 1); set('WE', 1);
            for (let i = 0; i < 8; i++) board.setPin(`PD${i}`, 'input', false);
            tick();
        },
        write(address, value) {
            rig.addr(address);
            for (let i = 0; i < 8; i++) set(`PD${i}`, (value >> i) & 1);
            set('OE', 1); set('CS', 0); set('WE', 0);
            tick(); tick();
            set('WE', 1); set('CS', 1);
            tick();
        },
        writeWeHigh(address, value) {
            rig.addr(address);
            for (let i = 0; i < 8; i++) set(`PD${i}`, (value >> i) & 1);
            set('OE', 1); set('WE', 1); set('CS', 0);
            tick(); tick();
            set('CS', 1);
            tick();
        },
        read(address) {
            rig.addr(address);
            for (let i = 0; i < 8; i++) board.setPin(`PD${i}`, 'input', false);
            set('WE', 1); set('CS', 0); set('OE', 0);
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

test('LAB-01: write a pattern, read every byte back, and prove the /WE-high guard', () => {
    const rig = programmerRig();
    const pattern = Array.from({ length: 16 }, (_, i) => (0x11 * (i + 1)) & 0xff);
    for (let i = 0; i < pattern.length; i++) rig.write(i, pattern[i]);
    const before = rig.memory().slice(0, 16);
    assert.deepEqual(Array.from(before), pattern, 'every programmed byte landed');
    for (let i = 0; i < pattern.length; i++) {
        assert.equal(rig.read(i), pattern[i], `readback at ${i}`);
    }
    // /WE high during a selected cycle must not change storage.
    rig.writeWeHigh(3, 0xee);
    assert.equal(rig.read(3), pattern[3], '/WE high leaves the byte intact');
    // High-address writes (reset-vector offsets) work through A14..A8.
    rig.write(0x7ffc, 0x00);
    rig.write(0x7ffd, 0x80);
    assert.equal(rig.read(0x7ffc), 0x00);
    assert.equal(rig.read(0x7ffd), 0x80);
});

test('LAB-01: a stuck address line is located from its aliasing pairs', () => {
    const stuckBit = 1;
    const pattern = Array.from({ length: 16 }, (_, i) => (0x21 + i * 7) & 0xff);
    const good = programmerRig();
    const bad = programmerRig({ stuckAddressLine: stuckBit });
    for (let i = 0; i < pattern.length; i++) {
        good.write(i, pattern[i]);
        bad.write(i, pattern[i]);
    }
    const goodRead = pattern.map((_, i) => good.read(i));
    const badRead = pattern.map((_, i) => bad.read(i));
    assert.deepEqual(goodRead, pattern, 'good programmer reads the pattern');
    const aliases = [];
    for (let i = 0; i < pattern.length; i++) {
        if (badRead[i] === goodRead[i]) continue;
        for (let j = 0; j < pattern.length; j++) {
            if (i !== j && badRead[i] === badRead[j] && (i ^ j) === (1 << stuckBit)) {
                aliases.push(i, j);
            }
        }
    }
    const uniqueAliases = [...new Set(aliases)];
    assert.ok(uniqueAliases.length > 0, 'the bad programmer shows aliases');
    let commonBit = -1;
    for (let bit = 0; bit < 4; bit++) {
        const pairs = [];
        for (let i = 0; i < pattern.length; i++) {
            if ((i & (1 << bit)) === 0 && badRead[i] === badRead[i | (1 << bit)]) pairs.push(i);
        }
        if (pairs.length === 8) commonBit = bit;
    }
    assert.equal(commonBit, stuckBit, 'aliasing pairs identify stuck address bit 1');
    assert.equal(bad.read(2), bad.read(0), 'address 2 aliases address 0');
    assert.equal(bad.read(3), bad.read(1), 'address 3 aliases address 1');
    assert.equal(bad.read(0), pattern[2], 'address 0 holds the later alias-2 write');
    assert.notEqual(bad.read(0), pattern[0], 'the stuck bit is visible as a wrong readback');
});

test('LAB-01: readOnly write protection keeps the stored image intact', () => {
    const original = Array.from({ length: 32 }, (_, i) => (0xa0 + i) & 0xff);
    const rig = programmerRig({ params: { readOnly: true, contents: original } });
    assert.equal(rig.read(0), original[0], 'original image is readable');
    rig.write(0, 0x00);
    rig.write(1, 0xff);
    assert.equal(rig.read(0), original[0], 'protected byte 0 unchanged');
    assert.equal(rig.read(1), original[1], 'protected byte 1 unchanged');
    assert.deepEqual(Array.from(rig.memory().slice(0, 32)), original, 'full image intact');
});

test('LAB-01: transfer a verified original image to a second circuit and boot it', () => {
    const source = `lda #$5a
sta $0020
lda #$c3
sta $0021
stp
`;
    const assembled = assembleW65C02(source, { origin: 0x8000 });
    const image = new Uint8Array(0x8000).fill(0xff);
    image.set(assembled.bytes, 0);
    image[0x7ffc] = assembled.entry & 0xff;
    image[0x7ffd] = (assembled.entry >> 8) & 0xff;
    // Programmer sees an erased 28C256 (0xFF fill); only non-erased bytes are written.
    const rig = programmerRig();
    const written = [];
    for (let i = 0; i < image.length; i++) {
        if (image[i] !== 0xff) { rig.write(i, image[i]); written.push(i); }
    }
    assert.ok(written.length >= 10, 'image has programmed bytes');
    // Read back every programmed byte plus representative erased offsets.
    for (const at of written) {
        assert.equal(rig.read(at), image[at], `programmer readback at $${at.toString(16)}`);
    }
    for (const at of [0x0100, 0x1234, 0x7ffb]) {
        assert.equal(image[at], 0xff, 'erased image offset');
        assert.equal(rig.read(at), 0xff, `erased readback at $${at.toString(16)}`);
    }
    // Transfer the programmer's verified EEPROM contents to a second circuit.
    const transferred = rig.memory().slice();
    assert.deepEqual(transferred, image, 'EEPROM storage matches the verified image');

    // Second circuit: a fresh W65C02 machine boots the transferred 32K ROM.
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
    assert.equal(machine.cpu.stopped, true, 'transferred image executes to STP');
    assert.equal(machine.mem[0x0020], 0x5a);
    assert.equal(machine.mem[0x0021], 0xc3);
});
