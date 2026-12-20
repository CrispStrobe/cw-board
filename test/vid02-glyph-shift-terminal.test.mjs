// VID-02: glyph ROM + 74HC165 shift register on the discrete display, and
// observable MC6845 scan addressing on the Z80 monochrome terminal.
// A known character serializes in the expected bit order, changing one glyph
// row changes every referencing cell, and display start / cursor addressing
// work at the first and last visible cells.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { registerAllDevices } from '../src/register-all.js';
import { MC6845 } from '../src/mc6845.js';
import { extractZ80Machine } from '../src/z80-extract.js';
import { Z80Machine } from '../src/z80-machine.js';
import { FUNSCII } from '../src/funscii-font.js';

registerAllDevices();

// Same 8x8 glyph shape used by both the discrete ROM rig and the CRTC test.
const GLYPH_A = [0x18, 0x24, 0x42, 0x7e, 0x42, 0x42, 0x42, 0x00];
const DIP28 = [
    'a14', 'a12', 'a7', 'a6', 'a5', 'a4', 'a3', 'a2', 'a1', 'a0',
    'd0', 'd1', 'd2', 'gnd', 'vcc', 'web', 'a13', 'a8', 'a9', 'a11',
    'oeb', 'a10', 'ceb', 'd7', 'd6', 'd5', 'd4', 'd3',
];
const net = (id, ...ts) => ({ id, terminals: ts.map(([part, terminal]) => ({ part, terminal })) });

function glyphRom(overrides = {}) {
    const contents = new Uint8Array(0x800).fill(0);
    const base = 0x41 * 8;
    GLYPH_A.forEach((byte, row) => { contents[base + row] = byte; });
    for (const [row, byte] of Object.entries(overrides)) contents[base + Number(row)] = byte;
    return contents;
}

