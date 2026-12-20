/**
 * Translate PS/2 Code Set 2 scan-code bytes into ASCII for host console shims.
 *
 * The capture chain reconstructs bytes (make, F0-prefixed break, E0 extended)
 * from the wire. Firmware on a real keyboard interface would turn those into
 * ASCII; the CP/M BDOS shim has no terminal ROM, so it uses this decoder to
 * expose the same wired PS/2 buffer as console input. Shift is tracked across
 * make/break frames and maps the US-layout symbols needed by BASIC and line
 * editors. Unknown/non-printing keys are ignored without corrupting a later key.
 *
 * @module
 */
import { SCAN_CODES, SCAN_CODES_E0 } from './ps2.js';

const CODE_TO_KEY = new Map();
for (const [key, code] of Object.entries(SCAN_CODES)) {
    if (!CODE_TO_KEY.has(code)) CODE_TO_KEY.set(code, key);
}
const E0_TO_KEY = new Map(Object.entries(SCAN_CODES_E0).map(([key, code]) => [code, key]));

const SHIFTED = Object.freeze({
    '1': '!', '2': '"', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&',
    '8': '*', '9': '(', '0': ')', '-': '_', '=': '+', '[': '{', ']': '}',
    '\\': '|', ';': ':', "'": '"', '`': '~', ',': '<', '.': '>', '/': '?',
});
const NAMED = Object.freeze({
    enter: 13, space: 32, escape: 27, backspace: 127, tab: 9,
});
const E0_KEYS = Object.freeze({
    up: [0x1b, 0x5b, 0x41], down: [0x1b, 0x5b, 0x42],
    right: [0x1b, 0x5b, 0x43], left: [0x1b, 0x5b, 0x44],
    home: [0x1b, 0x5b, 0x48], end: [0x1b, 0x5b, 0x46],
    insert: [0x1b, 0x5b, 0x32, 0x7e], delete: [0x1b, 0x5b, 0x33, 0x7e],
    pageup: [0x1b, 0x5b, 0x35, 0x7e], pagedown: [0x1b, 0x5b, 0x36, 0x7e],
});

export function createPs2AsciiDecoder() {
    let shift = false;
    let caps = false;
    let breakNext = false;
    let extended = false;

    const feed = (byte) => {
        const b = byte & 0xff;
        const out = [];
        // 0x00 is the no-key value of the capture latch; 0xff is not a Set 2
        // make code. Neither may leave a pending F0/E0 prefix armed forever.
        if (b === 0x00 || b === 0xff) { breakNext = false; extended = false; return out; }
        if (b === 0xe0) { extended = true; return out; }
        if (b === 0xf0) { breakNext = true; return out; }
        const wasExtended = extended;
        extended = false;
        const key = (wasExtended ? E0_TO_KEY : CODE_TO_KEY).get(b);
        if (!key) { breakNext = false; return out; }
        if (breakNext) {
            breakNext = false;
            if (key === 'lshift' || key === 'rshift') shift = false;
            return out;
        }
        if (key === 'lshift' || key === 'rshift') { shift = true; return out; }
        if (key === 'capslock') { caps = !caps; return out; }
        if (wasExtended) {
            const seq = E0_KEYS[key];
            if (seq) out.push(...seq);
            return out;
        }
        if (key.length === 1) {
            let ch = key;
            if (/[a-z]/.test(ch)) {
                if (shift !== caps) ch = ch.toUpperCase();
            } else if (shift && SHIFTED[ch]) ch = SHIFTED[ch];
            out.push(ch.charCodeAt(0));
            return out;
        }
        if (Object.hasOwn(NAMED, key)) out.push(NAMED[key]);
        return out;
    };

    return {
        feed,
        reset() { shift = false; caps = false; breakNext = false; extended = false; },
        get shift() { return shift; },
    };
}

export default createPs2AsciiDecoder;
