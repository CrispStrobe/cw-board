// VID-06: coordinate comparators, sprite priority/composition, collision state
// and partial clipping on top of VID-05's writable SRAM picture source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    SPRITE_PALETTE,
    SpriteVGA,
} from '../src/sprite-vga.js';
import { colorBarPixelImage } from '../src/sram-vga.js';
import { VGA_PROFILE } from '../src/discrete-vga.js';

const FRAME_SAMPLES = VGA_PROFILE.hTotal * VGA_PROFILE.vTotal;

function renderFrame(vga) {
    assert.equal(vga.h, 0, 'frame render starts at h=0');
    assert.equal(vga.v, 0, 'frame render starts at v=0');
    const pixels = new Uint8Array(vga.width * vga.height);
    for (let i = 0; i < FRAME_SAMPLES; i++) {
        const sig = vga.step();
        if (!sig.blanking) pixels[sig.v * vga.width + sig.h] = sig.code;
    }
    assert.equal(vga.h, 0);
    assert.equal(vga.v, 0);
    return { pixels, collision: vga.collisionSummary(), lastFrameCollision: vga.lastFrameCollision };
}

function expectedFrame(background, sprites, palette, priorityWire) {
    const out = background.slice();
    const order = [...sprites.keys()];
    // Draw low priority first, high priority last so its opaque pixels win.
    if (priorityWire) order.sort((a, b) => a - b);
    else order.sort((a, b) => b - a);
    for (const i of order) {
        const sprite = sprites[i];
        for (let ly = 0; ly < sprite.height; ly++) {
            for (let lx = 0; lx < sprite.width; lx++) {
                const paletteIndex = sprite.pixels[ly * sprite.width + lx];
                if (paletteIndex === 0) continue;
                const x = sprite.x + lx;
                const y = sprite.y + ly;
                if (x < 0 || x >= 640 || y < 0 || y >= 480) continue;
                out[y * 640 + x] = palette[paletteIndex];
            }
        }
    }
    return out;
}

function expectedCollision(sprites) {
    let collisionPixels = 0;
    let collisionMask = 0;
    const pairKeys = new Set();
    for (let y = 0; y < 480; y++) {
        for (let x = 0; x < 640; x++) {
            let mask = 0;
            for (let i = 0; i < sprites.length; i++) {
                const sprite = sprites[i];
                const lx = x - sprite.x;
                const ly = y - sprite.y;
                if (lx < 0 || lx >= sprite.width || ly < 0 || ly >= sprite.height) continue;
                if (sprite.pixels[ly * sprite.width + lx] === 0) continue;
                mask = (mask | (1 << i)) >>> 0;
            }
            let count = 0;
            const bits = [];
            for (let i = 0; i < sprites.length; i++) {
                if (mask & (1 << i)) { count++; bits.push(i); }
            }
            if (count < 2) continue;
            collisionPixels++;
            collisionMask = (collisionMask | mask) >>> 0;
            for (let a = 0; a < bits.length; a++) {
                for (let b = a + 1; b < bits.length; b++) {
                    pairKeys.add(bits[a] * 32 + bits[b]);
                }
            }
        }
    }
    return {
        collision: collisionPixels > 0,
        collisionPixels,
        collisionMask,
        pairs: [...pairKeys].sort((a, b) => a - b)
            .map((key) => [Math.floor(key / 32), key % 32]),
    };
}

function frameMismatches(actual, expected) {
    let mismatches = 0;
    let first = null;
    for (let i = 0; i < expected.length; i++) {
        if (actual[i] !== expected[i]) {
            mismatches++;
            if (!first) {
                first = { x: i % 640, y: Math.floor(i / 640), actual: actual[i], expected: expected[i] };
            }
        }
    }
    return { mismatches, first };
}

