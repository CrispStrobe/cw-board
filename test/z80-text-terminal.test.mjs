// ENG-12 / Z80-01 — the Z80 text terminal with MC6845, shared RAM and PS/2 capture.
//
// The Searle-shape bench gains an MC6845 at ports $00/$01 (address/data),
// with its framebuffer as a live view of system RAM at $F000 (the stated
// approximation: the CRTC generates scan addresses; MA/RA pins are not
// wired), an original public-domain FUNSCII font, and a 74HC244 IN buffer at
// ports $40-$7F carrying the PS/2 keyboard's parallel byte. Serial stays at
// $80/$81. An original reset program programs 40 columns and shows A; a
// scanned key lands in RAM and replaces the screen glyph.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractZ80Machine } from '../src/z80-extract.js';
import { Z80Machine } from '../src/z80-machine.js';
import { FUNSCII } from '../src/funscii-font.js';
import { PS2Keyboard, PS2Capture, SCAN_CODES } from '../src/ps2.js';
import { createZ80Adapter } from '../src/z80-adapter.js';
import { createDebugTarget } from '../src/debug-target-factory.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ancestorCandidates } from './helpers/sibling-checkout.mjs';

// The CRTC renderer reads glyph bytes MSB-left; FUNSCII is LSB-left.
const FONT = Uint8Array.from(FUNSCII, (byte) => {
    let reversed = 0;
    for (let bit = 0; bit < 8; bit++) reversed |= ((byte >> bit) & 1) << (7 - bit);
    return reversed;
});

function textTerminalCircuit() {
    const parts = [
        { id: 'cpu1', kind: 'z80' },
        { id: 'rom1', kind: '28c256' },
        { id: 'ram1', kind: '62256' },
        { id: 'acia1', kind: 'mc6850' },
        { id: 'crtc1', kind: 'mc6845', params: { vramAt: 0xf000 } },
        { id: 'buf1', kind: '74hc244' },
        { id: 'kbd1', kind: 'ps2' },
        { id: 'glue1', kind: '74hc00' },
        { id: 'glue2', kind: '74hc00' },
        { id: 'glue3', kind: '74hc00' },
        { id: 'glue4', kind: '74hc00' },
        { id: 'gnd1', kind: 'gnd' },
    ];
    const wires = [];
    const w = (f, ft, t, tt) => wires.push({ from: f, fromTerminal: ft, to: t, toTerminal: tt });
    for (let i = 0; i <= 14; i++) {
        w('cpu1', `a${i}`, 'rom1', `a${i}`);
        w('cpu1', `a${i}`, 'ram1', `a${i}`);
    }
    for (let i = 0; i < 8; i++) {
        w('cpu1', `d${i}`, 'rom1', `d${i}`);
        w('cpu1', `d${i}`, 'ram1', `d${i}`);
        w('cpu1', `d${i}`, 'acia1', `d${i}`);
        w('cpu1', `d${i}`, 'crtc1', `d${i}`);
    }
    // Memory: ROM $0000-$7FFF, RAM $8000-$FFFF.
    w('cpu1', 'mreqb', 'glue1', '1a'); w('cpu1', 'mreqb', 'glue1', '1b');
    w('cpu1', 'a15', 'glue1', '2a'); w('cpu1', 'a15', 'glue1', '2b');
    w('glue1', '1y', 'glue1', '3a'); w('glue1', '2y', 'glue1', '3b');
    w('glue1', '3y', 'rom1', 'ceb');
    w('glue1', '1y', 'glue1', '4a'); w('cpu1', 'a15', 'glue1', '4b');
    w('glue1', '4y', 'ram1', 'csb');
    // ACIA at $80-$FF: cs0 = ~IORQ, cs1 = A7, /CS2 = ground, RS = A0.
    w('cpu1', 'iorqb', 'glue2', '1a'); w('cpu1', 'iorqb', 'glue2', '1b');
    w('glue2', '1y', 'acia1', 'cs0');
    w('cpu1', 'a7', 'acia1', 'cs1');
    w('gnd1', 'gnd', 'acia1', 'cs2b');
    w('cpu1', 'a0', 'acia1', 'rs');
    // glue3: ~IORQ, ~A7, then both = ~IORQ & ~A7.
    w('cpu1', 'iorqb', 'glue3', '1a'); w('cpu1', 'iorqb', 'glue3', '1b'); // ~IORQ
    w('cpu1', 'a7', 'glue3', '2a'); w('cpu1', 'a7', 'glue3', '2b');       // ~A7
    w('glue3', '1y', 'glue3', '3a'); w('glue3', '2y', 'glue3', '3b');      // NAND(~IORQ,~A7)
    w('glue3', '3y', 'glue3', '4a'); w('glue3', '3y', 'glue3', '4b');      // ~IORQ & ~A7
    // glue4: ~A6; CRTC csb low for ports $00-$3F (A7=0,A6=0); buffer /OE low
    // for ports $40-$7F (A7=0,A6=1).
    w('cpu1', 'a6', 'glue4', '1a'); w('cpu1', 'a6', 'glue4', '1b');
    w('glue3', '4y', 'glue4', '2a'); w('glue4', '1y', 'glue4', '2b');
    w('glue4', '2y', 'crtc1', 'csb');
    w('cpu1', 'a0', 'crtc1', 'rsb');
    w('glue3', '4y', 'glue4', '3a'); w('cpu1', 'a6', 'glue4', '3b');
    w('glue4', '3y', 'buf1', '1oeb');
    w('glue4', '3y', 'buf1', '2oeb');
    w('buf1', '1y0', 'cpu1', 'd0'); w('buf1', '1y1', 'cpu1', 'd1');
    w('buf1', '1y2', 'cpu1', 'd2'); w('buf1', '1y3', 'cpu1', 'd3');
    w('buf1', '2y0', 'cpu1', 'd4'); w('buf1', '2y1', 'cpu1', 'd5');
    w('buf1', '2y2', 'cpu1', 'd6'); w('buf1', '2y3', 'cpu1', 'd7');
    // PS/2 capture byte on the buffer A-inputs.
    for (let i = 0; i < 4; i++) w('kbd1', `d${i}`, 'buf1', `1a${i}`);
    for (let i = 0; i < 4; i++) w('kbd1', `d${i + 4}`, 'buf1', `2a${i}`);
    return { parts, wires };
}

