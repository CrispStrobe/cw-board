// LAB-19: real 8-bit CompactFlash circuit bench on a BoardImpl bus.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import {
  createLab19CompactFlashBench,
  REAL_LAB_BENCHES,
} from '../src/index.js';
import { CF_COMMAND, CF_ERROR, CF_PORT, CF_SECTOR_BYTES, CF_STATUS } from '../src/compactflash.js';

function pattern(seed = 0x5a) {
  return Uint8Array.from({ length: CF_SECTOR_BYTES }, (_, i) => (i * 37 + (i >> 2) * 11 + seed) & 0xff);
}

test('LAB-19: save and reload a sector through the physical data and status ports', () => {
  assert.equal(REAL_LAB_BENCHES['LAB-19'].factory, 'createLab19CompactFlashBench');
  const bench = createLab19CompactFlashBench({ sectors: 4 });
  assert.ok(bench.board instanceof BoardImpl);
  const kinds = bench.circuit.parts.map(p => p.kind);
  assert.ok(kinds.includes('compactflash8'), 'real CompactFlash device on the board');
  assert.ok(kinds.includes('mcu'), 'MCU drives /CS, /RD, /WE, address and data nets');
  assert.equal(bench.readPort(CF_PORT.STATUS_COMMAND), CF_STATUS.DRDY);
  assert.equal(bench.readPort(CF_PORT.DATA), 0xff, 'no data queued before a read command');

  const saved = pattern(0x5a);
  const wrote = bench.writeSector(2, saved);
  assert.deepEqual(wrote, { ok: true, status: CF_STATUS.DRDY, error: 0, errorText: null });
  assert.deepEqual([...bench.image().subarray(2 * 512, 3 * 512)], [...saved]);
  assert.ok(bench.image().subarray(0, 2 * 512).every(b => b === 0), 'other sectors untouched');
  assert.ok(bench.image().subarray(3 * 512).every(b => b === 0), 'neighbour sector untouched');

  const loaded = bench.readSector(2);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.status, CF_STATUS.DRDY);
  assert.equal(loaded.error, 0);
  assert.deepEqual([...loaded.data], [...saved]);

  // Reopen the captured card image on a fresh bench through the bus.
  const reopened = createLab19CompactFlashBench({ image: bench.image() });
  const again = reopened.readSector(2);
  assert.equal(again.ok, true);
  assert.deepEqual([...again.data], [...saved]);
  const other = pattern(0x11);
  assert.equal(reopened.writeSector(0, other).ok, true);
  assert.deepEqual([...reopened.readSector(0).data], [...other]);
  assert.deepEqual([...reopened.readSector(2).data], [...saved], 'existing sector preserved');
});

test('LAB-19: sector bounds, unsupported commands and argument checks leave the image untouched', () => {
  const bench = createLab19CompactFlashBench({ sectors: 4 });
  const saved = pattern(0xa5);
  assert.equal(bench.writeSector(3, saved).ok, true);
  const snapshot = bench.image();

  const outRead = bench.readSector(4);
  assert.equal(outRead.ok, false);
  assert.equal(outRead.status & CF_STATUS.ERR, CF_STATUS.ERR, 'read past sector end sets ERR');
  assert.equal(outRead.status & CF_STATUS.DRQ, 0, 'no data queued for out-of-range read');
  assert.equal(outRead.error, CF_ERROR.IDNF);
  assert.equal(outRead.errorText, 'sector out of range');
  assert.equal(bench.readPort(CF_PORT.DATA), 0xff);
  assert.deepEqual(bench.image(), snapshot, 'out-of-range read preserves image');

  const outWrite = bench.writeSector(4, saved);
  assert.equal(outWrite.ok, false);
  assert.equal(outWrite.status & CF_STATUS.ERR, CF_STATUS.ERR, 'write past sector end sets ERR');
  assert.equal(outWrite.status & CF_STATUS.DRQ, 0, 'out-of-range write requests no data');
  assert.equal(outWrite.error, CF_ERROR.IDNF);
  // Streaming a data byte to the failed command is ignored.
  for (let i = 0; i < 512; i++) bench.writePort(CF_PORT.DATA, 0xaa);
  assert.deepEqual(bench.image(), snapshot, 'out-of-range data writes are ignored');

  bench.setLba(0x010000);
  const high = bench.command(CF_COMMAND.READ_SECTORS);
  assert.equal(high & CF_STATUS.ERR, CF_STATUS.ERR, 'high LBA bits are range-checked too');
  assert.deepEqual([...bench.readSector(3).data], [...saved], 'valid sector still readable');

  bench.setLba(0);
  const unsupported = bench.command(0x7f);
  assert.equal(unsupported & CF_STATUS.ERR, CF_STATUS.ERR);
  assert.equal(bench.readPort(CF_PORT.ERROR), CF_ERROR.ABRT);
  assert.deepEqual(bench.image(), snapshot);

  assert.throws(() => createLab19CompactFlashBench({ sectors: 0 }), /sectors/);
  assert.throws(() => createLab19CompactFlashBench({ image: new Uint8Array(100) }), /multiple of 512/);
  assert.throws(() => bench.writePort(8, 0), /register/);
  assert.throws(() => bench.writePort(0, 256), /byte/);
  assert.throws(() => bench.writeSector(0, new Uint8Array(10)), /512 bytes/);
  assert.throws(() => bench.setLba(0x1000000), /LBA/);
});

test('LAB-19: a missing card or removal mid-write fails visibly and preserves the saved image', () => {
  const bench = createLab19CompactFlashBench({ sectors: 4 });
  const saved = pattern(0x23);
  assert.equal(bench.writeSector(1, saved).ok, true);
  const snapshot = bench.image();

  const ejected = bench.eject();
  assert.equal(ejected.present, false);
  assert.equal(ejected.error, 'card missing');
  assert.equal(bench.readPort(CF_PORT.STATUS_COMMAND), 0xff, 'absent card leaves status bus floating high');
  assert.equal(bench.readPort(CF_PORT.DATA), 0xff);
  const missingRead = bench.readSector(1);
  assert.equal(missingRead.ok, false);
  assert.equal(missingRead.errorText, 'card missing');
  const missingWrite = bench.writeSector(1, pattern(0x99));
  assert.equal(missingWrite.ok, false);
  assert.deepEqual(bench.image(), snapshot, 'writes to an absent card do nothing');

  const inserted = bench.insert();
  assert.equal(inserted.present, true);
  assert.equal(inserted.error, null);
  assert.equal(bench.readPort(CF_PORT.STATUS_COMMAND), CF_STATUS.DRDY);
  assert.deepEqual([...bench.readSector(1).data], [...saved], 'last saved sector survives removal');

  // Interrupt a write mid-sector: the partial buffer is discarded on eject.
  const replacement = new Uint8Array(CF_SECTOR_BYTES).fill(0x33);
  bench.setLba(1);
  assert.equal(bench.command(CF_COMMAND.WRITE_SECTORS) & CF_STATUS.DRQ, CF_STATUS.DRQ);
  for (let i = 0; i < 100; i++) bench.writePort(CF_PORT.DATA, replacement[i]);
  bench.eject();
  for (let i = 100; i < CF_SECTOR_BYTES; i++) bench.writePort(CF_PORT.DATA, replacement[i]);
  assert.deepEqual(bench.image(), snapshot, 'aborted partial write did not commit');
  bench.insert();
  assert.deepEqual([...bench.readSector(1).data], [...saved], 'saved sector intact after partial write');
  assert.equal(bench.writeSector(1, replacement).ok, true);
  assert.deepEqual([...bench.readSector(1).data], [...replacement]);
});