function shiftRig(contents) {
    const parts = [
        { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
        { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
        { id: 'ROM', kind: '28c256', params: { contents }, terminals: DIP28 },
        { id: 'SHIFT', kind: '74hc165', params: {}, terminals: [
            'vcc', 'gnd', 'shldb', 'clk', 'clkinh', 'ser',
            'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'qh', 'qhb'] },
        { id: 'MCU', kind: 'mcu', params: {}, terminals: [
            ...Array.from({ length: 11 }, (_, i) => `P1.${i}`), 'P1.11', 'P1.12', 'P2.0'] },
    ];
    const nets = [
        net('vcc', ['VCC', 'vcc'], ['ROM', 'vcc'], ['ROM', 'web'], ['SHIFT', 'vcc']),
        net('gnd', ['GND', 'gnd'], ['ROM', 'gnd'], ['ROM', 'ceb'], ['ROM', 'oeb'],
            ['SHIFT', 'gnd'], ['SHIFT', 'clkinh'], ['SHIFT', 'ser'],
            ...['a11', 'a12', 'a13', 'a14'].map((p) => ['ROM', p])),
        net('shldb', ['MCU', 'P1.11'], ['SHIFT', 'shldb']),
        net('clk', ['MCU', 'P1.12'], ['SHIFT', 'clk']),
        net('qh', ['MCU', 'P2.0'], ['SHIFT', 'qh']),
    ];
    for (let i = 0; i < 11; i++) nets.push(net(`a${i}`, ['MCU', `P1.${i}`], ['ROM', `a${i}`]));
    // QH outputs stage H first: D7 -> H ... D0 -> A gives MSB-first serial.
    for (let bit = 0; bit < 8; bit++) {
        const stage = String.fromCharCode(97 + bit);
        nets.push(net(`d${bit}`, ['ROM', `d${bit}`], ['SHIFT', stage]));
    }
    const board = new BoardImpl(5.0);
    board.setNetlist(parts, nets);
    let now = 0n;
    const tick = (ns = 5_000) => { now += BigInt(ns); board.advanceTo(now); };
    board.setPin('P2.0', 'input', false);
    board.setPin('P1.11', 'pushpull', false);
    board.setPin('P1.12', 'pushpull', false);
    tick(10_000);
    const setAddress = (addr) => {
        for (let i = 0; i < 11; i++) board.setPin(`P1.${i}`, 'pushpull', Boolean((addr >> i) & 1));
        tick(10_000);
    };
    const readQh = () => (board.readAnalog('P2.0') > 2.5 ? 1 : 0);
    const shiftRow = (charCode, row) => {
        setAddress(charCode * 8 + row);
        board.setPin('P1.11', 'pushpull', false); // /SH-LD low: parallel load
        tick(10_000);
        board.setPin('P1.11', 'pushpull', true);
        tick(5_000);
        const bits = [readQh()];                 // H = D7 leaves first
        for (let i = 0; i < 7; i++) {
            board.setPin('P1.12', 'pushpull', true);
            tick(5_000);
            bits.push(readQh());
            board.setPin('P1.12', 'pushpull', false);
            tick(5_000);
        }
        return bits;
    };
    return { board, shiftRow, readQh };
}

function bitsOf(byte) {
    return Array.from({ length: 8 }, (_, i) => (byte >> (7 - i)) & 1);
}

test('VID-02: glyph ROM into 74HC165 shifts a known character MSB-first', () => {
    const rig = shiftRig(glyphRom());
    for (let row = 0; row < 8; row++) {
        assert.deepEqual(rig.shiftRow(0x41, row), bitsOf(GLYPH_A[row]),
            `glyph A row ${row} serializes D7..D0`);
    }
    assert.deepEqual(rig.shiftRow(0x41, 3), [0, 1, 1, 1, 1, 1, 1, 0],
        'row 3 = $7E comes out as 0,1,1,1,1,1,1,0');

    // Changing one glyph ROM row changes that row's serial stream and leaves
    // every other row of the glyph untouched.
    const edited = shiftRig(glyphRom({ 3: 0x81 }));
    for (let row = 0; row < 8; row++) {
        const expected = bitsOf(row === 3 ? 0x81 : GLYPH_A[row]);
        assert.deepEqual(edited.shiftRow(0x41, row), expected, `edited row ${row}`);
    }
    assert.notDeepEqual(edited.shiftRow(0x41, 3), rig.shiftRow(0x41, 3));
    // A second read of the same changed row (another instance of the glyph)
    // produces the identical new bit order.
    assert.deepEqual(edited.shiftRow(0x41, 3), edited.shiftRow(0x41, 3));
});

function crtcCharset() {
    const charset = new Uint8Array(256 * 8);
    GLYPH_A.forEach((byte, row) => { charset[1 * 8 + row] = byte; });
    return charset;
}

test('VID-02: MC6845 scan addressing, glyph rows across instances, start and cursor at first/last cells', () => {
    const charset = crtcCharset();
    const crtc = new MC6845({
        charset, charW: 8, vramSize: 0x100,
        fg: [255, 255, 255, 255], bg: [0, 0, 0, 255],
    });
    const wr = (reg, val) => { crtc.write(0, reg); crtc.write(1, val); };
    wr(1, 4); wr(6, 2); wr(9, 7); wr(10, 0x20); // 4x2 cells, cursor off
    // Start address offset: first cell is vram[0x10], last is vram[0x17].
    wr(12, 0); wr(13, 0x10);
    crtc.vram[0x10] = 1;   // first cell
    crtc.vram[0x17] = 1;   // last cell
    crtc.vram[0x11] = 0x20; // space next door

    // Observable scan addressing: MA/RA and pixel bits for any visible cell.
    assert.equal(crtc.displayAddress(0, 0), 0x10);
    assert.equal(crtc.displayAddress(3, 1), 0x17);
    assert.equal(crtc.displayAddress(4, 0), null);
    assert.equal(crtc.displayAddress(0, 2), null);
    const first = crtc.scanCell(0, 0, 3);
    const last = crtc.scanCell(3, 1, 3);
    assert.equal(first.addr, 0x10);
    assert.equal(first.char, 1);
    assert.equal(first.glyphByte, GLYPH_A[3]);
    assert.deepEqual(first.bits, GLYPH_A[3].toString(2).padStart(8, '0').split('').map((b) => b === '1'));
    assert.deepEqual(last.bits, first.bits, 'both referencing cells show the same glyph row');
    assert.equal(crtc.scanCell(0, 0, 8), null, 'raster row beyond charH is refused');
    assert.equal(crtc.scanCell(-1, 0, 0), null);

    // The rendered RGBA frame agrees with scanCell at the first and last cells.
    const rgba = crtc.rgba();
    const width = crtc.cols * crtc.charW;
    const pixel = (col, row, scanLine, px) =>
        rgba[((row * 8 + scanLine) * width + col * 8 + px) * 4] > 0;
    for (let px = 0; px < 8; px++) {
        assert.equal(pixel(0, 0, 3, px), first.bits[px], `first cell pixel ${px}`);
        assert.equal(pixel(3, 1, 3, px), last.bits[px], `last cell pixel ${px}`);
    }

    // Changing one glyph row changes every instance (first and last cell)
    // and leaves the other rows untouched.
    const before = crtc.videoFrame().rgba.slice();
    charset[1 * 8 + 3] = 0x81;
    const changed = crtc.scanCell(0, 0, 3);
    assert.equal(changed.glyphByte, 0x81);
    assert.deepEqual(changed.bits, bitsOf(0x81).map(Boolean));
    assert.deepEqual(crtc.scanCell(3, 1, 3).bits, changed.bits);
    for (let row = 0; row < 8; row++) {
        if (row === 3) continue;
        assert.equal(crtc.scanCell(0, 0, row).glyphByte, GLYPH_A[row]);
        assert.equal(crtc.scanCell(3, 1, row).glyphByte, GLYPH_A[row]);
    }
    const after = crtc.videoFrame().rgba;
    const cellChanged = (col, row) => {
        for (let y = 0; y < 8; y++) {
            for (let x = 0; x < 8; x++) {
                const i = ((row * 8 + y) * width + col * 8 + x) * 4;
                if (before[i] !== after[i]) return y === 3;
            }
        }
        return false;
    };
    assert.equal(cellChanged(0, 0), true, 'first cell changed, only on glyph row 3');
    assert.equal(cellChanged(3, 1), true, 'last cell changed, only on glyph row 3');
    assert.equal(cellChanged(1, 0), false, 'space cell is unchanged');

    // Cursor addressing at the first cell, then at the last cell, while the
    // start address wraps the visible window across the end of VRAM.
    wr(10, 0); wr(11, 7); // cursor enabled, all rows
    wr(12, 0); wr(13, 0xfd); // start = 0xFD; last visible cell wraps to 0x04
    crtc.vram[0xfd] = 1;
    crtc.vram[0x04] = 1;
    assert.equal(crtc.startAddr, 0xfd);
    assert.equal(crtc.displayAddress(0, 0), 0xfd);
    assert.equal(crtc.displayAddress(3, 1), 0x04);

    wr(14, 0); wr(15, 0xfd); // cursor at first cell
    assert.equal(crtc.scanCell(0, 0, 0).cursor, true, 'first cell cursor on');
    assert.equal(crtc.scanCell(3, 1, 0).cursor, false, 'last cell cursor off');
    const cursorFirst = crtc.videoFrame().rgba;
    const firstRowPx = (frame, col, row, px) =>
        frame[((row * 8) * width + col * 8 + px) * 4] > 0;
    for (let px = 0; px < 8; px++) {
        // Cursor inverts the first cell's glyph row 0 (0x18).
        assert.equal(firstRowPx(cursorFirst, 0, 0, px), bitsOf(GLYPH_A[0])[px] !== 1,
            `first cell cursor pixel ${px}`);
        assert.equal(firstRowPx(cursorFirst, 3, 1, px), bitsOf(GLYPH_A[0])[px] === 1,
            `last cell stays normal pixel ${px}`);
    }

    wr(14, 0); wr(15, 0x04); // cursor at last visible cell (wrapped address)
    assert.equal(crtc.scanCell(0, 0, 0).cursor, false, 'first cell cursor off');
    assert.equal(crtc.scanCell(3, 1, 0).cursor, true, 'last cell cursor on');
    const cursorLast = crtc.videoFrame().rgba;
    // Last cell holds glyph row 0 = 0x18 (00011000); cursor inverts it.
    assert.equal(firstRowPx(cursorLast, 3, 1, 0), true, 'inverted row 0 pixel 0 is lit');
    assert.equal(firstRowPx(cursorLast, 3, 1, 3), false, 'inverted row 0 pixel 3 is dark');
    assert.equal(firstRowPx(cursorLast, 0, 0, 0), false, 'first cell stays normal');
});

function terminalRomWithStartCursor() {
    const rom = new Uint8Array(0x8000);
    let p = 0;
    const emit = (...b) => { for (const x of b) rom[p++] = x & 0xff; };
    const ldA = (v) => emit(0x3e, v);
    const out = (port) => emit(0xd3, port);
    const sta = (addr) => emit(0x32, addr & 0xff, addr >> 8);
    const crtc = (reg, val) => { ldA(reg); out(0x00); ldA(val); out(0x01); };
    // 40x25, 8 scan lines, cursor spanning the cell (R10=0, R11=7).
    crtc(0, 49); crtc(1, 40); crtc(6, 25); crtc(9, 7); crtc(10, 0); crtc(11, 7);
    // Display start offset 0x20 into the shared RAM window at $F000.
    crtc(12, 0x00); crtc(13, 0x20);
    // Cursor at the last visible cell: 0x20 + 40*25 - 1 = 0x407.
    crtc(14, 0x04); crtc(15, 0x07);
    // 'A' in the first and last visible screen cells: $F020 and $F407.
    ldA(0x41); sta(0xf020); sta(0xf407);
    emit(0x76); // HALT
    return rom;
}

test('VID-02: Z80 terminal programs display start and cursor at first/last cells with observable scan addressing', () => {
    const parts = [
        { id: 'cpu1', kind: 'z80' }, { id: 'rom1', kind: '28c256' }, { id: 'ram1', kind: '62256' },
        { id: 'acia1', kind: 'mc6850' },
        { id: 'crtc1', kind: 'mc6845', params: { vramAt: 0xf000 } },
        { id: 'glue1', kind: '74hc00' }, { id: 'glue2', kind: '74hc00' },
        { id: 'glue3', kind: '74hc00' }, { id: 'glue4', kind: '74hc00' },
        { id: 'gnd1', kind: 'gnd' },
    ];
    const wires = [];
    const w = (f, ft, t, tt) => wires.push({ from: f, fromTerminal: ft, to: t, toTerminal: tt });
    for (let i = 0; i <= 14; i++) { w('cpu1', `a${i}`, 'rom1', `a${i}`); w('cpu1', `a${i}`, 'ram1', `a${i}`); }
    for (let i = 0; i < 8; i++) {
        w('cpu1', `d${i}`, 'rom1', `d${i}`); w('cpu1', `d${i}`, 'ram1', `d${i}`);
        w('cpu1', `d${i}`, 'acia1', `d${i}`); w('cpu1', `d${i}`, 'crtc1', `d${i}`);
    }
    w('cpu1', 'mreqb', 'glue1', '1a'); w('cpu1', 'mreqb', 'glue1', '1b');
    w('cpu1', 'a15', 'glue1', '2a'); w('cpu1', 'a15', 'glue1', '2b');
    w('glue1', '1y', 'glue1', '3a'); w('glue1', '2y', 'glue1', '3b');
    w('glue1', '3y', 'rom1', 'ceb');
    w('glue1', '1y', 'glue1', '4a'); w('cpu1', 'a15', 'glue1', '4b');
    w('glue1', '4y', 'ram1', 'csb');
    w('cpu1', 'iorqb', 'glue2', '1a'); w('cpu1', 'iorqb', 'glue2', '1b');
    w('glue2', '1y', 'acia1', 'cs0');
    w('cpu1', 'a7', 'acia1', 'cs1'); w('gnd1', 'gnd', 'acia1', 'cs2b'); w('cpu1', 'a0', 'acia1', 'rs');
    w('cpu1', 'iorqb', 'glue3', '1a'); w('cpu1', 'iorqb', 'glue3', '1b');
    w('cpu1', 'a7', 'glue3', '2a'); w('cpu1', 'a7', 'glue3', '2b');
    w('glue3', '1y', 'glue3', '3a'); w('glue3', '2y', 'glue3', '3b');
    w('glue3', '3y', 'glue3', '4a'); w('glue3', '3y', 'glue3', '4b');
    w('cpu1', 'a6', 'glue4', '1a'); w('cpu1', 'a6', 'glue4', '1b');
    w('glue3', '4y', 'glue4', '2a'); w('glue4', '1y', 'glue4', '2b');
    w('glue4', '2y', 'crtc1', 'csb');
    w('cpu1', 'a0', 'crtc1', 'rsb');
    const r = extractZ80Machine({ parts, wires });
    assert.ok(r.ok, r.reasons.join('; '));
    const crtcPort = r.ports.find((p) => p.kind === 'crtc');
    const font = Uint8Array.from(FUNSCII, (byte) => {
        let rev = 0;
        for (let bit = 0; bit < 8; bit++) rev |= ((byte >> bit) & 1) << (7 - bit);
        return rev;
    });
    crtcPort.charset = font;
    const m = new Z80Machine({ clockHz: 1_000_000, regions: r.regions, ports: r.ports }, {});
    m.load(terminalRomWithStartCursor(), 0);
    m.cpu.pc = 0; m.cpu.sp = 0xff00;
    m.advanceToMs(5);

    const chip = m.chips.crtc1;
    assert.equal(chip.startAddr, 0x020);
    assert.equal(chip.cursorAddr, 0x407);
    assert.equal(chip.displayAddress(0, 0), 0x020, 'first visible cell MA address');
    assert.equal(chip.displayAddress(39, 24), 0x407, 'last visible cell MA address');
    const first = chip.scanCell(0, 0, 0);
    const last = chip.scanCell(39, 24, 0);
    assert.equal(first.char, 0x41, 'first cell holds A');
    assert.equal(first.cursor, false);
    assert.equal(last.char, 0x41, 'last cell holds A');
    assert.equal(last.cursor, true, 'cursor is on the last visible cell');
    const frame = chip.videoFrame();
    assert.equal(frame.width, 320);
    assert.equal(frame.height, 200);
    assert.equal(frame.signal, true);
    const width = frame.width;
    // First cell is the normal FUNSCII A at screen position (0,0).
    const firstBits = chip.scanCell(0, 0, 1).bits;
    for (let px = 0; px < 8; px++) {
        assert.equal(frame.rgba[((1 * width) + px) * 4] > 0, firstBits[px], `first cell row 1 px ${px}`);
    }
    // Last cell is inverted by the cursor; row 0 of its glyph is cargo.
    const lastBits = chip.scanCell(39, 24, 0).bits;
    for (let px = 0; px < 8; px++) {
        const i = (((24 * 8) * width) + 39 * 8 + px) * 4;
        assert.equal(frame.rgba[i] > 0, lastBits[px], `last cell row 0 px ${px} inverted by cursor`);
    }
});
