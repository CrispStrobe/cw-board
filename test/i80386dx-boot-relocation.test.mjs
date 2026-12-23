import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {runToException} from './i80386dx-fault-entry.mjs';
import {createI80386DXFloppyBootImage, createI80386DXFloppyBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, source, sramBytes = 0x10000) {
    const media = createI80386DXFloppyBootImage();
    media.floppyImage.set(assembleRaw(source, 0x7c00));
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage: 'pga132', sramBytes, atDMA: true, floppy: true,
        pic: true, interrupts: true, rom: createI80386DXFloppyBootROM(), ...media
    });
    board.stepPhase({reset: true});
    return {board, floppyImage: media.floppyImage};
}

function read(board, start, size) {
    const bank = start >>> 17;
    const banks = Array.from({length: 4}, (_, lane) => board.inspectMemory(`ram${bank * 4 + lane}`).bytes);
    return Uint8Array.from({length: size}, (_, index) => {
        const address = start + index;
        return banks[address & 3][(address & 0x1ffff) >>> 2];
    });
}

for (const [backend, segment, sramBytes] of [['reference', 0x100, 0x10000], ['compiled', 0x1fe0, 0x40000]]) {
    test(`${backend}: REP MOVSW relocates every sector byte and boots from the new segment`, () => {
        const {board, floppyImage} = boot(backend, `
            cli
            cld
            xor ax,ax
            mov ds,ax
            mov bp,7c00h
            mov ax,${segment}
            mov es,ax
            mov si,bp
            mov di,bp
            mov cx,256
            rep movsw
            db 0eah
            dw relocated,${segment}
        relocated:
            mov ds,ax
            mov ss,ax
            lea sp,[bp-60h]
            mov al,[7d00h]
            out 80h,al
            hlt
        `, sramBytes);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.cs, segment);
        assert.equal(result.cpu.sp, 0x7ba0);
        assert.equal(result.postByte, 0xb7);
        assert.equal(result.isa8237.transferred, 512);
        assert.deepEqual(read(board, segment * 16 + 0x7c00, 512), floppyImage);
    });
}

test('compiled: backward REP MOVSW crosses data lanes and plain MOVSB uses the same bus', () => {
    const {board} = boot('compiled', `
        mov ax,0a18dh
        mov [0603h],ax
        mov ax,0c2b4h
        mov [0605h],ax
        mov si,0607h
        mov di,0707h
        mov al,0d6h
        mov [0607h],al
        std
        movsb
        mov si,0605h
        mov di,0705h
        mov cx,2
        rep movsw
        mov al,[0703h]
        out 80h,al
        hlt
    `);
    const result = board.runPhases(12000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.postByte, 0x8d);
    assert.notEqual(result.cpu.eflags & 0x400, 0);
    assert.deepEqual([...read(board, 0x703, 5)], [0x8d, 0xa1, 0xb4, 0xc2, 0xd6]);
});

test('compiled: zero-count REP MOVSW leaves out-of-limit pointers untouched', () => {
    const {board} = boot('compiled', `
        mov si,0ffffh
        mov di,0ffffh
        mov cx,0
        rep movsw
        mov ax,di
        out 80h,al
        hlt
    `);
    const result = board.runPhases(12000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.postByte, 0xff);
});

test('compiled: nonempty REP MOVSW faults on a destination that crosses the segment limit', () => {
    const {board} = boot('compiled', `
        mov si,0600h
        mov di,0ffffh
        mov cx,1
        rep movsw
        hlt
    `);
    for (let receipt; receipt?.kind !== 'code-read' || receipt.address !== 0x7c00;) receipt = board.stepPhase();
    const {vector, before} = runToException(() => board.stepPhase());
    assert.equal(vector, 13);
    assert.ok(before.every(([kind]) => kind === 'memory-read'));
    assert.equal(read(board, 0xffff, 1)[0], 0);
});
