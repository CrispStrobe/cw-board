import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

function run(netBackend, source, reads = []) {
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(source, 0x100), 0x100);
    const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', netBackend, rom});
    board.stepPhase({reset: true});
    for (let phase = 0; phase < 2400; phase++) {
        const cycle = board.stepPhase();
        if (cycle?.kind === 'memory-read') reads.push([cycle.address, cycle.width]);
        if (board.snapshot().cpu.status === 'halted') return board.snapshot();
    }
    assert.fail('string comparison program did not halt');
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: REPE CMPSB reads DS and ES and stops on the first mismatch`, () => {
        const reads = [];
        const result = run(backend, `
            mov ax,2211h
            mov [0600h],ax
            mov bp,0580h
            mov word ptr [bp+0],0600h
            mov word ptr [bp+2],0100h
            les di,[bp+0]
            mov ax,0100h
            mov ds,ax
            mov ax,4411h
            mov [0600h],ax
            mov ax,0
            mov ds,ax
            mov si,0600h
            mov cx,3
            cld
            repe cmpsb
            jz failed
            mov ax,cx
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, reads);
        assert.equal(result.postByte, 1);
        assert.deepEqual(reads, [[0x580, 4], [0x600, 1], [0x1600, 1], [0x601, 1], [0x1601, 1]]);
    });
}

test('compiled: backward REPNE CMPSW splits both operands and stops on equality', () => {
    const reads = [];
    const result = run('compiled', `
        mov ax,2211h
        mov [0603h],ax
        mov [0703h],ax
        mov ax,4433h
        mov [0605h],ax
        mov ax,0aa99h
        mov [0705h],ax
        mov si,0605h
        mov di,0705h
        mov cx,3
        std
        repne cmpsw
        jnz failed
        mov ax,cx
        out 80h,al
        hlt
    failed:
        mov al,0ffh
        out 80h,al
        hlt
    `, reads);
    assert.equal(result.postByte, 1);
    assert.deepEqual(reads, [[0x605, 2], [0x705, 2], [0x603, 1], [0x604, 1], [0x703, 1], [0x704, 1]]);
});

test('compiled: CMPSB issues two physical reads when the operands alias', () => {
    const reads = [];
    const result = run('compiled', `
        mov si,0600h
        mov di,0600h
        cmpsb
        mov ax,di
        hlt
    `, reads);
    assert.equal(result.cpu.eflags & 0x40, 0x40);
    assert.equal(result.cpu.eax & 0xffff, 0x601);
    assert.deepEqual(reads, [[0x600, 1], [0x600, 1]]);
});

test('compiled: zero-count REPE CMPSW skips both segment checks and preserves flags', () => {
    const reads = [];
    const result = run('compiled', `
        mov si,0ffffh
        mov di,0ffffh
        mov cx,0
        stc
        repe cmpsw
        mov ax,di
        hlt
    `, reads);
    assert.equal(result.cpu.eflags & 1, 1);
    assert.equal(result.cpu.eax & 0xffff, 0xffff);
    assert.deepEqual(reads, []);
});

test('compiled: CMPSW reads its source before the destination limit raises exception 13', () => {
    const reads = [];
    assert.throws(() => run('compiled', `
        mov si,0600h
        mov di,0ffffh
        cmpsw
        hlt
    `, reads), /did not halt/);
    assert.deepEqual(reads.slice(0, 2), [[0x600, 2], [0x34, 4]]);
});
