// VID-03: a color tile editor and tile table on the W65C02 and Z80 video
// cards (TMS9918A Graphics II) and the TileVGA card. One card is bound at a
// time; the same original tile data produces each card's expected palette
// and pattern, and changing one name-table entry changes only that cell.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TMS9918, TMS9918_PALETTE } from '../src/tms9918.js';
import { TileVGA } from '../src/tilevga.js';
import { M6502Machine } from '../src/m6502-machine.js';
import { Z80Machine } from '../src/z80-machine.js';
import { createTileTable, tileTableFor } from '../src/tile-table.js';
import { FUNSCII } from '../src/funscii-font.js';

// Original tile data: 8x8 colour-index grids shared by every admitted card.
// Every row uses at most two colours so TMS9918 Graphics II can encode it.
const TILE_1 = [
    2, 15, 2, 15, 2, 15, 2, 15,
    15, 2, 15, 2, 15, 2, 15, 2,
    2, 2, 15, 15, 2, 2, 15, 15,
    15, 15, 2, 2, 15, 15, 2, 2,
    2, 15, 15, 2, 2, 15, 15, 2,
    15, 2, 2, 15, 15, 2, 2, 15,
    2, 2, 2, 2, 15, 15, 15, 15,
    15, 15, 15, 15, 2, 2, 2, 2,
];
const TILE_2 = [
    4, 4, 11, 11, 4, 4, 11, 11,
    4, 11, 4, 11, 4, 11, 4, 11,
    11, 11, 11, 11, 4, 4, 4, 4,
    4, 4, 4, 4, 11, 11, 11, 11,
    11, 4, 11, 4, 11, 4, 11, 4,
    4, 11, 4, 11, 4, 11, 4, 11,
    11, 11, 4, 4, 11, 11, 4, 4,
    4, 4, 11, 11, 4, 4, 11, 11,
];
// TileVGA palette RGB for the same index grid (2-bit channel levels are
// exact multiples of 85, so setPaletteColor reproduces these exactly).
const TILEVGA_PALETTE = {
    2: [0, 255, 0], 15: [255, 255, 255],
    4: [0, 0, 255], 11: [255, 255, 0],
};

function setTmsReg(vdp, reg, value) {
    vdp.write(1, value & 0xff);
    vdp.write(1, 0x80 | (reg & 0x07));
}

function configureTmsGraphics2(vdp) {
    setTmsReg(vdp, 0, 0x02);    // M3 = 1 → Graphics II
    setTmsReg(vdp, 1, 0x40);    // screen enabled
    setTmsReg(vdp, 2, 0x06);    // name table at 0x1800
    setTmsReg(vdp, 3, 0xe0);    // color table base 0x2000, all three banks
    setTmsReg(vdp, 4, 0x03);    // pattern table base 0, all three banks
    setTmsReg(vdp, 7, 0x01);    // backdrop black (1)
}

function tmsPixelAt(frame, col, row, x, y) {
    return frame.indices[(row * 8 + y) * frame.width + col * 8 + x];
}

function loadTmsTiles(table) {
    for (let third = 0; third < 3; third++) {
        table.setPixels(1, TILE_1, { third });
        table.setPixels(2, TILE_2, { third });
    }
}

function checkTmsCell(frame, col, row, tile) {
    for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
            assert.equal(tmsPixelAt(frame, col, row, x, y), tile[y * 8 + x],
                `cell (${col},${row}) pixel (${x},${y})`);
        }
    }
}

function tmsFrameDiff(before, after, cell, cols, rows) {
    const diffs = [];
    for (let y = 0; y < rows * 8; y++) {
        for (let x = 0; x < cols * 8; x++) {
            const i = y * before.width + x;
            if (before.indices[i] !== after.indices[i]) diffs.push([x, y]);
        }
    }
    const changedCells = new Set(diffs.map(([x, y]) => `${Math.floor(x / 8)},${Math.floor(y / 8)}`));
    return { diffs, changedCells };
}

