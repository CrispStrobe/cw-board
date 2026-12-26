import {SCAN_CODES, TERMINAL_KEYS} from './i80386dx-keyboard-rom.js';

const SHIFT = 0x2a, CTRL = 0x1d, ALT = 0x38, EXTENDED = 0xe0, RELEASED = 0x80;
const ESCAPE = 0x1b;
// About 50 ms, before a key with Ctrl or Alt and again before its release. FreeDOS EDIT opens no
// menu when Alt and the letter arrive together.
const HOLD_PHASES = 480000;
const SHIFTED = new Set([...'~!@#$%^&*()_+{}|:"<>?ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(key => key.charCodeAt(0)));

/** One key pressed and let go, inside its modifiers. */
function stroke(scan, {shift = false, ctrl = false, alt = false, extended = false} = {}) {
    const held = [...(ctrl ? [CTRL] : []), ...(alt ? [ALT] : []), ...(shift ? [SHIFT] : [])];
    const prefix = extended ? [EXTENDED] : [];
    const press = [...prefix, scan];
    const release = [...prefix, scan | RELEASED, ...[...held].reverse().map(code => code | RELEASED)];
    if (!ctrl && !alt) return [{codes: [...held, ...press, ...release], wait: 0}];
    return [{codes: held, wait: 0}, {codes: press, wait: HOLD_PHASES}, {codes: release, wait: HOLD_PHASES}];
}

function characterStroke(byte, alt = false) {
    if (byte === 0x7f) return stroke(0x0e, {alt});
    const scan = SCAN_CODES[byte];
    if (!scan) return null;
    // Enter, Tab, Backspace and Esc have keys of their own among the control characters.
    const ctrl = byte < 0x20 && ![0x08, 0x09, 0x0d, ESCAPE].includes(byte);
    return stroke(scan, {alt, ctrl, shift: SHIFTED.has(byte) || (ctrl && [0x00, 0x1e, 0x1f].includes(byte))});
}

/** A key which a terminal names after ESC [ or ESC O, or null for one it does not have. */
function namedStroke(final, number, modifiers) {
    const name = final === 0x7e ? number : final;
    const [, scan] = TERMINAL_KEYS.find(([key]) => key === name) ?? [];
    if (scan === undefined) return null;
    if (final === 0x5a) return stroke(scan, {shift: true});
    const key = scan === 0x85 ? 0x57 : scan === 0x86 ? 0x58 : scan;
    const held = modifiers - 1;
    return stroke(key, {shift: (held & 1) !== 0, alt: (held & 2) !== 0, ctrl: (held & 4) !== 0, extended: key >= 0x47 && key <= 0x53});
}

/**
 * What a US keyboard sends for these bytes from a terminal, as lists of set 1 scan codes for
 * `keyboardIn`. A list with `wait` goes out that many phases after the one before it. ESC with a character behind it is that key with Alt, and ESC at the end is the Esc key.
 * Bytes and sequences without a key are left out.
 */
export function terminalKeystrokes(bytes) {
    const keys = [];
    for (let at = 0; at < bytes.length;) {
        const byte = bytes[at++];
        if (byte !== ESCAPE || at === bytes.length || bytes[at] === ESCAPE) {
            keys.push(characterStroke(byte));
            continue;
        }
        const lead = bytes[at++];
        if ((lead !== 0x5b && lead !== 0x4f) || at === bytes.length) {
            keys.push(characterStroke(lead, true));
            continue;
        }
        const numbers = [0];
        let final = 0;
        while (at < bytes.length && !final) {
            const next = bytes[at++];
            if (next >= 0x30 && next <= 0x39) numbers.push(numbers.pop() * 10 + next - 0x30);
            else if (next === 0x3b) numbers.push(0);
            else if (next >= 0x40) final = next;
        }
        keys.push(namedStroke(final, numbers[0], numbers[1] || 1));
    }
    return keys.filter(Boolean).flat();
}