test('VID-06: coordinate comparators hit exact visible bounds, transparency and clipped edges', () => {
    const vga = new SpriteVGA({ image: colorBarPixelImage() });
    const centerPattern = [
        0, 0, 0, 0,
        0, 2, 2, 0,
        0, 2, 2, 0,
        0, 0, 0, 0,
    ];
    const clippedLeftTop = vga.addSprite({
        x: -2, y: -1, width: 4, height: 4, pixels: centerPattern,
    });
    assert.equal(clippedLeftTop, 0);
    // Pattern's opaque local pixels are x=1..2, y=1..2 -> screen x=-1..0, y=0..1.
    // Only x=0 is visible, clipped at the left/top edge.
    assert.deepEqual(vga.spriteHits(0, 0), [0]);
    assert.deepEqual(vga.spriteHits(0, 1), [0]);
    assert.deepEqual(vga.spriteHits(1, 0), []);
    assert.deepEqual(vga.spriteHits(0, 2), []);
    assert.deepEqual(vga.spriteHits(-1, 0), [], 'outside the visible scan is clipped');
    assert.deepEqual(vga.spriteHits(640, 0), []);

    const rightBottom = vga.addSprite({
        x: 638, y: 478, width: 4, height: 4, pixels: new Uint8Array(16).fill(4),
    });
    assert.equal(rightBottom, 1);
    assert.deepEqual(vga.spriteHits(638, 478), [1]);
    assert.deepEqual(vga.spriteHits(639, 479), [1]);
    assert.deepEqual(vga.spriteHits(637, 478), []);
    assert.deepEqual(vga.spriteHits(640, 478), [], 'off-screen right column is clipped');
    assert.deepEqual(vga.spriteHits(638, 480), [], 'off-screen bottom row is clipped');

    vga.setSpritePosition(0, 10, 10);
    assert.deepEqual(vga.spriteHits(11, 11), [0]);
    assert.deepEqual(vga.spriteHits(12, 12), [0]);
    assert.deepEqual(vga.spriteHits(10, 10), [], 'transparent sprite border is not a hit');
    assert.deepEqual(vga.spriteHits(13, 11), []);

    assert.throws(() => vga.addSprite({ width: 0, height: 1, pixels: [] }), /positive/);
    assert.throws(() => vga.addSprite({ x: 1.5, y: 0, width: 1, height: 1, pixels: [1] }), /integers/);
    assert.throws(() => vga.addSprite({ width: 2, height: 2, pixels: [1] }), /width \* height/);
    assert.throws(() => vga.addSprite({ width: 1, height: 1, pixels: [99] }), /out of range/);
    assert.throws(() => vga.setSpritePosition(9, 0, 0), /sprite index/);
    assert.equal(typeof SPRITE_PALETTE[2], 'number');
});