test('VID-03: W65C02 TMS9918 color tile editor renders the shared tiles and isolates one name-table edit', () => {
    const w65 = new M6502Machine({
        clockHz: 1_000_000,
        regions: [
            { kind: 'ram', start: 0x0000, end: 0x3fff },
            { kind: 'rom', start: 0xc000, end: 0xffff },
        ],
        chips: [{ kind: 'vdp', name: 'vdp1', at: 0x6000 }],
    }, {});
    const table = tileTableFor(w65);
    assert.equal(table.kind, 'tms9918');
    assert.equal(table.cols, 32);
    assert.equal(table.rows, 24);
    configureTmsGraphics2(table.card);
    loadTmsTiles(table);

    // Shared original tile data: pixel indices survive the TMS encoding.
    assert.deepEqual(Array.from(table.pixels(1, { third: 0 })), TILE_1);
    assert.deepEqual(Array.from(table.pixels(2, { third: 2 })), TILE_2);
    // Palette is the canonical TMS9918A palette and is fixed.
    assert.deepEqual(table.paletteColor(0, 2), TMS9918_PALETTE[2]);
    assert.deepEqual(table.paletteColor(0, 15), TMS9918_PALETTE[15]);
    assert.equal(table.paletteEditable, false);
    assert.throws(() => table.setPaletteColor(0, 2, [1, 2, 3]), /palette is fixed/);

    table.setNameEntry(0, 0, { tile: 1 });
    table.setNameEntry(2, 1, { tile: 1 });
    table.setNameEntry(31, 23, { tile: 1 });
    assert.deepEqual(table.nameEntry(0, 0), { tile: 1, palette: 0, user: false });
    const beforeLive = table.commit();
    const before = { width: beforeLive.width, height: beforeLive.height,
        indices: beforeLive.indices.slice() };
    checkTmsCell(before, 0, 0, TILE_1);
    checkTmsCell(before, 2, 1, TILE_1);
    checkTmsCell(before, 31, 23, TILE_1);

    // Change one name-table entry to tile 2: only that cell changes.
    table.setNameEntry(2, 1, { tile: 2 });
    assert.equal(table.nameEntry(2, 1).tile, 2);
    const after = table.commit();
    checkTmsCell(after, 2, 1, TILE_2);
    checkTmsCell(after, 0, 0, TILE_1);
    const { changedCells } = tmsFrameDiff(before, after, [2, 1], table.cols, table.rows);
    assert.deepEqual([...changedCells], ['2,1'], 'only cell (2,1) changed');

    // Color editor: editing one pixel colour inside a row with room works
    // (a row with >2 colours is refused by Graphics II's per-row limit).
    const edited = Array.from(TILE_1);
    edited[0] = 4; // row 0 currently uses 2/15; third colour is refused
    assert.throws(() => table.setPixels(1, edited, { third: 0 }),
        /at most two colours per row/);
    const row = Array(8).fill(3);
    table.paintRow(1, 0, row, { third: 0 });
    assert.deepEqual(Array.from(table.pixels(1, { third: 0 }).subarray(0, 8)), row);
    // Hide cursor-like false claims: the other screen thirds keep their row 0.
    assert.deepEqual(Array.from(table.pixels(1, { third: 1 }).subarray(0, 8)), TILE_1.slice(0, 8));
});

test('VID-03: Z80 TMS9918 video card uses the same tile table and palette', () => {
    const z80 = new Z80Machine({
        clockHz: 1_000_000,
        regions: [{ kind: 'ram', start: 0x0000, end: 0xffff }],
        ports: [{ kind: 'vdp', name: 'vdp1', at: 0x98 }],
    }, {});
    const table = tileTableFor(z80);
    assert.equal(table.card, z80.chips.vdp1);
    assert.equal(table.kind, 'tms9918');
    configureTmsGraphics2(table.card);
    loadTmsTiles(table);
    table.setNameEntry(0, 0, { tile: 1 });
    table.setNameEntry(31, 23, { tile: 2 });
    const frame = table.commit();
    checkTmsCell(frame, 0, 0, TILE_1);
    checkTmsCell(frame, 31, 23, TILE_2);
    assert.deepEqual(table.paletteColor(0, 4), TMS9918_PALETTE[4]);
    // A second TMS card on its own machine gives the same pixel pattern.
    const tms = new TMS9918();
    configureTmsGraphics2(tms);
    const direct = createTileTable(tms);
    loadTmsTiles(direct);
    direct.setNameEntry(0, 0, { tile: 1 });
    const directFrame = direct.commit();
    checkTmsCell(directFrame, 0, 0, TILE_1);
});