function terminalRom() {
    const rom = new Uint8Array(0x8000);
    let p = 0;
    const emit = (...b) => { for (const x of b) rom[p++] = x & 0xff; };
    const ldA = (v) => emit(0x3e, v);
    const out = (port) => emit(0xd3, port);
    const sta = (addr) => emit(0x32, addr & 0xff, addr >> 8);
    const crtc = (reg, val) => { ldA(reg); out(0x00); ldA(val); out(0x01); };
    // 40 columns, 25 rows, 8 scan lines; cursor off; horizontal total 49.
    crtc(0, 49); crtc(1, 40); crtc(6, 25); crtc(9, 7); crtc(10, 0x20);
    // Write 'A' to shared screen RAM at $F000.
    ldA(0x41); sta(0xf000);
    // Serial still works: emit 'K' through the ACIA data register at $81.
    ldA(0x4b); out(0x81);
    // Poll the PS/2 IN buffer at $40; when a key arrives save it in RAM
    // at $F001 and write it to the screen cell at $F000.
    const loop = 0x0000 + p;
    emit(0xdb, 0x40);                       // IN A,($40)
    emit(0xb7);                             // OR A
    emit(0x28, 0);                          // JR Z, loop (patched below)
    const jrAt = p - 1;
    sta(0xf001);
    sta(0xf000);
    emit(0x76);                             // HALT
    rom[jrAt] = (loop - (jrAt + 1)) & 0xff;
    return rom;
}

function terminalMachine(circuit) {
    const r = extractZ80Machine(circuit);
    assert.ok(r.ok, r.reasons.join('; '));
    const crtc = r.ports.find((p) => p.kind === 'crtc');
    crtc.charset = FONT;
    const serial = [];
    const m = new Z80Machine({ clockHz: 1_000_000, regions: r.regions, ports: r.ports }, {
        onSerial: (b) => serial.push(b),
    });
    m.load(terminalRom(), 0);
    m.cpu.pc = 0;
    m.cpu.sp = 0xff00;
    m.chips.buf1.read = () => 0;            // no capture delivered yet
    m.serial = serial;
    return { m, r };
}

