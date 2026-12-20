// LAB-17: cassette recorder and loader after LAB-14. Encode a small Z80
// program into FSK pulses, save it as a PCM WAV, replay/decode it, execute
// the recovered bytes on a Z80 machine, and verify truncated recordings fail
// with a load error instead of loading a partial program.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    CassetteLoadError,
    encodeCassetteBytes,
    decodeCassetteBytes,
    encodeCassetteWav,
    decodeCassetteWav,
    encodePcmWav,
    decodePcmWav,
} from '../src/cassette-program.js';
import { DEFAULT_FSK } from '../src/fsk-modem.js';
import { crc16Ccitt } from '../src/packet-radio.js';
import { Z80Machine } from '../src/z80-machine.js';

// LD A,$5A; LD ($3000),A; INC A; LD ($3001),A; HALT
const PROGRAM = new Uint8Array([
    0x3e, 0x5a,
    0x32, 0x00, 0x30,
    0x3c,
    0x32, 0x01, 0x30,
    0x76,
]);
const LOAD_ADDRESS = 0x2000;

test('LAB-17: save a program as FSK cassette WAV, replay it, and execute the recovered bytes', () => {
    const samples = encodeCassetteBytes(PROGRAM, { loadAddress: LOAD_ADDRESS });
    assert.ok(samples.length >= PROGRAM.length * 8 * 480, 'pulses span program symbols');
    const direct = decodeCassetteBytes(samples);
    assert.equal(direct.magic, 'CASS');
    assert.equal(direct.loadAddress, LOAD_ADDRESS);
    assert.equal(direct.length, PROGRAM.length);
    assert.deepEqual([...direct.bytes], [...PROGRAM]);
    assert.equal(direct.crc, crc16Ccitt([
        0x43, 0x41, 0x53, 0x53,
        PROGRAM.length & 0xff, (PROGRAM.length >> 8) & 0xff,
        LOAD_ADDRESS & 0xff, (LOAD_ADDRESS >> 8) & 0xff,
        ...PROGRAM,
    ]));

    const wav = encodeCassetteWav(PROGRAM, { loadAddress: LOAD_ADDRESS });
    assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF');
    assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE');
    const pcm = decodePcmWav(wav);
    assert.equal(pcm.sampleRate, DEFAULT_FSK.sampleRate);
    assert.equal(pcm.samples.length, samples.length);

    const dir = mkdtempSync(join(tmpdir(), 'lab17-cassette-'));
    try {
        const path = join(dir, 'program.wav');
        writeFileSync(path, wav);
        const replayed = decodeCassetteWav(new Uint8Array(readFileSync(path)));
        assert.equal(replayed.loadAddress, LOAD_ADDRESS);
        assert.deepEqual([...replayed.bytes], [...PROGRAM]);

        // Execute the recovered bytes on a Z80 with all-RAM memory.
        const machine = new Z80Machine({
            clockHz: 1_000_000,
            regions: [{ kind: 'ram', start: 0, end: 0xffff }],
            ports: [],
        });
        machine.mem.set(replayed.bytes, replayed.loadAddress);
        machine.cpu.pc = replayed.loadAddress;
        let steps = 0;
        while (!machine.cpu.halted && steps < 100) {
            machine.step();
            steps++;
        }
        assert.equal(machine.cpu.halted, true, 'recovered program executed to HALT');
        assert.equal(machine.mem[0x3000], 0x5a, 'first store from recovered code');
        assert.equal(machine.mem[0x3001], 0x5b, 'increment and second store');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('LAB-17: truncated cassette recordings reject the load instead of executing partial bytes', () => {
    const samples = encodeCassetteBytes(PROGRAM, { loadAddress: LOAD_ADDRESS });
    const symbolsPerByte = 8 * Math.round(DEFAULT_FSK.sampleRate / DEFAULT_FSK.baud);
    // Cut one full byte (the final CRC byte) but keep a well-formed WAV header.
    const truncatedSamples = samples.slice(0, samples.length - symbolsPerByte);
    const truncatedWav = encodePcmWav(truncatedSamples, DEFAULT_FSK.sampleRate);
    assert.throws(
        () => decodeCassetteWav(truncatedWav),
        (error) => error instanceof CassetteLoadError && /truncated cassette program/.test(error.message),
    );
    // Mid-symbol cut also fails; audio header truncation is rejected as WAV damage.
    const midSymbol = samples.slice(0, samples.length - symbolsPerByte - 120);
    assert.throws(
        () => decodeCassetteWav(encodePcmWav(midSymbol, DEFAULT_FSK.sampleRate)),
        (error) => error instanceof CassetteLoadError && /truncated cassette program/.test(error.message),
    );
    const wav = encodeCassetteWav(PROGRAM, { loadAddress: LOAD_ADDRESS });
    assert.throws(() => decodeCassetteWav(wav.slice(0, wav.length - 100)), /truncated WAV/);
    assert.throws(() => encodeCassetteBytes([256]), /integers 0..255/);
    assert.throws(() => encodeCassetteBytes(PROGRAM, { loadAddress: 0x10000 }), /loadAddress/);
    assert.throws(() => decodePcmWav(new Uint8Array(10)), /truncated WAV/);
});
