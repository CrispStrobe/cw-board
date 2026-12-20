/**
 * discrete-vga — a direct 640x480@60 VGA timing generator, 28C256 picture
 * EEPROM and 3-3-2 resistor DAC, plus a monitor that observes ONLY the RGB
 * and sync wires.
 *
 * The picture source is deliberately not a video card. Two counters generate
 * a documented timing profile:
 *
 *   pixel clock 25.175 MHz
 *   horizontal  640 visible + 16 front porch + 96 sync + 48 back porch = 800
 *   vertical    480 visible + 10 front porch +  2 sync + 33 back porch = 525
 *               line period 800 / 25.175 MHz = 31.7785 us
 *               frame period 420000 / 25.175 MHz = 16.6832 ms (59.94 Hz)
 *
 * HSYNC and VSYNC are active-low. Visible pixels are 8x8 colour blocks looked
 * up in a 32 KiB 28C256 image at address (v>>3)*80 + (h>>3); each byte is an
 * RGB332 code. The 3-3-2 resistor DAC turns red bits 7..5 into 0..0.7 V,
 * green bits 4..2 into 0..0.7 V and blue bits 1..0 into 0..0.7 V. Blanking
 * output is 0 V on all three channels.
 *
 * VgaMonitor consumes only `hsync`, `vsync`, `rVolts`, `gVolts` and `bVolts`.
 * It measures pulse widths and line/frame periods on the wires, captures the
 * visible grid using its own counters aligned to sync edges, and locks only
 * after two complete clean frames. Breaking sync drops lock and clears the
 * frame; restoring sync requires two complete clean frames again.
 *
 * The existing SimpleVGA card in `simplevga.js` is untouched and independent:
 * separate timing, palette, VRAM and card model.
 *
 * @module
 */

export const VGA_PROFILE = Object.freeze({
    name: '640x480@60 VGA, negative sync',
    pixelClockHz: 25_175_000,
    hVisible: 640,
    hFrontPorch: 16,
    hSync: 96,
    hBackPorch: 48,
    hTotal: 800,
    vVisible: 480,
    vFrontPorch: 10,
    vSync: 2,
    vBackPorch: 33,
    vTotal: 525,
    hSyncPolarity: 'negative',
    vSyncPolarity: 'negative',
    rgbFullScaleVolts: 0.7,
});

/** Validate a profile and derive sync start/end positions. */
export function deriveVgaTiming(profile = VGA_PROFILE) {
    const p = profile;
    const ints = [
        'hVisible', 'hFrontPorch', 'hSync', 'hBackPorch', 'hTotal',
        'vVisible', 'vFrontPorch', 'vSync', 'vBackPorch', 'vTotal',
    ];
    for (const key of ints) {
        if (!Number.isInteger(p[key]) || p[key] < 0) {
            throw new RangeError(`VGA profile ${key} must be a non-negative integer`);
        }
    }
    if (!(p.hVisible > 0) || !(p.vVisible > 0) || !(p.hTotal > 0) || !(p.vTotal > 0)) {
        throw new RangeError('VGA profile visible and total dimensions must be positive');
    }
    if (!(p.hSync > 0) || !(p.vSync > 0)) {
        throw new RangeError('VGA profile sync pulse widths must be positive');
    }
    if (p.hVisible + p.hFrontPorch + p.hSync + p.hBackPorch !== p.hTotal) {
        throw new RangeError('VGA profile horizontal totals disagree');
    }
    if (p.vVisible + p.vFrontPorch + p.vSync + p.vBackPorch !== p.vTotal) {
        throw new RangeError('VGA profile vertical totals disagree');
    }
    if (!(p.pixelClockHz > 0) || !(p.rgbFullScaleVolts > 0)) {
        throw new RangeError('VGA profile clock and RGB full scale must be positive');
    }
    if (p.hSyncPolarity !== 'negative' || p.vSyncPolarity !== 'negative') {
        throw new RangeError('VGA profile requires negative HSYNC and VSYNC polarity');
    }
    const hSyncStart = p.hVisible + p.hFrontPorch;
    const vSyncStart = p.vVisible + p.vFrontPorch;
    return Object.freeze({
        hSyncStart,
        hSyncEnd: hSyncStart + p.hSync,
        vSyncStart,
        vSyncEnd: vSyncStart + p.vSync,
    });
}