test('ENG-12/ENG-01 decode extracts CRTC at $00, PS/2 buffer at $40 and ACIA at $80', () => {
    const r = extractZ80Machine(textTerminalCircuit());
    assert.ok(r.ok, r.reasons.join('; '));
    assert.deepEqual(r.regions, [
        { kind: 'rom', start: 0x0000, end: 0x7fff },
        { kind: 'ram', start: 0x8000, end: 0xffff },
    ]);
    assert.deepEqual(r.ports.find((p) => p.name === 'crtc1'),
        { kind: 'crtc', name: 'crtc1', at: 0x00, vramAt: 0xf000,
            selectMask: '0'.repeat(48) + 'f'.repeat(16) });
    assert.equal(r.ports.find((p) => p.name === 'buf1').kind, 'buffer');
    assert.deepEqual(r.ports.find((p) => p.name === 'acia1'),
        { kind: 'acia6850', name: 'acia1', at: 0x80,
            selectMask: 'f'.repeat(32) + '0'.repeat(32) });
    assert.deepEqual(r.peripherals.find((p) => p.kind === 'ps2'),
        { kind: 'ps2', name: 'kbd1', buffer: 'buf1' });
    assert.ok(r.notes.some((n) => /framebuffer is system RAM at \$F000/.test(n)),
        'shared-RAM rendering approximation is stated in the extraction notes');
});

test('the Z80 programs 40 columns, paints A at $F000 and keeps serial alive', () => {
    const { m } = terminalMachine(textTerminalCircuit());
    m.advanceToMs(5);
    const f = m.chips.crtc1.videoFrame();
    assert.equal(f.width, 320);
    assert.equal(f.height, 200);
    assert.equal(m.mem[0xf000], 0x41);
    assert.deepEqual(m.serial, [0x4b]);
    // The first cell is the glyph for 'A' from the redistributable FUNSCII font:
    // count foreground pixels in the first 8x8 cell and compare with its bytes.
    let lit = 0;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        if (f.rgba[((y * 320) + x) * 4] > 0) lit++;
    }
    let expected = 0;
    for (let row = 0; row < 8; row++) {
        let bits = FONT[0x41 * 8 + row];
        for (let x = 0; x < 8; x++) if ((bits >> (7 - x)) & 1) expected++;
    }
    assert.equal(lit, expected, 'the rendered A matches its font bitmap');
});

test('a scanned PS/2 key reaches RAM and replaces the screen glyph', () => {
    const { m } = terminalMachine(textTerminalCircuit());
    const kbd = new PS2Keyboard();
    const cap = new PS2Capture(kbd, {
        gapCycles: 100,
        onByte: (byte) => { cap._lastByte = byte; },
    });
    cap._lastByte = 0;
    // The buffer IN port samples the capture latch, like the adapter bridge.
    m.chips.buf1.read = () => cap._lastByte;
    m.attachDevice('ps2_kbd1', cap);
    kbd.keyDown('b');
    cap.advance(100);
    m.advanceToMs(5);
    assert.equal(cap._lastByte, 0x32, 'PS/2 capture reconstructed the b scan code');
    assert.equal(m.mem[0xf001], 0x32, 'the scanned key landed in the RAM key buffer');
    assert.equal(m.mem[0xf000], 0x32, 'and reached the shared screen RAM');
    const f = m.chips.crtc1.videoFrame();
    let lit = 0;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        if (f.rgba[((y * 320) + x) * 4] > 0) lit++;
    }
    let expected = 0;
    for (let row = 0; row < 8; row++) {
        let bits = FONT[0x32 * 8 + row];
        for (let x = 0; x < 8; x++) if ((bits >> (7 - x)) & 1) expected++;
    }
    assert.equal(lit, expected, 'the screen now shows the key glyph');
});

test('removing the CRTC chip select refuses by pin name', () => {
    const c = textTerminalCircuit();
    c.wires = c.wires.filter((w) => !(w.to === 'crtc1' && w.toTerminal === 'csb'));
    const r = extractZ80Machine(c);
    assert.equal(r.ok, false);
    assert.match(r.reasons.join('; '), /crtc1\.csb is undriven/);
});

