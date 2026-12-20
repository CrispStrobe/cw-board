// ENG-33 · Storage qualification.
//
// Exercise the four storage adapters independently through their exposed
// interfaces. Each qualification covers the same three gates:
//   1. save a known payload and reopen it from the saved image;
//   2. report missing or malformed media instead of returning stale data;
//   3. preserve the last good image when a write is refused or interrupted.
//
// The adapters are deliberately driven directly (not through one shared
// machine) so a failure names the storage path that broke.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CassetteLoadError,
  encodeCassetteBytes,
  decodeCassetteBytes,
  encodeCassetteWav,
  decodeCassetteWav,
  encodePcmWav,
} from '../src/cassette-program.js';
import { DEFAULT_FSK, modulateFsk } from '../src/fsk-modem.js';
import { crc16Ccitt } from '../src/packet-radio.js';
import { SDCardSPI } from '../src/sdcard-spi.js';
import {
  CompactFlash8,
  CF_COMMAND,
  CF_ERROR,
  CF_PORT,
  CF_SECTOR_BYTES,
  CF_STATUS,
} from '../src/compactflash.js';
import {
  UPD765,
  DOR,
  MSR,
  ST0,
  ST1,
  ST2,
  ST3,
  GEOMETRIES,
  chsToLba,
  imageSize,
} from '../src/upd765.js';

// ── cassette FSK / PCM WAV ───────────────────────────────────────────────

const TAPE_PROGRAM = new Uint8Array([
  0x3e, 0xa5,             // LD A,$A5
  0x32, 0x00, 0x40,       // LD ($4000),A
  0x3c,                   // INC A
  0x32, 0x01, 0x40,       // LD ($4001),A
  0x76,                   // HALT
]);
const TAPE_LOAD = 0x2000;
const TAPE_FRAME = [
  0x43, 0x41, 0x53, 0x53, // "CASS"
  TAPE_PROGRAM.length & 0xff, TAPE_PROGRAM.length >> 8,
  TAPE_LOAD & 0xff, TAPE_LOAD >> 8,
  ...TAPE_PROGRAM,
];
const TAPE_CRC = crc16Ccitt(TAPE_FRAME);

function bytesToFsk(bits) {
  return modulateFsk(bits, DEFAULT_FSK);
}

test('ENG-33 cassette: FSK/WAV save-and-reopen, malformed media and refused save', () => {
  // 1. Save/reopen through both the raw FSK interface and its WAV wrapper.
  const fsk = encodeCassetteBytes(TAPE_PROGRAM, { loadAddress: TAPE_LOAD });
  const fromFsk = decodeCassetteBytes(fsk);
  assert.equal(fromFsk.magic, 'CASS');
  assert.equal(fromFsk.loadAddress, TAPE_LOAD);
  assert.equal(fromFsk.crc, TAPE_CRC);
  assert.deepEqual([...fromFsk.bytes], [...TAPE_PROGRAM]);

  const wav = encodeCassetteWav(TAPE_PROGRAM, { loadAddress: TAPE_LOAD });
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE');
  const reopened = decodeCassetteWav(wav.slice());
  assert.equal(reopened.loadAddress, TAPE_LOAD);
  assert.deepEqual([...reopened.bytes], [...TAPE_PROGRAM],
    'reopened WAV carries the exact saved program');

  // 2. Missing, malformed-header, wrong-rate and bad-checksum media fail.
  assert.throws(() => decodeCassetteWav(new Uint8Array(0)), /truncated WAV file/);
  assert.throws(() => decodeCassetteWav(new Uint8Array(20)), /truncated WAV file/);
  const wrongRate = encodePcmWav(fsk, 44_100);
  assert.throws(
    () => decodeCassetteWav(wrongRate),
    (error) => error instanceof CassetteLoadError
      && /WAV sample rate does not match/.test(error.message),
  );
  const badCrcBytes = [...TAPE_FRAME, (TAPE_CRC >> 8) & 0xff, TAPE_CRC & 0xff];
  badCrcBytes[badCrcBytes.length - 1] ^= 0xff; // damage the stored CRC
  const badCrcBits = [];
  for (const byte of badCrcBytes) {
    for (let bit = 0; bit < 8; bit++) badCrcBits.push((byte >> bit) & 1);
  }
  const badCrcWav = encodePcmWav(bytesToFsk(badCrcBits), DEFAULT_FSK.sampleRate);
  assert.throws(
    () => decodeCassetteWav(badCrcWav),
    (error) => error instanceof CassetteLoadError
      && /cassette checksum mismatch/.test(error.message),
  );

  // 3. A refused save (invalid payload or load address) leaves the already
  // recorded WAV bytes untouched.
  const savedRecording = wav.slice();
  assert.throws(
    () => encodeCassetteWav([...TAPE_PROGRAM, 0x100], { loadAddress: TAPE_LOAD }),
    /integers 0\.\.255/,
  );
  assert.throws(
    () => encodeCassetteBytes(TAPE_PROGRAM, { loadAddress: 0x10000 }),
    /loadAddress/,
  );
  assert.deepEqual([...savedRecording], [...wav],
    'refused save preserves the original recording image');
});

