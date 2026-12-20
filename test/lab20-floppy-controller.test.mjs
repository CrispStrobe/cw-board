// LAB-20: floppy controller. Seek and read a known sector, write a scratch
// copy and verify it after remount, then exercise write protection, missing
// media and an invalid track through the uPD765 PIO/DMA register window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    UPD765, DOR, MSR, ST0, ST1, ST2, ST3, GEOMETRIES, chsToLba, imageSize,
} from '../src/upd765.js';

const R_DOR = 2;
const R_MSR = 4;
const R_DATA = 5;
const DOR_DMA = 0x1c; // drive 0 selected, reset released, motor 0 on, DMA/IRQ gate on
const GEOM = GEOMETRIES['360k'];
const CMD = {
    WRITE_DATA: 0x45,
    READ_DATA: 0x46,
    RECALIBRATE: 0x07,
    SENSE_INT: 0x08,
    SEEK: 0x0f,
};

function makeImage() {
    const img = new Uint8Array(imageSize(GEOM));
    for (let lba = 0; lba * 512 < img.length; lba++) {
        for (let i = 0; i < 512; i++) img[lba * 512 + i] = (lba * 7 + i + 3) & 0xff;
    }
    return img;
}

function command(fdc, bytes) {
    for (const b of bytes) {
        const msr = fdc.read(R_MSR);
        assert.equal(msr & MSR.RQM, MSR.RQM, 'RQM before command byte');
        assert.equal(msr & MSR.DIO, 0, 'DIO says CPU-to-FDC before command byte');
        fdc.write(R_DATA, b);
    }
}

function result(fdc) {
    const out = [];
    for (let guard = 0; guard < 32; guard++) {
        const msr = fdc.read(R_MSR);
        if ((msr & (MSR.RQM | MSR.DIO)) !== (MSR.RQM | MSR.DIO)) break;
        out.push(fdc.read(R_DATA));
    }
    return out;
}

function exchange(fdc, bytes) {
    command(fdc, bytes);
    return result(fdc);
}

function drainResetStatuses(fdc) {
    for (let i = 0; i < 4; i++) exchange(fdc, [CMD.SENSE_INT]);
}

function seekTo(fdc, cylinder, head = 0) {
    command(fdc, [CMD.SEEK, (head ? 0x04 : 0), cylinder]);
    return exchange(fdc, [CMD.SENSE_INT]);
}

function rig({ image = makeImage(), writeProtect = false } = {}) {
    let dmaLeft = 0;
    let dmaIn = [];
    let dmaOut = [];
    let dmaBytes = 0;
    let fdc;
    fdc = new UPD765({
        onDmaRequest(dir, byte) {
            if (dmaLeft <= 0) {
                fdc.terminalCount();
                return false;
            }
            let reply = true;
            if (dir === 'write') {
                dmaOut.push(byte);
            } else {
                reply = dmaIn.length ? dmaIn.shift() : 0;
            }
            dmaBytes++;
            dmaLeft--;
            if (dmaLeft === 0) fdc.terminalCount();
            return reply;
        },
    });
    if (image) {
        fdc.insert(0, image, GEOM);
        fdc.setWriteProtect(0, writeProtect);
    }
    fdc.write(R_DOR, DOR_DMA);
    drainResetStatuses(fdc);
    const arm = (bytes) => {
        dmaLeft = bytes;
        dmaBytes = 0;
        dmaOut = [];
        return dmaOut;
    };
    return {
        fdc,
        image,
        writeSector(c, h, r, bytes) {
            seekTo(fdc, c, h);
            dmaIn = Array.from(bytes);
            arm(512);
            command(fdc, [CMD.WRITE_DATA, h ? 0x04 : 0x00, c, h, r, 2, GEOM.sectors, 0x2a, 0xff]);
            return result(fdc);
        },
        readSector(c, h, r) {
            seekTo(fdc, c, h);
            const out = arm(512);
            command(fdc, [CMD.READ_DATA, h ? 0x04 : 0x00, c, h, r, 2, GEOM.sectors, 0x2a, 0xff]);
            return { bytes: out.slice(), result: result(fdc), moved: dmaBytes };
        },
        readResult(c, h, r) {
            seekTo(fdc, c, h);
            arm(512);
            command(fdc, [CMD.READ_DATA, h ? 0x04 : 0x00, c, h, r, 2, GEOM.sectors, 0x2a, 0xff]);
            return { moved: dmaBytes, result: result(fdc) };
        },
    };
}

function lba(c, h, r) {
    return chsToLba(GEOM, c, h, r);
}

