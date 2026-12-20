// LAB-19: CompactFlash in 8-bit mode. Save and reload a sector through the
// data and status/command ports, check LBA sector bounds, and verify a
// missing card (and mid-write removal) fails visibly without changing the
// last saved image.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    CompactFlash8,
    CF_COMMAND,
    CF_ERROR,
    CF_PORT,
    CF_SECTOR_BYTES,
    CF_STATUS,
} from '../src/compactflash.js';

function setLba(card, lba) {
    card.writePort(CF_PORT.LBA0, lba & 0xff);
    card.writePort(CF_PORT.LBA1, (lba >> 8) & 0xff);
    card.writePort(CF_PORT.LBA2, (lba >> 16) & 0xff);
}

function writeSector(card, lba, bytes) {
    assert.equal(bytes.length, CF_SECTOR_BYTES);
    setLba(card, lba);
    card.writeCommandPort(CF_COMMAND.WRITE_SECTORS);
    const status = card.readStatusPort();
    assert.equal(status & CF_STATUS.ERR, 0, 'write command accepted');
    assert.equal(status & CF_STATUS.DRQ, CF_STATUS.DRQ, 'write requests data');
    for (const byte of bytes) card.writeDataPort(byte);
    const done = card.readStatusPort();
    assert.equal(done & CF_STATUS.DRQ, 0, 'write buffer drained');
    assert.equal(done & CF_STATUS.DRDY, CF_STATUS.DRDY, 'device ready after write');
    assert.equal(done & CF_STATUS.ERR, 0, 'write completed without error');
}

function readSector(card, lba) {
    setLba(card, lba);
    card.writeCommandPort(CF_COMMAND.READ_SECTORS);
    const status = card.readStatusPort();
    assert.equal(status & CF_STATUS.ERR, 0, 'read command accepted');
    assert.equal(status & CF_STATUS.DRQ, CF_STATUS.DRQ, 'read has data queued');
    const bytes = new Uint8Array(CF_SECTOR_BYTES);
    for (let i = 0; i < bytes.length; i++) bytes[i] = card.readDataPort();
    const done = card.readStatusPort();
    assert.equal(done & CF_STATUS.DRQ, 0, 'read buffer exhausted');
    assert.equal(done & CF_STATUS.DRDY, CF_STATUS.DRDY, 'device ready after read');
    assert.equal(done & CF_STATUS.ERR, 0, 'read completed without error');
    return bytes;
}

test('LAB-19: save and reload a sector through the data and status/command ports', () => {
    const card = new CompactFlash8({ sectors: 4 });
    assert.equal(card.sectorCount, 4);
    assert.equal(card.readStatusPort(), CF_STATUS.DRDY);
    assert.equal(card.readDataPort(), 0xff, 'no data before a read command');

    const pattern = Uint8Array.from({ length: CF_SECTOR_BYTES },
        (_, i) => (i * 37 + (i >> 2) * 11 + 0x5a) & 0xff);
    pattern[0] = 0x00;
    pattern[511] = 0xff;
    writeSector(card, 2, pattern);
    assert.deepEqual([...card.image.subarray(2 * 512, 3 * 512)], [...pattern]);
    assert.ok(card.image.subarray(0, 2 * 512).every((b) => b === 0), 'other sectors untouched');
    assert.ok(card.image.subarray(3 * 512).every((b) => b === 0), 'neighbour sector untouched');

    const loaded = readSector(card, 2);
    assert.deepEqual([...loaded], [...pattern], 'reloaded sector matches saved pattern');
    assert.equal(card.readStatusPort(), CF_STATUS.DRDY);
    assert.equal(card.readPort(CF_PORT.ERROR), 0);
    assert.equal(card.error, null);

    // Reopen the captured image on a fresh card and read the saved sector.
    const reopened = new CompactFlash8({ image: card.image.slice() });
    assert.deepEqual([...readSector(reopened, 2)], [...pattern]);
    const other = Uint8Array.from({ length: CF_SECTOR_BYTES }, (_, i) => (0xff - i) & 0xff);
    writeSector(reopened, 0, other);
    assert.deepEqual([...readSector(reopened, 0)], [...other]);
    assert.deepEqual([...readSector(reopened, 2)], [...pattern], 'existing sector preserved');
});