// ── SPI SD card ──────────────────────────────────────────────────────────

const SD_PINS = { cs: 0, sck: 1, mosi: 2, miso: 3 };

function sdImage(blocks = 3) {
  const image = new Uint8Array(blocks * 512);
  for (let b = 0; b < blocks; b++) {
    for (let i = 0; i < 512; i++) image[b * 512 + i] = (b * 29 + i * 5 + 7) & 0xff;
  }
  return image;
}

function sdBlock(image, n) {
  return image.slice(n * 512, (n + 1) * 512);
}

/** Direct pin-level SPI master over the SDCardSPI exposed wire interface. */
function spiMaster(card) {
  let miso = 1;
  card.onMiso = (level) => { miso = level; };
  const set = (bit, level) => card.pinChange(bit, level ? 1 : 0);
  let selected = false;
  const spi = {
    select() {
      if (!selected) { set(SD_PINS.cs, 0); selected = true; }
      return spi;
    },
    deselect() {
      if (selected) { set(SD_PINS.cs, 1); selected = false; }
      return spi;
    },
    xfer(out) {
      let inByte = 0;
      for (let i = 7; i >= 0; i--) {
        set(SD_PINS.mosi, (out >> i) & 1);
        set(SD_PINS.sck, 1);
        inByte = (inByte << 1) | miso;
        set(SD_PINS.sck, 0);
      }
      return inByte;
    },
    cmd(n, arg) {
      spi.xfer(0xff);
      spi.xfer(0x40 | n);
      spi.xfer((arg >>> 24) & 0xff);
      spi.xfer((arg >>> 16) & 0xff);
      spi.xfer((arg >>> 8) & 0xff);
      spi.xfer(arg & 0xff);
      spi.xfer(n === 0 ? 0x95 : n === 8 ? 0x87 : 0x01);
      for (let i = 0; i < 8; i++) {
        const r = spi.xfer(0xff);
        if (r !== 0xff) return r;
      }
      return 0xff;
    },
    init() {
      assert.equal(spi.cmd(0, 0), 0x01, 'CMD0 idle');
      assert.equal(spi.cmd(8, 0x1aa), 0x01, 'CMD8 R1');
      assert.deepEqual(
        [spi.xfer(0xff), spi.xfer(0xff), spi.xfer(0xff), spi.xfer(0xff)],
        [0x00, 0x00, 0x01, 0xaa], 'CMD8 echo',
      );
      assert.equal(spi.cmd(55, 0), 0x01, 'CMD55 idle');
      assert.equal(spi.cmd(41, 0x40000000), 0x01, 'ACMD41 first still idle');
      assert.equal(spi.cmd(55, 0), 0x01, 'CMD55 still idle');
      assert.equal(spi.cmd(41, 0x40000000), 0x00, 'ACMD41 ready');
      return spi;
    },
    readBlock(n) {
      const r1 = spi.cmd(17, n);
      if (r1 !== 0x00) return { ok: false, r1, data: null, error: `CMD17 R1=${r1.toString(16)}` };
      let token = 0xff;
      for (let i = 0; i < 16 && token === 0xff; i++) token = spi.xfer(0xff);
      if (token !== 0xfe) return { ok: false, r1, data: null, error: `token=${token.toString(16)}` };
      const data = new Uint8Array(512);
      for (let i = 0; i < 512; i++) data[i] = spi.xfer(0xff);
      spi.xfer(0xff);
      spi.xfer(0xff);
      return { ok: true, r1, data, error: null };
    },
    writeBlock(n, bytes) {
      assert.equal(bytes.length, 512);
      const r1 = spi.cmd(24, n);
      if (r1 !== 0x00) return { ok: false, r1, responses: [], error: `CMD24 R1=${r1.toString(16)}` };
      spi.xfer(0xfe);
      for (const byte of bytes) spi.xfer(byte);
      spi.xfer(0xff);
      spi.xfer(0xff);
      const responses = [];
      for (let i = 0; i < 12; i++) {
        const r = spi.xfer(0xff);
        responses.push(r);
        if (responses.includes(0x05) && responses.includes(0x00)) break;
      }
      const ok = responses.includes(0x05) && responses.includes(0x00);
      return { ok, r1, responses, error: ok ? null : `responses=${responses.join(',')}` };
    },
  };
  return spi;
}