test('VID-03: TileVGA card renders the same original tiles with its programmable palette and isolates one cell', () => {
    const vga = new TileVGA({ clockHz: 60 }); // 1 cycle = 1 vblank for commit()
    const table = tileTableFor(vga);
    assert.equal(table.kind, 'tilevga');
    assert.equal(table.cols, 40);
    assert.equal(table.rows, 30);
    assert.equal(table.paletteEditable, true);
    for (const [index, rgb] of Object.entries(TILEVGA_PALETTE)) {
        table.setPaletteColor(0, Number(index), rgb);
    }
    // Same original tile data into the 4bpp user charset.
    table.setPixels(1, TILE_1);
    table.setPixels(2, TILE_2);
    assert.deepEqual(Array.from(table.pixels(1, { user: true })), TILE_1);
    // System font stays readable and read-only.
    assert.deepEqual(Array.from(table.pixels(0x48).subarray(0, 8)),
        Array.from({ length: 8 }, (_, x) => (FUNSCII[0x48 * 8] >> x) & 1));
    assert.throws(() => table.setPixels(0x48, TILE_1, { user: false }),
        /system font is read-only/);

    table.setNameEntry(0, 0, { tile: 1, palette: 0, user: true });
    table.setNameEntry(2, 1, { tile: 1, palette: 0, user: true });
    assert.deepEqual(table.nameEntry(0, 0), { tile: 1, palette: 0, user: true });
    const before = table.commit();
    assert.equal(before.width, 320);
    assert.equal(before.height, 240);
    const rgbAt = (frame, x, y) => Array.from(frame.rgba.slice((y * 320 + x) * 4, (y * 320 + x) * 4 + 3));
    const checkCell = (frame, col, row, tile) => {
        for (let y = 0; y < 8; y++) {
            for (let x = 0; x < 8; x++) {
                const idx = tile[y * 8 + x];
                assert.deepEqual(rgbAt(frame, col * 8 + x, row * 8 + y),
                    TILEVGA_PALETTE[idx].slice(), `cell (${col},${row}) px (${x},${y}) index ${idx}`);
            }
        }
    };
    checkCell(before, 0, 0, TILE_1);
    checkCell(before, 2, 1, TILE_1);

    // Change one name-table entry to tile 2: only that cell changes.
    table.setNameEntry(2, 1, { tile: 2 });
    const after = table.commit();
    checkCell(after, 2, 1, TILE_2);
    checkCell(after, 0, 0, TILE_1);
    const changed = new Set();
    for (let y = 0; y < 240; y++) {
        for (let x = 0; x < 320; x++) {
            const i = (y * 320 + x) * 4;
            if (before.rgba[i] !== after.rgba[i] || before.rgba[i + 1] !== after.rgba[i + 1]
                || before.rgba[i + 2] !== after.rgba[i + 2]) {
                changed.add(`${Math.floor(x / 8)},${Math.floor(y / 8)}`);
            }
        }
    }
    assert.deepEqual([...changed], ['2,1'], 'only cell (2,1) changed');

    // Color editor: retarget palette entry 15 and the cell follows.
    table.setPaletteColor(0, 15, [255, 0, 0]);
    const recolored = table.commit();
    assert.deepEqual(table.paletteColor(0, 15), [255, 0, 0, 255]);
    assert.deepEqual(rgbAt(recolored, 1, 0), [255, 0, 0], 'pixel using colour 15 becomes red');
    assert.deepEqual(rgbAt(recolored, 0, 0), TILEVGA_PALETTE[2], 'pixel using colour 2 is unchanged');
});

test('VID-03: one card is edited at a time unless a card name is selected', () => {
    const both = new M6502Machine({
        clockHz: 1_000_000,
        regions: [
            { kind: 'ram', start: 0x0000, end: 0x3fff },
            { kind: 'rom', start: 0xc000, end: 0xffff },
        ],
        chips: [
            { kind: 'vdp', name: 'vdp1', at: 0x9000 },
            { kind: 'tilevga', name: 'vga1', at: 0x4000 },
        ],
    }, {});
    assert.throws(() => tileTableFor(both), /multiple color tile cards present \(vdp1, vga1\); select one at a time/);
    assert.equal(tileTableFor(both, { cardName: 'vdp1' }).kind, 'tms9918');
    assert.equal(tileTableFor(both, { cardName: 'vga1' }).kind, 'tilevga');
    assert.throws(() => tileTableFor(both, { cardName: 'missing' }), /not an admitted color tile card/);
    assert.throws(() => tileTableFor({ chips: {} }), /no TMS9918A or TileVGA video card/);
});
