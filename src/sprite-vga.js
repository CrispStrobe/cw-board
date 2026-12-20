/**
 * sprite-vga — VID-06: coordinate comparators, overlapping sprite priority
 * and collision state on top of VID-05's writable picture SRAM.
 *
 * Each sprite is a rectangle of palette indices (0 = transparent, 1..N =
 * RGB332 colours from SPRITE_PALETTE). For every visible pixel the scanner
 * compares its h/v counters against each sprite's x/y rectangle:
 *
 *   hit = h >= x && h < x + width && v >= y && v < y + height
 *
 * Sprites may sit partly or wholly off-screen (negative or large x/y); only
 * visible opaque hits contribute pixels or collisions. The priority wire
 * selects the priority encoder direction: 0 means the lower sprite index
 * wins an overlap, 1 means the higher index wins. Changing the wire swaps
 * which opaque sprite pixel is composed over the background/other sprites.
 *
 * A collision is latched for the current frame whenever at least two opaque
 * sprite hits occupy the same pixel. The frame records collision pixel count,
 * the union mask of colliding sprites, and each colliding pair. Collision
 * state clears at the next frame start (or reset/clearCollision) and the
 * completed frame's summary is retained in lastFrameCollision.
 *
 * @module
 */

import { SramVGA } from './sram-vga.js';

export const MAX_SPRITES = 32;

/** Index 0 is transparent; entries 1.. are RGB332 colour codes. */
export const SPRITE_PALETTE = Object.freeze([
    0x00, // 0 transparent
    0xff, // 1 white
    0xe0, // 2 red
    0x1c, // 3 green
    0x03, // 4 blue
    0xfc, // 5 yellow
    0x1f, // 6 cyan
    0xe3, // 7 magenta
]);

function popcount32(mask) {
    let n = 0;
    let x = mask >>> 0;
    while (x) {
        x = (x & (x - 1)) >>> 0;
        n++;
    }
    return n;
}

function bitIndices(mask) {
    const indices = [];
    for (let i = 0; i < MAX_SPRITES; i++) {
        if (mask & (1 << i)) indices.push(i);
    }
    return indices;
}

export class SpriteVGA extends SramVGA {
    constructor({
        profile,
        image = null,
        arbiter = null,
        sram = null,
        palette = SPRITE_PALETTE,
        priorityWire = 0,
        sprites = [],
    } = {}) {
        super({ profile, image, arbiter, sram });
        if (!Array.isArray(palette) || palette.length < 2 || palette.length > 256) {
            throw new RangeError('sprite palette must contain 2..256 entries');
        }
        const copiedPalette = [];
        for (const code of palette) {
            if (!Number.isInteger(code) || code < 0 || code > 0xff) {
                throw new RangeError('sprite palette entries must be RGB332 bytes');
            }
            copiedPalette.push(code);
        }
        this.palette = Object.freeze(copiedPalette);
        this.sprites = [];
        this.priorityWire = priorityWire ? 1 : 0;
        this._spriteReady = true;
        this._frameStarted = false;
        this.lastFrameCollision = null;
        this.clearCollision();
        if (!Array.isArray(sprites)) throw new TypeError('sprites must be an array');
        for (const sprite of sprites) this.addSprite(sprite);
    }

    reset() {
        super.reset();
        if (!this._spriteReady) return;
        this._frameStarted = false;
        this.lastFrameCollision = null;
        this.clearCollision();
    }

    clearCollision() {
        this.collision = false;
        this.collisionPixels = 0;
        this.collisionMask = 0;
        this._collisionPairKeys = new Set();
    }

    collisionPairs() {
        return [...this._collisionPairKeys]
            .sort((a, b) => a - b)
            .map((key) => [Math.floor(key / MAX_SPRITES), key % MAX_SPRITES]);
    }

    collisionSummary() {
        return {
            collision: this.collision,
            collisionPixels: this.collisionPixels,
            collisionMask: this.collisionMask,
            pairs: this.collisionPairs(),
        };
    }

    _beginFrame() {
        if (this._frameStarted) {
            this.lastFrameCollision = this.collisionSummary();
        } else {
            this.lastFrameCollision = null;
        }
        this._frameStarted = true;
        this.clearCollision();
    }

    get spriteCount() {
        return this.sprites.length;
    }

    setPriorityWire(level) {
        this.priorityWire = level ? 1 : 0;
    }

