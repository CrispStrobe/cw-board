import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {runToException} from './i80386dx-fault-entry.mjs';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

test('8086 assembler encodes explicit FAR memory JMP and CALL through segment:offset', () => {
    assert.deepEqual([...assembleRaw('jmp far [bp+3]')], [0xff, 0x6e, 3]);
    assert.deepEqual([...assembleRaw('call far ptr [1234h]')], [0xff, 0x1e, 0x34, 0x12]);
    assert.deepEqual([...assembleRaw('jmp near [bp+3]')], [0xff, 0x66, 3]);
});

function boot(netBackend, source) {
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(source, 0x100), 0x100);
    rom.set(assembleRaw('mov al,0adh\nout 80h,al\nhlt', 0x777), 0x777);
    const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', netBackend, rom});
    board.stepPhase({reset: true});
    return board;
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: FAT12 words materialize a fragmented chain before an indirect far jump`, () => {
        const board = boot(backend, `
            mov ax,0100h
            mov ds,ax
            mov ax,5
            mov [3],ax
            mov ax,0fff0h
            mov [7],ax
            mov ax,0200h
            mov ss,ax
            mov bp,0608h
            mov word ptr [bp-5],0100h
            mov word ptr [bp+3],0777h
            mov word ptr [bp+5],0f000h
            mov ax,0300h
            mov es,ax
            mov ds,[bp-5]
            mov di,0603h
            mov ax,2
            cld
        next_cluster:
            stosw
            mov si,ax
            add si,si
            add si,ax
            shr si,1
            lodsw
            jnc even_cluster
            mov cl,4
            shr ax,cl
        even_cluster:
            and ah,0fh
            cmp ax,0ff8h
            jb next_cluster
            xor ax,ax
            stosw
            jmp far [bp+3]
        `);
        const result = board.runPhases(2400);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.cs, 0xf000);
        assert.equal(result.cpu.eip, 0x77c);
        assert.equal(result.postByte, 0xad);
        const banks = Array.from({length: 4}, (_, lane) => board.inspectMemory(`ram${lane}`).bytes);
        const chain = Array.from({length: 6}, (_, i) => {
            const address = 0x3603 + i;
            return banks[address & 3][address >>> 2];
        });
        assert.deepEqual(chain, [2, 0, 5, 0, 0, 0]);
    });
}

test('compiled: STOSW faults on an out-of-limit destination before writing either byte', () => {
    const board = boot('compiled', 'mov di,0ffffh\nmov ax,1234h\nstosw\nhlt');
    assert.deepEqual(runToException(() => board.stepPhase()), {vector: 13, before: []});
    assert.equal(board.inspectMemory('ram3').bytes[0xffff >>> 2], 0);
});

test('compiled: an indirect far jump faults on a pointer crossing the SS limit', () => {
    const board = boot('compiled', 'mov bp,0fffch\njmp far [bp+1]');
    assert.deepEqual(runToException(() => board.stepPhase()), {vector: 12, before: []});
});

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: repeated word stores, loads and scans honor DS, ES and CX`, () => {
        const board = boot(backend, `
            mov ax,0100h
            mov ds,ax
            mov es,ax
            mov di,0607h
            mov cx,3
            mov ax,2211h
            std
            rep stosw
            mov ax,4433h
            mov [0605h],ax
            mov si,0607h
            mov cx,2
            rep lodsw
            cmp ax,4433h
            jne failed
            mov di,0607h
            mov cx,3
            repne scasw
            jne failed
            mov ax,cx
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const result = board.runPhases(2400);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 1);
        const banks = Array.from({length: 4}, (_, lane) => board.inspectMemory(`ram${lane}`).bytes);
        const words = Array.from({length: 6}, (_, i) => {
            const address = 0x1603 + i;
            return banks[address & 3][address >>> 2];
        });
        assert.deepEqual(words, [0x11, 0x22, 0x33, 0x44, 0x11, 0x22]);
    });
}

test('compiled: zero-count repeated word operations leave invalid offsets unaccessed', () => {
    const board = boot('compiled', `
        mov si,0ffffh
        mov di,0ffffh
        mov cx,0
        mov ax,1234h
        stc
        rep stosw
        rep lodsw
        repe scasw
        hlt
    `);
    const {cpu} = board.runPhases(2400);
    assert.equal(cpu.status, 'halted');
    assert.equal(cpu.eax & 0xffff, 0x1234);
    assert.equal(cpu.eflags & 1, 1);
    assert.equal(board.inspectMemory('ram3').bytes[0xffff >>> 2], 0);
});
