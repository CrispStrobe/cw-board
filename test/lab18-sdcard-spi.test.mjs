// LAB-18: SD card over SPI. Read a block, modify and reopen it, compare
// neighbouring blocks, and verify removing the card during read/write
// produces a visible error without corrupting the last saved image.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { M6502Machine, EATER6502 } from '../src/m6502-machine.js';
import { applyMedia } from '../src/machine-media.js';

const VIA = 0x6000;
const ORA = VIA + 1, DDRA = VIA + 3;
const CS = 2, SCK = 0, MOSI = 1, MISO = 3;
const BLOCKS = 6;

function makeImage() {
    const image = new Uint8Array(BLOCKS * 512);
    for (let b = 0; b < BLOCKS; b++) {
        for (let i = 0; i < 512; i++) image[b * 512 + i] = (b * 37 + i * 3 + 5) & 0xff;
    }
    return image;
}

function blockOf(image, n) {
    return image.slice(n * 512, (n + 1) * 512);
}

function machineWithCard(image = makeImage()) {
    const config = {
        ...EATER6502,
        chips: [
            ...EATER6502.chips,
            { kind: 'sdcard', name: 'sd1', via: 'via1', pins: { cs: CS, sck: SCK, mosi: MOSI, miso: MISO } },
        ],
    };
    const m = new M6502Machine(config, {});
    const { applied, errors } = applyMedia({ machine: m, kind: 'eater6502' }, { 'sd-image': image });
    assert.deepEqual(applied, ['sd-image']);
    assert.deepEqual(errors, []);
    return { m, sd: m.chips.sd1 };
}

function master(m) {
    let ora = (1 << CS) | (1 << MOSI); // deselected, MOSI idle high
    m._write(DDRA, (1 << CS) | (1 << SCK) | (1 << MOSI)); // MISO stays an input
    m._write(ORA, ora);
    const set = (bit, level) => {
        ora = level ? (ora | (1 << bit)) : (ora & ~(1 << bit));
        m._write(ORA, ora);
    };
    const spi = {
        select: () => { set(CS, 0); return spi; },
        deselect: () => { set(CS, 1); return spi; },
        xfer(out) {
            let inByte = 0;
            for (let i = 7; i >= 0; i--) {
                set(MOSI, (out >> i) & 1);
                set(SCK, 1);
                inByte = (inByte << 1) | ((m._read(ORA) >> MISO) & 1);
                set(SCK, 0);
            }
            return inByte;
        },
        cmd(n, arg) {
            this.xfer(0xff); // sync gap
            this.xfer(0x40 | n);
            this.xfer((arg >>> 24) & 0xff);
            this.xfer((arg >>> 16) & 0xff);
            this.xfer((arg >>> 8) & 0xff);
            this.xfer(arg & 0xff);
            this.xfer(n === 0 ? 0x95 : n === 8 ? 0x87 : 0x01);
            for (let i = 0; i < 8; i++) {
                const r = this.xfer(0xff);
                if (r !== 0xff) return r;
            }
            return 0xff;
        },
        init() {
            assert.equal(this.cmd(0, 0), 0x01, 'CMD0 idle');
            assert.equal(this.cmd(8, 0x1aa), 0x01, 'CMD8 R1');
            assert.deepEqual(
                [this.xfer(0xff), this.xfer(0xff), this.xfer(0xff), this.xfer(0xff)],
                [0x00, 0x00, 0x01, 0xaa], 'CMD8 echo',
            );
            assert.equal(this.cmd(55, 0), 0x01, 'CMD55 idle');
            assert.equal(this.cmd(41, 0x40000000), 0x01, 'ACMD41 first still idle');
            assert.equal(this.cmd(55, 0), 0x01, 'CMD55 still idle');
            assert.equal(this.cmd(41, 0x40000000), 0x00, 'ACMD41 ready');
            return this;
        },
        readBlock(n) {
            const r1 = this.cmd(17, n);
            if (r1 !== 0x00) return { ok: false, r1, token: null, data: null, error: `CMD17 R1=${r1.toString(16)}` };
            let token = 0xff;
            for (let i = 0; i < 16 && token === 0xff; i++) token = this.xfer(0xff);
            if (token !== 0xfe) return { ok: false, r1, token, data: null, error: `data token=${token.toString(16)}` };
            const data = new Uint8Array(512);
            for (let i = 0; i < 512; i++) data[i] = this.xfer(0xff);
            this.xfer(0xff);
            this.xfer(0xff);
            return { ok: true, r1, token, data, error: null };
        },
        writeBlock(n, bytes) {
            assert.equal(bytes.length, 512);
            const r1 = this.cmd(24, n);
            if (r1 !== 0x00) return { ok: false, r1, responses: [], error: `CMD24 R1=${r1.toString(16)}` };
            this.xfer(0xfe);
            for (const b of bytes) this.xfer(b);
            this.xfer(0xff);
            this.xfer(0xff);
            const responses = [];
            for (let i = 0; i < 12; i++) {
                const r = this.xfer(0xff);
                responses.push(r);
                if (responses.includes(0x05) && responses.includes(0x00)) break;
            }
            const ok = responses.includes(0x05) && responses.includes(0x00);
            return { ok, r1, responses, error: ok ? null : `data response=${responses.join(',')}` };
        },
    };
    return spi;
}

