import {CGACard} from '../cga-card.js';
import {DEFAULT_DAC, renderMode} from '../i8086-cga.js';
import {RTC_PHASES_PER_SECOND} from './i80386dx-rtc.js';

export const CGA_PORT_BASE = 0x3d0;
export const CGA_MEMORY_BYTES = 0x4000;
export const CGA_PORT_COUNT = 16;
// The 6845 answers in pairs all through the lower half.
const CRTC_INDEX = 4, OTHER_REGISTERS = 8;
// Bits of the mode register at 3D8h.
const WIDE_TEXT = 0x01, GRAPHICS = 0x02, NO_BURST = 0x04, VIDEO_ON = 0x08, WIDE_GRAPHICS = 0x10, BLINKING = 0x20;
const ODD_LINES = 0x2000;
const CELL_WIDTH = 8;
// Codes 00h and FFh are blank on a PC, but not in the shared font.
const SPACE = 0x20;
const CURSOR_FRAMES = 8, BLINK_FRAMES = 16;
const PHASES_PER_FRAME = Math.round(RTC_PHASES_PER_SECOND / 60);

/**
 * The registers of a CGA on the wired bus and the picture they make of its 16 KiB. The retrace bits
 * follow the board's phases, so the card needs no attention between two accesses.
 */
export class Wired386DXCGA {
    #card = new CGACard(RTC_PHASES_PER_SECOND);
    #bytes = new Uint8Array(CGA_MEMORY_BYTES);
    #settings = null;
    #cursor = null;
    #text = null;
    #picture = null;
    #sample = null;
    #cursorPicture = null;
    #lastPhase = -1;

    reset(phases) {
        this.#sample = null;
        this.#card.reset();
        this.sync(phases);
    }

