// ENG-16 scanned displays: 8x8 matrix column scan from a 74LS161 counter and
// 74HC138 decoder with glyph rows from a 28C256 ROM, MC6845 glyph-row
// addressing across referencing cells, and a TileVGA tile change isolated to
// one cell.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { registerAllDevices } from '../src/register-all.js';
import { MC6845 } from '../src/mc6845.js';
import { TileVGA } from '../src/tilevga.js';

registerAllDevices();

const DIP28 = [
    'a14', 'a12', 'a7', 'a6', 'a5', 'a4', 'a3', 'a2', 'a1', 'a0',
    'd0', 'd1', 'd2', 'gnd', 'vcc', 'web', 'a13', 'a8', 'a9', 'a11',
    'oeb', 'a10', 'ceb', 'd7', 'd6', 'd5', 'd4', 'd3',
];
const net = (id, ...ts) => ({ id, terminals: ts.map(([part, terminal]) => ({ part, terminal })) });

function scanRig({ contents = new Array(8).fill(0xff), reverseRows = false } = {}) {
    const parts = [
        { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
        { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
        { id: 'MCU', kind: 'mcu', params: {}, terminals: ['P1.0', 'P1.1', 'P1.2'] },
        { id: 'U1', kind: '74ls161', params: {}, terminals: [
            'd0', 'd1', 'd2', 'd3', 'q0', 'q1', 'q2', 'q3',
            'clk', 'clrb', 'loadb', 'enp', 'ent', 'rco', 'vcc', 'gnd'] },
        { id: 'DEC', kind: '74hc138', params: {}, terminals: [
            'vcc', 'gnd', 'a', 'b', 'c', 'g1', 'g2ab', 'g2bb',
            'y0b', 'y1b', 'y2b', 'y3b', 'y4b', 'y5b', 'y6b', 'y7b'] },
        { id: 'ROM', kind: '28c256', params: { contents: Array.from(contents) }, terminals: DIP28 },
        { id: 'M1', kind: 'matrix8x8', params: { colActiveHigh: false, rowActiveHigh: true, windowNs: 8_200_000 },
            terminals: [...Array.from({ length: 8 }, (_, i) => `col${i}`), ...Array.from({ length: 8 }, (_, i) => `row${i}`)] },
    ];
    const nets = [
        net('vcc', ['VCC', 'vcc'], ['U1', 'vcc'], ['U1', 'loadb'], ['U1', 'enp'], ['U1', 'ent'],
            ['DEC', 'vcc'], ['ROM', 'vcc'], ['ROM', 'web']),
        net('gnd', ['GND', 'gnd'], ['U1', 'gnd'], ['DEC', 'gnd'], ['DEC', 'g2ab'], ['DEC', 'g2bb'],
            ['ROM', 'gnd'], ['ROM', 'ceb'], ['ROM', 'oeb'],
            ...['a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10', 'a11', 'a12', 'a13', 'a14'].map((p) => ['ROM', p])),
        net('clk', ['MCU', 'P1.0'], ['U1', 'clk']),
        net('clrb', ['MCU', 'P1.1'], ['U1', 'clrb']),
        net('decen', ['MCU', 'P1.2'], ['DEC', 'g1']),
    ];
    for (let i = 0; i < 3; i++) {
        nets.push(net(`q${i}`, ['U1', `q${i}`], ['DEC', ['a', 'b', 'c'][i]], ['ROM', `a${i}`]));
    }
    for (let i = 0; i < 8; i++) {
        nets.push(net(`col${i}`, ['DEC', `y${i}b`], ['M1', `col${i}`]));
        const row = reverseRows ? 7 - i : i;
        nets.push(net(`row${row}`, ['ROM', `d${i}`], ['M1', `row${row}`]));
    }
    const board = new BoardImpl(5.0);
    board.setNetlist(parts, nets);
    let now = 0n;
    const tick = (ns) => { now += BigInt(ns); board.advanceTo(now); };
    const settle = () => { tick(500_000); tick(500_000); };
    board.setPin('P1.0', 'pushpull', false);
    board.setPin('P1.1', 'pushpull', false);
    board.setPin('P1.2', 'pushpull', false);  // decoder disabled while clearing
    tick(8_600_000);                         // close the initial all-off matrix window
    board.setPin('P1.1', 'pushpull', true);   // release /CLR
    tick(10_000);
    board.setPin('P1.2', 'pushpull', true);   // enable 74HC138 outputs
    tick(1_000);
    // Hold the current column for ~1 ms, then pulse the counter to the next
    // scan position (10 us high + 10 us low keeps the edge clean).
    const scanStep = () => {
        tick(1_000_000);
        board.setPin('P1.0', 'pushpull', true); tick(10_000);
        board.setPin('P1.0', 'pushpull', false); tick(10_000);
    };
    const endScan = () => {
        board.setPin('P1.2', 'pushpull', false); // park all columns off
        tick(500_000);
    };
    return { board, tick, scanStep, endScan };
}

test('ENG-16: 74LS161+74HC138 select each matrix column for one eighth of the scan', () => {
    const { board, tick, scanStep, endScan } = scanRig({ contents: new Array(8).fill(0xff) });
    const selected = [];
    for (let step = 0; step < 8; step++) {
        const active = [];
        for (let c = 0; c < 8; c++) if (board.nodeVoltage(`col${c}`) < 2.5) active.push(c);
        selected.push(active);
        scanStep();
    }
    assert.deepEqual(selected, Array.from({ length: 8 }, (_, i) => [i]),
        'exactly one column is active at each of the eight scan positions');
    endScan();
    let lit = 0, dark = 0;
    for (let i = 0; i < 64; i++) {
        if (board.getDeviceState('M1').brightness[i] > 0.05) lit++;
        else dark++;
    }
    assert.equal(lit, 64, 'a full-scan all-on glyph keeps every pixel visible at 1/8 duty');
    assert.equal(dark, 0);
    const maxBrightness = Math.max(...board.getDeviceState('M1').brightness);
    assert.ok(maxBrightness <= 0.2 && maxBrightness >= 0.05,
        `each pixel is on for ~1/8 of the scan (measured ${maxBrightness})`);
});

test('ENG-16: a reversed row select gives a distinguishable frame', () => {
    const contents = new Array(8).fill(0x01);   // row 0 only
    const normal = scanRig({ contents });
    const reversed = scanRig({ contents, reverseRows: true });
    for (const rig of [normal, reversed]) {
        for (let i = 0; i < 8; i++) rig.scanStep();
        rig.endScan();
    }
    const a = normal.board.getDeviceState('M1').brightness;
    const b = reversed.board.getDeviceState('M1').brightness;
    assert.ok(a.slice(0, 8).every((v) => v > 0.05), 'normal: row 0 lit');
    assert.ok(a.slice(8).every((v) => v === 0), 'normal: rows 1-7 dark');
    assert.ok(b.slice(56, 64).every((v) => v > 0.05), 'reversed: row 7 lit');
    assert.ok(b.slice(0, 56).every((v) => v === 0), 'reversed: rows 0-6 dark');
    assert.notDeepEqual(Array.from(a), Array.from(b), 'reversing row select changes the frame');
});

test('ENG-16: a changed MC6845 glyph row alters every cell referencing that character', () => {
    const charset = new Uint8Array(256 * 8);
    for (let row = 0; row < 8; row++) charset[1 * 8 + row] = 0x18;
    const crtc = new MC6845({ charset, vramSize: 256 });
    const wr = (reg, val) => { crtc.write(0, reg); crtc.write(1, val); };
    wr(1, 3); wr(6, 1); wr(9, 7); wr(10, 0x20); // 3x1 cells, 8 scan lines, cursor off
    crtc.vram[0] = 1;
    crtc.vram[2] = 1;
    const before = crtc.videoFrame();
    const countLit = (frame) => {
        let n = 0;
        for (let i = 0; i < frame.rgba.length; i += 4) if (frame.rgba[i] > 0) n++;
        return n;
    };
    const base = countLit(before);
    charset[1 * 8 + 3] = 0x0F;                  // change row 3: left four pixels lit
    const after = crtc.videoFrame();
    assert.equal(countLit(after) - base, 4, 'changing one glyph row from 2 to 4 lit pixels changes both referencing cells (+2 each)');
    // Cell 0 and cell 2 are identical before and after.
    const cell = (frame, col) => {
        const px = [];
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
            px.push(frame.rgba[((y * frame.width) + col * 8 + x) * 4]);
        }
        return px;
    };
    assert.deepEqual(cell(before, 0), cell(before, 2));
    assert.deepEqual(cell(after, 0), cell(after, 2));
    assert.notDeepEqual(cell(before, 0), cell(after, 0));
});

test('ENG-16: a TileVGA tile change affects only its own cell', () => {
    const c = new TileVGA({ clockHz: 60 });
    // Two cells both show 'H' in palette 1 (green on black).
    c.write(0x0210, 0x48); c.write(0x0211, 0x01);
    c.write(0x0212, 0x48); c.write(0x0213, 0x01);
    c.write(0x0b70 + 16, 0x00); c.write(0x0b70 + 17, 0x30);
    c.write(0x0200, 0x02); c.advance(1);
    const base = c.videoFrame();
    const cell = (frame, tile) => {
        const px = [];
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
            const i = ((y * frame.width) + tile * 8 + x) * 4;
            px.push(frame.rgba[i], frame.rgba[i + 1], frame.rgba[i + 2]);
        }
        return px;
    };
    assert.deepEqual(cell(base, 0), cell(base, 1), 'both cells initially show H');
    c.write(0x0212, 0x49); // cell 1 -> 'I'
    c.write(0x0200, 0x02); c.advance(1);
    const after = c.videoFrame();
    assert.deepEqual(cell(after, 0), cell(base, 0), 'unchanged cell stays identical');
    assert.notDeepEqual(cell(after, 1), cell(base, 1), 'changed tile cell differs');
});
