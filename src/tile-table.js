/**
 * tile-table — card-agnostic color tile editor/tile-table surface for the
 * admitted color video cards: TMS9918A (W65C02 and Z80 video cards) and the
 * rene6502 TileVGA card.
 *
 * One table binds to ONE card at a time. Each adapter exposes the same
 * editable model: a cell name-table entry ({tile, palette, user}), an 8x8
 * pixel grid of palette indices, and card palette colors. TMS9918 Graphics II
 * has two colors per row; TileVGA user characters are 4bpp and its palette is
 * programmable. Writes go to the chip's live VRAM; commit() refreshes the
 * observable frame (TMS9918 re-renders, TileVGA performs the commanded vblank
 * copy).
 *
 * @module
 */

import { TMS9918, TMS9918_PALETTE } from './tms9918.js';
import {
    TileVGA, TILE_COLS, TILE_ROWS, TILEVGA_CMD_OFFSET,
} from './tilevga.js';
import { FUNSCII } from './funscii-font.js';

export const TILE_SIZE = 8;

function isTms9918(card) {
    return card instanceof TMS9918 || (!!card
        && card.vram instanceof Uint8Array
        && card.regs instanceof Uint8Array
        && typeof card.graphics2PatternAddress === 'function'
        && typeof card.graphics2ColorAddress === 'function');
}

function isTileVGA(card) {
    return card instanceof TileVGA || (!!card
        && card.vram instanceof Uint8Array
        && card.dispTiles instanceof Uint8Array
        && typeof card.tilemapEntry === 'function'
        && typeof card.charsetPixel === 'function');
}

function normalizePixels(pixels) {
    let flat;
    if (Array.isArray(pixels) && Array.isArray(pixels[0])) {
        flat = pixels.flat();
    } else if (pixels && pixels.length === TILE_SIZE * TILE_SIZE) {
        flat = Array.from(pixels);
    } else {
        throw new Error(`tile table: expected an 8x8 pixel grid (64 colour indices), got ${pixels?.length ?? 0}`);
    }
    if (flat.length !== TILE_SIZE * TILE_SIZE) {
        throw new Error(`tile table: expected 64 pixels, got ${flat.length}`);
    }
    return Uint8Array.from(flat, (v) => (Number(v) & 0x0f));
}

function indexPixels(pixels, x, y) {
    return pixels[y * TILE_SIZE + x];
}

class BaseTileTable {
    constructor(card) {
        this.card = card;
    }

    get tileSize() { return TILE_SIZE; }

    pixels(tileIndex, opts = {}) { return this._pixels(tileIndex, opts); }

    setPixels(tileIndex, pixels, opts = {}) {
        this._setPixels(tileIndex, normalizePixels(pixels), opts);
        return true;
    }

    paintPixel(tileIndex, x, y, color, opts = {}) {
        if (!Number.isInteger(x) || !Number.isInteger(y)
            || x < 0 || x >= TILE_SIZE || y < 0 || y >= TILE_SIZE) {
            throw new Error(`tile table: pixel (${x},${y}) is outside the 8x8 tile`);
        }
        const pixels = this.pixels(tileIndex, opts);
        pixels[y * TILE_SIZE + x] = Number(color) & 0x0f;
        this.setPixels(tileIndex, pixels, opts);
        return true;
    }

    paintRow(tileIndex, y, colors, opts = {}) {
        if (!Number.isInteger(y) || y < 0 || y >= TILE_SIZE) {
            throw new Error(`tile table: row ${y} is outside the 8x8 tile`);
        }
        const row = Array.from(colors);
        if (row.length !== TILE_SIZE) throw new Error('tile table: a tile row needs 8 colour indices');
        const pixels = this.pixels(tileIndex, opts);
        for (let x = 0; x < TILE_SIZE; x++) pixels[y * TILE_SIZE + x] = row[x] & 0x0f;
        this.setPixels(tileIndex, pixels, opts);
        return true;
    }
}

