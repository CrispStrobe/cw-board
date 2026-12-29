import {VGACard} from '../vga-card.js';
import {RTC_PHASES_PER_SECOND} from './i80386dx-rtc.js';
import {VGAMemory} from './vga-memory.js';

export const VGA_PORT_BASE = 0x3c0;
export const VGA_PORT_COUNT = 32;
export const VGA_MEMORY_BASE = 0xa0000;
const VGA_MEMORY_END = 0xc0000;
const PLANE_BYTES = 0x10000;
// Ports as offsets from 3C0h.
const ATTRIBUTE = 0x00, MISC = 0x02, SEQUENCER_INDEX = 0x04, SEQUENCER = 0x05, DAC_MASK = 0x06, DAC_DATA = 0x09, FEATURE = 0x0a,
    GRAPHICS_INDEX = 0x0e, GRAPHICS = 0x0f, CRTC_INDEX = 0x14, CRTC = 0x15, STATUS = 0x1a;
// Registers read by #measureFrame and #draw respectively. Timing changes
// must reach status reads even when they leave the current picture intact.
const TIMING = new Set([0, 1, 6, 7, 0x10, 0x11, 0x12]);
const SCANOUT = new Set([1, 7, 8, 9, 0x0c, 0x0d, 0x12, 0x13, 0x14, 0x17, 0x18]);
// Programs tell cards apart by the registers behind the last one of a VGA.
const LAST_SEQUENCER = 4, LAST_GRAPHICS = 8, LAST_ATTRIBUTE = 0x14, LAST_CRTC = 0x18;
const PALETTE_SOURCE = 0x20;
const DISPLAY_OFF = 0x01, RETRACE = 0x08;
// Limit the combined RGBA bytes of all idle text variants. Larger
// guest modes retain just the current picture.
const IDLE_TEXT_BYTES = 5 * 1024 * 1024;
const CURSOR_FRAMES = 8, BLINK_FRAMES = 16;
const PHASES_PER_FRAME = Math.round(RTC_PHASES_PER_SECOND / 70);
// A frame of 80-column text, for registers which describe none.
const DEFAULT_FRAME = {total: 449, shown: 400, retraceStart: 412, retraceEnd: 414};

// Each bit of a plane byte becomes the low bit of a colour nibble.
// The leftmost pixel (bit 7) occupies the low nibble of the packed word.
const SPREAD = new Uint32Array(256);
for (let value = 0; value < 256; value++) {
    for (let bit = 0; bit < 8; bit++) SPREAD[value] |= ((value >> (7 - bit)) & 1) << (bit * 4);
}

function paintEight(row, x, colors, word) {
    for (let i = 0; i < 8; i++, word >>>= 4) row[x + i] = colors[word & 15];
}

// Reuse one line descriptor per frame or text read. The CRTC can restart
// the display mid-frame and substitute scan bits for address lines 13/14.
function locateLine(layout, line, out) {
    const split = line > layout.compare;
    const scan = split ? line - layout.compare - 1 : line + layout.preset;
    const inCell = Math.floor((scan % layout.rowHeight) / layout.double);
    const still = split && layout.resetPan;
    out.first = (split ? 0 : layout.start) + Math.floor(scan / layout.rowHeight) * layout.pitch +
        (still ? 0 : layout.bytePan);
    out.inCell = inCell;
    out.bank = (inCell << 13) & layout.scanMask;
    out.still = still;
}

/**
 * The registers of a VGA on the wired bus, the four planes of its memory and the picture they make.
 * The retrace bits follow from the registers and the board's phases alone, so the card needs no
 * attention between two accesses. It answers to the ports of a color monitor only.
 */
export class Wired386DXVGA {
    #card = new VGACard(RTC_PHASES_PER_SECOND);
    // The card's fields are the registers which the memory looks at.
    #memory = new VGAMemory({getVideoState: () => this.#card});
    #paletteShown = false;
    #phases = 0;
    #frame = null;
    #shown = null;
    #palette = null;

    reset(phases) {
        this.#card.reset();
        this.#paletteShown = false;
        this.sync(phases);
        this.#changed();
    }

