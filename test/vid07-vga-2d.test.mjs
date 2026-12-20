// VID-07 / ENG-18: 2D blitter, clipped fills and Bresenham lines sharing the
// VID-05 picture SRAM bus with scanout and CPU. Checks busy/done completion
// signals, independent pixel arrays, deterministic arbitration waits and
// unchanged SRAM guard bytes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vga2DEngine } from '../src/vga-2d.js';
import { SramVGA, colorBarPixelImage } from '../src/sram-vga.js';

const WIDTH = 640;
const HEIGHT = 480;
const VISIBLE = WIDTH * HEIGHT;

function driveUntilDone(vga, engine, maxSteps = 500000) {
    let steps = 0;
    while (engine.busy && steps < maxSteps) {
        vga.step();
        steps++;
    }
    assert.equal(engine.busy, false, `engine completed within ${maxSteps} video cycles`);
    assert.equal(engine.done, true);
    return steps;
}

function seedGuard(vga) {
    for (let i = VISIBLE; i < vga.sram.bytes; i++) {
        vga.sram.mem[i] = (i * 37 + 11) & 0xff;
    }
    return vga.sram.mem.slice(VISIBLE);
}

function guardMismatches(vga, before) {
    let mismatches = 0;
    let first = null;
    for (let i = 0; i < before.length; i++) {
        const actual = vga.sram.mem[VISIBLE + i];
        if (actual !== before[i]) {
            mismatches++;
            if (!first) first = { address: VISIBLE + i, actual, expected: before[i] };
        }
    }
    return { mismatches, first };
}

function compareVisible(vga, expected) {
    let mismatches = 0;
    let first = null;
    for (let i = 0; i < VISIBLE; i++) {
        if (vga.sram.mem[i] !== expected[i]) {
            mismatches++;
            if (!first) {
                first = {
                    x: i % WIDTH,
                    y: Math.floor(i / WIDTH),
                    actual: vga.sram.mem[i],
                    expected: expected[i],
                };
            }
        }
    }
    return { mismatches, first };
}

function refFill(array, x, y, width, height, color) {
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(WIDTH, x + width);
    const y1 = Math.min(HEIGHT, y + height);
    for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) array[yy * WIDTH + xx] = color;
    }
}

function refBlit(array, srcX, srcY, width, height, destX, destY) {
    const snapshot = new Uint8Array(width * height);
    for (let ly = 0; ly < height; ly++) {
        for (let lx = 0; lx < width; lx++) {
            snapshot[ly * width + lx] = array[(srcY + ly) * WIDTH + srcX + lx];
        }
    }
    for (let ly = 0; ly < height; ly++) {
        for (let lx = 0; lx < width; lx++) {
            const dx = destX + lx;
            const dy = destY + ly;
            const sx = srcX + lx;
            const sy = srcY + ly;
            if (dx < 0 || dx >= WIDTH || dy < 0 || dy >= HEIGHT) continue;
            if (sx < 0 || sx >= WIDTH || sy < 0 || sy >= HEIGHT) continue;
            array[dy * WIDTH + dx] = snapshot[ly * width + lx];
        }
    }
}

function refLine(array, x0, y0, x1, y1, color) {
    const dx = Math.abs(x1 - x0);
    const sx = x0 < x1 ? 1 : -1;
    const dy = -Math.abs(y1 - y0);
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    let x = x0;
    let y = y0;
    for (;;) {
        if (x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT) array[y * WIDTH + x] = color;
        if (x === x1 && y === y1) break;
        const e2 = 2 * err;
        if (e2 >= dy) {
            err += dy;
            x += sx;
        }
        if (e2 <= dx) {
            err += dx;
            y += sy;
        }
    }
}

