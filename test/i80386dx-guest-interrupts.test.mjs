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

/** Come back from protected mode with a 32-bit stack segment, as a boot loader does. */
const wideStack = body => `
    cli
    mov ax,0
    mov ds,ax
    db 0fh,01h,16h
    dw offset table
    db 0fh,20h,0c0h
    or al,1
    db 0fh,22h,0c0h
    mov bx,8
    mov ss,bx
    and al,0feh
    db 0fh,22h,0c0h
    mov ax,0
    mov ss,ax
    mov cx,200
again:
    push cx
    push ds
    pop ds
    pop cx
    loop again
    ${body}
    hlt
gdt:
    dw 0,0,0,0
    dw 0ffffh,0,9200h,0cfh
table:
    dw 15
    dw offset gdt
    dw 0`;

test('compiled: real mode with a 32-bit stack segment runs in batches and leaves the same machine', () => {
    const stepped = boot('compiled', wideStack('mov al,5ah\nout 80h,al'));
    const batched = boot('compiled', wideStack('mov al,5ah\nout 80h,al'));
    const result = batched.runPhases(30000);
    while (stepped.snapshot().phases < result.phases) stepped.stepPhase();
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.postByte, 0x5a);
    assert.deepEqual(result, stepped.snapshot());
});

test('compiled: real mode with a 32-bit stack segment stops at a vector without a handler', () => {
    const stepped = boot('compiled', wideStack('int 60h'));
    const batched = boot('compiled', wideStack('int 60h'));
    assert.throws(() => batched.runPhases(30000), {code: 'UNINITIALIZED_BOOT_VECTOR'});
    assert.throws(() => { for (let i = 0; i < 30000; i++) stepped.stepPhase(); }, {code: 'UNINITIALIZED_BOOT_VECTOR'});
    const {cpu} = batched.snapshot();
    assert.deepEqual(cpu, stepped.snapshot().cpu);
    const code = address => batched.inspectMemory(`ram${address & 3}`).bytes[address >>> 2];
    assert.deepEqual([code(cpu.csBase + cpu.eip), code(cpu.csBase + cpu.eip + 1)], [0xcd, 0x60]);
});