    sync(phases) { this.#phases = phases; }

    /** The value of a port, without the effects of reading it. */
    peek(register) {
        const card = this.#card;
        switch (register) {
            case ATTRIBUTE: return card._attrIndex | (this.#paletteShown ? PALETTE_SOURCE : 0);
            case MISC:
            case FEATURE: return 0;
            case SEQUENCER_INDEX: return card._seqIndex;
            case DAC_DATA: return card.dac[card._dacReadIndex * 3 + card._dacPhase];
            case GRAPHICS_INDEX: return card._gcIndex;
            case CRTC_INDEX: return card._crtcIndex;
            case CRTC: return this.#missing(register) ? 0 : card.read(register);
            case STATUS: return this.#status();
            default: return card.read(register);
        }
    }

    /** Status and palette data are the ports which a read changes. */
    read(register) {
        if (register === STATUS || register === DAC_DATA) this.#card.read(register);
    }

    write(register, value) {
        const card = this.#card;
        value &= 0xff;
        if (register === CRTC && card._crtcIndex < 8 && card.crtc[0x11] & 0x80) {
            // Locked registers. Only the top bit of the line compare gets through.
            if (card._crtcIndex !== 7) return;
            value = (card.crtc[7] & ~0x10) | (value & 0x10);
        }
        // A missing register reads as zero. The write still counts at the attribute port.
        const missing = this.#missing(register);
        if (missing && register === CRTC) return;
        // A no-op for scanout can still advance an index, change host
        // routing or toggle a flip-flop. Always perform the port write.
        if (!missing) this.#invalidateWrite(register, value);
        card.write(register, missing ? 0 : value);
        // Keep the full index. Programs probe non-VGA registers like 33h.
        if (register === CRTC_INDEX) card._crtcIndex = value;
    }

    #invalidateWrite(register, value) {
        const card = this.#card;
        switch (register) {
            case MISC:
                if ((card.misc ^ value) & 12) this.#frame = null;
                return;
            case CRTC: {
                const index = card._crtcIndex;
                if (card.crtc[index] === value) return;
                if (TIMING.has(index)) this.#frame = null;
                const cursor = index === 10 || index === 11 || index === 14 || index === 15;
                if (SCANOUT.has(index) || (cursor && !(card.gc[6] & 1))) this.#shown = null;
                return;
            }
            case SEQUENCER: {
                const index = card._seqIndex, changed = card.seq[index] ^ value;
                if (index === 1 && (changed & 9)) this.#frame = null;
                if ((index === 0 && (changed & 3)) || (index === 1 && (changed & 0x21)) ||
                    (index === 3 && changed && !(card.gc[6] & 1))) this.#shown = null;
                return;
            }
            case GRAPHICS: {
                const index = card._gcIndex;
                const mask = index === 5 ? 0x60 : index === 6 ? 1 : 0;
                if (!((card.gc[index] ^ value) & mask)) return;
                break;
            }
            case ATTRIBUTE:
                if (!card._attrFlipFlop) {
                    const visible = (value & PALETTE_SOURCE) !== 0;
                    if (visible !== this.#paletteShown) this.#shown = null;
                    this.#paletteShown = visible;
                    return;
                }
                if (card.attr[card._attrIndex] === value) return;
                break;
            case DAC_MASK:
                if (card.dacMask === value) return;
                break;
            case DAC_DATA:
                if (card.dac[card._dacWriteIndex * 3 + card._dacPhase] === (value & 63)) return;
                break;
            default:
                return;
        }
        // Colour mapping can change independently of the retrace clock.
        this.#palette = null;
        this.#shown = null;
    }

    /** Whether a data write goes to a number which a VGA has no register for. */
    #missing(register) {
        const card = this.#card;
        switch (register) {
            case ATTRIBUTE: return card._attrFlipFlop !== 0 && card._attrIndex > LAST_ATTRIBUTE;
            case SEQUENCER: return card._seqIndex > LAST_SEQUENCER;
            case GRAPHICS: return card._gcIndex > LAST_GRAPHICS;
            case CRTC: return card._crtcIndex > LAST_CRTC;
            default: return false;
        }
    }

    #changed() {
        this.#frame = null;
        this.#palette = null;
        this.#shown = null;
    }

