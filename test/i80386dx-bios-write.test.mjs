import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {
    createI80386DXFloppyBIOSWriteImage, createI80386DXFloppyBootROM, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, media, writable = true) {
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage: 'pga132', floppy: true, floppyWritable: writable, atDMA: true,
        pic: true, interrupts: true, rom: createI80386DXFloppyBootROM({int13: true}), ...media
    });
    board.stepPhase({reset: true});
    return board;
}

function read(board, address, length) {
    const banks = [0, 1, 2, 3].map(lane => board.inspectMemory(`ram${lane}`).bytes);
    return Uint8Array.from({length}, (_, index) => {
        const offset = address + index;
        return banks[offset & 3][offset >>> 2];
    });
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: boot code writes and reads back a diskette sector using INT 13h`, () => {
        const media = createI80386DXFloppyBIOSWriteImage();
        const board = boot(backend, media);
        const result = board.runPhases(32000);
        const expected = media.floppyImage.slice(512);
        expected.set([0xd6, 0x6b, 0x34, 0x21]);
        expected.set([0xfe, 0xdc, 0xba, 0x98], 508);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.sp, 0x8000);
        assert.equal(result.cpu.eflags & 1, 0);
        assert.equal(result.cpu.softwareInterruptCount, 3);
        assert.equal(result.cpu.interruptCount, 7);
        assert.equal(result.isa8237.transferred, 2048);
        assert.equal(result.isa8237.terminalCounts, 4);
        assert.equal(result.postByte, 0xd6);
        assert.equal(read(board, 0x441, 1)[0], 0);
        assert.deepEqual(read(board, 0x8200, 512), expected);
        const exported = board.exportFloppyImage();
        assert.deepEqual(exported.subarray(512), expected);
        assert.deepEqual(exported.subarray(0, 512), media.floppyImage.subarray(0, 512));
        assert.ok(media.floppyImage.subarray(512).every(byte => byte === 0xe5));
    });
}

test('compiled: AH=01h reports the protected write failure and leaves the disk untouched', () => {
    const media = createI80386DXFloppyBIOSWriteImage();
    const board = boot('compiled', media, false);
    const result = board.runPhases(24000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eflags & 1, 1);
    assert.equal(result.cpu.softwareInterruptCount, 3);
    assert.equal(result.cpu.interruptCount, 5);
    assert.equal(result.isa8237.transferred, 1024);
    assert.equal(result.postByte, 3);
    assert.equal(read(board, 0x441, 1)[0], 3);
    assert.deepEqual(read(board, 0x40, 4), new Uint8Array(4));
    assert.deepEqual(board.exportFloppyImage(), media.floppyImage);
});

test('compiled: an invalid write buffer sets the saved carry flag before seek or DMA', () => {
    const media = createI80386DXFloppyBIOSWriteImage();
    media.floppyImage.set(assembleRaw(`
        mov ax,1000h
        mov ds,ax
        mov ax,0301h
        mov bx,0fe01h
        mov cx,2
        mov dx,0
        int 13h
        mov al,ah
        out 80h,al
        hlt
    `, 0x7c00));
    const board = boot('compiled', media);
    const result = board.runPhases(12000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eflags & 1, 1);
    assert.equal(result.cpu.interruptCount, 1);
    assert.equal(result.isa8237.transferred, 512);
    assert.equal(result.postByte, 9);
    assert.equal(read(board, 0x441, 1)[0], 9);
    assert.deepEqual(board.exportFloppyImage(), media.floppyImage);
});

test('compiled: status queries preserve the last error until a successful command clears it', () => {
    const media = createI80386DXFloppyBIOSWriteImage();
    media.floppyImage.set(assembleRaw(`
        stc
        mov ax,0100h
        int 13h
        jc unexpected_carry
        mov [056eh],ax
        mov ax,0601h
        int 13h
        mov ax,0100h
        int 13h
        jnc unexpected_carry
        mov [0570h],ax
        cmp ax,0
        mov ax,0100h
        int 13h
        jnc unexpected_carry
        mov [0572h],ax

        mov ax,0201h
        mov bx,8000h
        mov cx,2
        mov dx,0
        int 13h
        stc
        mov ax,0100h
        int 13h
        mov [0574h],ax
        mov al,0d6h
        out 80h,al
        hlt
    unexpected_carry:
        mov al,0ffh
        out 80h,al
        hlt
    `, 0x7c00));
    const board = boot('compiled', media);
    const result = board.runPhases(20000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eflags & 1, 0);
    assert.equal(result.cpu.softwareInterruptCount, 6);
    assert.equal(result.postByte, 0xd6);
    assert.deepEqual([...read(board, 0x56e, 8)], [0, 0, 0, 1, 0, 1, 0, 0]);
    assert.equal(read(board, 0x441, 1)[0], 0);
});

function formatMedia({offset = 0x600, count = 2, firstCylinder = 1, tableSetup = '', sramBytes = 0x10000} = {}) {
    const floppyGeometry = {cylinders: 2, heads: 2, sectors: 2, bytesPerSector: 512};
    const floppyImage = new Uint8Array(8 * 512).fill(0xe5);
    floppyImage.set(assembleRaw(`
        mov word ptr [0600h],${0x100 | firstCylinder}
        mov word ptr [0602h],0202h
        mov word ptr [0604h],0101h
        mov word ptr [0606h],0201h
        ${tableSetup}
        mov ax,${0x500 | count}
        mov bx,${offset}
        mov cx,01ffh
        mov dx,0100h
        stc
        int 13h
        mov [0608h],ax
        mov al,ah
        out 80h,al
        hlt
    `, 0x7c00));
    floppyImage.set([0x55, 0xaa], 510);
    return {
        floppyImage, floppyGeometry, sramBytes,
        rom: createI80386DXFloppyBootROM({int13: true, floppyGeometry, sramBytes})
    };
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: INT 13h formats the requested track from a DMA sector ID list`, () => {
        const media = formatMedia();
        const board = boot(backend, media);
        const result = board.runPhases(24000);
        const expected = media.floppyImage.slice();
        expected.fill(0xf6, 6 * 512);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.eflags & 1, 0);
        assert.equal(result.isa8237.transferred, 512 + 8);
        assert.equal(result.isa8237.terminalCounts, 2);
        assert.equal(result.postByte, 0);
        assert.deepEqual([...read(board, 0x600, 10)], [1, 1, 2, 2, 1, 1, 1, 2, 2, 0]);
        assert.deepEqual(board.exportFloppyImage(), expected);
    });
}

