// VID-05: replace the discrete VGA picture ROM with writable 512Kx8 SRAM and
// share its single port between scanout and CPU through a deterministic bus
// arbiter. Overlap shows ownership and waits; one CPU write changes one pixel;
// conflicting scanout/CPU enables are detected and refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    VGA_PICTURE_SRAM_BYTES,
    VgaBusArbiter,
    VgaPictureSram,
    SramVGA,
    colorBarPixelImage,
} from '../src/sram-vga.js';
import { VGA_PROFILE, VgaMonitor } from '../src/discrete-vga.js';

const BAR_RGBA = [
    [255, 255, 255, 255],
    [255, 255, 0, 255],
    [0, 255, 255, 255],
    [0, 255, 0, 255],
    [255, 0, 255, 255],
    [255, 0, 0, 255],
    [0, 0, 255, 255],
    [0, 0, 0, 255],
];

function barMismatches(rgba) {
    const width = VGA_PROFILE.hVisible;
    const height = VGA_PROFILE.vVisible;
    let mismatches = 0;
    let first = null;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            const bar = Math.min(7, Math.floor(x * 8 / width));
            const expected = BAR_RGBA[bar];
            if (rgba[i] !== expected[0] || rgba[i + 1] !== expected[1]
                || rgba[i + 2] !== expected[2] || rgba[i + 3] !== expected[3]) {
                mismatches++;
                if (!first) first = { x, y, actual: [...rgba.slice(i, i + 4)], expected };
            }
        }
    }
    return { mismatches, first };
}

test('VID-05: pixel SRAM image, guard bounds and scanout-priority arbiter', () => {
    const image = colorBarPixelImage();
    assert.equal(image.length, VGA_PROFILE.hVisible * VGA_PROFILE.vVisible);
    for (let bar = 0; bar < 8; bar++) {
        const expected = [0xff, 0xfc, 0x1f, 0x1c, 0xe3, 0xe0, 0x03, 0x00][bar];
        const x = bar * 80 + 40;
        assert.equal(image[0 * 640 + x], expected, `top row bar ${bar}`);
        assert.equal(image[479 * 640 + x], expected, `bottom row bar ${bar}`);
    }
    const sram = new VgaPictureSram();
    assert.equal(sram.bytes, VGA_PICTURE_SRAM_BYTES);
    sram.load(image);
    assert.equal(sram.peek(0), 0xff);
    assert.equal(sram.peek(640 * 480 - 1), 0x00);
    assert.throws(() => sram.peek(VGA_PICTURE_SRAM_BYTES), /outside/);
    assert.throws(() => sram.poke(-1, 0), /outside/);
    assert.throws(() => sram.load(new Uint8Array(VGA_PICTURE_SRAM_BYTES + 1)), /exceeds SRAM/);
    assert.throws(() => new VgaPictureSram({ bytes: 0 }), /picture SRAM size/);

    const arb = new VgaBusArbiter();
    const scanOnly = arb.arbitrate({ scanRequest: true });
    assert.deepEqual(scanOnly, {
        cycle: 0, scanRequest: true, cpuRequest: false, owner: 'scanout', cpuWait: false,
    });
    const overlap = arb.arbitrate({ scanRequest: true, cpuRequest: true });
    assert.deepEqual(overlap, {
        cycle: 1, scanRequest: true, cpuRequest: true, owner: 'scanout', cpuWait: true,
    });
    const cpuBlank = arb.arbitrate({ cpuRequest: true });
    assert.deepEqual(cpuBlank, {
        cycle: 2, scanRequest: false, cpuRequest: true, owner: 'cpu', cpuWait: false,
    });
    const idle = arb.arbitrate({});
    assert.deepEqual(idle, {
        cycle: 3, scanRequest: false, cpuRequest: false, owner: null, cpuWait: false,
    });
    assert.equal(arb.scanoutGrants, 2);
    assert.equal(arb.cpuGrants, 1);
    assert.equal(arb.idleCycles, 1);
    assert.equal(arb.cpuWaitCycles, 1);
    assert.equal(arb.scanoutWaitCycles, 0);
    assert.deepEqual(
        arb.trace.map((entry) => [entry.owner, entry.scanRequest, entry.cpuRequest, entry.cpuWait]),
        [
            ['scanout', true, false, false],
            ['scanout', true, true, true],
            ['cpu', false, true, false],
            [null, false, false, false],
        ],
    );
});

