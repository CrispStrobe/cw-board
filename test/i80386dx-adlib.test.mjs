import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {ADLIB_PHASES_PER_SAMPLE, ADLIB_SAMPLE_RATE, AdLibSynthesizer, Wired386DXAdLib} from '../src/experimental/i80386dx-adlib.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const DONE = 0x5a, BUDGETS = [1, 7, 250, 4001];
const BIOS = {atDMA: true, floppy: true, pic: true, interrupts: true, atPIC: true, com1: true, floppyBIOS: true, systemServices: true};
const TONE = [[0x20, 1], [0x40, 0x10], [0x60, 0xf0], [0x80, 0x77], [0xa0, 0x98], [0x23, 1], [0x43, 0], [0x63, 0xf0], [0x83, 0x77], [0xb0, 0x31]];

/** Find the card by its timer as programs do, count 20 overflows of it, then start a tone. */
const PROGRAM = `
    xor ax,ax
    mov ds,ax
    mov es,ax
    cld
    mov si,offset probe
    call registers
    mov dx,388h
    in al,dx
    mov [600h],al
    mov si,offset start
    call registers
    mov dx,388h
    mov cx,200
delay:
    in al,dx
    loop delay
    mov [601h],al
    inc dx
    in al,dx
    mov [602h],al
    xor bx,bx
    mov cx,20
overflow:
    mov si,offset again
    call registers
    mov dx,388h
wait_flag:
    inc bx
    in al,dx
    test al,40h
    jz wait_flag
    loop overflow
    mov [604h],bx
    mov si,offset probe
    call registers
    mov si,offset tone
    call registers
    mov al,${DONE}
    out 80h,al
    cli
    hlt
registers:
    mov dx,388h
    lodsb
    cmp al,0ffh
    jz registers_end
    out dx,al
    inc dx
    lodsb
    out dx,al
    jmp registers
registers_end:
    ret
probe:
    db 4, 60h, 4, 80h, 0ffh
start:
    db 2, 0ffh, 4, 21h, 0ffh
again:
    db 4, 80h, 0ffh
tone:
    db ${TONE.flat().join(', ')}, 0ffh`;