for (const {name, options, writable, status, bytes} of [
    {name: 'read-only media', writable: false, status: 3, bytes: 0},
    {name: 'a sector ID from another track', options: {firstCylinder: 0}, status: 4, bytes: 4},
    {name: 'a descriptor list crossing the DMA page', options: {offset: 0xfff9}, status: 9, bytes: 0},
    {name: 'a count larger than the track', options: {count: 3}, status: 1, bytes: 0}
]) {
    test(`compiled: INT 13h format rejects ${name} without changing the image`, () => {
        const media = formatMedia(options);
        const board = boot('compiled', media, writable);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.eflags & 1, 1);
        assert.equal(result.isa8237.transferred, 512 + bytes);
        assert.equal(result.postByte, status);
        assert.equal(read(board, 0x441, 1)[0], status);
        assert.deepEqual(board.exportFloppyImage(), media.floppyImage);
    });
}

function formatTableVector(segment, offset) {
    return `
        mov word ptr [0078h],${offset}
        mov word ptr [007ah],${segment}
    `;
}

function formatRAMTable({size = 2, sectors = 2, fill = 0xa7} = {}) {
    return `
        ${formatTableVector(0x40, 0x310)}
        mov word ptr [0713h],${(sectors << 8) | size}
        mov word ptr [0717h],${(fill << 8) | 0x50}
    `;
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: INT 13h format uses the fill byte from a guest's INT 1Eh table`, () => {
        const media = formatMedia({tableSetup: formatRAMTable()});
        const board = boot(backend, media);
        const result = board.runPhases(24000);
        const expected = media.floppyImage.slice();
        expected.fill(0xa7, 6 * 512);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.eflags & 1, 0);
        assert.equal(result.postByte, 0);
        assert.equal(result.isa8237.transferred, 520);
        assert.deepEqual(board.exportFloppyImage(), expected);
        assert.deepEqual([...read(board, 0x78, 4)], [0x10, 3, 0x40, 0]);
        assert.deepEqual([...read(board, 0x717, 2)], [0x50, 0xa7]);
    });
}

test('compiled: track formatting uses the default fill with a null INT 1Eh vector', () => {
    const media = formatMedia({tableSetup: formatTableVector(0, 0)});
    const board = boot('compiled', media);
    const result = board.runPhases(24000);
    const expected = media.floppyImage.slice();
    expected.fill(0xf6, 6 * 512);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.postByte, 0);
    assert.equal(result.cpu.eflags & 1, 0);
    assert.deepEqual(board.exportFloppyImage(), expected);
});

test('compiled: the format table can span two mapped physical pages', () => {
    const media = formatMedia({sramBytes: 0x20000, tableSetup: `
        ${formatTableVector(0xfff, 0x0c)}
        mov ax,0fffh
        mov es,ax
        mov word ptr es:[000fh],0202h
        mov word ptr es:[0013h],0050h
        xor ax,ax
        mov es,ax
    `});
    const board = boot('compiled', media);
    const result = board.runPhases(24000);
    const expected = media.floppyImage.slice();
    expected.fill(0, 6 * 512);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.postByte, 0);
    assert.equal(result.cpu.eflags & 1, 0);
    assert.deepEqual(board.exportFloppyImage(), expected);
});

for (const [label, tableSetup] of [
    ['a table with an unsupported sector size', formatRAMTable({size: 1})],
    ['a table with too few sectors', formatRAMTable({sectors: 1})],
    ['a table outside installed SRAM', formatTableVector(0x2000, 0)],
    ['a table that wraps its segment offset', formatTableVector(0, 0xfffc)],
    ['a table that crosses the ROM boundary', formatTableVector(0xfff0, 0x00f8)]
]) {
    test(`compiled: INT 13h format rejects ${label} before seek and DMA`, () => {
        const media = formatMedia({tableSetup});
        const board = boot('compiled', media);
        const result = board.runPhases(16000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.eflags & 1, 1);
        assert.equal(result.postByte, 1);
        assert.equal(result.cpu.interruptCount, 1);
        assert.equal(result.isa8237.transferred, 512);
        assert.deepEqual(board.exportFloppyImage(), media.floppyImage);
    });
}
