// VID-04 / ENG-17: direct VGA monitor driven by discrete counters, blanking,
// sync, a 28C256 picture EEPROM and a 3-3-2 resistor DAC. The monitor sees
// only RGB volts and sync logic levels. SimpleVGA remains independent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    DiscreteVGA,
    VgaMonitor,
    VGA_PROFILE,
    VGA_COLOR_BARS,
    colorBarEeprom,
    dacRgb332,
    packRgb332,
    deriveVgaTiming,
} from '../src/discrete-vga.js';
import { SimpleVGA, SVGA_STRIDE } from '../src/simplevga.js';

const BAR_RGBA = [
    [255, 255, 255, 255], // white
    [255, 255, 0, 255],   // yellow
    [0, 255, 255, 255],   // cyan
    [0, 255, 0, 255],     // green
    [255, 0, 255, 255],   // magenta
    [255, 0, 0, 255],     // red
    [0, 0, 255, 255],     // blue
    [0, 0, 0, 255],       // black
];

const BAD_DIVIDER_PROFILE = Object.freeze({
    ...VGA_PROFILE,
    name: 'invalid 816-pixel line divider',
    hBackPorch: 64,
    hTotal: 816,
});

function barIndexAt(x) {
    return Math.min(7, Math.floor(x * 8 / VGA_PROFILE.hVisible));
}

function barMismatches(rgba) {
    const width = VGA_PROFILE.hVisible;
    const height = VGA_PROFILE.vVisible;
    let mismatches = 0;
    let first = null;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            const expected = BAR_RGBA[barIndexAt(x)];
            if (rgba[i] !== expected[0] || rgba[i + 1] !== expected[1]
                || rgba[i + 2] !== expected[2] || rgba[i + 3] !== expected[3]) {
                mismatches++;
                if (!first) first = { x, y, actual: [...rgba.slice(i, i + 4)], expected };
            }
        }
    }
    return { mismatches, first };
}

function feed(gen, monitor, ticks) {
    for (let i = 0; i < ticks; i++) monitor.observe(gen.step());
}

function lockOnBars(profile = VGA_PROFILE) {
    const gen = new DiscreteVGA({ profile, eeprom: colorBarEeprom() });
    const monitor = new VgaMonitor();
    const maxTicks = profile.hTotal * profile.vTotal * 4 + profile.hTotal;
    for (let i = 0; i < maxTicks && !monitor.locked; i++) {
        monitor.observe(gen.step());
    }
    // Park at the start of a visible frame, with both sync wires idle-high,
    // so tests can break sync cleanly without truncating an active pulse.
    if (monitor.locked) {
        const parkMax = profile.hTotal * (profile.vTotal + 2);
        for (let i = 0; i < parkMax && !(gen.h === 0 && gen.v === 0); i++) {
            monitor.observe(gen.step());
        }
        assert.equal(gen.h, 0);
        assert.equal(gen.v, 0);
    }
    return { gen, monitor };
}