test('LAB-19: sector bounds and unsupported commands report errors without changing the image', () => {
    const card = new CompactFlash8({ sectors: 4 });
    const saved = Uint8Array.from({ length: CF_SECTOR_BYTES }, (_, i) => (i ^ 0xa5) & 0xff);
    writeSector(card, 3, saved);
    const snapshot = card.image.slice();

    setLba(card, 4);
    card.writeCommandPort(CF_COMMAND.READ_SECTORS);
    let status = card.readStatusPort();
    assert.equal(status & CF_STATUS.ERR, CF_STATUS.ERR, 'read past sector end sets ERR');
    assert.equal(status & CF_STATUS.DRQ, 0, 'no data queued for out-of-range read');
    assert.equal(card.readPort(CF_PORT.ERROR), CF_ERROR.IDNF);
    assert.equal(card.error, 'sector out of range');
    assert.equal(card.readDataPort(), 0xff);
    assert.deepEqual([...card.image], [...snapshot], 'out-of-range read preserves image');

    setLba(card, 4);
    card.writeCommandPort(CF_COMMAND.WRITE_SECTORS);
    status = card.readStatusPort();
    assert.equal(status & CF_STATUS.ERR, CF_STATUS.ERR, 'write past sector end sets ERR');
    assert.equal(status & CF_STATUS.DRQ, 0, 'out-of-range write requests no data');
    assert.equal(card.readPort(CF_PORT.ERROR), CF_ERROR.IDNF);
    for (let i = 0; i < CF_SECTOR_BYTES; i++) card.writeDataPort(0xaa);
    assert.deepEqual([...card.image], [...snapshot], 'out-of-range data writes are ignored');

    setLba(card, 0x010000);
    card.writeCommandPort(CF_COMMAND.READ_SECTORS);
    assert.equal(card.readStatusPort() & CF_STATUS.ERR, CF_STATUS.ERR,
        'high LBA bits are range-checked too');
    assert.deepEqual([...readSector(card, 3)], [...saved], 'valid sector still readable');

    card.writeCommandPort(0x7f);
    assert.equal(card.readStatusPort() & CF_STATUS.ERR, CF_STATUS.ERR);
    assert.equal(card.readPort(CF_PORT.ERROR), CF_ERROR.ABRT);
    assert.equal(card.error, 'unsupported command');
    assert.deepEqual([...card.image], [...snapshot]);
    assert.throws(() => new CompactFlash8({ image: new Uint8Array(100) }), /multiple of 512/);
    assert.throws(() => new CompactFlash8({ sectors: 0 }), /sectors/);
});

test('LAB-19: a missing card or removal during write fails visibly and preserves the saved image', () => {
    const card = new CompactFlash8({ sectors: 4 });
    const saved = Uint8Array.from({ length: CF_SECTOR_BYTES }, (_, i) => (i * 13 + 7) & 0xff);
    writeSector(card, 1, saved);
    const snapshot = card.image.slice();

    card.eject();
    assert.equal(card.present, false);
    assert.equal(card.error, 'card missing');
    assert.equal(card.readStatusPort(), 0xff, 'absent card leaves status bus floating high');
    assert.equal(card.readDataPort(), 0xff);
    setLba(card, 1);
    card.writeCommandPort(CF_COMMAND.READ_SECTORS);
    assert.equal(card.readStatusPort(), 0xff);
    assert.equal(card.readDataPort(), 0xff);
    assert.equal(card.error, 'card missing');
    card.writeCommandPort(CF_COMMAND.WRITE_SECTORS);
    for (let i = 0; i < CF_SECTOR_BYTES; i++) card.writeDataPort(0x55);
    assert.deepEqual([...card.image], [...snapshot], 'writes to an absent card do nothing');

    card.insert();
    assert.equal(card.present, true);
    assert.equal(card.error, null);
    assert.equal(card.readStatusPort(), CF_STATUS.DRDY);
    assert.deepEqual([...readSector(card, 1)], [...saved], 'last saved sector survives removal');

    // Interrupt a write mid-sector: the partial buffer is discarded on eject.
    const replacement = new Uint8Array(CF_SECTOR_BYTES).fill(0x33);
    setLba(card, 1);
    card.writeCommandPort(CF_COMMAND.WRITE_SECTORS);
    assert.equal(card.readStatusPort() & CF_STATUS.DRQ, CF_STATUS.DRQ);
    for (let i = 0; i < 100; i++) card.writeDataPort(replacement[i]);
    card.eject();
    for (let i = 100; i < CF_SECTOR_BYTES; i++) card.writeDataPort(replacement[i]);
    assert.deepEqual([...card.image], [...snapshot], 'aborted partial write did not commit');
    card.insert();
    assert.deepEqual([...readSector(card, 1)], [...saved], 'saved sector intact after partial write');

    // A complete write after reinsertion succeeds and reloads normally.
    writeSector(card, 1, replacement);
    assert.deepEqual([...readSector(card, 1)], [...replacement]);

    const absent = new CompactFlash8({ sectors: 2, present: false });
    assert.equal(absent.error, 'card missing');
    assert.equal(absent.readStatusPort(), 0xff);
    absent.writeCommandPort(CF_COMMAND.READ_SECTORS);
    assert.equal(absent.readDataPort(), 0xff);
    assert.equal(absent.error, 'card missing');
});