test('LAB-18: read, modify and reopen one SD block while neighbours stay unchanged', () => {
    const image = makeImage();
    const original = image.slice();
    const { m, sd } = machineWithCard(image);
    const spi = master(m).select().init();

    const before1 = spi.readBlock(1);
    assert.equal(before1.ok, true, before1.error);
    assert.deepEqual([...before1.data], [...blockOf(original, 1)]);
    const before2 = spi.readBlock(2);
    assert.deepEqual([...before2.data], [...blockOf(original, 2)]);

    const modified = new Uint8Array(512);
    for (let i = 0; i < 512; i++) modified[i] = (0xa0 ^ (i * 7) ^ (i >> 3)) & 0xff;
    modified[0] = 0x00; // include zero bytes in the block payload
    modified[511] = 0xff;
    const write = spi.writeBlock(1, modified);
    assert.equal(write.ok, true, write.error);
    assert.equal(write.r1, 0x00);
    assert.ok(write.responses.includes(0x05), 'data response token accepted');
    assert.ok(write.responses.includes(0x00), 'busy released');
    assert.deepEqual([...blockOf(sd.image, 1)], [...modified], 'modified block saved');
    assert.deepEqual([...blockOf(sd.image, 2)], [...blockOf(original, 2)], 'neighbour block unchanged');

    // Deselect/reselect and re-read through the card protocol.
    spi.deselect();
    spi.select().init();
    const after1 = spi.readBlock(1);
    assert.equal(after1.ok, true, after1.error);
    assert.deepEqual([...after1.data], [...modified]);
    const after2 = spi.readBlock(2);
    assert.deepEqual([...after2.data], [...blockOf(original, 2)]);

    // Reopen the saved card image in a fresh machine: modified block and
    // neighbours persist exactly as stored.
    const reopened = machineWithCard(sd.image.slice());
    const spi2 = master(reopened.m).select().init();
    const reopen1 = spi2.readBlock(1);
    assert.equal(reopen1.ok, true, reopen1.error);
    assert.deepEqual([...reopen1.data], [...modified]);
    const reopen0 = spi2.readBlock(0);
    assert.deepEqual([...reopen0.data], [...blockOf(original, 0)]);
    const reopen2 = spi2.readBlock(2);
    assert.deepEqual([...reopen2.data], [...blockOf(original, 2)]);

    // Out-of-range write is refused without touching the saved image.
    const snapshot = sd.image.slice();
    const bad = spi2.writeBlock(BLOCKS, new Uint8Array(512).fill(0x55));
    assert.equal(bad.ok, false);
    assert.equal(bad.r1, 0x20, 'CMD24 out-of-range write error');
    assert.deepEqual([...sd.image], [...snapshot], 'refused write preserves the image');
    spi2.deselect();
});

