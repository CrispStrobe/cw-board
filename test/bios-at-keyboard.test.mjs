// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {buildBios, RESET_OFFSET} from '../scripts/build-bios.mjs';
import {createI80386Target} from '../src/i80386-target.js';

test('AT keyboard build retains XT BIOS body and reset metadata', () => {
    const xt = buildBios();
    const at = buildBios({atKeyboard: true});
    assert.equal(at.entry, 0xffc0);
    assert.deepEqual(at.bytes.subarray(0, at.entry), xt.bytes.subarray(0, at.entry));
    assert.deepEqual(at.bytes.subarray(RESET_OFFSET + 5), xt.bytes.subarray(RESET_OFFSET + 5));
});

test('AT keyboard reset allows IRQ1 to deliver a scancode to the BIOS key buffer', async () => {
    for (const atKeyboard of [false, true]) {
        const {target, adapter} = await createI80386Target({});
        try {
            adapter.loadBiosRom(buildBios({atKeyboard}).bytes);
            adapter.machine.reset();
            adapter.advanceNs(200_000_000);
            assert.equal(target.keyIn(0x20), true);
            adapter.advanceNs(140_000_000);
            assert.equal(target.readMem('mem', 0x41c, 1)[0], atKeyboard ? 0x20 : 0x1e);
            assert.equal(target.readMem('mem', 0x41e, 1)[0], atKeyboard ? 0x64 : 0);
        } finally {
            target.destroy?.();
        }
    }
});