test('VID-04: documented VGA profile, RGB332 resistor DAC and bar EEPROM', () => {
    const timing = deriveVgaTiming(VGA_PROFILE);
    assert.equal(VGA_PROFILE.name, '640x480@60 VGA, negative sync');
    assert.equal(VGA_PROFILE.pixelClockHz, 25_175_000);
    assert.equal(VGA_PROFILE.hTotal, 800);
    assert.equal(VGA_PROFILE.vTotal, 525);
    assert.ok(Math.abs(VGA_PROFILE.hTotal / VGA_PROFILE.pixelClockHz - 31.7785e-6) < 1e-9);
    assert.ok(Math.abs(VGA_PROFILE.hTotal * VGA_PROFILE.vTotal / VGA_PROFILE.pixelClockHz - 16.6832e-3) < 1e-7);
    assert.equal(VGA_PROFILE.hSyncPolarity, 'negative');
    assert.equal(VGA_PROFILE.vSyncPolarity, 'negative');
    assert.deepEqual(
        { ...timing },
        { hSyncStart: 656, hSyncEnd: 752, vSyncStart: 490, vSyncEnd: 492 },
    );
    assert.equal(VGA_PROFILE.hVisible, 640);
    assert.equal(VGA_PROFILE.hFrontPorch, 16);
    assert.equal(VGA_PROFILE.hSync, 96);
    assert.equal(VGA_PROFILE.hBackPorch, 48);
    assert.equal(VGA_PROFILE.vVisible, 480);
    assert.equal(VGA_PROFILE.vFrontPorch, 10);
    assert.equal(VGA_PROFILE.vSync, 2);
    assert.equal(VGA_PROFILE.vBackPorch, 33);

    const white = dacRgb332(0xff);
    assert.deepEqual(white, { bits: { r: 7, g: 7, b: 3 }, rVolts: 0.7, gVolts: 0.7, bVolts: 0.7 });
    assert.deepEqual(dacRgb332(0xe0), { bits: { r: 7, g: 0, b: 0 }, rVolts: 0.7, gVolts: 0, bVolts: 0 });
    assert.deepEqual(dacRgb332(0x1c), { bits: { r: 0, g: 7, b: 0 }, rVolts: 0, gVolts: 0.7, bVolts: 0 });
    assert.deepEqual(dacRgb332(0x03), { bits: { r: 0, g: 0, b: 3 }, rVolts: 0, gVolts: 0, bVolts: 0.7 });
    assert.equal(packRgb332(7, 7, 3), 0xff);
    assert.equal(packRgb332(7, 0, 0), 0xe0);
    assert.equal(packRgb332(0, 7, 0), 0x1c);
    assert.equal(packRgb332(0, 0, 3), 0x03);

    assert.deepEqual(VGA_COLOR_BARS.map((bar) => bar.code), [0xff, 0xfc, 0x1f, 0x1c, 0xe3, 0xe0, 0x03, 0x00]);
    const eeprom = colorBarEeprom();
    assert.equal(eeprom.length, 0x8000);
    for (let blockCol = 0; blockCol < 80; blockCol++) {
        const expected = VGA_COLOR_BARS[Math.min(7, Math.floor(blockCol * 8 / 80))].code;
        assert.equal(eeprom[blockCol], expected, `top row block ${blockCol}`);
        assert.equal(eeprom[59 * 80 + blockCol], expected, `bottom row block ${blockCol}`);
    }
    const gen = new DiscreteVGA({ eeprom });
    assert.equal(gen.blockAddress(0, 0), 0);
    assert.equal(gen.blockAddress(639, 479), 59 * 80 + 79);
    const initial = gen.signal();
    assert.equal(initial.code, 0xff);
    assert.equal(initial.rVolts, 0.7);
    assert.equal(initial.hsync, true);
    assert.equal(initial.vsync, true);

    assert.throws(() => deriveVgaTiming({ ...VGA_PROFILE, hTotal: 799 }), /horizontal totals disagree/);
    assert.throws(() => deriveVgaTiming({ ...VGA_PROFILE, vTotal: 524 }), /vertical totals disagree/);
    assert.throws(() => deriveVgaTiming({ ...VGA_PROFILE, hSyncPolarity: 'positive' }), /negative HSYNC/);
    assert.throws(() => new DiscreteVGA({ profile: { ...VGA_PROFILE, hTotal: 799 } }), /horizontal totals/);
});

test('VID-04: generator line/frame positions and polarities match the profile over two frames', () => {
    const gen = new DiscreteVGA({ eeprom: colorBarEeprom() });
    const hLowSamples = new Uint32Array(VGA_PROFILE.hTotal);
    const vLowSamples = new Uint32Array(VGA_PROFILE.vTotal);
    let visibleSampleCount = 0;
    let blankingSampleCount = 0;
    let zeroBlankVoltageViolations = 0;
    const frameSamples = VGA_PROFILE.hTotal * VGA_PROFILE.vTotal;
    const frames = 2;
    for (let i = 0; i < frameSamples * frames; i++) {
        const sig = gen.step();
        assert.equal(sig.h, i % VGA_PROFILE.hTotal);
        assert.equal(sig.v, Math.floor(i / VGA_PROFILE.hTotal) % VGA_PROFILE.vTotal);
        if (sig.active) {
            visibleSampleCount++;
            assert.equal(sig.blanking, false);
        } else {
            blankingSampleCount++;
            assert.equal(sig.blanking, true);
            if (sig.rVolts !== 0 || sig.gVolts !== 0 || sig.bVolts !== 0) zeroBlankVoltageViolations++;
        }
        if (!sig.hsync) hLowSamples[sig.h]++;
        if (!sig.vsync) vLowSamples[sig.v]++;
    }
    assert.equal(gen.h, 0);
    assert.equal(gen.v, 0);
    assert.equal(gen.pixels, frameSamples * frames);
    assert.equal(gen.frames, frames);
    assert.equal(visibleSampleCount, 640 * 480 * frames);
    assert.equal(blankingSampleCount, (frameSamples - 640 * 480) * frames);
    assert.equal(zeroBlankVoltageViolations, 0);
    for (let h = 0; h < VGA_PROFILE.hTotal; h++) {
        const expected = h >= 656 && h < 752 ? VGA_PROFILE.vTotal * frames : 0;
        assert.equal(hLowSamples[h], expected, `active-low HSYNC samples at h=${h}`);
    }
    for (let v = 0; v < VGA_PROFILE.vTotal; v++) {
        const expected = v === 490 || v === 491 ? VGA_PROFILE.hTotal * frames : 0;
        assert.equal(vLowSamples[v], expected, `active-low VSYNC samples at v=${v}`);
    }
});