test('LAB-18: removing the card mid-read aborts the transfer visibly and can be reinserted', () => {
    const image = makeImage();
    const { m, sd } = machineWithCard(image);
    const spi = master(m).select().init();
    assert.equal(spi.cmd(17, 3), 0x00, 'CMD17 accepted');
    let token = 0xff;
    for (let i = 0; i < 16 && token === 0xff; i++) token = spi.xfer(0xff);
    assert.equal(token, 0xfe);
    const prefix = new Uint8Array(64);
    for (let i = 0; i < 64; i++) prefix[i] = spi.xfer(0xff);
    assert.deepEqual([...prefix], [...blockOf(image, 3).subarray(0, 64)]);

    sd.eject();
    assert.equal(sd.present, false);
    assert.equal(sd.error, 'card removed');
    assert.equal(sd.ejectedDuringTransfer, true);
    assert.equal(sd.removedCount, 1);
    const tail = new Uint8Array(512 - 64 + 2);
    for (let i = 0; i < tail.length; i++) tail[i] = spi.xfer(0xff);
    assert.ok(tail.every((b) => b === 0xff), 'absent card leaves MISO high for the rest of the transfer');
    assert.notDeepEqual(
        [...tail.subarray(0, 512 - 64)],
        [...blockOf(image, 3).subarray(64)],
        'removed transfer is visibly incomplete',
    );
    // With the card removed, commands time out at $FF instead of returning R1.
    assert.equal(spi.cmd(17, 3), 0xff, 'no card response while absent');

    spi.deselect();
    sd.insert();
    assert.equal(sd.present, true);
    assert.equal(sd.error, null);
    spi.select().init();
    const recovered = spi.readBlock(3);
    assert.equal(recovered.ok, true, recovered.error);
    assert.deepEqual([...recovered.data], [...blockOf(image, 3)], 'image survives reinsertion');
    spi.deselect();
});

test('LAB-18: removing the card mid-write refuses the partial write and preserves the last image', () => {
    const image = makeImage();
    const original = image.slice();
    const { m, sd } = machineWithCard(image);
    const spi = master(m).select().init();
    const replacement = new Uint8Array(512).fill(0x5a);
    assert.equal(spi.cmd(24, 0), 0x00, 'CMD24 accepted');
    spi.xfer(0xfe);
    for (let i = 0; i < 100; i++) spi.xfer(replacement[i]);
    assert.equal(sd.writeBlock, 0);
    assert.ok(sd.writeData.length > 0, 'partial write buffered, not committed');

    sd.eject();
    assert.equal(sd.ejectedDuringTransfer, true);
    assert.equal(sd.writeBlock, null, 'partial write discarded');
    assert.equal(sd.writeData.length, 0);
    // Finish the interrupted frame after removal: no busy/commit response.
    const tail = [];
    for (let i = 100; i < 512; i++) tail.push(spi.xfer(replacement[i]));
    tail.push(spi.xfer(0xff), spi.xfer(0xff));
    const afterEject = [];
    for (let i = 0; i < 4; i++) afterEject.push(spi.xfer(0xff));
    assert.ok(afterEject.every((b) => b === 0xff), 'removed card cannot acknowledge data');
    assert.ok(tail.every((b) => b === 0xff), 'no card drive while removed');
    assert.deepEqual([...blockOf(sd.image, 0)], [...blockOf(original, 0)], 'block untouched by aborted write');
    assert.deepEqual([...sd.image], [...original], 'whole image preserved');

    spi.deselect();
    sd.insert();
    spi.select().init();
    const readBack = spi.readBlock(0);
    assert.equal(readBack.ok, true, readBack.error);
    assert.deepEqual([...readBack.data], [...blockOf(original, 0)], 'last saved block remains intact');

    // A complete write after reinsertion works normally.
    const write = spi.writeBlock(0, replacement);
    assert.equal(write.ok, true, write.error);
    assert.deepEqual([...blockOf(sd.image, 0)], [...replacement]);
    spi.deselect();
});
