// Render a running wired guest after each fixed phase slice. Hash the entire
// frame stream outside the timed sections, including reused frames.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {LINEAR, enter} from '../test/helpers/wired-vga-mode.mjs';

const cpu = process.threadCpuUsage ?? process.cpuUsage;
const clock = () => {
    const {user, system} = cpu();
    return user + system;
};
const slice = 2048, frames = 80;
for (const animate of [false, true]) {
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(`
        cli
        cld
        ${enter(LINEAR)}
        mov ax,0a000h
        mov es,ax
        xor di,di
        mov ax,0101h
    again:
        stosw
        and di,127
        ${animate ? 'inc ax' : 'nop'}
        jmp again
    `, 0x100, {longJumps: true}), 0x100);
    const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', rom, vga: true});
    board.stepPhase({reset: true});
    board.advancePhases(240000);
    let last = board.renderDisplay();
    assert.deepEqual([last.mode, last.width, last.height], [0x13, 320, 200]);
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
    console.log(JSON.stringify({animate, frames, fresh, phases: state.phases, renderUs, guestUs,
        clock: process.threadCpuUsage ? 'thread' : 'process', sha256: digest.digest('hex')}));
}
