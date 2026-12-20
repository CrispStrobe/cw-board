// VID-01: build a discrete 8x8 LED display from a 555-clocked 74LS161,
// a 74HC138 active-low column decoder and a 28C256 ROM supplying row data.
// The 555 is a wired R/C astable (not the free-running params shortcut),
// the ROM bank selects animation frames, and swapping decoder address bits
// permutes the scanned columns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { registerAllDevices } from '../src/register-all.js';
import { MATRIX_LEVELS } from '../src/devices/matrix8x8.js';

registerAllDevices();

// JEDEC 28-pin 32Kx8 pinout, matching bus-memory.js DIP28().
const DIP28 = [
    'a14', 'a12', 'a7', 'a6', 'a5', 'a4', 'a3', 'a2', 'a1', 'a0',
    'd0', 'd1', 'd2', 'gnd', 'vcc', 'web', 'a13', 'a8', 'a9', 'a11',
    'oeb', 'a10', 'ceb', 'd7', 'd6', 'd5', 'd4', 'd3',
];
const net = (id, ...ts) => ({ id, terminals: ts.map(([part, terminal]) => ({ part, terminal })) });

// 555 astable R1=R2=10 kOhm, C=100 nF:
// T = ln(2) * (R1 + 2*R2) * C = 2.079 ms (~481 Hz). One full 8-column scan
// is 8*T = 16.632 ms, which is also the matrix POV integration window, so
// every pixel at 1/8 scan duty integrates to 0.125.
const SCAN_WINDOW_NS = 16_632_000;

function frameContents({ frames, swapDecoderAddress = false } = {}) {
    // Bank bits A8/A9 select one of four 8-byte frames; A0-A2 are the
    // scanning counter, so frame[column] holds the row bits for that column.
    const contents = new Uint8Array(0x400).fill(0);
    frames.forEach((frame, bank) => {
        for (let col = 0; col < 8; col++) contents[bank * 0x100 + col] = frame[col];
    });
    return { contents, swapDecoderAddress };
}