test('VID-04: monitor locks after two clean frames, matches colour bars and measures periods', () => {
    const gen = new DiscreteVGA({ eeprom: colorBarEeprom() });
    const monitor = new VgaMonitor();
    let firstValidTick = null;
    let lockTick = null;
    const framePeriod = VGA_PROFILE.hTotal * VGA_PROFILE.vTotal;
    for (let i = 1; i <= framePeriod * 4; i++) {
        monitor.observe(gen.step());
        if (firstValidTick === null && monitor.validFrames === 1) {
            firstValidTick = i;
            assert.equal(monitor.locked, false, 'one clean frame is not enough to lock');
            assert.equal(monitor.lastFrame, null);
        }
        if (monitor.locked) {
            lockTick = i;
            break;
        }
    }
    assert.ok(firstValidTick !== null, 'first clean frame completed');
    assert.ok(lockTick !== null, 'monitor locked');
    assert.equal(lockTick - firstValidTick, framePeriod,
        'lock requires exactly one more complete clean frame after the first');
    assert.equal(monitor.validFrames, 2);
    assert.equal(monitor.syncError, null);

    const m = monitor.measurements();
    assert.equal(m.linePeriodPixels, 800);
    assert.equal(m.hsyncWidthPixels, 96);
    assert.equal(m.framePeriodPixels, 420000);
    assert.equal(m.vsyncWidthPixels, 1600);
    assert.ok(Math.abs(m.linePeriodSeconds - 800 / 25_175_000) < 1e-12);
    assert.ok(Math.abs(m.framePeriodSeconds - 420000 / 25_175_000) < 1e-12);
    assert.ok(Math.abs(m.refreshHz - 25_175_000 / 420000) < 1e-9);
    assert.equal(m.expectedLinePeriodPixels, 800);
    assert.equal(m.expectedFramePeriodPixels, 420000);
    assert.equal(m.locked, true);

    const frame = monitor.lastFrame;
    assert.ok(frame);
    assert.equal(frame.width, 640);
    assert.equal(frame.height, 480);
    assert.equal(frame.rgba.length, 640 * 480 * 4);
    const { mismatches, first } = barMismatches(frame.rgba);
    assert.equal(mismatches, 0, `first bar mismatch: ${JSON.stringify(first)}`);
    for (let bar = 0; bar < 8; bar++) {
        const i = (240 * 640 + bar * 80 + 40) * 4;
        assert.deepEqual([...frame.rgba.slice(i, i + 4)], BAR_RGBA[bar], `bar ${bar}`);
    }
    const face = monitor.videoFrame();
    assert.equal(face.width, 640);
    assert.equal(face.height, 480);
    assert.equal(face.signal, true);
    assert.equal(face.locked, true);
    assert.equal(face.rgba.length, frame.rgba.length);
});