    /** Whether the card answers a memory cycle at this address. */
    decodes(address) {
        if (address < VGA_MEMORY_BASE || address >= VGA_MEMORY_END || !(this.#card.misc & 2)) return false;
        switch ((this.#card.gc[6] >>> 2) & 3) {
            case 0: return true;
            case 1: return address < 0xb0000;
            case 2: return address >= 0xb0000 && address < 0xb8000;
            default: return address >= 0xb8000;
        }
    }

    /** Little-endian bytes from the lowest address on, one after the other as on an 8-bit card. */
    readMemory(address, width) {
        let value = 0;
        for (let i = 0; i < width; i++) value |= this.#memory.read(address + i) << (i * 8);
        return value >>> 0;
    }

    writeMemory(address, width, value) {
        // Once the frame is stale the remaining writes need no comparisons.
        for (let i = 0; i < width; i++) {
            const byte = (value >>> (i * 8)) & 0xff;
            if (!this.#shown) this.#memory.write(address + i, byte);
            else if (this.#memory.writeChanged(address + i, byte)) this.#shown = null;
        }
    }

    #measureFrame() {
        const {crtc, seq, misc} = this.#card, overflow = crtc[7];
        const tall = (low, bit8, bit9) => low | ((overflow >> bit8) & 1) << 8 | ((overflow >> bit9) & 1) << 9;
        const dots = seq[1] & 1 ? 8 : 9;
        const clock = (((misc >> 2) & 3) === 1 ? 28322000 : 25175000) / (seq[1] & 8 ? 2 : 1);
        const wide = crtc[0] > crtc[1];
        const line = (wide ? crtc[0] + 5 : 100) * (wide ? dots / clock : 8 / 25175000) * RTC_PHASES_PER_SECOND;
        const active = wide ? (crtc[1] + 1) / (crtc[0] + 5) : 0.8;
        const total = tall(crtc[6], 0, 5) + 2, shown = tall(crtc[0x12], 1, 6) + 1, retraceStart = tall(crtc[0x10], 2, 7);
        // The end only has the low four bits of its line.
        const retraceEnd = retraceStart + ((((crtc[0x11] & 15) - retraceStart) & 15) || 16);
        const fits = shown <= retraceStart && retraceStart < total;
        return {line, active, ...(fits ? {total, shown, retraceStart, retraceEnd} : DEFAULT_FRAME)};
    }

    #status() {
        const {line, active, total, shown, retraceStart, retraceEnd} = this.#frame ??= this.#measureFrame();
        const lines = (this.#phases / line) % total, row = Math.floor(lines);
        return (row >= shown || lines - row >= active ? DISPLAY_OFF : 0) |
            (row >= retraceStart && row < retraceEnd ? RETRACE : 0);
    }

    get #layout() {
        const {crtc, seq, gc} = this.#card;
        const text = !(gc[6] & 1), dots = text && !(seq[1] & 1) ? 9 : 8;
        const lines = (crtc[0x12] | (crtc[7] & 2) << 7 | (crtc[7] & 0x40) << 3) + 1;
        const double = crtc[9] & 0x80 ? 2 : 1, cell = (crtc[9] & 31) + 1;
        const start = crtc[0x0c] << 8 | crtc[0x0d];
        const shift = crtc[0x14] & 0x40 ? 2 : crtc[0x17] & 0x40 ? 0 : 1;
        const compare = crtc[0x18] | (crtc[7] & 0x10) << 4 | (crtc[9] & 0x40) << 3;
        const scanMask = (~crtc[0x17] & 3) << 13;
        return {
            text, dots, lines, double, cell, start, shift, compare, scanMask, addressMask: 0xffff ^ scanMask,
            columns: crtc[1] + 1, pitch: crtc[0x13] * 2, rowHeight: double * cell,
            preset: (crtc[8] & 31) * double, bytePan: (crtc[8] >> 5) & 3,
            resetPan: (this.#card.attr[0x10] & 0x20) !== 0
        };
    }

    /** Sample the first scan line of each full character row. A partially
     * panned leading glyph still belongs to the first column. */
    get text() {
        const layout = this.#layout;
        const {text, lines, rowHeight, shift, columns, addressMask} = layout;
        if (!text || !this.#card.crtc[1]) return null;
        const codes = this.#memory.planes[0], location = {};
        const rows = new Array(Math.floor(lines / rowHeight));
        for (let row = 0; row < rows.length; row++) {
            locateLine(layout, row * rowHeight, location);
            const cells = new Array(columns);
            for (let column = 0; column < columns; column++) {
                cells[column] = codes[(((location.first + column) << shift) & addressMask) | location.bank];
            }
            rows[row] = cells;
        }
        return rows;
    }

    /**
     * The picture as RGBA pixels, one for each of the mode, or null before a program sets one. The
     * same object comes back as long as the picture has not changed.
     */
    render(phases) {
        if (!this.#card.crtc[1]) return null;
        const frame = Math.floor(phases / PHASES_PER_FRAME);
        const phase = (Math.floor(frame / CURSOR_FRAMES) & 1) | ((Math.floor(frame / BLINK_FRAMES) & 1) << 1);
        const last = this.#shown;
        // A cursor and blinking attributes can change the pixels independently.
        // Keep all variants under the same invalidation as the current frame.
        if (last) {
            const key = phase & last.mask;
            const cached = key === last.key ? last.picture : last.variants?.[key];
            // A consumer may have transferred the RGBA buffer to another thread.
            if (cached === null || cached?.rgba.byteLength) return cached;
        }
        const {picture, cursor, blinks} = this.#draw(!(phase & 1), !(phase & 2));
        const mask = (cursor ? 1 : 0) | (blinks ? 2 : 0);
        const key = phase & mask;
        let variants;
        if (last && mask && picture.rgba.byteLength * (mask === 3 ? 4 : 2) <= IDLE_TEXT_BYTES) {
            variants = last.variants ?? [];
            variants[last.key] = last.picture;
            variants[key] = picture;
        }
        this.#shown = {picture, key, mask, variants};
        return picture;
    }

    #draw(cursorOn, blinkOn) {
        const {crtc, seq, gc, attr} = this.#card, {planes} = this.#memory, layout = this.#layout;
        const {text, dots, lines, double, cell, shift, columns, addressMask} = layout;
        const direct = !text && (gc[5] & 0x40) !== 0, paired = !text && !direct && (gc[5] & 0x20) !== 0;
        const perCell = direct ? 4 : dots;
        const width = columns * perCell;
        // Lines which a graphics mode only repeats are left out.
        const repeat = text ? 1 : (crtc[0x17] & 3) === 3 ? double * cell : double;
        const height = Math.floor(lines / repeat);
        // A guest may program vertical display end before the scan repeat.
        // A zero-height ImageData would throw in the Controller.
        if (!height) return {picture: null};
        const rgba = new Uint8Array(width * height * 4), pixels = new Uint32Array(rgba.buffer);
        const colors = this.#palette ??= this.#colors(direct);
        const picture = {mode: modeNumber({text, direct, paired, columns, height, interleaved: !(crtc[0x17] & 1)}), width, height, rgba};
        // A stopped sequencer or CRTC and a palette open to the CPU blank the screen.
        if (seq[1] & 0x20 || (seq[0] & 3) !== 3 || !(crtc[0x17] & 0x80) || !this.#paletteShown) {
            pixels.fill(colors.black);
            return {picture};
        }
        const location = {};
        const panned = attr[0x13] & 15;
        const pan = direct ? (panned & 7) >> 1 : dots === 9 ? (panned > 7 ? 0 : panned + 1) : panned & 7;
        const packed = direct && (crtc[0x17] & 3) === 3;
        const [a, b, c, d] = planes, {table} = colors;
        const shifted = pan ? new Uint32Array(width + perCell) : null;
        const cursorAt = ((crtc[0x0e] << 8 | crtc[0x0f]) + ((crtc[0x0b] >> 5) & 3)) & 0xffff;
        const cursorFrom = crtc[0x0a] & 31, cursorTo = crtc[0x0b] & 31, cursorUsed = text && !(crtc[0x0a] & 0x20) && cursorFrom <= cursorTo;
        const blinking = (attr[0x10] & 8) !== 0, wideLines = (attr[0x10] & 4) !== 0;
        const fonts = [(seq[3] & 3) << 14 | (seq[3] & 0x10) << 9, (seq[3] & 0x0c) << 12 | (seq[3] & 0x20) << 8];
        const enabled = (attr[0x12] & 15) * 0x11111111;
        let cursor = false, blinks = false;
        for (let y = 0; y < height; y++) {
            locateLine(layout, y * repeat, location);
            const {first, inCell, still, bank} = location;
            const skip = still ? 0 : pan;
            // In 256-colour mode with ordinary address lines, each
            // plane group yields four pixels. Skip the intermediate row
            // and second palette pass whenever the row needs no shift.
            if (packed && !skip) {
                let to = y * width;
                for (let column = 0; column < columns; column++) {
                    const at = ((first + column) << shift) & 0xffff;
                    pixels[to++] = table[a[at]];
                    pixels[to++] = table[b[at]];
                    pixels[to++] = table[c[at]];
                    pixels[to++] = table[d[at]];
                }
                continue;
            }
            // Only a panned row needs an extra group and a cropped copy.
            const row = skip ? shifted : pixels;
            let x = skip ? 0 : y * width;
            for (let column = 0; column < columns + (skip ? 1 : 0); column++, x += perCell) {
                const counter = first + column;
                const at = ((counter << shift) & addressMask) | bank;
                const p0 = planes[0][at], p1 = planes[1][at];
                if (text) {
                    let ink = p1 & 15, paper = p1 >> 4;
                    if (blinking) {
                        if (paper > 7) {
                            blinks = true;
                            if (!blinkOn) ink = paper & 7;
                        }
                        paper &= 7;
                    }
                    let glyph = planes[2][fonts[(p1 >> 3) & 1] + p0 * 32 + inCell];
                    // Line-drawing characters reach into the ninth column, and so does the cursor.
                    let joined = wideLines && p0 >= 0xc0 && p0 < 0xe0;
                    if (cursorUsed && (counter & 0xffff) === cursorAt && inCell >= cursorFrom && inCell <= cursorTo) {
                        cursor = true;
                        if (cursorOn) {
                            glyph = 0xff;
                            ink = p1 & 15;
                            joined = true;
                        }
                    }
                    const word = (paper * 0x11111111) ^ (SPREAD[glyph] * (ink ^ paper));
                    paintEight(row, x, table, word);
                    if (dots === 9) row[x + 8] = table[joined && glyph & 1 ? ink : paper];
                    continue;
                }
                const p2 = planes[2][at], p3 = planes[3][at];
                if (direct) {
                    row[x] = table[p0];
                    row[x + 1] = table[p1];
                    row[x + 2] = table[p2];
                    row[x + 3] = table[p3];
                } else if (paired) {
                    for (let pair = 0; pair < 4; pair++) {
                        const down = 6 - pair * 2;
                        row[x + pair] = table[((p0 >> down) & 3 | ((p2 >> down) & 3) << 2) & enabled];
                        row[x + 4 + pair] = table[((p1 >> down) & 3 | ((p3 >> down) & 3) << 2) & enabled];
                    }
                } else {
                    const word = SPREAD[p0] | SPREAD[p1] << 1 | SPREAD[p2] << 2 | SPREAD[p3] << 3;
                    paintEight(row, x, table, word & enabled);
                }
            }
            if (skip) pixels.set(row.subarray(skip, skip + width), y * width);
        }
        return {picture, cursor, blinks};
    }

    /** Pixels for the values which the planes give, through the attribute registers and the DAC. */
    #colors(direct) {
        const {attr, dac, dacMask} = this.#card;
        const bytes = new Uint8Array(257 * 4), table = new Uint32Array(bytes.buffer);
        const wide = level => (level << 2) | (level >> 4);
        for (let value = 0; value < 256; value++) {
            let index = value;
            if (!direct) {
                index = attr[value & 15] & 0x3f;
                if (attr[0x10] & 0x80) index = (index & 15) | (attr[0x14] & 3) << 4;
                index |= (attr[0x14] & 12) << 4;
            }
            index = (index & dacMask) * 3;
            bytes.set([wide(dac[index]), wide(dac[index + 1]), wide(dac[index + 2]), 255], value * 4);
        }
        bytes[256 * 4 + 3] = 255;
        return {table, black: table[256]};
    }

    getState() {
        const {planes, latches} = this.#memory;
        return {registers: this.#card.getState(), paletteShown: this.#paletteShown, planes: planes.map(plane => plane.slice()), latches: latches.slice()};
    }

    setState({registers, paletteShown, planes, latches}) {
        if (planes?.length !== 4 || planes.some(plane => !(plane instanceof Uint8Array) || plane.length !== PLANE_BYTES)) throw new TypeError('VGA planes');
        this.#card.setState(registers);
        this.#paletteShown = paletteShown;
        planes.forEach((plane, index) => this.#memory.planes[index].set(plane));
        this.#memory.latches.set(latches);
        this.#changed();
    }
}

/** The BIOS number of the mode, or of the nearest one for a mode which programs make themselves. */
function modeNumber({text, direct, paired, columns, height, interleaved}) {
    if (text) return columns > 40 ? 3 : 1;
    if (direct) return 0x13;
    if (paired) return 4;
    if (interleaved) return 6;
    return columns <= 40 ? 0x0d : height <= 200 ? 0x0e : height <= 350 ? 0x10 : 0x12;
}
