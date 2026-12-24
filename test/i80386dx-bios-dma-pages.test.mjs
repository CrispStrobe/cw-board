import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const floppyGeometry = {cylinders: 1, heads: 1, sectors: 2, bytesPerSector: 512};
const payload = Uint8Array.from({length: 512}, (_, index) => (index * 37 + 0x53) & 0xff);

function boot(netBackend, {sramBytes = 0x40000, segment, offset, source, writable = false}) {
    const floppyImage = new Uint8Array(1024);
    floppyImage.set(assembleRaw(`
        mov ax,0100h
        mov ss,ax
        mov sp,0701h
        mov ds,ax
        mov ax,55aah
        mov [0441h],ax
        mov ax,0200h
        mov ds,ax
        mov bp,0666h
        mov ax,${segment}
        mov es,ax
        mov bx,${offset}
        mov cx,2
        mov dx,0
        ${source}
        mov [0574h],ax
        mov [0576h],bp
        mov [0578h],dx
        hlt
    `, 0x7c00));
    floppyImage.set([0x55, 0xaa], 510);
    floppyImage.set(payload, 512);
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, sramBytes, atDMA: true,
        floppy: true, floppyBIOS: true, floppyWritable: writable, pic: true, interrupts: true, floppyImage, floppyGeometry
    });
    board.stepPhase({reset: true});
    return {board, floppyImage, result: board.runPhases(24000)};
}

function read(board, start, size) {
    const bank = start >>> 17;
    const lanes = Array.from({length: 4}, (_, lane) => board.inspectMemory(`ram${bank * 4 + lane}`).bytes);
    return Uint8Array.from({length: size}, (_, index) => {
        const address = start + index;
        return lanes[address & 3][(address & 0x1ffff) >>> 2];
    });
}

const readOne = 'mov ax,0201h\nint 13h';

function checkReturn(board, result, ax, status) {
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eflags & 1, status === 0 ? 0 : 1);
    assert.equal(result.cpu.sp, 0x701);
    assert.deepEqual([...read(board, 0x2574, 6)], [ax & 0xff, ax >>> 8, 0x66, 0x06, 0, 0]);
    assert.deepEqual([...read(board, 0x441, 1)], [status]);
    assert.deepEqual([...read(board, 0x1441, 2)], [0xaa, 0x55]);
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: BIOS reads the FreeDOS buffer across nonzero DS and SS`, () => {
        const {board, result, floppyImage} = boot(backend, {segment: 0x1fe0, offset: 0x63a0, source: readOne});
        checkReturn(board, result, 1, 0);
        assert.equal(result.cpu.interruptCount, 3);
        assert.equal(result.isa8237.channel2.page, 2);
        assert.equal(result.isa8237.transferred, 1024);
        assert.deepEqual(read(board, 0x261a0, 512), payload);
        assert.deepEqual(board.exportFloppyImage(), floppyImage);
    });

    test(`${backend}: a disk write can end at the last byte of page three`, () => {
        const {board, result, floppyImage} = boot(backend, {
            segment: 0x3000, offset: 0xfe00, writable: true,
            source: 'mov ax,0301h\nint 13h'
        });
        checkReturn(board, result, 1, 0);
        assert.equal(result.isa8237.channel2.page, 3);
        assert.equal(result.isa8237.transferred, 1024);
        const expected = floppyImage.slice();
        expected.fill(0, 512);
        assert.deepEqual(board.exportFloppyImage(), expected);
    });
}

test('compiled: a 128 KiB board accepts a page-one alias that carries from the DMA offset', () => {
    const {board, result} = boot('compiled', {sramBytes: 0x20000, segment: 0x0fff, offset: 0x210, source: readOne});
    checkReturn(board, result, 1, 0);
    assert.equal(result.isa8237.channel2.page, 1);
    assert.equal(result.isa8237.channel2.baseAddr, 0x200);
    assert.deepEqual(read(board, 0x10200, 512), payload);
});

test('compiled: the boot loader copies its DMA sector to a far pointer in the guest stack', () => {
    const {board, result} = boot('compiled', {
        segment: 0x1fe0, offset: 0x63a0, source: `
            ${readOne}
            jc failed
            mov bx,0600h
            mov [bp-104h],bx
            mov ax,0300h
            mov es,ax
            mov [bp-102h],es
            mov ax,1fe0h
            mov ds,ax
            mov si,63a0h
            push di
            les di,[bp-104h]
            mov ax,512
            mov cx,ax
            cld
            rep movsb
            pop di
            mov cl,9
            shr ax,cl
            push ax
            mov ax,0200h
            mov ds,ax
            pop ax
        failed:
    `});
    checkReturn(board, result, 1, 0);
    assert.deepEqual(read(board, 0x3600, 512), payload);
});

for (const [name, sramBytes, segment, offset] of [
    ['crosses from page two to page three', 0x40000, 0x2000, 0xfe01],
    ['would address page one on a 64 KiB board', 0x10000, 0x1000, 0],
    ['would address page two on a 128 KiB board', 0x20000, 0x2000, 0],
    ['would address page four on a 256 KiB board', 0x40000, 0x3fff, 0x10],
    ['would exceed one MiB without wrapping into low SRAM', 0x40000, 0xffff, 0x9000],
    ['would start on the final BIOS-reserved byte', 0x40000, 0x0030, 0x0251]
]) {
    test(`compiled: BIOS rejects a read that ${name} before the FDC seek`, () => {
        const {board, floppyImage, result} = boot('compiled', {sramBytes, segment, offset, source: readOne});
        checkReturn(board, result, 0x900, 9);
        assert.equal(result.isa8237.channel2.page, 0);
        assert.equal(result.cpu.interruptCount, 1);
        assert.equal(result.isa8237.transferred, 512);
        assert.deepEqual(board.exportFloppyImage(), floppyImage);
    });
}