/** Pack integer RGB332 channel levels (r 0..7, g 0..7, b 0..3). */
export function packRgb332(r, g, b) {
    const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(v)));
    return (clamp(r, 7) << 5) | (clamp(g, 7) << 2) | clamp(b, 3);
}

/** Decode one RGB332 byte into channel bits and resistor-DAC volts. */
export function dacRgb332(code, profile = VGA_PROFILE) {
    const byte = code & 0xff;
    const bits = {
        r: (byte >> 5) & 7,
        g: (byte >> 2) & 7,
        b: byte & 3,
    };
    const fs = profile.rgbFullScaleVolts;
    return {
        bits,
        rVolts: fs * (bits.r / 7),
        gVolts: fs * (bits.g / 7),
        bVolts: fs * (bits.b / 3),
    };
}

/** The conventional eight vertical colour bars encoded as RGB332. */
export const VGA_COLOR_BARS = Object.freeze([
    Object.freeze({ name: 'white', code: 0xff }),
    Object.freeze({ name: 'yellow', code: 0xfc }),
    Object.freeze({ name: 'cyan', code: 0x1f }),
    Object.freeze({ name: 'green', code: 0x1c }),
    Object.freeze({ name: 'magenta', code: 0xe3 }),
    Object.freeze({ name: 'red', code: 0xe0 }),
    Object.freeze({ name: 'blue', code: 0x03 }),
    Object.freeze({ name: 'black', code: 0x00 }),
]);

/**
 * Build a 28C256 picture image with vertical colour bars split into 8-pixel
 * blocks. Each bar spans an equal number of block columns across the visible
 * width and all visible block rows.
 */
export function colorBarEeprom(profile = VGA_PROFILE, bars = VGA_COLOR_BARS) {
    deriveVgaTiming(profile);
    if (profile.hVisible % 8 !== 0 || profile.vVisible % 8 !== 0) {
        throw new RangeError('colour-bar EEPROM requires visible dimensions divisible by 8');
    }
    if (!Array.isArray(bars) || bars.length === 0) {
        throw new RangeError('colour-bar EEPROM requires at least one bar');
    }
    const blocksX = profile.hVisible / 8;
    const blocksY = profile.vVisible / 8;
    if (bars.length > blocksX) {
        throw new RangeError('colour-bar EEPROM has more bars than 8-pixel block columns');
    }
    if (blocksX * blocksY > 0x8000) {
        throw new RangeError('colour-bar EEPROM does not fit in a 28C256');
    }
    const eeprom = new Uint8Array(0x8000);
    for (let row = 0; row < blocksY; row++) {
        for (let col = 0; col < blocksX; col++) {
            const bar = Math.min(bars.length - 1, Math.floor(col * bars.length / blocksX));
            eeprom[row * blocksX + col] = bars[bar].code & 0xff;
        }
    }
    return eeprom;
}

/**
 * Direct VGA signal source: horizontal/vertical counters, sync/blanking
 * decoders, 28C256 EEPROM block lookup and RGB332 resistor DAC outputs.
 */
export class DiscreteVGA {
    constructor({
        profile = VGA_PROFILE,
        eeprom = null,
        syncEnabled = true,
        colorMask = 0xff,
    } = {}) {
        this.eeprom = new Uint8Array(0x8000);
        this._applyProfile(profile);
        if (eeprom !== null && eeprom !== undefined) this.setEepromImage(eeprom);
        const on = syncEnabled !== false;
        this._hSyncEnabled = on;
        this._vSyncEnabled = on;
        this._colorMask = colorMask & 0xff;
        this.reset();
    }