class TmsTileTable extends BaseTileTable {
    constructor(card) {
        super(card);
        this.kind = 'tms9918';
        this.cols = 32;
        this.rows = 24;
        this.paletteCount = 1;
        this.paletteEditable = false;
    }

    nameEntry(col, row) {
        const tile = this.card.readTileName(col, row);
        if (tile === null) return null;
        return { tile, palette: 0, user: false };
    }

    setNameEntry(col, row, entry) {
        const tile = typeof entry === 'number' ? entry : entry?.tile;
        if (tile == null) throw new Error('tile table: name entry needs a tile index');
        return this.card.writeTileName(col, row, tile);
    }

    _pixels(name, { third = 0 } = {}) {
        if (!Number.isInteger(third) || third < 0 || third > 2) {
            throw new Error(`tile table: screen third ${third} is outside 0..2`);
        }
        const out = new Uint8Array(TILE_SIZE * TILE_SIZE);
        const pAddr = this.card.graphics2PatternAddress(name, third);
        const cAddr = this.card.graphics2ColorAddress(name, third);
        for (let y = 0; y < TILE_SIZE; y++) {
            const bits = this.card.vram[(pAddr + y) & 0x3fff];
            const color = this.card.vram[(cAddr + y) & 0x3fff];
            const fg = (color >> 4) & 0x0f;
            const bg = color & 0x0f;
            for (let x = 0; x < TILE_SIZE; x++) {
                out[y * TILE_SIZE + x] = ((bits >> (7 - x)) & 1) ? fg : bg;
            }
        }
        return out;
    }

    _setPixels(name, pixels, { third = 0 } = {}) {
        if (!Number.isInteger(third) || third < 0 || third > 2) {
            throw new Error(`tile table: screen third ${third} is outside 0..2`);
        }
        const pAddr = this.card.graphics2PatternAddress(name, third);
        const cAddr = this.card.graphics2ColorAddress(name, third);
        for (let y = 0; y < TILE_SIZE; y++) {
            const row = Array.from(pixels.subarray(y * TILE_SIZE, (y + 1) * TILE_SIZE));
            const distinct = [...new Set(row)];
            if (distinct.length > 2) {
                throw new Error(`tms9918: Graphics II allows at most two colours per row (row ${y}: ${distinct.join(',')})`);
            }
            const bg = row[0];
            const fg = distinct.find((c) => c !== bg) ?? bg;
            let bits = 0;
            for (let x = 0; x < TILE_SIZE; x++) {
                if (row[x] === fg && fg !== bg) bits |= 1 << (7 - x);
            }
            this.card.vram[(pAddr + y) & 0x3fff] = bits;
            this.card.vram[(cAddr + y) & 0x3fff] = ((fg & 0x0f) << 4) | (bg & 0x0f);
        }
    }

    paletteColor(_paletteIndex, colorIndex) {
        return [...TMS9918_PALETTE[colorIndex & 0x0f]];
    }

    setPaletteColor() {
        throw new Error('tms9918: the 16-colour palette is fixed by the VDP; choose a colour index instead');
    }

    commit() {
        return this.card.renderFrame();
    }
}

class TilevgaTileTable extends BaseTileTable {
    constructor(card) {
        super(card);
        this.kind = 'tilevga';
        this.cols = TILE_COLS;
        this.rows = TILE_ROWS;
        this.paletteCount = 16;
        this.paletteEditable = true;
    }

    nameEntry(col, row) {
        const entry = this.card.tilemapEntry(col, row);
        return entry ? { tile: entry.char, palette: entry.palette, user: entry.user } : null;
    }

    setNameEntry(col, row, entry) {
        const current = this.card.tilemapEntry(col, row);
        if (!current) return false;
        const value = typeof entry === 'number' ? { char: entry } : entry || {};
        return this.card.writeTilemapEntry(col, row, {
            char: value.char ?? value.tile ?? current.char,
            palette: value.palette ?? current.palette,
            user: value.user ?? current.user,
        });
    }