function sdRig(image = sdImage()) {
  const card = new SDCardSPI(SD_PINS);
  card.setImage(image.slice());
  const spi = spiMaster(card).select().init();
  return { card, spi };
}

test('ENG-33 SD: block save/reopen, missing card and refused write preserve image', () => {
  const original = sdImage();
  const { card, spi } = sdRig(original);

  // 1. Save a replacement block through SPI and reopen it on a fresh card.
  const replacement = Uint8Array.from({ length: 512 }, (_, i) => (0x3c ^ (i * 11)) & 0xff);
  replacement[0] = 0x00;
  replacement[511] = 0xff;
  const wrote = spi.writeBlock(1, replacement);
  assert.equal(wrote.ok, true, wrote.error);
  assert.deepEqual([...sdBlock(card.image, 1)], [...replacement]);
  assert.deepEqual([...sdBlock(card.image, 2)], [...sdBlock(original, 2)],
    'neighbour block untouched by save');
  spi.deselect();

  const reopened = sdRig(card.image);
  const got = reopened.spi.readBlock(1);
  assert.equal(got.ok, true, got.error);
  assert.deepEqual([...got.data], [...replacement]);
  const neighbour = reopened.spi.readBlock(2);
  assert.deepEqual([...neighbour.data], [...sdBlock(original, 2)]);
  reopened.spi.deselect();

  // 2. A removed card is visibly missing: commands time out with $FF.
  const removalCard = new SDCardSPI(SD_PINS);
  removalCard.setImage(original.slice());
  const missingSpi = spiMaster(removalCard).select().init();
  removalCard.eject();
  assert.equal(removalCard.present, false);
  assert.equal(removalCard.error, 'card removed');
  const missingRead = missingSpi.readBlock(1);
  assert.equal(missingRead.ok, false, 'missing card cannot answer CMD17');
  assert.equal(missingRead.r1, 0xff, 'missing card leaves MISO idle high');
  // Illegal commands are reported as R1=04 after reinsert.
  removalCard.insert();
  missingSpi.deselect();
  missingSpi.select().init();
  assert.equal(missingSpi.cmd(63, 0), 0x04, 'unsupported command reports illegal command');

  // 3. Out-of-range write and removal during a partial write both refuse
  // without modifying the saved image.
  reopened.spi.select().init();
  const snapshot = reopened.card.image.slice();
  const outOfRange = reopened.spi.writeBlock(99, new Uint8Array(512).fill(0xaa));
  assert.equal(outOfRange.ok, false);
  assert.equal(outOfRange.r1, 0x20, 'CMD24 outside the image reports address error');
  assert.deepEqual([...reopened.card.image], [...snapshot]);

  assert.equal(reopened.spi.cmd(24, 0), 0x00, 'CMD24 accepted for partial write');
  reopened.spi.xfer(0xfe);
  for (let i = 0; i < 64; i++) reopened.spi.xfer(0xaa);
  reopened.card.eject();
  assert.equal(reopened.card.ejectedDuringTransfer, true);
  for (let i = 64; i < 512; i++) reopened.spi.xfer(0xaa);
  reopened.spi.xfer(0xff);
  reopened.spi.xfer(0xff);
  assert.deepEqual([...reopened.card.image], [...snapshot],
    'interrupted partial write preserves the last saved image');
  reopened.spi.deselect();
  reopened.card.insert();
  const recovered = spiMaster(reopened.card).select().init();
  assert.deepEqual([...recovered.readBlock(0).data], [...sdBlock(original, 0)]);
});