    _applyProfile(profile) {
        const timing = deriveVgaTiming(profile);
        if (profile.hVisible % 8 !== 0 || profile.vVisible % 8 !== 0) {
            throw new RangeError('discrete VGA EEPROM lookup requires dimensions divisible by 8');
        }
        const blocksX = profile.hVisible / 8;
        const blocksY = profile.vVisible / 8;
        if (blocksX * blocksY > 0x8000) {
            throw new RangeError('discrete VGA picture area does not fit in a 28C256');
        }
        this.profile = profile;
        this._timing = timing;
        this._blocksX = blocksX;
        this._framePixels = profile.hTotal * profile.vTotal;
    }

    /** Replace the timing divider/profile; counters stay in range. */
    setProfile(profile) {
        this._applyProfile(profile);
        if (this.h >= profile.hTotal) {
            this.h = 0;
            this.v++;
            if (this.v >= profile.vTotal) {
                this.v = 0;
                this.frames++;
            }
        }
    }

    reset() {
        this.h = 0;
        this.v = 0;
        this.pixels = 0;
        this.frames = 0;
    }

    /** Load a 28C256 image (missing high bytes are zero). */
    setEepromImage(bytes) {
        if (!(bytes instanceof Uint8Array)) throw new TypeError('EEPROM image must be a Uint8Array');
        this.eeprom.fill(0);
        this.eeprom.set(bytes.subarray(0, Math.min(0x8000, bytes.length)));
    }

    writeEepromBlock(address, code) {
        this.eeprom[address & 0x7fff] = code & 0xff;
    }

    setSyncEnabled(enabled) {
        const on = enabled !== false;
        this._hSyncEnabled = on;
        this._vSyncEnabled = on;
    }

    setHSyncEnabled(enabled) { this._hSyncEnabled = enabled !== false; }
    setVSyncEnabled(enabled) { this._vSyncEnabled = enabled !== false; }

    /** Keep only these RGB332 colour bits (0xff = full colour). */
    setColorMask(mask) { this._colorMask = mask & 0xff; }

    /** 28C256 address for the 8x8 block containing pixel (h, v). */
    blockAddress(h, v) {
        return ((v >> 3) * this._blocksX + (h >> 3)) & 0x7fff;
    }

    /** Current combinational signal without advancing the counters. */
    signal() {
        const p = this.profile;
        const t = this._timing;
        const h = this.h;
        const v = this.v;
        const blanking = h >= p.hVisible || v >= p.vVisible;
        const hSyncActive = this._hSyncEnabled && h >= t.hSyncStart && h < t.hSyncEnd;
        const vSyncActive = this._vSyncEnabled && v >= t.vSyncStart && v < t.vSyncEnd;
        let code = 0;
        let rVolts = 0;
        let gVolts = 0;
        let bVolts = 0;
        if (!blanking) {
            code = this.eeprom[this.blockAddress(h, v)] & this._colorMask;
            const fs = p.rgbFullScaleVolts;
            rVolts = fs * (((code >> 5) & 7) / 7);
            gVolts = fs * (((code >> 2) & 7) / 7);
            bVolts = fs * ((code & 3) / 3);
        }
        return {
            h,
            v,
            pixel: this.pixels,
            frame: this.frames,
            blanking,
            active: !blanking,
            hsync: !hSyncActive,
            vsync: !vSyncActive,
            hSyncActive,
            vSyncActive,
            code,
            rVolts,
            gVolts,
            bVolts,
        };
    }

    /** Emit the current signal, then advance one pixel clock. */
    step() {
        const sig = this.signal();
        this.pixels++;
        this.h++;
        if (this.h >= this.profile.hTotal) {
            this.h = 0;
            this.v++;
            if (this.v >= this.profile.vTotal) {
                this.v = 0;
                this.frames++;
            }
        }
        return sig;
    }
}

const SYNC_TIMEOUT_LINES = 2;

/**
 * Signal-driven VGA monitor. Observes only RGB volts and sync logic levels;
 * it never reads generator counters or EEPROM contents.
 */
export class VgaMonitor {
    constructor({ profile = VGA_PROFILE } = {}) {
        this.profile = profile;
        this._timing = deriveVgaTiming(profile);
        this.width = profile.hVisible;
        this.height = profile.vVisible;
        this._current = new Uint8ClampedArray(this.width * this.height * 4);
        this._scratch = new Uint8ClampedArray(this.width * this.height * 4);
        this.reset();
    }