test('BBC BASIC runs on the terminal I/O map from PS/2 keyboard input and prints 42', (t) => {
    const candidates = [
        process.env.BBCZ80_COM,
        ...ancestorCandidates(import.meta.dirname, ['brickwright', 'overlay', 'scratch-gui', 'static', 'roms', 'bbcbasic.com']),
        join(process.env.HOME || '', 'code', 'BBCZ80', 'bin', 'cpm', 'BBCBASIC.COM'),
    ].filter(Boolean);
    const comPath = candidates.find((p) => existsSync(p));
    if (!comPath) { t.skip('no redistributable BBCBASIC.COM beside this checkout'); return; }
    const com = readFileSync(comPath);

    // Start from the extracted terminal map: CRTC at $00/$01, PS/2 IN buffer
    // at $40 and ACIA at $80. CP/M needs writable page zero + code RAM for
    // BBCBASIC.COM (loaded at $0100), so the memory layout is all-RAM while
    // the I/O devices and PS/2 peripheral come straight from the bench.
    const r = extractZ80Machine(textTerminalCircuit());
    assert.ok(r.ok, r.reasons.join('; '));
    const crtcCfg = r.ports.find((p) => p.kind === 'crtc');
    crtcCfg.charset = FONT;
    const bufCfg = r.ports.find((p) => p.kind === 'buffer');
    assert.equal(bufCfg?.at, 0x40, 'PS/2 buffer is at port $40 on the extracted map');
    assert.ok(r.peripherals.some((p) => p.kind === 'ps2' && p.buffer === 'buf1'));

    const m = new Z80Machine({
        clockHz: 4_000_000,
        regions: [{ kind: 'ram', start: 0, end: 0xffff }],
        ports: r.ports,
        peripherals: r.peripherals,
    }, {});
    m.load(com, 0x0100);
    m.mem[0x0000] = 0x76;
    m.mem[0x0005] = 0xc3; m.mem[0x0006] = 0x00; m.mem[0x0007] = 0xfe;
    m.mem[0xfe00] = 0xc9;
    m.cpu.pc = 0x0100; m.cpu.sp = 0xfdff;

    const crtc = m.chips.crtc1;
    // Terminal setup: the same 40-column geometry the reset program installs.
    for (const [reg, val] of [[0, 49], [1, 40], [6, 25], [9, 7], [10, 0x20]]) {
        crtc.write(0, reg); crtc.write(1, val);
    }

    // A PS/2 capture fills the same $40 buffer the bench wires. The guest
    // console reads a byte once while DA is asserted, like an IN read.
    const kbd = new PS2Keyboard();
    let pending = null;
    let scanReads = 0;
    const cap = new PS2Capture(kbd, {
        gapCycles: 4000,
        onByte: (byte) => { pending = byte; },
        onDa: (level) => { if (!level) pending = null; },
    });
    m.attachDevice('ps2_kbd1', cap);
    m.chips.buf1.read = () => {
        if (!cap.da || pending === null) return 0;
        const byte = pending;
        pending = null;
        scanReads++;
        return byte;
    };

    // Minimal CP/M BIOS keyboard driver: translate Set 2 make codes (with
    // Shift) read from the $40 buffer into ASCII for BBC BASIC.
    const keyForCode = new Map(Object.entries(SCAN_CODES).map(([key, code]) => [code, key]));
    const named = {
        space: ' ', enter: '\r', minus: '-', equals: '=', comma: ',', period: '.',
        slash: '/', semicolon: ';', lbracket: '[', rbracket: ']'
    };
    const shiftedSymbols = {
        '1': '!', '2': '"', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&',
        '8': '*', '9': '(', '0': ')', '-': '_', '=': '+', '[': '{', ']': '}',
        ',': '<', '.': '>', '/': '?'
    };
    const shiftKeyFor = new Map(Object.entries(shiftedSymbols).map(([key, ch]) => [ch, key]));
    let shift = false, breakNext = false, extendedNext = false;
    const asciiKeys = [];
    const pumpScan = () => {
        for (let n = 0; n < 16; n++) {
            const byte = m.chips.buf1.read();
            if (byte === 0) break;
            if (byte === 0xe0) { extendedNext = true; continue; }
            if (extendedNext) { extendedNext = false; continue; }
            if (byte === 0xf0) { breakNext = true; continue; }
            const key = keyForCode.get(byte);
            if (!key) { breakNext = false; continue; }
            if (breakNext) {
                breakNext = false;
                if (key === 'lshift' || key === 'rshift') shift = false;
                continue;
            }
            if (key === 'lshift' || key === 'rshift') { shift = true; continue; }
            let ch = named[key] ?? (key.length === 1 ? key : null);
            if (ch && shift) ch = /[a-z]/.test(ch) ? ch.toUpperCase() : (shiftedSymbols[ch] ?? ch);
            if (ch) asciiKeys.push(ch.charCodeAt(0));
        }
    };
    // Queue scan codes and put them on the PS/2 wire one frame at a time, so
    // a slow guest echo cannot miss a frame before it reads the previous byte.
    const scanQueue = [];
    const enqueueKey = (fn) => {
        const before = kbd.fifo.length;
        fn();
        scanQueue.push(...kbd.fifo.splice(before));
    };
    const typeAscii = (text) => {
        for (const ch of text) {
            let key;
            let needShift = false;
            if (ch === '\r' || ch === '\n') key = 'enter';
            else if (ch === ' ') key = 'space';
            else if (/[A-Z]/.test(ch)) { key = ch.toLowerCase(); needShift = true; }
            else if (shiftKeyFor.has(ch)) { key = shiftKeyFor.get(ch); needShift = true; }
            else key = ch;
            if (needShift) enqueueKey(() => kbd.keyDown('lshift'));
            enqueueKey(() => kbd.keyDown(key));
            enqueueKey(() => kbd.keyUp(key));
            if (needShift) enqueueKey(() => kbd.keyUp('lshift'));
        }
    };

    let raw = '', phase = 'boot', runMark = -1, prevCh = 10, tailPrompt = false, cursor = 0;
    const emit = (ch) => {
        raw += String.fromCharCode(ch);
        crtc.vram[cursor] = ch & 0xff;
        cursor = (cursor + 1) & 0x07ff;
        tailPrompt = ch === 0x3e && (prevCh === 10 || prevCh === 13);
        prevCh = ch;
        if (runMark === -1 && /RUN\r?\n$/.test(raw)) runMark = raw.length;
    };
    const ret = () => { m.cpu.pc = m.cpu._pop16(); };
    const setA = (v) => { m.cpu.a = v & 0xff; m.cpu.l = v & 0xff; };
    const waitRead = (cpu) => { ret(); cpu.pc = 0x0005; return 17; };
    m.pcTraps.set(0xfe00, () => {
        const cpu = m.cpu;
        const keys = asciiKeys;
        switch (cpu.c) {
            case 0: return 17;
            case 1:
                pumpScan();
                if (!keys.length) return waitRead(cpu);
                setA(keys.shift()); break;
            case 2: emit(cpu.e); break;
            case 6:
                if (cpu.e === 0xff) {
                    pumpScan();
                    setA(keys.length ? keys.shift() : 0);
                } else if (cpu.e === 0xfe) {
                    pumpScan();
                    setA(keys.length ? 0xff : 0);
                } else if (cpu.e === 0xfd) {
                    pumpScan();
                    if (!keys.length) return waitRead(cpu);
                    setA(keys.shift());
                } else emit(cpu.e);
                break;
            case 9: {
                let a = cpu.de;
                for (let i = 0; i < 4096; i++) {
                    const ch = m.mem[a];
                    if (ch === 0x24) break;
                    emit(ch); a = (a + 1) & 0xffff;
                }
                break;
            }
            case 10: {
                const buf = cpu.de; const max = m.mem[buf]; let count = 0;
                while (count < max) {
                    pumpScan();
                    if (!keys.length) return waitRead(cpu);
                    const ch = keys.shift();
                    if (ch === 13) break;
                    m.mem[(buf + 2 + count) & 0xffff] = ch; emit(ch); count++;
                }
                m.mem[(buf + 1) & 0xffff] = count; emit(13); emit(10); break;
            }
            case 11:
                pumpScan();
                setA(keys.length ? 0xff : 0); break;
            case 12: cpu.hl = 0x0022; setA(0x22); break;
            default: setA(0); break;
        }
        ret();
        return 17;
    });

    let spent = 0, typedProgram = false, typedRun = false;
    while (spent < 6_000_000) {
        if (tailPrompt) {
            tailPrompt = false;
            if (phase === 'boot' || phase === 'typing') {
                if (!typedProgram) {
                    typedProgram = true; phase = 'typing';
                    typeAscii('10 PRINT 6*7\r');
                } else if (!typedRun) {
                    typedRun = true; runMark = -1;
                    typeAscii('RUN\r');
                    phase = 'running';
                }
            } else if (phase === 'running') {
                break;
            }
        }
        if (scanQueue.length && pending === null && kbd.fifo.length === 0) {
            kbd.fifo.push(scanQueue.shift());
        }
        m.step(); spent++;
    }
    const out = runMark > 0 ? raw.slice(runMark) : raw;
    assert.match(out, /\b42\b/, `BBC BASIC prints the evaluated result from PS/2 input: ${JSON.stringify(out)}`);
    assert.ok(scanReads > 0, 'the program\'s keys entered through the PS/2 buffer, not a host array');
    const screen = String.fromCharCode(...Array.from(crtc.vram.slice(0, cursor)));
    assert.match(screen, /42/, 'the BASIC output is in the CRTC shared-RAM screen');
    const f = crtc.videoFrame();
    assert.equal(f.width, 320);
    assert.equal(f.height, 200);
    assert.ok(f.rgba.some((v) => v > 0), 'the terminal frame contains rendered glyph pixels');
});

