import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {GEOMETRIES, imageSize} from '../src/upd765.js';
import {createI80386DXFloppyBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const custom = {cylinders: 256, heads: 1, sectors: 2, bytesPerSector: 512};

function boot(netBackend, geometry, profile, source) {
    const floppyImage = new Uint8Array(imageSize(geometry));
    floppyImage.set(assembleRaw(source, 0x7c00));
    floppyImage.set([0x55, 0xaa], 0x1fe);
    const board = createI80386DXMemoryBoard({
        enabled: true, netBackend, cpuPackage: 'pga132', floppy: true, atDMA: true, pic: true, interrupts: true,
        rom: createI80386DXFloppyBootROM({int13: true, floppyGeometry: profile}), floppyImage, floppyGeometry: geometry
    });
    board.stepPhase({reset: true});
    return board;
}

function read(board, start, size) {
    const banks = [0, 1, 2, 3].map(lane => board.inspectMemory(`ram${lane}`).bytes);
    return Array.from({length: size}, (_, index) => {
        const address = start + index;
        return banks[address & 3][address >>> 2];
    });
}

for (const [netBackend, profile, geometry, driveType] of [
    ['reference', '1.44m', GEOMETRIES['1.44m'], 4], ['compiled', custom, custom, 0]
]) {
    test(`${netBackend}: AH=08h returns geometry and a readable diskette parameter table`, () => {
        const board = boot(netBackend, geometry, profile, `
            mov ax,0400h
            int 13h
            mov ax,08ffh
            mov dx,0
            stc
            int 13h
            jc failed
            mov [0570h],ax
            mov ax,bx
            mov [0572h],ax
            mov ax,cx
            mov [0574h],ax
            mov ax,dx
            mov [0576h],ax
            mov ax,di
            mov [0578h],ax
            mov ax,es
            mov [057ah],ax
            mov ds,ax
            mov ax,[0703h]
            mov ss:[057ch],ax
            mov al,0d8h
            out 80h,al
            hlt
        failed:
            mov al,ah
            out 80h,al
            hlt
        `);
        const result = board.runPhases(16000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.eflags & 1, 0);
        assert.equal(result.cpu.softwareInterruptCount, 2);
        assert.equal(result.cpu.interruptCount, 1);
        assert.equal(result.isa8237.transferred, 512);
        assert.equal(result.postByte, 0xd8);
        assert.deepEqual(read(board, 0x570, 14), [
            0, 0, driveType, 0, geometry.sectors, geometry.cylinders - 1, 1, geometry.heads - 1,
            0, 7, 0, 0xf0, 2, geometry.sectors
        ]);
        assert.deepEqual(read(board, 0x78, 4), [0, 7, 0, 0xf0]);
        assert.deepEqual(read(board, 0x441, 1), [0]);
    });
}

for (const [name, profile, drive] of [['no configured geometry', undefined, 0], ['an absent drive', custom, 1]]) {
    test(`compiled: AH=08h rejects ${name} without a disk transfer`, () => {
        const board = boot('compiled', custom, profile, `
            mov ax,0800h
            mov dx,${drive}
            int 13h
            mov al,ah
            out 80h,al
            hlt
        `);
        const result = board.runPhases(12000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.eflags & 1, 1);
        assert.equal(result.cpu.interruptCount, 1);
        assert.equal(result.isa8237.transferred, 512);
        assert.equal(result.postByte, 7);
        assert.deepEqual(read(board, 0x441, 1), [7]);
    });
}

test('BIOS geometry must fit the wired CHS transfer service', () => {
    for (const limits of [{cylinders: 257}, {heads: 3}, {sectors: 64}, {bytesPerSector: 256}, {sectorBase: 0}]) {
        assert.throws(() => createI80386DXFloppyBootROM({int13: true, floppyGeometry: {...custom, ...limits}}), /wired BIOS requires/);
    }
});

test('compiled: a diskette keeps its configured geometry across BIOS reset', () => {
    const board = boot('compiled', custom, custom, `
        mov ax,0
        mov dx,0
        int 13h
        jc failed
        mov ax,0800h
        int 13h
        jc failed
        mov ax,cx
        out 80h,al
        hlt
    failed:
        mov al,0ffh
        out 80h,al
        hlt
    `);
    const result = board.runPhases(16000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.cpu.eflags & 1, 0);
    assert.equal(result.cpu.interruptCount, 3);
    assert.equal(result.cpu.softwareInterruptCount, 2);
    assert.equal(result.isa8237.transferred, 512);
    assert.equal(result.postByte, custom.sectors);
    assert.deepEqual(read(board, 0x78, 4), [0, 7, 0, 0xf0]);
});

test('compiled: format selection reports unavailable without a configured geometry', () => {
    const board = boot('compiled', custom, undefined, `
        xor dx,dx
        mov ax,1701h
        int 13h
        jnc failed
        cmp ax,0100h
        jne failed
        mov cx,0ff02h
        mov ax,1800h
        int 13h
        jnc failed
        cmp ax,0100h
        jne failed
        mov al,5ah
        out 80h,al
        hlt
    failed:
        mov al,0ffh
        out 80h,al
        hlt
    `);
    const result = board.runPhases(12000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.postByte, 0x5a);
    assert.equal(result.cpu.interruptCount, 1);
    assert.equal(result.isa8237.transferred, 512);
});