    reset() {
        this._t = 0;
        this._prevH = true;
        this._prevV = true;
        this._mh = 0;
        this._mv = 0;
        this._inSync = false;
        this._frameActive = false;
        this._frameStart = null;
        this._frameFaults = 0;
        this._lines = 0;
        this._lastHFall = null;
        this._lastHRise = null;
        this._vPulseStart = null;
        this._vWidthSeen = false;
        this._current.fill(0);
        this._scratch.fill(0);
        this.validFrames = 0;
        this.frames = 0;
        this.locked = false;
        this.lastFrame = null;
        this.syncError = null;
        this.linePeriodPixels = null;
        this.hsyncWidthPixels = null;
        this.framePeriodPixels = null;
        this.vsyncWidthPixels = null;
    }

    _invalidate(reason) {
        this.syncError = reason;
        this.validFrames = 0;
        this.locked = false;
        this.lastFrame = null;
    }

    _frameTimingFault(reason) {
        this._frameFaults++;
        this._invalidate(reason);
    }

    _loseSync(reason) {
        this._invalidate(reason);
        this._inSync = false;
        this._frameActive = false;
        this._frameStart = null;
        this._frameFaults = 0;
        this._lines = 0;
        this._lastHFall = null;
        this._lastHRise = null;
        this._vPulseStart = null;
        this._vWidthSeen = false;
        this._current.fill(0);
    }

    /** Consume one pixel-clock signal sample. */
    observe(sig) {
        const t = this._t++;
        const p = this.profile;
        const timing = this._timing;
        const hsync = sig.hsync !== false;
        const vsync = sig.vsync !== false;
        const hFall = this._prevH && !hsync;
        const hRise = !this._prevH && hsync;
        const vFall = this._prevV && !vsync;
        const vRise = !this._prevV && vsync;
        this._prevH = hsync;
        this._prevV = vsync;

        if (hFall) {
            if (this._lastHFall !== null) {
                const period = t - this._lastHFall;
                if (this._inSync && this._frameActive) {
                    this.linePeriodPixels = period;
                    if (period !== p.hTotal) this._frameTimingFault('line period mismatch');
                }
            }
            this._lastHFall = t;
            if (this._inSync && this._frameActive) this._lines++;
            this._mh = timing.hSyncStart;
        }

        if (hRise) {
            if (this._lastHFall !== null) {
                const width = t - this._lastHFall;
                if (this._inSync && this._frameActive) {
                    this.hsyncWidthPixels = width;
                    if (width !== p.hSync) this._frameTimingFault('horizontal sync width mismatch');
                }
            }
            this._lastHRise = t;
        }

        if (vRise) {
            if (this._vPulseStart !== null) {
                const width = t - this._vPulseStart;
                this.vsyncWidthPixels = width;
                this._vWidthSeen = true;
                if (this._inSync && this._frameActive && width !== p.vSync * p.hTotal) {
                    this._frameTimingFault('vertical sync width mismatch');
                }
            }
        }

        if (vFall) {
            const hadCandidate = this._inSync && this._frameActive;
            if (hadCandidate) {
                const framePeriod = t - this._frameStart;
                this.framePeriodPixels = framePeriod;
                const frameTotal = p.hTotal * p.vTotal;
                let reason = null;
                if (this._frameFaults > 0) reason = this.syncError || 'timing mismatch';
                else if (framePeriod !== frameTotal) reason = 'frame period mismatch';
                else if (this._lines !== p.vTotal) reason = 'line count mismatch';
                else if (!this._vWidthSeen) reason = 'missing vertical sync pulse';
                else if (this.vsyncWidthPixels !== p.vSync * p.hTotal) {
                    reason = 'vertical sync width mismatch';
                }
                if (reason) {
                    this._invalidate(reason);
                } else {
                    const done = this._current;
                    this._current = this._scratch;
                    this._scratch = done;
                    this._current.fill(0);
                    this.validFrames++;
                    this.frames++;
                    if (this.validFrames >= 2) {
                        this.locked = true;
                        this.syncError = null;
                        this.lastFrame = {
                            width: this.width,
                            height: this.height,
                            rgba: done.slice(),
                            frame: this.frames,
                            tick: t,
                            linePeriodPixels: this.linePeriodPixels,
                            framePeriodPixels: this.framePeriodPixels,
                        };
                    }
                }
            }
            if (!hadCandidate) {
                this._lastHFall = null;
                this._lastHRise = null;
                this._current.fill(0);
            }
            this._inSync = true;
            this._frameActive = true;
            this._frameStart = t;
            this._frameFaults = 0;
            this._lines = 0;
            this._vPulseStart = t;
            this._vWidthSeen = false;
            this._mh = 0;
            this._mv = timing.vSyncStart;
        }

        if (this._inSync && this._frameActive) {
            if (this._lastHFall !== null && t - this._lastHFall > p.hTotal * SYNC_TIMEOUT_LINES) {
                this._loseSync('horizontal sync missing');
            } else if (this._frameStart !== null
                && t - this._frameStart > p.hTotal * p.vTotal + p.hTotal * SYNC_TIMEOUT_LINES) {
                this._loseSync('vertical sync missing');
            }
        }

        if (this._inSync && this._frameActive && this._mv < this.height && this._mh < this.width) {
            const idx = (this._mv * this.width + this._mh) * 4;
            const fs = this.profile.rgbFullScaleVolts;
            const rv = Math.max(0, Number(sig.rVolts) || 0);
            const gv = Math.max(0, Number(sig.gVolts) || 0);
            const bv = Math.max(0, Number(sig.bVolts) || 0);
            this._current[idx] = Math.round(Math.min(1, rv / fs) * 255);
            this._current[idx + 1] = Math.round(Math.min(1, gv / fs) * 255);
            this._current[idx + 2] = Math.round(Math.min(1, bv / fs) * 255);
            this._current[idx + 3] = 255;
        }

        this._mh++;
        if (this._mh >= p.hTotal) {
            this._mh = 0;
            this._mv++;
            if (this._mv >= p.vTotal) this._mv = 0;
        }
    }