test('VID-06: overlapping sprites give expected pixels, priority wire swaps overlap, collision and movement track', () => {
    const background = colorBarPixelImage();
    const vga = new SpriteVGA({ image: background });
    const red = new Uint8Array(16).fill(2);
    const green = new Uint8Array(16).fill(3);
    green[0 * 4 + 1] = 0; // transparent hole at sprite-local (1,0) -> screen (103,50)
    vga.addSprite({ x: 100, y: 50, width: 4, height: 4, pixels: red });
    vga.addSprite({ x: 102, y: 50, width: 4, height: 4, pixels: green });

    assert.equal(vga.priorityWire, 0);
    let rendered = renderFrame(vga);
    let expected = expectedFrame(background, vga.sprites, vga.palette, 0);
    let diff = frameMismatches(rendered.pixels, expected);
    assert.equal(diff.mismatches, 0, `wire 0 frame mismatch: ${JSON.stringify(diff.first)}`);
    const collisionExpected = expectedCollision(vga.sprites);
    assert.deepEqual(collisionExpected, {
        collision: true,
        collisionPixels: 7,
        collisionMask: 3,
        pairs: [[0, 1]],
    });
    assert.deepEqual(rendered.collision, collisionExpected);
    assert.equal(rendered.lastFrameCollision, null);
    assert.equal(rendered.pixels[50 * 640 + 102], 0xe0, 'lower index red wins overlap');
    assert.equal(rendered.pixels[50 * 640 + 103], 0xe0, 'transparent sprite pixel falls through');
    assert.equal(rendered.pixels[50 * 640 + 104], 0x1c, 'non-overlap green visible');
    assert.equal(rendered.pixels[50 * 640 + 100], 0xe0);
    assert.equal(rendered.pixels[0], 0xff, 'background remains outside sprites');

    vga.setPriorityWire(1);
    rendered = renderFrame(vga);
    expected = expectedFrame(background, vga.sprites, vga.palette, 1);
    diff = frameMismatches(rendered.pixels, expected);
    assert.equal(diff.mismatches, 0, `wire 1 frame mismatch: ${JSON.stringify(diff.first)}`);
    assert.deepEqual(rendered.collision, collisionExpected);
    assert.deepEqual(rendered.lastFrameCollision, collisionExpected, 'prior wire-0 frame summary kept');
    assert.equal(rendered.pixels[50 * 640 + 102], 0x1c, 'higher index green wins overlap with wire=1');
    assert.equal(rendered.pixels[50 * 640 + 103], 0xe0, 'green transparent hole exposes red');
    assert.equal(rendered.pixels[50 * 640 + 104], 0x1c);

    // Move the green sprite clear of the red one: no overlap, no collision.
    vga.setSpritePosition(1, 106, 50);
    rendered = renderFrame(vga);
    expected = expectedFrame(background, vga.sprites, vga.palette, 1);
    diff = frameMismatches(rendered.pixels, expected);
    assert.equal(diff.mismatches, 0, `separated frame mismatch: ${JSON.stringify(diff.first)}`);
    assert.deepEqual(rendered.collision, {
        collision: false, collisionPixels: 0, collisionMask: 0, pairs: [],
    });
    assert.deepEqual(rendered.lastFrameCollision, collisionExpected);
    assert.equal(rendered.pixels[50 * 640 + 104], 0xfc, 'old overlap now background');
    assert.equal(rendered.pixels[50 * 640 + 106], 0x1c, 'moved sprite drawn at new position');

    // Move back to a different overlapping offset (3x3 minus the transparent hole).
    vga.setPriorityWire(0);
    vga.setSpritePosition(1, 101, 51);
    rendered = renderFrame(vga);
    expected = expectedFrame(background, vga.sprites, vga.palette, 0);
    diff = frameMismatches(rendered.pixels, expected);
    assert.equal(diff.mismatches, 0, `moved overlap frame mismatch: ${JSON.stringify(diff.first)}`);
    const movedCollision = expectedCollision(vga.sprites);
    assert.deepEqual(movedCollision, {
        collision: true,
        collisionPixels: 8,
        collisionMask: 3,
        pairs: [[0, 1]],
    });
    assert.deepEqual(rendered.collision, movedCollision);
    assert.deepEqual(rendered.lastFrameCollision, {
        collision: false, collisionPixels: 0, collisionMask: 0, pairs: [],
    });
    assert.equal(rendered.pixels[51 * 640 + 101], 0xe0);
    assert.equal(rendered.pixels[51 * 640 + 102], 0xe0, 'transparent over red stays red');
});