// ── 8-bit CompactFlash ───────────────────────────────────────────────────

function cfSetLba(card, lba) {
  card.writePort(CF_PORT.LBA0, lba & 0xff);
  card.writePort(CF_PORT.LBA1, (lba >> 8) & 0xff);
  card.writePort(CF_PORT.LBA2, (lba >> 16) & 0xff);
}

function cfWriteSector(card, lba, bytes) {
  assert.equal(bytes.length, CF_SECTOR_BYTES);
  cfSetLba(card, lba);
  card.writeCommandPort(CF_COMMAND.WRITE_SECTORS);
  let status = card.readStatusPort();
  assert.equal(status & CF_STATUS.ERR, 0, 'write command accepted');
  assert.equal(status & CF_STATUS.DRQ, CF_STATUS.DRQ);
  for (const byte of bytes) card.writeDataPort(byte);
  status = card.readStatusPort();
  assert.equal(status & CF_STATUS.DRQ, 0, 'write buffer drained');
  assert.equal(status & CF_STATUS.ERR, 0, 'write completed without error');
}

function cfReadSector(card, lba) {
  cfSetLba(card, lba);
  card.writeCommandPort(CF_COMMAND.READ_SECTORS);
  let status = card.readStatusPort();
  assert.equal(status & CF_STATUS.ERR, 0, 'read command accepted');
  assert.equal(status & CF_STATUS.DRQ, CF_STATUS.DRQ);
  const bytes = new Uint8Array(CF_SECTOR_BYTES);
  for (let i = 0; i < bytes.length; i++) bytes[i] = card.readDataPort();
  status = card.readStatusPort();
  assert.equal(status & CF_STATUS.ERR, 0, 'read completed without error');
  assert.equal(status & CF_STATUS.DRDY, CF_STATUS.DRDY);
  return bytes;
}

test('ENG-33 CompactFlash: sector save/reopen, malformed/missing card and refused write', () => {
  const card = new CompactFlash8({ sectors: 4 });
  const payload = Uint8Array.from({ length: CF_SECTOR_BYTES },
    (_, i) => (i * 37 + (i >> 2) * 11 + 0x5a) & 0xff);

  // 1. Save a sector and reopen the captured image on a fresh card.
  cfWriteSector(card, 2, payload);
  assert.deepEqual([...cfReadSector(card, 2)], [...payload]);
  const reopened = new CompactFlash8({ image: card.image.slice() });
  assert.deepEqual([...cfReadSector(reopened, 2)], [...payload]);
  assert.ok(reopened.image.subarray(0, 2 * 512).every((b) => b === 0),
    'neighbour sectors remain untouched');

  // 2. Malformed images/bounds/commands and missing media report errors.
  assert.throws(() => new CompactFlash8({ image: new Uint8Array(100) }),
    /multiple of 512/);
  const snapshot = reopened.image.slice();
  cfSetLba(reopened, 4);
  reopened.writeCommandPort(CF_COMMAND.READ_SECTORS);
  assert.equal(reopened.readStatusPort() & CF_STATUS.ERR, CF_STATUS.ERR);
  assert.equal(reopened.readPort(CF_PORT.ERROR), CF_ERROR.IDNF);
  assert.equal(reopened.error, 'sector out of range');
  assert.equal(reopened.readDataPort(), 0xff, 'out-of-range read queues no data');
  reopened.writeCommandPort(0x7f);
  assert.equal(reopened.readPort(CF_PORT.ERROR), CF_ERROR.ABRT);
  assert.deepEqual([...reopened.image], [...snapshot]);

  reopened.eject();
  assert.equal(reopened.present, false);
  assert.equal(reopened.error, 'card missing');
  assert.equal(reopened.readStatusPort(), 0xff, 'missing card leaves status floating high');
  assert.equal(reopened.readDataPort(), 0xff);
  reopened.insert();
  assert.deepEqual([...cfReadSector(reopened, 2)], [...payload],
    'reinserted card retains the saved payload');

  // 3. Out-of-range writes and mid-sector removal preserve the saved image.
  const guarded = reopened.image.slice();
  cfSetLba(reopened, 4);
  reopened.writeCommandPort(CF_COMMAND.WRITE_SECTORS);
  assert.equal(reopened.readStatusPort() & CF_STATUS.ERR, CF_STATUS.ERR);
  assert.equal(reopened.readPort(CF_PORT.ERROR), CF_ERROR.IDNF);
  for (let i = 0; i < CF_SECTOR_BYTES; i++) reopened.writeDataPort(0xaa);
  assert.deepEqual([...reopened.image], [...guarded]);

  const replacement = new Uint8Array(CF_SECTOR_BYTES).fill(0x33);
  cfSetLba(reopened, 2);
  reopened.writeCommandPort(CF_COMMAND.WRITE_SECTORS);
  assert.equal(reopened.readStatusPort() & CF_STATUS.DRQ, CF_STATUS.DRQ);
  for (let i = 0; i < 100; i++) reopened.writeDataPort(replacement[i]);
  reopened.eject();
  for (let i = 100; i < CF_SECTOR_BYTES; i++) reopened.writeDataPort(replacement[i]);
  assert.deepEqual([...reopened.image], [...guarded],
    'partial write discarded on removal preserves the last image');
  reopened.insert();
  assert.deepEqual([...cfReadSector(reopened, 2)], [...payload]);
});