    addSprite({ x = 0, y = 0, width, height, pixels, name = null } = {}) {
        if (this.sprites.length >= MAX_SPRITES) {
            throw new RangeError(`at most ${MAX_SPRITES} sprites are supported`);
        }
        if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
            throw new RangeError('sprite width and height must be positive integers');
        }
        if (!Number.isInteger(x) || !Number.isInteger(y)) {
            throw new RangeError('sprite x and y must be integers (negative positions clip)');
        }
        if (!Array.isArray(pixels) && !(pixels instanceof Uint8Array)) {
            throw new TypeError('sprite pixels must be an array or Uint8Array');
        }
        if (pixels.length !== width * height) {
            throw new RangeError('sprite pixels length must equal width * height');
        }
        const data = new Uint8Array(width * height);
        for (let i = 0; i < data.length; i++) {
            const index = pixels[i];
            if (!Number.isInteger(index) || index < 0 || index >= this.palette.length) {
                throw new RangeError(`sprite palette index ${index} out of range`);
            }
            data[i] = index;
        }
        this.sprites.push({ name, x, y, width, height, pixels: data });
        return this.sprites.length - 1;
    }

    setSpritePosition(index, x, y) {
        if (!Number.isInteger(index) || index < 0 || index >= this.sprites.length) {
            throw new RangeError(`sprite index ${index} out of range`);
        }
        if (!Number.isInteger(x) || !Number.isInteger(y)) {
            throw new RangeError('sprite x and y must be integers');
        }
        const sprite = this.sprites[index];
        sprite.x = x;
        sprite.y = y;
        return sprite;
    }

    clearSprites() {
        this.sprites.length = 0;
    }

    _opaqueHitMask(h, v) {
        if (h < 0 || h >= this.width || v < 0 || v >= this.height) return 0;
        let mask = 0;
        for (let i = 0; i < this.sprites.length; i++) {
            const sprite = this.sprites[i];
            const lx = h - sprite.x;
            if (lx < 0 || lx >= sprite.width) continue;
            const ly = v - sprite.y;
            if (ly < 0 || ly >= sprite.height) continue;
            const paletteIndex = sprite.pixels[ly * sprite.width + lx];
            if (paletteIndex === 0) continue;
            mask = (mask | (1 << i)) >>> 0;
        }
        return mask;
    }

    /** Opaque sprite indices whose coordinate comparators hit visible (h, v). */
    spriteHits(h, v) {
        return bitIndices(this._opaqueHitMask(h, v));
    }

    step() {
        const signal = super.step();
        const backgroundCode = signal.code;
        signal.backgroundCode = backgroundCode;
        signal.priorityWire = this.priorityWire;
        if (signal.blanking) {
            signal.spriteIndex = -1;
            signal.spriteMask = 0;
            signal.spriteHitCount = 0;
            signal.spriteCollision = false;
            signal.spriteCode = null;
            return signal;
        }
        if (signal.h === 0 && signal.v === 0) this._beginFrame();

        const mask = this._opaqueHitMask(signal.h, signal.v);
        const hitCount = popcount32(mask);
        const collided = hitCount >= 2;
        if (collided) {
            this.collision = true;
            this.collisionPixels++;
            this.collisionMask = (this.collisionMask | mask) >>> 0;
            const hits = bitIndices(mask);
            for (let a = 0; a < hits.length; a++) {
                for (let b = a + 1; b < hits.length; b++) {
                    this._collisionPairKeys.add(hits[a] * MAX_SPRITES + hits[b]);
                }
            }
        }

        let winner = -1;
        let spriteCode = null;
        if (mask !== 0) {
            if (this.priorityWire) {
                for (let i = this.sprites.length - 1; i >= 0; i--) {
                    if (mask & (1 << i)) { winner = i; break; }
                }
            } else {
                for (let i = 0; i < this.sprites.length; i++) {
                    if (mask & (1 << i)) { winner = i; break; }
                }
            }
            const sprite = this.sprites[winner];
            const paletteIndex = sprite.pixels[
                (signal.v - sprite.y) * sprite.width + (signal.h - sprite.x)
            ];
            spriteCode = this.palette[paletteIndex];
        }

        const composedCode = spriteCode !== null ? spriteCode : backgroundCode;
        signal.spriteIndex = winner;
        signal.spriteMask = mask;
        signal.spriteHitCount = hitCount;
        signal.spriteCollision = collided;
        signal.spriteCode = spriteCode;
        signal.code = composedCode;
        if (spriteCode !== null) {
            const fs = this.profile.rgbFullScaleVolts;
            signal.rVolts = fs * (((composedCode >> 5) & 7) / 7);
            signal.gVolts = fs * (((composedCode >> 2) & 7) / 7);
            signal.bVolts = fs * ((composedCode & 3) / 3);
        }
        return signal;
    }
}

export default SpriteVGA;