test('VID-06: partially clipped sprites render expected pixels, priority and collision only inside active scan', () => {
    const background = colorBarPixelImage();
    const vga = new SpriteVGA({ image: background });
    const solid = (index) => new Uint8Array(16).fill(index);
    vga.addSprite({ x: -2, y: -2, width: 4, height: 4, pixels: solid(2) }); // red  idx0 visible 2x2 top-left
    vga.addSprite({ x: 638, y: 478, width: 4, height: 4, pixels: solid(4) }); // blue idx1 visible 2x2 bottom-right
    vga.addSprite({ x: -1, y: 0, width: 4, height: 4, pixels: solid(3) }); // green idx2 visible 3x4 left

    let rendered = renderFrame(vga);
    let expected = expectedFrame(background, vga.sprites, vga.palette, 0);
    let diff = frameMismatches(rendered.pixels, expected);
    assert.equal(diff.mismatches, 0, `clipped wire-0 mismatch: ${JSON.stringify(diff.first)}`);
    const expectedColl = expectedCollision(vga.sprites);
    assert.deepEqual(expectedColl, {
        collision: true,
        collisionPixels: 4,
        collisionMask: 5,
        pairs: [[0, 2]],
    });
    assert.deepEqual(rendered.collision, expectedColl);
    assert.equal(rendered.pixels[0 * 640 + 0], 0xe0, 'red clipped sprite wins wire=0 overlap');
    assert.equal(rendered.pixels[1 * 640 + 1], 0xe0);
    assert.equal(rendered.pixels[0 * 640 + 2], 0x1c, 'green clipped sprite outside overlap');
    assert.equal(rendered.pixels[3 * 640 + 2], 0x1c);
    assert.equal(rendered.pixels[478 * 640 + 638], 0x03, 'blue clipped sprite at bottom-right');
    assert.equal(rendered.pixels[479 * 640 + 639], 0x03);
    assert.equal(rendered.pixels[477 * 640 + 638], background[477 * 640 + 638]);

    vga.setPriorityWire(1);
    rendered = renderFrame(vga);
    expected = expectedFrame(background, vga.sprites, vga.palette, 1);
    diff = frameMismatches(rendered.pixels, expected);
    assert.equal(diff.mismatches, 0, `clipped wire-1 mismatch: ${JSON.stringify(diff.first)}`);
    assert.deepEqual(rendered.collision, expectedColl);
    assert.equal(rendered.pixels[0 * 640 + 0], 0x1c, 'green higher index wins wire=1 overlap');
    assert.equal(rendered.pixels[1 * 640 + 1], 0x1c);
    assert.equal(rendered.pixels[0 * 640 + 2], 0x1c);
    assert.equal(rendered.pixels[478 * 640 + 638], 0x03);
});

test('VID-06: composed sprite output updates RGB DAC volts and reset clears collision but keeps sprites', () => {
    const background = colorBarPixelImage();
    const vga = new SpriteVGA({ image: background });
    vga.addSprite({ x: 0, y: 0, width: 1, height: 1, pixels: [2] }); // red
    const pixel0 = vga.step();
    assert.equal(pixel0.h, 0);
    assert.equal(pixel0.v, 0);
    assert.equal(pixel0.backgroundCode, 0xff);
    assert.equal(pixel0.code, 0xe0);
    assert.equal(pixel0.spriteIndex, 0);
    assert.equal(pixel0.spriteMask, 1);
    assert.equal(pixel0.spriteHitCount, 1);
    assert.equal(pixel0.spriteCollision, false);
    assert.equal(pixel0.spriteCode, 0xe0);
    assert.equal(pixel0.priorityWire, 0);
    assert.equal(pixel0.rVolts, 0.7);
    assert.equal(pixel0.gVolts, 0);
    assert.equal(pixel0.bVolts, 0);
    const pixel1 = vga.step();
    assert.equal(pixel1.h, 1);
    assert.equal(pixel1.code, 0xff, 'outside sprite is background white');
    assert.equal(pixel1.rVolts, 0.7);
    assert.equal(pixel1.gVolts, 0.7);
    assert.equal(pixel1.bVolts, 0.7);

    vga.setPriorityWire(1);
    vga.collision = true;
    vga.collisionPixels = 5;
    vga.collisionMask = 3;
    vga.reset();
    assert.equal(vga.h, 0);
    assert.equal(vga.v, 0);
    assert.equal(vga.priorityWire, 1);
    assert.equal(vga.spriteCount, 1);
    assert.equal(vga.collision, false);
    assert.equal(vga.collisionPixels, 0);
    assert.equal(vga.collisionMask, 0);
    assert.deepEqual(vga.collisionPairs(), []);
    assert.equal(vga.lastFrameCollision, null);
    const afterReset = vga.step();
    assert.equal(afterReset.code, 0xe0, 'sprite configuration survives reset');
    assert.equal(vga.sram.peek(0), 0xff, 'SRAM retains the background image');
});