// ── uPD765A floppy controller ────────────────────────────────────────────

const FDC_GEOM = GEOMETRIES['360k'];
const FDC_CMD = {
  READ_DATA: 0x46,
  WRITE_DATA: 0x45,
  SEEK: 0x0f,
  SENSE_INT: 0x08,
};

function floppyImage() {
  const image = new Uint8Array(imageSize(FDC_GEOM));
  for (let lba = 0; lba * 512 < image.length; lba++) {
    for (let i = 0; i < 512; i++) image[lba * 512 + i] = (lba * 7 + i + 3) & 0xff;
  }
  return image;
}

function floppyRig({ image = floppyImage(), writeProtect = false } = {}) {
  let dmaLeft = 0;
  let dmaIn = [];
  let dmaOut = [];
  let dmaBytes = 0;
  let fdc;
  fdc = new UPD765({
    onDmaRequest(dir, byte) {
      if (dmaLeft <= 0) { fdc.terminalCount(); return false; }
      let reply = true;
      if (dir === 'write') dmaOut.push(byte);
      else reply = dmaIn.length ? dmaIn.shift() : 0;
      dmaBytes++;
      dmaLeft--;
      if (dmaLeft === 0) fdc.terminalCount();
      return reply;
    },
  });
  if (image) {
    fdc.insert(0, image, FDC_GEOM);
    fdc.setWriteProtect(0, writeProtect);
  }
  fdc.write(2, DOR.NRESET | DOR.DMAEN | 0x10); // drive 0 selected, motor 0 on
  for (let i = 0; i < 4; i++) floppyExchange(fdc, [FDC_CMD.SENSE_INT]);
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
      floppySeek(fdc, c, h);
      dmaIn = Array.from(bytes);
      arm(512);
      floppyCommand(fdc, [FDC_CMD.WRITE_DATA, h ? 0x04 : 0x00, c, h, r,
        2, FDC_GEOM.sectors, 0x2a, 0xff]);
      return floppyResult(fdc);
    },
    readSector(c, h, r) {
      floppySeek(fdc, c, h);
      const out = arm(512);
      floppyCommand(fdc, [FDC_CMD.READ_DATA, h ? 0x04 : 0x00, c, h, r,
        2, FDC_GEOM.sectors, 0x2a, 0xff]);
      return { bytes: out.slice(), result: floppyResult(fdc), moved: dmaBytes };
    },
    readResult(c, h, r) {
      floppySeek(fdc, c, h);
      arm(512);
      floppyCommand(fdc, [FDC_CMD.READ_DATA, h ? 0x04 : 0x00, c, h, r,
        2, FDC_GEOM.sectors, 0x2a, 0xff]);
      return { moved: dmaBytes, result: floppyResult(fdc) };
    },
  };
}

function floppyCommand(fdc, bytes) {
  for (const byte of bytes) {
    const msr = fdc.read(4);
    assert.equal(msr & MSR.RQM, MSR.RQM, 'RQM before command byte');
    assert.equal(msr & MSR.DIO, 0, 'DIO says CPU-to-FDC');
    fdc.write(5, byte);
  }
}

function floppyResult(fdc) {
  const out = [];
  for (let guard = 0; guard < 32; guard++) {
    const msr = fdc.read(4);
    if ((msr & (MSR.RQM | MSR.DIO)) !== (MSR.RQM | MSR.DIO)) break;
    out.push(fdc.read(5));
  }
  return out;
}