function vidRig({ contents, swapDecoderAddress = false }) {
    const parts = [
        { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
        { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
        { id: 'U555', kind: 'timer_555', params: {}, terminals: [
            'vcc', 'gnd', 'trigger', 'threshold', 'control', 'discharge', 'output', 'reset'] },
        { id: 'R1', kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] },
        { id: 'R2', kind: 'resistor', params: { ohms: 10000 }, terminals: ['a', 'b'] },
        { id: 'C1', kind: 'capacitor', params: { farads: 100e-9 }, terminals: ['a', 'b'] },
        { id: 'U161', kind: '74ls161', params: {}, terminals: [
            'd0', 'd1', 'd2', 'd3', 'q0', 'q1', 'q2', 'q3',
            'clk', 'clrb', 'loadb', 'enp', 'ent', 'rco', 'vcc', 'gnd'] },
        { id: 'DEC', kind: '74hc138', params: {}, terminals: [
            'vcc', 'gnd', 'a', 'b', 'c', 'g1', 'g2ab', 'g2bb',
            'y0b', 'y1b', 'y2b', 'y3b', 'y4b', 'y5b', 'y6b', 'y7b'] },
        { id: 'ROM', kind: '28c256', params: { contents }, terminals: DIP28 },
        { id: 'M1', kind: 'matrix8x8', params: {
            colActiveHigh: false, rowActiveHigh: true, windowNs: SCAN_WINDOW_NS,
        }, terminals: [
            ...Array.from({ length: 8 }, (_, i) => `col${i}`),
            ...Array.from({ length: 8 }, (_, i) => `row${i}`),
        ] },
        { id: 'MCU', kind: 'mcu', params: {}, terminals: ['P1.3', 'P1.4'] },
    ];
    const nets = [
        net('vcc',
            ['VCC', 'vcc'], ['U555', 'vcc'], ['U555', 'reset'], ['R1', 'a'],
            ['U161', 'vcc'], ['U161', 'clrb'], ['U161', 'loadb'], ['U161', 'enp'], ['U161', 'ent'],
            ['DEC', 'vcc'], ['DEC', 'g1'], ['ROM', 'vcc'], ['ROM', 'web']),
        net('gnd',
            ['GND', 'gnd'], ['U555', 'gnd'], ['C1', 'b'], ['U161', 'gnd'],
            ['DEC', 'gnd'], ['DEC', 'g2ab'], ['DEC', 'g2bb'],
            ['ROM', 'gnd'], ['ROM', 'ceb'], ['ROM', 'oeb'],
            ...['a3', 'a4', 'a5', 'a6', 'a7', 'a10', 'a11', 'a12', 'a13', 'a14']
                .map((p) => ['ROM', p])),
        // 555 astable network: VCC -> R1 -> discharge/threshold -> R2 -> C1.
        net('discharge', ['R1', 'b'], ['U555', 'discharge'], ['R2', 'a']),
        net('capacitor', ['R2', 'b'], ['U555', 'threshold'], ['U555', 'trigger'], ['C1', 'a']),
        // The 555 output clocks the 74LS161 directly.
        net('clk', ['U555', 'output'], ['U161', 'clk']),
        net('bank0', ['MCU', 'P1.3'], ['ROM', 'a8']),
        net('bank1', ['MCU', 'P1.4'], ['ROM', 'a9']),
    ];
    // Address bits 0..2 feed the ROM; optionally swap Q0/Q1 into the 138.
    const decPins = swapDecoderAddress
        ? [['a', 'q1'], ['b', 'q0'], ['c', 'q2']]
        : [['a', 'q0'], ['b', 'q1'], ['c', 'q2']];
    for (const [decPin, qPin] of decPins) {
        nets.push(net(`dec_${decPin}`, ['U161', qPin], ['DEC', decPin]));
    }
    for (let i = 0; i < 8; i++) {
        if (i < 3) nets.push(net(`rom_a${i}`, ['U161', `q${i}`], ['ROM', `a${i}`]));
        nets.push(net(`col${i}`, ['DEC', `y${i}b`], ['M1', `col${i}`]));
        nets.push(net(`row${i}`, ['ROM', `d${i}`], ['M1', `row${i}`]));
    }
    const board = new BoardImpl(5.0);
    board.setNetlist(parts, nets);
    board.setPower(true);
    board.setPin('P1.3', 'pushpull', false);
    board.setPin('P1.4', 'pushpull', false);
    let now = 0n;
    const step = (ns) => { now += BigInt(ns); board.advanceTo(now); };
    const run = (ms, each) => {
        const steps = Math.round(ms * 1000 / 100);
        for (let i = 0; i < steps; i++) {
            step(100_000);
            if (each) each();
        }
    };
    const setBank = (bank) => {
        board.setPin('P1.3', 'pushpull', Boolean(bank & 1));
        board.setPin('P1.4', 'pushpull', Boolean(bank & 2));
    };
    const litPixels = () => {
        const { brightness } = board.getDeviceState('M1');
        const lit = [];
        for (let row = 0; row < 8; row++) {
            for (let col = 0; col < 8; col++) {
                if (brightness[row * 8 + col] > 0.05) lit.push([col, row, brightness[row * 8 + col]]);
            }
        }
        return lit;
    };
    return { board, step, run, setBank, litPixels };
}

// Four animation frames: a single dot walking down the diagonal for three
// banks, then an all-on glyph for the duty/integration check.
const FRAMES = [
    Array.from({ length: 8 }, (_, col) => 1 << col),
    Array.from({ length: 8 }, (_, col) => 1 << ((col + 1) % 8)),
    Array.from({ length: 8 }, (_, col) => 1 << ((col + 2) % 8)),
    Array.from({ length: 8 }, () => 0xFF),
];

test('VID-01: a 555 astable clocks 74LS161 so 74HC138 selects each matrix column alone', () => {
    const rig = vidRig(frameContents({ frames: FRAMES }));
    const seen = new Set();
    let maxActive = 0;
    let activeSamples = 0;
    // Prime the 555, then sample 25 ms (more than a full 16.63 ms scan).
    rig.run(5);
    rig.run(25, () => {
        const active = [];
        for (let col = 0; col < 8; col++) {
            if (rig.board.nodeVoltage(`col${col}`) < 2.5) active.push(col);
        }
        maxActive = Math.max(maxActive, active.length);
        if (active.length === 1) { seen.add(active[0]); activeSamples++; }
    });
    assert.equal(maxActive, 1, 'never more than one column active at once');
    assert.deepEqual([...seen].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7],
        'all eight columns light individually during the scan');
    assert.ok(activeSamples >= 80, `one selected column on almost every sample (${activeSamples})`);

    // The clock really came from the wired 555 R/C: count 74LS161 steps over
    // 50 ms at ~481 Hz (~2.079 ms period) and check the counter wraps 0..7.
    const rig2 = vidRig(frameContents({ frames: FRAMES }));
    const counts = [];
    let lastCount = -1;
    rig2.run(50, () => {
        const count = rig2.board.getDeviceState('U161')._count;
        if (count !== lastCount) { counts.push(count); lastCount = count; }
    });
    const transitions = counts.filter((value, index) => index > 0 && value !== counts[index - 1]).length;
    assert.ok(transitions >= 20 && transitions <= 25,
        `~24 555 clock rises over 50 ms (got ${transitions})`);
    assert.deepEqual([...new Set(counts.map((n) => n & 7))].sort((a, b) => a - b),
        [0, 1, 2, 3, 4, 5, 6, 7], 'the 161 low three bits visit all eight scan positions');
});