test('VID-04: breaking HSYNC/VSYNC loses lock and clears the frame; restoring relocks after two clean frames', () => {
    const { gen, monitor } = lockOnBars();
    assert.equal(monitor.locked, true);
    const framePeriod = VGA_PROFILE.hTotal * VGA_PROFILE.vTotal;

    gen.setSyncEnabled(false);
    let ticksToUnlock = 0;
    while (monitor.locked && ticksToUnlock < VGA_PROFILE.hTotal * 4) {
        monitor.observe(gen.step());
        ticksToUnlock++;
    }
    assert.equal(monitor.locked, false);
    assert.equal(monitor.lastFrame, null);
    assert.equal(monitor.validFrames, 0);
    assert.match(monitor.syncError, /horizontal sync missing/);
    assert.ok(ticksToUnlock < VGA_PROFILE.hTotal * 3, `lost lock within the timeout, took ${ticksToUnlock}`);
    const dark = monitor.rgba();
    assert.equal(dark.length, 640 * 480 * 4);
    assert.ok(dark.every((value, index) => index % 4 === 3 ? value === 255 : value === 0));
    assert.equal(monitor.videoFrame().signal, false);

    feed(gen, monitor, VGA_PROFILE.hTotal * 5);
    assert.equal(monitor.locked, false, 'missing sync cannot relock');

    gen.setSyncEnabled(true);
    let firstValidAfterRestore = null;
    let relockTick = null;
    const maxRestore = framePeriod * 4;
    for (let i = 1; i <= maxRestore; i++) {
        monitor.observe(gen.step());
        if (firstValidAfterRestore === null && monitor.validFrames === 1) {
            firstValidAfterRestore = i;
            assert.equal(monitor.locked, false);
            assert.equal(monitor.lastFrame, null);
        }
        if (monitor.locked) {
            relockTick = i;
            break;
        }
    }
    assert.ok(firstValidAfterRestore !== null, 'first clean frame after restore');
    assert.ok(relockTick !== null, 'relocked after restore');
    assert.equal(relockTick - firstValidAfterRestore, framePeriod);
    assert.equal(monitor.validFrames, 2);
    assert.equal(monitor.syncError, null);
    assert.equal(monitor.videoFrame().signal, true);
    const { mismatches, first } = barMismatches(monitor.lastFrame.rgba);
    assert.equal(mismatches, 0, `restored frame mismatch: ${JSON.stringify(first)}`);
});

test('VID-04: missing vertical sync alone times out and drops lock', () => {
    const { gen, monitor } = lockOnBars();
    const framePeriod = VGA_PROFILE.hTotal * VGA_PROFILE.vTotal;
    gen.setVSyncEnabled(false);
    let ticks = 0;
    while (monitor.locked && ticks < framePeriod + VGA_PROFILE.hTotal * 8) {
        monitor.observe(gen.step());
        ticks++;
    }
    assert.equal(monitor.locked, false);
    assert.equal(monitor.lastFrame, null);
    assert.equal(monitor.validFrames, 0);
    assert.match(monitor.syncError, /vertical sync missing/);
    assert.ok(ticks > framePeriod * 0.9, 'waits for the frame-period timeout');
});

test('VID-04: an invalid timing divider loses lock and refuses to lock', () => {
    const badGen = new DiscreteVGA({ profile: BAD_DIVIDER_PROFILE, eeprom: colorBarEeprom() });
    const badMonitor = new VgaMonitor();
    feed(badGen, badMonitor, BAD_DIVIDER_PROFILE.hTotal * BAD_DIVIDER_PROFILE.vTotal * 2 + BAD_DIVIDER_PROFILE.hTotal * 600);
    assert.equal(badMonitor.locked, false);
    assert.equal(badMonitor.lastFrame, null);
    assert.equal(badMonitor.validFrames, 0);
    assert.match(badMonitor.syncError, /line period mismatch/);
    assert.equal(badMonitor.linePeriodPixels, BAD_DIVIDER_PROFILE.hTotal);

    const { gen, monitor } = lockOnBars();
    const framePeriod = VGA_PROFILE.hTotal * VGA_PROFILE.vTotal;
    gen.setProfile(BAD_DIVIDER_PROFILE);
    let ticks = 0;
    while (monitor.locked && ticks < VGA_PROFILE.hTotal * 6) {
        monitor.observe(gen.step());
        ticks++;
    }
    assert.equal(monitor.locked, false);
    assert.equal(monitor.lastFrame, null);
    assert.equal(monitor.videoFrame().signal, false);
    assert.match(monitor.syncError, /line period mismatch/);

    // Restoring the divider is not enough by itself: two clean frames return lock.
    gen.setProfile(VGA_PROFILE);
    let firstValid = null;
    let relock = null;
    for (let i = 1; i <= framePeriod * 4; i++) {
        monitor.observe(gen.step());
        if (firstValid === null && monitor.validFrames === 1) {
            firstValid = i;
            assert.equal(monitor.locked, false);
        }
        if (monitor.locked) { relock = i; break; }
    }
    assert.ok(firstValid !== null && relock !== null);
    assert.equal(relock - firstValid, framePeriod);
    assert.equal(monitor.syncError, null);
    assert.equal(barMismatches(monitor.lastFrame.rgba).mismatches, 0);
});

