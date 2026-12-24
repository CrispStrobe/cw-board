import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {chsToLba} from '../src/upd765.js';
import {
    createI80386DXFloppyBootROM, createI80386DXFloppyStage2Image, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, source, {writable = false, prepareMedia} = {}) {
    const media = createI80386DXFloppyStage2Image({seekRead: true});
    media.floppyImage.set(assembleRaw(source, 0x7c00));
    prepareMedia?.(media.floppyImage);
    const original = media.floppyImage.slice();
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage: 'pga132', floppy: true, atDMA: true, pic: true, interrupts: true,
        ...(writable ? {floppyWritable: true} : {}),
        rom: createI80386DXFloppyBootROM({int13: true}), ...media
    });
    board.stepPhase({reset: true});
    return {board, media, original};
}

function read(board, address, length) {
    const banks = [0, 1, 2, 3].map(lane => board.inspectMemory(`ram${lane}`).bytes);
    return Uint8Array.from({length}, (_, index) => {
        const offset = address + index;
        return banks[offset & 3][offset >>> 2];
    });
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: BIOS writes two sectors from ES:BX and reads back the exported data`, () => {
        const {board, media, original} = boot(backend, `
            mov ax,0100h
            mov ds,ax
            mov al,0a5h
            mov [0546h],al
            mov ax,0800h
            mov es,ax
            mov ax,0202h
            mov bx,0
            mov cx,0102h
            mov dx,0100h
            int 13h
            jc error
            mov ax,2211h
            mov [7000h],ax
            mov ax,4433h
            mov [7002h],ax
            mov ax,6655h
            mov [73fch],ax
            mov ax,8877h
            mov [73feh],ax
            mov ax,0302h
            mov bx,0
            mov cx,0102h
            mov dx,0
            int 13h
            jc error
            cmp ax,2
            jne error
            mov ax,0202h
            mov bx,0400h
            mov cx,0102h
            mov dx,0
            int 13h
            jc error
            mov al,[0546h]
            jmp report
        error:
            mov al,ah
        report:
            out 80h,al
            cli
            hlt
        `, {writable: true});
        const result = board.runPhases(42000);
        const source = chsToLba(media.floppyGeometry, 1, 1, 2) * 512;
        const destination = chsToLba(media.floppyGeometry, 1, 0, 2) * 512;
        const expected = original.slice(source, source + 1024);
        expected.set([0x11, 0x22, 0x33, 0x44]);
        expected.set([0x55, 0x66, 0x77, 0x88], 1020);
        const expectedImage = original.slice();
        expectedImage.set(expected, destination);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0xa5);
        assert.equal(result.cpu.eflags & 1, 0);
        assert.equal(result.cpu.sp, 0x8000);
        assert.equal(result.cpu.softwareInterruptCount, 3);
        assert.equal(result.cpu.interruptCount, 7);
        assert.equal(result.isa8237.transferred, 3584);
        assert.equal(result.isa8237.terminalCounts, 4);
        assert.deepEqual(read(board, 0x8400, 1024), expected);
        assert.deepEqual(board.exportFloppyImage(), expectedImage);
        assert.deepEqual(media.floppyImage, original);
    });
}

function writeRequest({ax = 0x0301, bx = 0x8000, cx = 0x0102, dx = 0x0100} = {}) {
    return `
        mov ax,${ax}
        mov bx,${bx}
        mov cx,${cx}
        mov dx,${dx}
        int 13h
        mov al,ah
        out 80h,al
        cli
        hlt
    `;
}

test('compiled: BIOS reports AH=03h for default write-protected media', () => {
    const {board, original} = boot('compiled', writeRequest());
    const result = board.runPhases(20000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eflags & 1, 1);
    assert.equal(result.cpu.sp, 0x8000);
    assert.equal(result.postByte, 3);
    assert.equal(result.floppy.writeProtected, true);
    assert.equal(result.cpu.interruptCount, 3);
    assert.equal(result.isa8237.transferred, 512);
    assert.deepEqual(read(board, 0x521, 1), Uint8Array.of(2));
    assert.deepEqual(board.exportFloppyImage(), original);
});

for (const [label, args, expectedStatus, interrupts] of [
    ['zero count', {ax: 0x0300}, 1, 1],
    ['sector zero', {cx: 0x0100}, 4, 1],
    ['DMA page crossing', {bx: 0xfe01}, 9, 1],
    ['failed seek', {cx: 0x0202}, 0x40, 2]
]) {
    test(`compiled: BIOS rejects a write with ${label} before transferring data`, () => {
        const {board, original} = boot('compiled', writeRequest(args), {writable: true});
        const result = board.runPhases(16000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.eflags & 1, 1);
        assert.equal(result.postByte, expectedStatus);
        assert.equal(result.cpu.interruptCount, interrupts);
        assert.equal(result.isa8237.transferred, 512);
        assert.deepEqual(board.exportFloppyImage(), original);
    });
}

test('compiled: a write reaching the end of the track keeps the next head unchanged', () => {
    const {board, original} = boot('compiled', writeRequest({ax: 0x0302, cx: 3, dx: 0}), {
        writable: true,
        prepareMedia: image => image.fill(0x7d, 1024, 2048)
    });
    const result = board.runPhases(20000);
    const expected = original.slice();
    expected.fill(0, 1024, 1536);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eflags & 1, 1);
    assert.equal(result.postByte, 4);
    assert.equal(result.isa8237.transferred, 1024);
    assert.deepEqual(board.exportFloppyImage(), expected);
});