function floppyExchange(fdc, bytes) {
  floppyCommand(fdc, bytes);
  return floppyResult(fdc);
}

function floppySeek(fdc, cylinder, head = 0) {
  floppyCommand(fdc, [FDC_CMD.SEEK, head ? 0x04 : 0x00, cylinder]);
  return floppyExchange(fdc, [FDC_CMD.SENSE_INT]);
}

function fdcLba(c, h, r) {
  return chsToLba(FDC_GEOM, c, h, r);
}

test('ENG-33 floppy: sector save/reopen, malformed/missing media and refused write', () => {
  const rig = floppyRig();
  const { c, h, r } = { c: 2, h: 1, r: 5 };
  const offset = fdcLba(c, h, r) * 512;

  // 1. Read a known sector, write a scratch copy, remount and reopen it.
  const original = rig.readSector(c, h, r);
  assert.equal(original.moved, 512);
  assert.equal(original.result[0] & ST0.IC_MASK, ST0.IC_NORMAL);
  const expectedOriginal = Array.from({ length: 512 },
    (_, i) => (fdcLba(c, h, r) * 7 + i + 3) & 0xff);
  assert.deepEqual(original.bytes, expectedOriginal);

  const scratch = Array.from({ length: 512 }, (_, i) => (0xa5 ^ (i * 5)) & 0xff);
  const written = rig.writeSector(c, h, r, scratch);
  assert.equal(written[0] & ST0.IC_MASK, ST0.IC_NORMAL);
  assert.deepEqual(Array.from(rig.image.subarray(offset, offset + 512)), scratch);
  const remounted = floppyRig({ image: rig.image.slice() });
  const reopened = remounted.readSector(c, h, r);
  assert.deepEqual(reopened.bytes, scratch, 'scratch sector survives remount');
  const neighbour = remounted.readSector(c, h, r + 1);
  assert.deepEqual(neighbour.bytes, Array.from({ length: 512 },
    (_, i) => (fdcLba(c, h, r + 1) * 7 + i + 3) & 0xff),
  'neighbour sector unchanged after remount');

  // 2. Malformed geometry, invalid track and missing/ejected media report errors.
  const unformatted = new UPD765();
  assert.throws(() => unformatted.insert(0, new Uint8Array(100)),
    /cannot infer a geometry/);
  const invalidTrack = floppyRig();
  const badSeek = floppySeek(invalidTrack.fdc, 45, 0);
  assert.equal(badSeek[0] & ST0.IC_MASK, ST0.IC_ABNORMAL);
  const badRead = invalidTrack.readResult(45, 0, 1);
  assert.equal(badRead.moved, 0, 'invalid-track read transfers no bytes');
  assert.equal(badRead.result[1] & ST1.ND, ST1.ND);
  assert.equal(badRead.result[2] & ST2.WC, ST2.WC);

  const missing = floppyRig({ image: null });
  const missingRead = missing.readResult(0, 0, 1);
  assert.equal(missingRead.moved, 0);
  assert.equal(missingRead.result[0] & ST0.NR, ST0.NR, 'empty drive reports not ready');
  assert.equal(missingRead.result[1] & ST1.MA, ST1.MA);
  const ejected = floppyRig();
  ejected.fdc.eject(0);
  const ejectedRead = ejected.readResult(0, 0, 1);
  assert.equal(ejectedRead.moved, 0);
  assert.equal(ejectedRead.result[0] & ST0.NR, ST0.NR);

  // 3. Write-protected write returns an error and preserves the saved image.
  const protectedRig = floppyRig({ writeProtect: true });
  const before = protectedRig.image.slice();
  const refused = protectedRig.writeSector(1, 0, 2, new Array(512).fill(0x77));
  assert.equal(refused[0] & ST0.IC_MASK, ST0.IC_ABNORMAL);
  assert.equal(refused[1] & ST1.NW, ST1.NW, 'ST1 reports not-writable');
  assert.deepEqual([...protectedRig.image], [...before],
    'write-protected write preserves the original image');
  const driveStatus = floppyExchange(protectedRig.fdc, [0x04, 0x00]);
  assert.equal(driveStatus[0] & ST3.WP, ST3.WP, 'sense drive status reports write protect');
});
