// Render a running wired guest after each fixed phase slice. Hash the entire
// frame stream outside the timed sections, including reused frames.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {LINEAR, PLANAR, TEXT, enter, indexed} from '../test/helpers/wired-vga-mode.mjs';

const cpu = process.threadCpuUsage ?? process.cpuUsage;
const clock = () => {
    const {user, system} = cpu();
    return user + system;
};
const modes = {
    linear: [LINEAR, 0x13, 320, 200],
    planar: [PLANAR, 0x12, 640, 480],
    text: [TEXT, 3, 720, 400]
};
const name = process.argv[2] ?? 'linear';
assert.ok(Object.hasOwn(modes, name), 'Choose linear, planar or text');
const [mode, number, width, height] = modes[name];
const slice = 2048, frames = mode === LINEAR ? 80 : 24;
// Give text a non-empty font. The guest alternates glyph scan lines.
const font = mode !== TEXT ? '' : `
    ${indexed(0x3c4, [[2, 4], [4, 6]])}
    ${indexed(0x3ce, [[5, 0], [6, 4]])}
    mov ax,0a000h
    mov es,ax
    xor di,di
    mov cx,4096
    mov ax,55aah
    rep stosw
    ${indexed(0x3c4, [[2, 3], [4, 2]])}
    ${indexed(0x3ce, [[5, 0x10], [6, 14]])}
`;
for (const animate of [false, true]) {
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(`
        cli
        cld
        ${enter(mode)}
        ${font}
        mov ax,${mode === TEXT ? '0b800h' : '0a000h'}
        mov es,ax
        xor di,di
        mov ax,0101h
    again:
        stosw
        and di,127
        ${animate ? (mode === TEXT ? 'inc ah' : 'inc ax') : 'nop'}
        jmp again
    `, 0x100, {longJumps: true}), 0x100);
    const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', rom, vga: true});
    board.stepPhase({reset: true});
    board.advancePhases(240000);
    let last = board.renderDisplay();
    assert.deepEqual([last.mode, last.width, last.height], [number, width, height]);
    for (let i = 0; i < frames; i++) {
        board.advancePhases(slice);
        last = board.renderDisplay();
    }
    const digest = createHash('sha256');
    const before = board.snapshot().phases;
    let fresh = 0, renderUs = 0, guestUs = 0;
    for (let i = 0; i < frames; i++) {
        const start = clock();
        board.advancePhases(slice);
        const mid = clock();
        const picture = board.renderDisplay();
        renderUs += clock() - mid;
        guestUs += mid - start;
        if (picture !== last) fresh++;
        digest.update(picture.rgba);
        last = picture;
    }
    const state = board.snapshot();
    assert.equal(state.cpu.status, 'running');
    assert.equal(state.phases - before, frames * slice);
    console.log(JSON.stringify({name, animate, frames, fresh, phases: state.phases, renderUs, guestUs,
        clock: process.threadCpuUsage ? 'thread' : 'process', sha256: digest.digest('hex')}));
}