test('LAB-20: seek and read a known sector, write a scratch copy, and verify it after remount', () => {
    const r = rig();
    const seek = seekTo(r.fdc, 2, 1);
    assert.equal(seek[0] & ST0.SE, ST0.SE, 'seek ended on cylinder 2');
    assert.equal(seek[0] & ST0.IC_MASK, ST0.IC_NORMAL, 'seek inside the disk is normal');
    assert.equal(seek[1], 2, 'present cylinder is 2');

    const original = r.readSector(2, 1, 5);
    const offset = lba(2, 1, 5) * 512;
    const expected = Array.from({ length: 512 }, (_, i) => (lba(2, 1, 5) * 7 + i + 3) & 0xff);
    assert.deepEqual(original.bytes, expected, 'read sector matches the known image bytes');
    assert.equal(original.moved, 512);
    assert.equal(original.result[0] & ST0.IC_MASK, ST0.IC_NORMAL, 'read terminated normally');

    const scratch = Array.from({ length: 512 }, (_, i) => (0xa5 ^ (i * 5)) & 0xff);
    const written = r.writeSector(2, 1, 5, scratch);
    assert.equal(written[0] & ST0.IC_MASK, ST0.IC_NORMAL, 'write completed normally');
    assert.deepEqual(Array.from(r.image.subarray(offset, offset + 512)), scratch, 'scratch sector written');
    assert.notDeepEqual(r.image.subarray(offset - 512, offset), scratch, 'preceding sector untouched');
    assert.notDeepEqual(r.image.subarray(offset + 512, offset + 1024), scratch, 'following sector untouched');

    // Remount the saved image on a fresh controller and find the scratch sector.
    const remounted = rig({ image: r.image.slice() });
    const reloaded = remounted.readSector(2, 1, 5);
    assert.deepEqual(reloaded.bytes, scratch, 'scratch sector survives controller remount');
    const neighbour = remounted.readSector(2, 1, 6);
    const expectedNeighbour = Array.from({ length: 512 },
        (_, i) => (lba(2, 1, 6) * 7 + i + 3) & 0xff);
    assert.deepEqual(neighbour.bytes, expectedNeighbour, 'neighbour sector unchanged after remount');
});

test('LAB-20: write protection, missing media and an invalid track fail visibly', () => {
    const r = rig({ writeProtect: true });
    const before = r.image.slice();
    const protectedWrite = r.writeSector(1, 0, 2, new Array(512).fill(0x77));
    assert.equal(protectedWrite[0] & ST0.IC_MASK, ST0.IC_ABNORMAL,
        'protected write terminates abnormally');
    assert.equal(protectedWrite[1] & ST1.NW, ST1.NW, 'ST1 not-writable is reported');
    assert.deepEqual([...r.image], [...before], 'protected write leaves the image untouched');
    const status = exchange(r.fdc, [0x04, 0x00]);
    assert.equal(status[0] & ST3.WP, ST3.WP, 'sense drive status shows write protect');

    const missing = rig({ image: null });
    const missingRead = missing.readResult(0, 0, 1);
    assert.equal(missingRead.moved, 0, 'no bytes move from an empty drive');
    assert.equal(missingRead.result[0] & ST0.IC_MASK, ST0.IC_ABNORMAL, 'empty read is abnormal');
    assert.equal(missingRead.result[0] & ST0.NR, ST0.NR, 'missing media reports not ready');
    assert.equal(missingRead.result[1] & ST1.MA, ST1.MA, 'and a missing address mark');

    const unplugged = rig();
    unplugged.fdc.eject(0);
    const ejected = unplugged.readResult(0, 0, 1);
    assert.equal(ejected.moved, 0, 'ejected media transfers no data');
    assert.equal(ejected.result[0] & ST0.NR, ST0.NR, 'ejected media reports not ready');

    const invalid = rig();
    const invalidSeek = seekTo(invalid.fdc, 45, 0);
    assert.equal(invalidSeek[0] & ST0.IC_MASK, ST0.IC_ABNORMAL,
        'seek past the last cylinder terminates abnormally');
    assert.equal(invalidSeek[0] & ST0.EC, 0, 'an overrun is not equipment-check');
    assert.equal(invalidSeek[1], 45, 'controller PCN reports requested cylinder');
    assert.equal(invalid.fdc.drives[0].track, 39, 'head parks at last valid cylinder');
    const invalidRead = invalid.readResult(45, 0, 1);
    assert.equal(invalidRead.moved, 0, 'read from invalid track moves no bytes');
    assert.equal(invalidRead.result[0] & ST0.IC_MASK, ST0.IC_ABNORMAL, 'invalid-track read is abnormal');
    assert.equal(invalidRead.result[1] & ST1.ND, ST1.ND, 'no-data is reported');
    assert.equal(invalidRead.result[2] & ST2.WC, ST2.WC, 'wrong-cylinder is reported');
    const reclaim = exchange(invalid.fdc, [CMD.RECALIBRATE, 0x00]);
    assert.equal(reclaim.length, 0, 'RECALIBRATE has no result phase');
    const home = exchange(invalid.fdc, [CMD.SENSE_INT]);
    assert.equal(home[1], 0, 'recalibrate returns the head to track 0');
    assert.equal(invalid.fdc.drives[0].track, 0);
});