test('Z80 PS/2 bridge requires the DA wire and delivers a captured byte once', () => {
    const makeBoard = (withDa) => {
        const kbd = new PS2Keyboard();
        const nets = [
            { id: 'n_da', terminals: withDa
                ? [{ part: 'kbd1', terminal: 'da' }, { part: 'cpu1', terminal: 'intb' }]
                : [{ part: 'kbd1', terminal: 'da' }] },
        ];
        for (let bit = 0; bit < 8; bit++) {
            const group = bit < 4 ? 1 : 2;
            nets.push({ id: `n_d${bit}`, terminals: [
                { part: 'kbd1', terminal: `d${bit}` },
                { part: 'buf1', terminal: `${group}a${bit % 4}` },
            ] });
        }
        const board = {
            parts: [{ id: 'kbd1', kind: 'ps2' }, { id: 'buf1', kind: '74hc244' }],
            nets,
            getDeviceState(id) { return id === 'kbd1' ? { _kbd: kbd } : null; },
            readPin() { return 0; },
            setPin() {},
            advanceTo() {},
        };
        return { board, kbd };
    };
    const runRead = (adapter) => {
        const m = adapter.machine;
        m.mem[0] = 0xdb; m.mem[1] = 0x40; m.mem[2] = 0x76; // IN A,($40); HALT
        m.cpu.pc = 0;
        m.cpu.halted = 0;
        m.step();
        return m.cpu.a;
    };
    const config = {
        clockHz: 4_000_000,
        regions: [{ kind: 'ram', start: 0, end: 0xffff }],
        ports: [{ kind: 'buffer', name: 'buf1', at: 0x40 }],
    };

    {
        const { board, kbd } = makeBoard(true);
        const adapter = createZ80Adapter({ config });
        adapter.attachBoard(board);
        assert.equal(runRead(adapter), 0, 'no key yet');
        kbd.fifo.push(0x32);
        adapter.advanceNs(1_000_000);
        assert.equal(runRead(adapter), 0x32, 'DA delivers the captured scan code');
        assert.equal(runRead(adapter), 0, 'the captured byte is consumed once');
    }
    {
        const { board, kbd } = makeBoard(false);
        const adapter = createZ80Adapter({ config });
        adapter.attachBoard(board);
        kbd.fifo.push(0x32);
        adapter.advanceNs(1_000_000);
        assert.equal(runRead(adapter), 0, 'cutting the DA wire prevents input');
    }
});

