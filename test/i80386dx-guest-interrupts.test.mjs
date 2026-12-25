import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, source, options = {}) {
    const media = createI80386DXFloppyBootImage();
    media.floppyImage.set(assembleRaw(source, 0x7c00));
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, atDMA: true, floppy: true,
        floppyBIOS: true, com1: true, pic: true, interrupts: true, ...media, ...options
    });
    board.stepPhase({reset: true});
    return board;
}

// Installs the handler, which adds AX to DX, and calls it once.
const hooked = (vector, ax) => `
    xor ax,ax
    mov ds,ax
    mov word ptr [${vector * 4}],offset handler
    mov word ptr [${vector * 4 + 2}],ax
    mov dx,1000h
    mov ax,${ax}
    int ${vector}
    mov ax,dx
    cmp ax,${0x1000 + ax}
    mov al,5ah
    je report
    mov al,0ffh
report:
    out 80h,al
    hlt
handler:
    add dx,ax
    iret
`;

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: INT 60h enters a handler the guest installed`, () => {
        const result = boot(backend, hooked(0x60, 0x1234)).runPhases(14000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
        assert.equal(result.cpu.sp, 0x8000);
        assert.equal(result.cpu.softwareInterruptCount, 1);
    });
}

test('compiled: INT 15h and, without COM1, INT 10h enter guest handlers', () => {
    for (const [vector, options] of [[0x15, {}], [0x10, {com1: false}]]) {
        const result = boot('compiled', hooked(vector, 0x0b00), options).runPhases(14000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
    }
});

test('compiled: a hooked INT 10h still refuses a function the ROM cannot answer', () => {
    const board = boot('compiled', hooked(0x10, 0x0b00));
    assert.throws(() => board.runPhases(14000), /UNSUPPORTED_BOOT_OPCODE: INT 10h/);
});

test('compiled: INT 60h without a handler faults before writing its frame', () => {
    const board = boot('compiled', 'int 60h\nhlt');
    assert.throws(() => board.runPhases(14000), {code: 'UNINITIALIZED_BOOT_VECTOR'});
    const {cpu} = board.snapshot();
    assert.equal(cpu.sp, 0x8000);
    assert.equal(cpu.softwareInterruptCount, undefined);
});