    sync(phases) {
        if (phases > this.#card.cycles) this.#card.advance(phases - this.#card.cycles);
    }

    peek(register) { return this.#card.read(registerOf(register)); }

    read() {}

    write(register, value) {
        this.#lastPhase = -1;
        this.#card.write(registerOf(register), value);
    }

    /** Columns of the text and the offset of its first cell. */
    get text() {
        const {mode, startAddr} = this.#card.getVideoState();
        return {columns: mode & WIDE_TEXT ? 80 : 40, start: startAddr * 2, graphics: (mode & GRAPHICS) !== 0};
    }

    /**
     * The picture as RGBA pixels; `byteAt` reads a byte of the 16 KiB. The same object comes back
     * as long as the picture has not changed. Callers with a memory revision
     * can skip sampling until a write or a change to the visible window.
     */
    render(byteAt, phases, revision) {
        const frame = Math.floor(phases / PHASES_PER_FRAME);
        // The text blink interval is twice the cursor interval. A port write
        // invalidates this shortcut even when memory itself did not change.
        const phase = Math.floor(frame / CURSOR_FRAMES) & 3;
        const sample = this.#sample;
        if (revision !== undefined && sample?.revision === revision && phase === this.#lastPhase) {
            return this.#picture;
        }
        const video = this.#card.getVideoState();
        const {mode, color, startAddr, cursorAddr, cursorStart, cursorEnd, crtc} = video;
        const graphics = (mode & GRAPHICS) !== 0;
        // A text only shows a part of the memory, and most texts have nothing which blinks.
        const start = graphics ? 0 : startAddr * 2;
        const length = graphics ? CGA_MEMORY_BYTES : Math.min(CGA_MEMORY_BYTES, (mode & WIDE_TEXT ? 160 : 80) * rowsOf(crtc));
        let changed = false;
        if (revision === undefined || sample?.revision !== revision || sample.start !== start || sample.length !== length) {
            let blinks = false;
            for (let index = 0; index < length; index++) {
                const address = (start + index) & (CGA_MEMORY_BYTES - 1), byte = byteAt(address);
                if ((address & 1) !== 0 && byte > 0x7f) blinks = true;
                if (byte === this.#bytes[address]) continue;
                this.#bytes[address] = byte;
                changed = true;
            }
            this.#sample = {revision, start, length, blinks};
        }
        const settings = [mode, color, startAddr, ...crtc.slice(0, 10),
            !graphics && this.#sample.blinks && (mode & BLINKING) !== 0 && Math.floor(frame / BLINK_FRAMES) & 1].join();
        if (changed || settings !== this.#settings) {
            this.#text = this.#draw(video, frame);
            this.#settings = settings;
            this.#cursorPicture = null;
        }
        const visible = !graphics && (mode & VIDEO_ON) && !(phase & 1) && (crtc[10] & 0x60) !== 0x20 &&
            cursorAddr >= startAddr && cursorAddr - startAddr < (mode & WIDE_TEXT ? 80 : 40) * rowsOf(crtc) &&
            cursorStart <= Math.min(cursorEnd, crtc[9] & 31);
        if (visible) {
            const cursor = [cursorAddr, cursorStart, cursorEnd].join();
            if (!this.#cursorPicture || cursor !== this.#cursor) {
                this.#cursorPicture = this.#withCursor(video);
                this.#cursor = cursor;
            }
        }
        this.#lastPhase = phase;
        this.#picture = visible ? this.#cursorPicture : this.#text;
        return this.#picture;
    }

    #draw({mode, color, startAddr, crtc}, frame) {
        const cellAt = address => this.#bytes[address];
        const start = startAddr * 2;
        const wide = (mode & WIDE_TEXT) !== 0;
        if (mode & GRAPHICS) {
            const number = mode & WIDE_GRAPHICS ? 6 : mode & NO_BURST ? 5 : 4;
            // The 6845 counts within one bank; its row address picks the bank.
            const read = address => cellAt((address & ODD_LINES) | ((address + start) & (ODD_LINES - 1)));
            const picture = renderMode(number, read, {
                base: 0, cgaPalette: (color >> 5) & 1, intensity: (color & 0x10) !== 0,
                background: color & 15, foreground: color & 15
            });
            return {mode: number, ...hide(picture, mode)};
        }
        const rows = rowsOf(crtc), charH = (crtc[9] & 31) + 1;
        const read = address => cellAt((address + start) & (CGA_MEMORY_BYTES - 1));
        const shown = address => {
            const byte = read(address);
            return (address & 1) === 0 && (byte === 0 || byte === 0xff) ? SPACE : byte;
        };
        const picture = renderMode(wide ? 3 : 1, shown, {
            base: 0, rows, cellW: CELL_WIDTH, cellH: charH, blink: (mode & BLINKING) !== 0, blinkOn: !(Math.floor(frame / BLINK_FRAMES) & 1)
        });
        return {mode: wide ? 3 : 1, ...hide(picture, mode)};
    }

    /** A copy of the text with the cursor, as a caller may keep the picture before. */
    #withCursor({mode, startAddr, cursorAddr, cursorStart, cursorEnd, crtc}) {
        const picture = {...this.#text, rgba: this.#text.rgba.slice()};
        const charH = (crtc[9] & 31) + 1;
        const columns = mode & WIDE_TEXT ? 80 : 40, cell = cursorAddr - startAddr;
        const color = (this.#bytes[(cursorAddr * 2 + 1) & (CGA_MEMORY_BYTES - 1)] & 15) * 3;
        const left = (cell % columns) * CELL_WIDTH, top = Math.floor(cell / columns) * charH;
        for (let line = cursorStart; line <= Math.min(cursorEnd, charH - 1); line++) {
            for (let x = left; x < left + CELL_WIDTH; x++) {
                const at = ((top + line) * picture.width + x) * 4;
                for (let channel = 0; channel < 3; channel++) {
                    const level = DEFAULT_DAC[color + channel];
                    picture.rgba[at + channel] = (level << 2) | (level >> 4);
                }
            }
        }
        return picture;
    }

    getState() { return this.#card.getState(); }
    setState(state) {
        this.#sample = null;
        this.#card.setState(state);
    }
}

const registerOf = register => register < OTHER_REGISTERS ? CRTC_INDEX | (register & 1) : register;

const rowsOf = crtc => (crtc[6] & 0x7f) || 25;

/** A card with its video signal off shows black. */
function hide(picture, mode) {
    if (!(mode & VIDEO_ON)) for (let i = 0; i < picture.rgba.length; i++) if ((i & 3) !== 3) picture.rgba[i] = 0;
    return picture;
}