test('VID-01: at 1/8 duty the complete 8x8 pattern stays visible', () => {
    const rig = vidRig(frameContents({ frames: FRAMES }));
    rig.run(5);
    rig.setBank(3);                 // all-on frame
    rig.run(35);                    // at least one full clean integration window
    const lit = rig.litPixels();
    assert.equal(lit.length, 64, 'all 64 pixels are lit');
    for (const [col, row, brightness] of lit) {
        assert.ok(brightness > 0.10 && brightness < 0.15,
            `pixel (${col},${row}) integrates at ~1/8 duty: ${brightness}`);
    }
    const state = rig.board.getDeviceState('M1');
    assert.ok(state.levels.every((level) => level === 1),
        `1/8-duty pixels quantize to visible dim level 1, not off (got distinct ${[...new Set(state.levels)]})`);
    assert.ok(state.levels.every((level) => level >= 1 && level <= MATRIX_LEVELS));
});

test('VID-01: switching the ROM bank animates the frame, and an address swap permutes columns', () => {
    const rig = vidRig(frameContents({ frames: FRAMES }));
    rig.run(5);
    const expected = [0, 1, 2].map((bank) => {
        rig.setBank(bank);
        rig.run(35);
        const lit = rig.litPixels();
        assert.equal(lit.length, 8, `bank ${bank} lights one diagonal pixel per column`);
        const pixels = lit.map(([col, row]) => `${col},${row}`).sort();
        const wanted = Array.from({ length: 8 }, (_, col) => `${col},${(col + bank) % 8}`).sort();
        assert.deepEqual(pixels, wanted, `bank ${bank} shows the expected shifted diagonal`);
        return pixels.join('|');
    });
    assert.equal(new Set(expected).size, 3, 'each bank shows a distinct animation frame');

    // Swap Q0 and Q1 on the 74HC138 address pins while the ROM still sees
    // the true counter. Column n is now selected at counter state p(n),
    // where p swaps the low two bits: 0,2,1,3,4,6,5,7.
    const swapped = vidRig(frameContents({ frames: FRAMES, swapDecoderAddress: true }));
    swapped.run(5);
    swapped.run(35);
    const swapLit = swapped.litPixels();
    const swapPerm = [0, 2, 1, 3, 4, 6, 5, 7];
    assert.equal(swapLit.length, 8, 'the swapped address test still shows one dot per column');
    const expectedSwap = swapPerm.map((col, n) => `${col},${n}`).sort();
    assert.deepEqual(swapLit.map(([col, row]) => `${col},${row}`).sort(), expectedSwap,
        'swapping decoder address bits permutes the lit columns exactly');
    for (const [col, row, brightness] of swapLit) {
        assert.ok(Math.abs(brightness - 0.125) < 0.025,
            `swapped column (${col},${row}) keeps 1/8 duty: ${brightness}`);
    }
});
