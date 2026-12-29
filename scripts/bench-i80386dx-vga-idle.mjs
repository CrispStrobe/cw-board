// One sample per cursor interval at an unchanged 80x25 prompt.
// Hashing is outside the timer. This measures scanout, excluding guest execution.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {RTC_PHASES_PER_SECOND} from '../src/experimental/i80386dx-rtc.js';
import {Wired386DXVGA} from '../src/experimental/i80386dx-vga.js';
import {TEXT} from '../test/helpers/wired-vga-mode.mjs';

const step = 8 * Math.round(RTC_PHASES_PER_SECOND / 70);
const cpu = process.threadCpuUsage ?? process.cpuUsage;
for (const blink of [false, true]) {
    const card = new Wired386DXVGA();
    const state = card.getState();
    Object.assign(state.registers, TEXT);
    state.paletteShown = true;
    state.registers.dac[3] = 63;
    state.planes[1][0] = 1;
    state.planes[1][2] = blink ? 0x81 : 1;
    state.planes[2][0] = 0xff;
    card.setState(state);
    const digest = createHash('sha256');
    const seen = new WeakSet();
    const samples = 32;
    let renderUs = 0, fresh = 0;
    for (let i = 0; i < samples + 8; i++) {
        const start = cpu();
        const picture = card.render(step * i);
        const elapsed = cpu(start);
        assert.equal(picture.rgba[13 * 720 * 4], i & 1 ? 0 : 255);
        assert.equal(picture.rgba[9 * 4], blink && (i & 2) ? 0 : 255);
        if (i >= 8) {
            renderUs += elapsed.user + elapsed.system;
            if (!seen.has(picture)) fresh++;
            digest.update(picture.rgba);
        }
        seen.add(picture);
    }
    console.log(JSON.stringify({blink, samples, fresh, renderUs, sha256: digest.digest('hex')}));
}