    /** Measured line/frame timing and sync-pulse measurements. */
    measurements() {
        const p = this.profile;
        const px = p.pixelClockHz;
        const frameExpected = p.hTotal * p.vTotal;
        return {
            pixelClockHz: px,
            linePeriodPixels: this.linePeriodPixels,
            linePeriodSeconds: this.linePeriodPixels === null ? null : this.linePeriodPixels / px,
            hsyncWidthPixels: this.hsyncWidthPixels,
            framePeriodPixels: this.framePeriodPixels,
            framePeriodSeconds: this.framePeriodPixels === null ? null : this.framePeriodPixels / px,
            refreshHz: this.framePeriodPixels ? px / this.framePeriodPixels : null,
            vsyncWidthPixels: this.vsyncWidthPixels,
            expectedLinePeriodPixels: p.hTotal,
            expectedLinePeriodSeconds: p.hTotal / px,
            expectedHsyncWidthPixels: p.hSync,
            expectedFramePeriodPixels: frameExpected,
            expectedFramePeriodSeconds: frameExpected / px,
            expectedRefreshHz: px / frameExpected,
            expectedVsyncWidthPixels: p.vSync * p.hTotal,
            validFrames: this.validFrames,
            frames: this.frames,
            locked: this.locked,
            syncError: this.syncError,
        };
    }

    /** RGBA output; black with opaque alpha when unlocked (no signal). */
    rgba() {
        const out = new Uint8ClampedArray(this.width * this.height * 4);
        if (this.locked && this.lastFrame) {
            out.set(this.lastFrame.rgba);
            return out;
        }
        for (let i = 3; i < out.length; i += 4) out[i] = 255;
        return out;
    }

    /** Common video-face shape for a canvas, with signal = locked. */
    videoFrame() {
        return {
            width: this.width,
            height: this.height,
            rgba: this.rgba(),
            signal: this.locked,
            locked: this.locked,
            frame: this.lastFrame ? this.lastFrame.frame : this.frames,
        };
    }
}

export default DiscreteVGA;
