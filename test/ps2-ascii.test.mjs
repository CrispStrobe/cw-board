import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCAN_CODES } from '../src/ps2.js';
import { createPs2AsciiDecoder } from '../src/ps2-ascii.js';

const press = (decoder, key) => {
    const code = SCAN_CODES[key];
    return [...decoder.feed(code), ...decoder.feed(0xf0), ...decoder.feed(code)];
};

test('PS/2 Set 2 decoder translates BASIC characters, Shift and Enter', () => {
    const d = createPs2AsciiDecoder();
    const out = [];
    const shift = ch => {
        out.push(...d.feed(SCAN_CODES.lshift));
        out.push(...press(d, ch));
        out.push(...d.feed(0xf0), ...d.feed(SCAN_CODES.lshift));
    };
    for (const ch of '10 PRINT 6*7\r') {
        if (ch === '*') shift('8');
        else if (/[A-Z]/.test(ch)) shift(ch.toLowerCase());
        else if (ch === ' ') out.push(...press(d, 'space'));
        else if (ch === '\r') out.push(...press(d, 'enter'));
        else out.push(...press(d, ch));
    }
    assert.equal(String.fromCharCode(...out), '10 PRINT 6*7\r');
});

test('PS/2 Set 2 decoder ignores break codes, handles extended arrows and clears Shift on reset', () => {
    const d = createPs2AsciiDecoder();
    assert.deepEqual([
        ...d.feed(SCAN_CODES.lshift), ...press(d, 'a'), ...d.feed(0xf0), ...d.feed(SCAN_CODES.lshift), ...press(d, 'a'),
    ], [0x41, 0x61]);
    assert.deepEqual([...d.feed(0xe0), ...d.feed(0x75), ...d.feed(0xf0), ...d.feed(0x75)], [0x1b, 0x5b, 0x41]);
    assert.deepEqual(d.feed(SCAN_CODES.lshift), []);
    d.reset();
    assert.deepEqual(press(d, 'a'), [0x61]);
    assert.deepEqual(d.feed(0xff), []);
});