test('Z80 CP/M console reads PS/2 keys through the wired $40 buffer', () => {
    const r = extractZ80Machine(textTerminalCircuit());
    assert.ok(r.ok, r.reasons.join('; '));
    const kbd = new PS2Keyboard();
    const nets = [{ id: 'n_da', terminals: [{ part: 'kbd1', terminal: 'da' }, { part: 'cpu1', terminal: 'intb' }] }];
    for (let bit = 0; bit < 8; bit++) {
        const group = bit < 4 ? 1 : 2;
        nets.push({ id: `n_d${bit}`, terminals: [
            { part: 'kbd1', terminal: `d${bit}` },
            { part: 'buf1', terminal: `${group}a${bit % 4}` },
        ] });
    }
    const board = {
        parts: [{ id: 'kbd1', kind: 'ps2' }, { id: 'buf1', kind: '74hc244' }],
        nets,
        getDeviceState(id) { return id === 'kbd1' ? { _kbd: kbd } : null; },
        readPin() { return 0; }, setPin() {}, advanceTo() {},
    };
    // A three-character console program: read char, echo it, repeat, warm boot.
    const com = [];
    for (let i = 0; i < 3; i++) {
        com.push(0x0e, 0x01, 0xcd, 0x05, 0x00, // LD C,1; CALL 5 (console input)
            0x5f, 0x0e, 0x02, 0xcd, 0x05, 0x00); // LD E,A; LD C,2; CALL 5 (console output)
    }
    com.push(0x0e, 0x00, 0xcd, 0x05, 0x00, 0x76); // LD C,0; CALL 5; HALT
    const serial = [];
    const adapter = createZ80Adapter({
        config: { clockHz: 4_000_000, regions: r.regions, ports: r.ports, peripherals: r.peripherals },
        cpm: { com: Uint8Array.from(com) },
    });
    adapter.onSerial(byte => serial.push(byte));
    adapter.attachBoard(board);
    kbd.fifo.push(
        SCAN_CODES['6'], 0xf0, SCAN_CODES['6'],
        SCAN_CODES.lshift, SCAN_CODES['8'], 0xf0, SCAN_CODES['8'], 0xf0, SCAN_CODES.lshift,
        SCAN_CODES['7'], 0xf0, SCAN_CODES['7']);
    for (let i = 0; i < 30 && serial.length < 3; i++) adapter.advanceNs(1_000_000);
    assert.equal(String.fromCharCode(...serial), '6*7', 'Shift+8 became *, proving Set 2 decoding');
});