test('VID-07: busy/done completion signals, clipped fills and unchanged guard bytes', () => {
    const vga = new SramVGA({ image: colorBarPixelImage() });
    const engine = new Vga2DEngine({ vga });
    const expected = colorBarPixelImage();
    const guardBefore = seedGuard(vga);
    assert.equal(engine.busy, false);
    assert.equal(engine.done, false);
    assert.equal(engine.completed, 0);
    assert.equal(engine.lastResult, null);

    engine.startFill(-5, -3, 12, 9, 0x5a);
    assert.equal(engine.busy, true);
    assert.equal(engine.done, false);
    assert.equal(engine.totalPixels, 7 * 6);
    assert.equal(engine.pixelsWritten, 0);
    assert.throws(() => engine.startFill(0, 0, 1, 1, 0), /busy/);
    let sawBusy = false;
    let steps = 0;
    while (engine.busy && steps < 5000) {
        const sig = vga.step();
        if (engine.busy) sawBusy = true;
        assert.ok(sig.engineRequest === true || !engine.busy);
        steps++;
    }
    assert.equal(sawBusy, true);
    assert.equal(engine.busy, false);
    assert.equal(engine.done, true);
    assert.equal(engine.completed, 1);
    assert.equal(engine.pixelsWritten, 42);
    assert.equal(engine.waitCycles, 640, 'engine waited through the visible scanout line');
    assert.equal(engine.lastResult.kind, 'fill');
    assert.equal(engine.lastResult.pixels, 42);
    assert.equal(engine.lastResult.requestedPixels, 108);
    assert.equal(engine.lastResult.busCycles, 42);
    refFill(expected, -5, -3, 12, 9, 0x5a);
    let diff = compareVisible(vga, expected);
    assert.equal(diff.mismatches, 0, `first clipped fill mismatch: ${JSON.stringify(diff.first)}`);

    vga.step();
    assert.equal(engine.done, true, 'done stays latched while idle');
    assert.equal(engine.busy, false);

    engine.startFill(636, 476, 10, 10, 0x3c);
    assert.equal(engine.done, false);
    assert.equal(engine.busy, true);
    assert.equal(engine.totalPixels, 16);
    driveUntilDone(vga, engine);
    assert.equal(engine.completed, 2);
    assert.equal(engine.lastResult.pixels, 16);
    assert.equal(engine.lastResult.requestedPixels, 100);
    refFill(expected, 636, 476, 10, 10, 0x3c);
    diff = compareVisible(vga, expected);
    assert.equal(diff.mismatches, 0, `right/bottom clipped fill mismatch: ${JSON.stringify(diff.first)}`);

    engine.startFill(-20, -20, 10, 10, 0xff);
    assert.equal(engine.busy, false, 'fully clipped fill completes immediately');
    assert.equal(engine.done, true);
    assert.equal(engine.completed, 3);
    assert.equal(engine.lastResult.pixels, 0);
    assert.equal(engine.lastResult.busCycles, 0);
    assert.equal(compareVisible(vga, expected).mismatches, 0);
    assert.equal(guardMismatches(vga, guardBefore).mismatches, 0);

    assert.throws(() => engine.startFill(0, 0, 0, 1, 0), /positive/);
    assert.throws(() => engine.startFill(0, 0, 1, 1, 300), /color/);
    assert.throws(() => engine.startLine(0, 0, 100000, 0, 0), /exceeds/);
});

test('VID-07: overlapping blits match independent snapshot pixels and clipped blits stop at screen bounds', () => {
    const vga = new SramVGA({ image: colorBarPixelImage() });
    const engine = new Vga2DEngine({ vga });
    const expected = colorBarPixelImage();
    const guardBefore = seedGuard(vga);

    engine.startBlit(100, 100, 8, 6, 104, 102); // overlaps down/right
    assert.equal(engine.busy, true);
    assert.equal(engine.totalPixels, 48);
    driveUntilDone(vga, engine);
    assert.equal(engine.lastResult.kind, 'blit');
    assert.equal(engine.lastResult.pixels, 48);
    assert.equal(engine.lastResult.busCycles, 96, '48 reads followed by 48 writes');
    refBlit(expected, 100, 100, 8, 6, 104, 102);
    let diff = compareVisible(vga, expected);
    assert.equal(diff.mismatches, 0, `overlap down/right mismatch: ${JSON.stringify(diff.first)}`);

    engine.startBlit(104, 102, 8, 6, 101, 100); // overlaps up/left
    driveUntilDone(vga, engine);
    refBlit(expected, 104, 102, 8, 6, 101, 100);
    diff = compareVisible(vga, expected);
    assert.equal(diff.mismatches, 0, `overlap up/left mismatch: ${JSON.stringify(diff.first)}`);

    engine.startBlit(200, 200, 8, 6, 636, 476); // destination clipped right and bottom
    assert.equal(engine.totalPixels, 4 * 4);
    driveUntilDone(vga, engine);
    assert.equal(engine.lastResult.pixels, 16);
    assert.equal(engine.lastResult.requestedPixels, 48);
    refBlit(expected, 200, 200, 8, 6, 636, 476);
    diff = compareVisible(vga, expected);
    assert.equal(diff.mismatches, 0, `clipped blit mismatch: ${JSON.stringify(diff.first)}`);
    assert.equal(guardMismatches(vga, guardBefore).mismatches, 0);
});