    _pixels(charIndex, { user = false } = {}) {
        const out = new Uint8Array(TILE_SIZE * TILE_SIZE);
        const idx = charIndex & 0xff;
        if (user) {
            for (let y = 0; y < TILE_SIZE; y++) {
                for (let x = 0; x < TILE_SIZE; x++) {
                    out[y * TILE_SIZE + x] = this.card.charsetPixel(idx, x, y);
                }
            }
        } else {
            for (let y = 0; y < TILE_SIZE; y++) {
                const bits = FUNSCII[idx * 8 + y] ?? 0;
                for (let x = 0; x < TILE_SIZE; x++) {
                    out[y * TILE_SIZE + x] = (bits >> x) & 1; // bit 0 = leftmost
                }
            }
        }
        return out;
    }

    _setPixels(charIndex, pixels, { user } = {}) {
        // TileVGA's system font is read-only; edits always land in the user
        // charset slot. The referencing cell must set user:true to show it.
        if (user === false) {
            throw new Error('tilevga: the system font is read-only; edit the user charset (omit user:false and set the cell user bit)');
        }
        const idx = charIndex & 0xff;
        for (let y = 0; y < TILE_SIZE; y++) {
            for (let x = 0; x < TILE_SIZE; x++) {
                this.card.setCharsetPixel(idx, x, y, indexPixels(pixels, x, y));
            }
        }
    }

    paletteColor(paletteIndex, colorIndex) {
        return this.card.paletteColor(paletteIndex & 0x0f, colorIndex & 0x0f);
    }

    setPaletteColor(paletteIndex, colorIndex, color) {
        if (!Array.isArray(color) && !ArrayBuffer.isView(color) || color.length < 3) {
            throw new Error('tile table: palette colour needs [r,g,b]');
        }
        this.card.setPaletteColor(paletteIndex & 0x0f, colorIndex & 0x0f,
            [color[0], color[1], color[2]]);
        return true;
    }

    commit() {
        // The card copies tilemap+palettes (bit 1) and charset (bit 2) at
        // vblank. Force one copy so the editor preview reflects the edits.
        this.card.vram[TILEVGA_CMD_OFFSET] |= 0x06;
        this.card._vblank();
        return this.card.videoFrame();
    }
}

/** Bind a tile table/editor to one admitted card instance. */
export function createTileTable(card) {
    if (isTms9918(card)) return new TmsTileTable(card);
    if (isTileVGA(card)) return new TilevgaTileTable(card);
    throw new Error('tile table: expected a TMS9918A or TileVGA card');
}

/**
 * Find the single admitted color video card on a machine (or bind a card
 * directly). Multiple present cards are refused unless `options.cardName`
 * selects one, enforcing "one card at a time".
 */
export function tileTableFor(target, options = {}) {
    if (!target) throw new Error('tile table: no machine or video card given');
    if (isTms9918(target) || isTileVGA(target)) return createTileTable(target);
    const chips = target.chips && typeof target.chips === 'object' ? target.chips : null;
    if (!chips) throw new Error('tile table: expected a machine with chips or a video card');
    const entries = Object.entries(chips)
        .filter(([, card]) => isTms9918(card) || isTileVGA(card));
    const names = entries.map(([name]) => name);
    if (options.cardName) {
        const found = entries.find(([name]) => name === options.cardName);
        if (!found) {
            throw new Error(`tile table: card '${options.cardName}' is not an admitted color tile card (${names.join(', ') || 'none'})`);
        }
        return createTileTable(found[1]);
    }
    if (entries.length === 0) {
        throw new Error('tile table: no TMS9918A or TileVGA video card on this machine');
    }
    if (entries.length > 1) {
        throw new Error(`tile table: multiple color tile cards present (${names.join(', ')}); select one at a time with {cardName}`);
    }
    return createTileTable(entries[0][1]);
}

export default createTileTable;