test('Z80 passive peripheral snapshot exposes CRTC geometry/registers and PS/2 capture byte', async () => {
    const r = extractZ80Machine(textTerminalCircuit());
    assert.ok(r.ok, r.reasons.join('; '));
    const crtcPort = r.ports.find((p) => p.kind === 'crtc');
    crtcPort.charset = FONT;
    const { target, adapter } = await createDebugTarget('z80', {
        config: { clockHz: 1_000_000, regions: r.regions, ports: r.ports, peripherals: r.peripherals },
        rom: terminalRom(),
    });
    adapter.machine.chips.buf1.read = () => 0;
    adapter.advanceNs(5_000_000);
    const crtc = target.peripheralState('crtc');
    assert.equal(crtc.cols, 40);
    assert.equal(crtc.rows, 25);
    assert.equal(crtc.charH, 8);
    assert.equal(crtc.fontMissing, false);
    assert.equal(crtc.cells[0], 0x41, 'the live screen cell is A');
    assert.equal(crtc.regs[1], 40);
    assert.equal(crtc.firstCellAddr, 0);
    assert.equal(crtc.lastCellAddr, 40 * 25 - 1, 'observable MA address of the last visible cell');
    assert.deepEqual(crtc.scanRow[0], {
        addr: 0, char: 0x41, scanLine: 0,
        glyphByte: FONT[0x41 * 8], cursor: false,
        bits: Array.from({ length: 8 }, (_, px) => Boolean((FONT[0x41 * 8] >> (7 - px)) & 1)),
    });
    assert.equal(target.peripheralState('ps2'), null, 'no capture attached yet');

    const kbd = new PS2Keyboard();
    const cap = new PS2Capture(kbd);
    adapter.machine.attachDevice('ps2_kbd1', cap);
    kbd.fifo.push(0x32);
    adapter.advanceNs(5_000_000);
    const ps2 = target.peripheralState('ps2');
    assert.equal(ps2.byte, 0x32);
    assert.equal(ps2.parityOk, true);
    assert.equal(target.peripheralState('vdp'), null);
});