test('VID-04: removing a colour bit changes the captured monitor image', () => {
    const { gen, monitor } = lockOnBars();
    assert.equal(monitor.locked, true);
    const before = monitor.lastFrame;
    const beforeFrame = before.frame;
    const original = before.rgba.slice();
    assert.equal(barMismatches(original).mismatches, 0);

    gen.setColorMask(0x7f); // remove the red MSB (RGB332 bit 7)
    const framePeriod = VGA_PROFILE.hTotal * VGA_PROFILE.vTotal;
    for (let i = 0; i < framePeriod + 100; i++) {
        monitor.observe(gen.step());
        if (monitor.lastFrame && monitor.lastFrame.frame > beforeFrame) break;
    }
    assert.ok(monitor.lastFrame.frame > beforeFrame, 'monitor refreshed with the changed DAC bits');
    const after = monitor.lastFrame.rgba;
    let changed = 0;
    let greenBlueChanged = 0;
    for (let i = 0; i < after.length; i += 4) {
        if (original[i + 1] !== after[i + 1] || original[i + 2] !== after[i + 2] || original[i + 3] !== after[i + 3]) {
            greenBlueChanged++;
        }
        if (original[i] !== after[i]) changed++;
    }
    assert.ok(changed > 0, 'red values changed when the red bit was removed');
    assert.equal(greenBlueChanged, 0, 'only the red channel changed');
    // White 0xff & 0x7f = 0x7f: r=3/7 => round(255*3/7)=109.
    assert.deepEqual([...after.slice((240 * 640 + 40) * 4, (240 * 640 + 40) * 4 + 4)], [109, 255, 255, 255]);
    assert.deepEqual([...after.slice((240 * 640 + 5 * 80 + 40) * 4, (240 * 640 + 5 * 80 + 40) * 4 + 4)], [109, 0, 0, 255]);
    assert.equal(monitor.locked, true, 'a colour change does not disturb sync lock');
});

test('VID-04: the existing SimpleVGA card stays independent of the discrete monitor', () => {
    const simple = new SimpleVGA();
    const gen = new DiscreteVGA({ eeprom: colorBarEeprom() });
    const monitor = new VgaMonitor();
    const framePeriod = VGA_PROFILE.hTotal * VGA_PROFILE.vTotal;
    for (let i = 0; i < framePeriod * 4 && !monitor.locked; i++) monitor.observe(gen.step());
    assert.equal(monitor.locked, true);
    assert.equal(simple.signal(), false, 'discrete video did not give the SimpleVGA card sync');
    assert.equal(simple.writes, 0);
    assert.equal(simple.bank, 0);
    assert.equal(simple.renderFrame().signal, false);

    // Give SimpleVGA its own VRAM sync and a pixel; neither card shares state.
    const simplePixel = (card) => {
        for (let row = 0; row < 128; row++) {
            for (let col = 0; col < 256; col++) {
                const inPulse = col >= 164 && col < 188;
                let b = inPulse ? 0x90 : 0xb0;
                if (row === 117 && inPulse) b |= 0x40;
                card.write(0x8000 + row * SVGA_STRIDE + col, b);
            }
        }
        card.write(0x8000, 0x0c);
        return card.renderFrame();
    };
    const simpleFrame = simplePixel(simple);
    assert.equal(simpleFrame.signal, true);
    assert.equal(simpleFrame.width, 160);
    assert.equal(simpleFrame.indices[0], 0x0c);
    assert.equal(monitor.lastFrame.width, 640);
    assert.equal(barMismatches(monitor.lastFrame.rgba).mismatches, 0);
    // Advancing the discrete generator does not alter the SimpleVGA framebuffer.
    feed(gen, monitor, 5000);
    assert.equal(simple.vram[0], 0x0c);
    assert.equal(simple.renderFrame().indices[0], 0x0c);
});