test('VID-05: monitor locks on SRAM bars; CPU/scanout overlap shows waits and one write changes one pixel', () => {
    const vga = new SramVGA({ image: colorBarPixelImage() });
    const monitor = new VgaMonitor();
    const framePeriod = VGA_PROFILE.hTotal * VGA_PROFILE.vTotal;
    for (let i = 0; i < framePeriod * 4 && !monitor.locked; i++) {
        monitor.observe(vga.step());
    }
    assert.equal(monitor.locked, true);
    const original = monitor.lastFrame.rgba.slice();
    const originalFrame = monitor.lastFrame.frame;
    const { mismatches, first } = barMismatches(original);
    assert.equal(mismatches, 0, `original bar mismatch: ${JSON.stringify(first)}`);

    // Park at the start of a visible frame so the CPU request overlaps scanout.
    const parkMax = VGA_PROFILE.hTotal * (VGA_PROFILE.vTotal + 2);
    for (let i = 0; i < parkMax && !(vga.h === 0 && vga.v === 0); i++) {
        monitor.observe(vga.step());
    }
    assert.equal(vga.h, 0);
    assert.equal(vga.v, 0);

    const targetX = 123;
    const targetY = 45;
    const targetAddr = vga.pixelAddress(targetX, targetY);
    assert.equal(targetAddr, targetY * 640 + targetX);
    assert.equal(vga.sram.peek(targetAddr), 0xfc, 'target starts yellow');
    const targetIndex = (targetY * 640 + targetX) * 4;
    assert.deepEqual([...original.slice(targetIndex, targetIndex + 4)], [255, 255, 0, 255]);

    const requestId = vga.cpuWrite(targetAddr, 0x1c); // green
    assert.equal(vga.cpuPending, true);
    const firstCycle = vga.step();
    monitor.observe(firstCycle);
    assert.equal(firstCycle.h, 0);
    assert.equal(firstCycle.v, 0);
    assert.equal(firstCycle.busOwner, 'scanout', 'scanout owns the visible pixel');
    assert.equal(firstCycle.cpuWaiting, true, 'CPU request waits during active video');
    assert.equal(firstCycle.cpuGranted, null);

    let grantSignal = null;
    for (let i = 1; i < 2000 && vga.cpuCompleted === 0; i++) {
        const sig = vga.step();
        monitor.observe(sig);
        if (sig.cpuGranted === requestId) grantSignal = sig;
    }
    assert.equal(vga.cpuCompleted, 1);
    assert.equal(vga.cpuPending, false);
    assert.ok(grantSignal, 'CPU was granted eventually');
    assert.equal(grantSignal.busOwner, 'cpu');
    assert.equal(grantSignal.cpuWaiting, false);
    assert.equal(grantSignal.h, 640, 'CPU takes the first horizontal blanking cycle');
    assert.equal(grantSignal.v, 0);
    assert.equal(vga.lastCpuAccess.id, requestId);
    assert.equal(vga.lastCpuAccess.addr, targetAddr);
    assert.equal(vga.lastCpuAccess.write, true);
    assert.equal(vga.lastCpuAccess.data, 0x1c);
    assert.equal(vga.lastCpuAccess.waitCycles, 640, 'one wait per visible pixel in the line');
    assert.equal(vga.cpuWaitCycles, 640);
    assert.equal(vga.arbiter.cpuWaitCycles, 640);
    assert.equal(vga.maxCpuWaitCycles, 640);
    assert.equal(vga.cpuWrites, 1);
    assert.equal(vga.sram.peek(targetAddr), 0x1c);

    const waitEntry = vga.arbiter.trace.find((e) => e.owner === 'scanout' && e.cpuRequest && e.cpuWait);
    const grantEntry = vga.arbiter.trace.find((e) => e.owner === 'cpu' && e.cpuRequest && !e.cpuWait);
    assert.ok(waitEntry, 'ownership trace records scanout winning while CPU waits');
    assert.ok(grantEntry, 'ownership trace records CPU grant');
    assert.ok(grantEntry.cycle > waitEntry.cycle);
    assert.equal(vga.arbiter.scanoutWaitCycles, 0);
    assert.equal(vga.sram.conflictCount, 0, 'arbitrated operation has no conflicting enables');

    // Two completed frames later every pixel is scanned from the updated SRAM.
    for (let i = 0; i < framePeriod * 3; i++) {
        monitor.observe(vga.step());
        if (monitor.lastFrame
            && monitor.lastFrame.frame >= originalFrame + 2) break;
    }
    assert.equal(monitor.locked, true);
    assert.ok(monitor.lastFrame.frame >= originalFrame + 2, 'updated frame completed');
    const updated = monitor.lastFrame.rgba;
    let changedPixels = 0;
    let changedElsewhere = 0;
    let changedTarget = null;
    for (let y = 0; y < 480; y++) {
        for (let x = 0; x < 640; x++) {
            const idx = (y * 640 + x) * 4;
            if (updated[idx] !== original[idx]
                || updated[idx + 1] !== original[idx + 1]
                || updated[idx + 2] !== original[idx + 2]
                || updated[idx + 3] !== original[idx + 3]) {
                changedPixels++;
                if (x === targetX && y === targetY) {
                    changedTarget = [...updated.slice(idx, idx + 4)];
                } else {
                    changedElsewhere++;
                }
            }
        }
    }
    assert.equal(changedElsewhere, 0, 'no other pixel changed');
    assert.equal(changedPixels, 1, 'exactly one pixel changed');
    assert.deepEqual(changedTarget, [0, 255, 0, 255], 'changed pixel is the new green code');
});