function pc(extra = {}) {
    const media = createI80386DXFloppyBootImage(), code = assembleRaw(PROGRAM, 0x7c00, {longJumps: true});
    assert.ok(code.length <= 510, `${code.length} bytes`);
    media.floppyImage.set(code);
    return {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', ...BIOS, ...media, adlib: true, ...extra};
}

function start(options) {
    const writes = [], board = createI80386DXMemoryBoard({...options, onAdLib: (...write) => writes.push(write)});
    if (!options.checkpoint) board.stepPhase({reset: true});
    return {board, writes};
}

function finish(board, budget = 250, limit = 4e6) {
    let state = board.snapshot();
    while (state.postByte !== DONE || state.cpu.status !== 'halted') {
        const {phases} = state;
        state = board.runPhases(budget);
        assert.ok(state.phases < limit && state.phases !== phases, `the program did not end: ${state.cpu.eip.toString(16)}`);
    }
    return state;
}

const byteAt = (board, address) => board.inspectMemory(`ram${address & 3}`).bytes[address >>> 2];

function check(board, writes) {
    assert.deepEqual([0x600, 0x601, 0x602].map(address => byteAt(board, address)), [0x06, 0xc6, 0xff]);
    assert.deepEqual(writes.slice(-TONE.length).map(([register, value]) => [register, value]), TONE);
    assert.deepEqual(board.snapshot().adlib, {status: 0x06, keys: 1});
}

test('a program finds the card and plays, with the same timing in every batch', () => {
    const ends = ['reference', 'compiled'].map(netBackend => {
        const {board, writes} = start(pc({netBackend}));
        const state = finish(board);
        check(board, writes);
        return {state, writes};
    });
    assert.deepEqual(ends[0], ends[1]);
    for (const budget of BUDGETS) {
        const {board, writes} = start(pc());
        const state = finish(board, budget);
        check(board, writes);
        assert.deepEqual({state, writes}, ends[1], `budget ${budget}`);
    }
});

test('the reset pin takes the drawn wire', () => {
    const {board, writes} = start(pc());
    finish(board);
    const before = writes.length;
    board.stepPhase({reset: true});
    assert.deepEqual(board.snapshot().adlib, {status: 0x06, keys: 0});
    assert.ok(writes.slice(before).some(([register, value]) => register === 0xb0 && value === 0));
    const loose = start(pc({editWires: wires => wires.map(link => link.to === 'adlib' && link.toTerminal === 'reset' ? {...link, fromTerminal: 'gnd'} : link)}));
    finish(loose.board);
    loose.board.stepPhase({reset: true});
    assert.equal(loose.board.snapshot().adlib.keys, 1);
});

test('a checkpoint keeps the timers and the notes', () => {
    const options = pc(), whole = start(options), end = finish(whole.board);
    const first = start(options);
    while (first.writes.length < 3) first.board.runPhases(1);
    while (!first.board.canCheckpoint()) first.board.stepPhase();
    const second = start({...options, checkpoint: first.board.saveCheckpoint()});
    assert.deepEqual(finish(second.board), end);
    check(second.board, second.writes);
    // A board from a checkpoint reports the registers as they stand.
    const last = start(options);
    while (!last.board.snapshot().adlib.keys) last.board.runPhases(1);
    while (!last.board.canCheckpoint()) last.board.stepPhase();
    const checkpoint = last.board.saveCheckpoint(), third = start({...options, checkpoint});
    assert.deepEqual(third.writes.find(([register]) => register === 0xb0), [0xb0, 0x31, checkpoint.phases]);
    assert.throws(() => createI80386DXMemoryBoard({...options, adlib: false, checkpoint}), /CHECKPOINT_MISMATCH/);
});

test('a drawn card works like the stock one', () => {
    const options = pc(), stock = start(options), writes = [];
    const {floppyImage, floppyGeometry, floppyBIOS, systemServices} = options;
    const {board, options: derived} = createI80386DXCircuitBoard(draw386Board(options, {seed: 4}).document,
        {floppyImage, floppyGeometry, floppyBIOS, systemServices, onAdLib: (...write) => writes.push(write)});
    assert.equal(derived.adlib, true);
    board.stepPhase({reset: true});
    assert.deepEqual(finish(board), finish(stock.board));
    assert.deepEqual(writes, stock.writes);
});

test('the timers count 80 and 320 microseconds, and their masks hold the flags', () => {
    const card = new Wired386DXAdLib(), set = (register, value, phase) => { card.write(0, register, phase); card.write(1, value, phase); };
    set(2, 0xfe, 0);
    set(3, 0xff, 0);
    set(4, 3, 100);
    assert.equal(card.peek(0, 100 + 2 * 768 - 1), 0x06);
    assert.equal(card.peek(0, 100 + 2 * 768), 0xc6);
    assert.equal(card.peek(0, 100 + 3072), 0xe6);
    // Only the flags fall; the timers run on.
    set(4, 0x80, 3200);
    assert.equal(card.peek(0, 100 + 6 * 768 - 1), 0x06);
    assert.equal(card.peek(0, 100 + 6 * 768), 0xc6);
    set(4, 0x80, 5000);
    set(4, 0x43, 5000);
    assert.equal(card.peek(0, 100 + 2 * 3072 - 1), 0x06);
    assert.equal(card.peek(0, 100 + 2 * 3072), 0xa6);
    set(4, 0x80, 7000);
    set(4, 0, 7000);
    assert.equal(card.peek(0, 1e9), 0x06);
});

test('the synthesizer plays the tone at its pitch', () => {
    const synthesizer = new AdLibSynthesizer(), begin = 1000 * ADLIB_PHASES_PER_SAMPLE, second = Math.round(ADLIB_SAMPLE_RATE);
    for (const [register, value] of TONE) synthesizer.write(register, value, begin);
    const quiet = synthesizer.render(begin), sound = synthesizer.render(begin + second * ADLIB_PHASES_PER_SAMPLE);
    assert.deepEqual([quiet.length, sound.length], [1000, second]);
    assert.ok(quiet.every(sample => sample === 0));
    // F-number 198h in block 4.
    const expected = 0x198 * ADLIB_SAMPLE_RATE / 2 ** 16, power = frequency => {
        let re = 0, im = 0;
        sound.forEach((sample, index) => {
            re += sample * Math.cos(2 * Math.PI * frequency * index / ADLIB_SAMPLE_RATE);
            im += sample * Math.sin(2 * Math.PI * frequency * index / ADLIB_SAMPLE_RATE);
        });
        return re * re + im * im;
    };
    for (const other of [expected / 2, expected * 0.97, expected * 1.03]) assert.ok(power(expected) > 20 * power(other), `${other} Hz`);
    // In pieces it is the same sound.
    const pieces = new AdLibSynthesizer(begin);
    for (const [register, value] of TONE) pieces.write(register, value, begin);
    const parts = [500, 777, second].map(samples => pieces.render(begin + samples * ADLIB_PHASES_PER_SAMPLE));
    assert.deepEqual(Float32Array.from(parts.flatMap(part => [...part])), sound);
});

test('the option checks what it needs', () => {
    assert.throws(() => createI80386DXMemoryBoard({enabled: true, adlib: 1}), /adlib/);
    assert.throws(() => createI80386DXMemoryBoard({enabled: true, onAdLib() {}}), /onAdLib/);
    assert.throws(() => createI80386DXMemoryBoard({enabled: true, adlib: true, onAdLib: 1}), /onAdLib/);
    assert.equal('adlib' in createI80386DXMemoryBoard({enabled: true}).snapshot(), false);
});