test('VID-07: lines in all eight octants and clipped lines match independent pixels', () => {
    const vga = new SramVGA({ image: colorBarPixelImage() });
    const engine = new Vga2DEngine({ vga });
    const expected = colorBarPixelImage();
    const guardBefore = seedGuard(vga);

    const octants = [
        [50, 50, 80, 50], // east
        [50, 50, 80, 20], // north-east
        [50, 50, 50, 20], // north
        [50, 50, 20, 20], // north-west
        [50, 50, 20, 50], // west
        [50, 50, 20, 80], // south-west
        [50, 50, 50, 80], // south
        [50, 50, 80, 80], // south-east
    ];
    let color = 0xe0;
    for (const [x0, y0, x1, y1] of octants) {
        engine.startLine(x0, y0, x1, y1, color);
        assert.equal(engine.busy, true);
        assert.equal(engine.done, false);
        driveUntilDone(vga, engine);
        assert.equal(engine.lastResult.kind, 'line');
        assert.equal(engine.lastResult.pixels, engine.totalPixels);
        assert.ok(engine.lastResult.pixels > 1);
        refLine(expected, x0, y0, x1, y1, color);
        const diff = compareVisible(vga, expected);
        assert.equal(diff.mismatches, 0, `octant (${x0},${y0})->(${x1},${y1}) mismatch: ${JSON.stringify(diff.first)}`);
        color = (color + 13) & 0xff;
    }

    const clipped = [
        [-20, 0, 80, 0, 0x1c],
        [600, 479, 660, 479, 0x03],
        [0, -10, 0, 60, 0xfc],
        [639, 400, 639, 500, 0x1f],
        [-10, 120, 100, 10, 0xe3],
        [640, 200, 500, 300, 0x5a],
        [-20, -20, 700, 520, 0xff],
        [50, 400, 650, -50, 0x42],
    ];
    for (const [x0, y0, x1, y1, c] of clipped) {
        engine.startLine(x0, y0, x1, y1, c);
        driveUntilDone(vga, engine);
        refLine(expected, x0, y0, x1, y1, c);
        const diff = compareVisible(vga, expected);
        assert.equal(diff.mismatches, 0, `clipped line (${x0},${y0})->(${x1},${y1}) mismatch: ${JSON.stringify(diff.first)}`);
    }

    engine.startLine(650, 10, 700, 60, 0xaa);
    assert.equal(engine.busy, false, 'fully clipped line completes immediately');
    assert.equal(engine.done, true);
    assert.equal(engine.lastResult.pixels, 0);
    assert.equal(compareVisible(vga, expected).mismatches, 0);
    assert.equal(guardMismatches(vga, guardBefore).mismatches, 0);
});

test('VID-07: scanout, CPU and 2D engine arbitrate deterministically with ownership and waits', () => {
    const vga = new SramVGA({ image: colorBarPixelImage() });
    const engine = new Vga2DEngine({ vga });
    const guardAddr = 0x70000;
    vga.sram.poke(guardAddr, 0x11);
    vga.cpuWrite(guardAddr, 0x5a);
    engine.startFill(0, 0, 4, 4, 0x1c);
    assert.equal(engine.busy, true);
    assert.equal(vga.cpuPending, true);

    const first = vga.step();
    assert.equal(first.h, 0);
    assert.equal(first.v, 0);
    assert.equal(first.busOwner, 'scanout');
    assert.equal(first.cpuWaiting, true);
    assert.equal(first.cpuGranted, null);
    assert.equal(first.engineRequest, true);
    assert.equal(first.engineWaiting, true);
    assert.equal(first.engineGranted, false);

    let cpuSignal = null;
    let firstEngineGrant = null;
    for (let i = 1; i < 2000 && engine.busy; i++) {
        const sig = vga.step();
        if (sig.cpuGranted) cpuSignal = sig;
        if (sig.engineGranted && !firstEngineGrant) firstEngineGrant = sig;
    }
    assert.equal(engine.busy, false);
    assert.equal(engine.done, true);
    assert.ok(cpuSignal, 'CPU was granted');
    assert.equal(cpuSignal.h, 640, 'CPU wins first blanking cycle over the engine');
    assert.equal(cpuSignal.busOwner, 'cpu');
    assert.equal(cpuSignal.cpuWaiting, false);
    assert.equal(cpuSignal.engineWaiting, true);
    assert.ok(firstEngineGrant, 'engine was granted after CPU');
    assert.equal(firstEngineGrant.h, 641);
    assert.equal(firstEngineGrant.busOwner, 'engine');
    assert.equal(firstEngineGrant.engineGranted, true);
    assert.equal(firstEngineGrant.engineWaiting, false);

    assert.equal(engine.lastResult.pixels, 16);
    assert.equal(engine.lastResult.busCycles, 16);
    assert.equal(engine.waitCycles, 641, '640 visible waits plus one CPU-priority blanking wait');
    assert.equal(engine.lastResult.waitCycles, 641);
    assert.equal(vga.arbiter.engineWaitCycles, 641);
    assert.equal(vga.arbiter.engineGrants, 16);
    assert.equal(vga.arbiter.cpuWaitCycles, 640);
    assert.equal(vga.arbiter.cpuGrants, 1);
    assert.equal(vga.arbiter.scanoutWaitCycles, 0);
    assert.equal(vga.sram.conflictCount, 0);
    assert.equal(vga.sram.peek(guardAddr), 0x5a);
    for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 4; x++) assert.equal(vga.sram.peek(y * WIDTH + x), 0x1c);
    }

    const trace = vga.arbiter.trace;
    assert.ok(trace.some((entry) => entry.owner === 'scanout'
        && entry.engineRequest === true && entry.engineWait === true));
    assert.ok(trace.some((entry) => entry.owner === 'cpu'
        && entry.cpuRequest === true && entry.engineRequest === true && entry.engineWait === true));
    assert.ok(trace.some((entry) => entry.owner === 'engine'
        && entry.engineRequest === true && entry.engineWait === false));
});