test('VID-05: CPU read/write on blanking cycles, guard addresses, queue errors and reset', () => {
    const vga = new SramVGA({ image: colorBarPixelImage() });
    for (let i = 0; i < 640; i++) vga.step();
    assert.equal(vga.h, 640, 'now in horizontal blanking');

    const guardAddr = 0x70000; // beyond 307200 visible pixels, inside 512Kx8 SRAM
    const writeId = vga.cpuWrite(guardAddr, 0x5a);
    assert.equal(vga.cpuPending, true);
    assert.throws(() => vga.cpuWrite(guardAddr + 1, 1), /already pending/);
    const writeSignal = vga.step();
    assert.equal(writeSignal.busOwner, 'cpu');
    assert.equal(writeSignal.cpuGranted, writeId);
    assert.equal(writeSignal.cpuWaiting, false);
    assert.equal(vga.cpuPending, false);
    assert.equal(vga.lastCpuAccess.waitCycles, 0);
    assert.equal(vga.lastCpuAccess.write, true);
    assert.equal(vga.lastCpuAccess.data, 0x5a);
    assert.equal(vga.sram.peek(guardAddr), 0x5a);

    const readId = vga.cpuRead(guardAddr);
    const readSignal = vga.step();
    assert.equal(readSignal.busOwner, 'cpu');
    assert.equal(readSignal.cpuGranted, readId);
    assert.equal(vga.lastCpuAccess.readData, 0x5a);
    assert.equal(vga.lastCpuAccess.data, 0x5a);
    assert.equal(vga.lastCpuAccess.waitCycles, 0);
    assert.equal(vga.cpuReads, 1);
    assert.equal(vga.cpuWrites, 1);

    assert.throws(() => vga.cpuWrite(VGA_PICTURE_SRAM_BYTES, 1), /outside/);
    assert.throws(() => vga.cpuRead(-1), /outside/);
    assert.throws(() => vga.cpuWrite(0, 1.5), /integer/);
    assert.throws(() => new SramVGA({ sram: new VgaPictureSram({ bytes: 1024 }) }), /smaller than the visible/);
    assert.throws(() => new SramVGA({ arbiter: {} }), /VgaBusArbiter/);

    // Pending CPU traffic is dropped by reset, while SRAM contents survive.
    vga.cpuWrite(guardAddr, 0x11);
    assert.equal(vga.cpuPending, true);
    vga.reset();
    assert.equal(vga.cpuPending, false);
    assert.equal(vga.h, 0);
    assert.equal(vga.v, 0);
    assert.equal(vga.frames, 0);
    assert.equal(vga.sram.peek(guardAddr), 0x5a, 'SRAM retained across timing reset');
});

test('VID-05: conflicting scanout/CPU enables are detected and refused', () => {
    const vga = new SramVGA({ image: colorBarPixelImage() });
    const pixelAddr = vga.pixelAddress(10, 10);
    const beforePixel = vga.sram.peek(pixelAddr);
    const guardAddr = 0x70001;
    vga.sram.poke(guardAddr, 0xa5);

    const conflict = vga.sram.cycleAccess({
        scanRead: true,
        cpuEnable: true,
        cpuWrite: true,
        addr: guardAddr,
        data: 0x00,
    });
    assert.equal(conflict.owner, null);
    assert.equal(conflict.readData, null);
    assert.equal(conflict.conflict.cycle, vga.sram.cycle - 1);
    assert.match(conflict.conflict.reason, /conflicting enables/);
    assert.equal(conflict.conflict.addr, guardAddr);
    assert.equal(conflict.conflict.scanRead, true);
    assert.equal(conflict.conflict.cpuEnable, true);
    assert.equal(vga.sram.conflictCount, 1);
    assert.equal(vga.sram.lastConflict, conflict.conflict);
    assert.equal(vga.sram.peek(guardAddr), 0xa5, 'conflicting write did not land');
    assert.equal(vga.sram.peek(pixelAddr), beforePixel);

    const readConflict = vga.sram.cycleAccess({
        scanRead: true,
        cpuEnable: true,
        cpuWrite: false,
        addr: guardAddr,
    });
    assert.equal(readConflict.owner, null);
    assert.equal(readConflict.readData, null, 'conflicting read returns no stale data');
    assert.equal(vga.sram.conflictCount, 2);
    assert.equal(vga.sram.conflicts.length, 2);

    // The guarded path still works after a conflict.
    const clean = vga.sram.cycleAccess({ cpuEnable: true, cpuWrite: true, addr: guardAddr, data: 0x3c });
    assert.equal(clean.owner, 'cpu');
    assert.equal(clean.writeData, 0x3c);
    assert.equal(vga.sram.peek(guardAddr), 0x3c);
    assert.equal(vga.sram.conflictCount, 2);
});
