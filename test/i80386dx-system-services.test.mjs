import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {
    createI80386DXFloppyBootImage, createI80386DXFloppyBootROM, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

function run(netBackend, source, options = {}) {
    const media = createI80386DXFloppyBootImage();
    media.floppyImage.set(assembleRaw(source, 0x7c00));
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, atDMA: true, floppy: true,
        floppyBIOS: true, pic: true, interrupts: true, systemServices: true, ...media, ...options
    });
    board.stepPhase({reset: true});
    return board.runPhases(20000);
}

// Each call starts with the opposite carry, so the handler has to set it.
const calls = `
    mov ax,8812h
    stc
    int 15h
    jc failed
    cmp ax,0
    jne failed
    mov ax,0c034h
    clc
    int 15h
    jnc failed
    cmp ax,8634h
    jne failed
    cmp sp,8000h
    jne failed
    mov al,5ah
    jmp report
failed:
    mov al,0ffh
report:
    out 80h,al
    hlt
`;

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: INT 15h reports no extended memory and refuses other functions`, () => {
        const result = run(backend, calls);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
    });
}

test('compiled: INT 15h answers on a board with every BIOS option', () => {
    const result = run('compiled', calls, {com1: true, pit: true, rtc: true, atPIC: true, npx: true});
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.postByte, 0x5a);
});

// Probes for later adapters and services, with the answer each one gets.
const probes = [
    [0x10, 0x1a00, 0x1a00], [0x10, 0x1200, 0x1200], [0x10, 0x4f00, 0x4f00], [0x16, 0x0305, 0x0305],
    [0x16, 0x0900, 0x0900], [0x14, 0x0400, 0x8000], [0x10, 0x0f00, 0x5003]
].map(([vector, ax, expected]) => `
    mov ax,${ax}
    int ${vector}
    cmp ax,${expected}
    jne failed
`).join('');

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: BIOS functions the ROM lacks return as on an older BIOS`, () => {
        const result = run(backend, `${probes}
            mov ax,0b101h
            clc
            int 1ah
            jnc failed
            cmp ax,0b101h
            jne failed
            mov ah,0
            int 1ah
            cmp cx,0
            ${calls.slice(calls.indexOf('jne failed'))}`, {com1: true});
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
    });
}

test('compiled: text functions with arguments the screen cannot show still fault', () => {
    for (const setup of ['mov ax,0b00h', 'mov ax,1104h\nmov bl,1', 'mov ax,1300h\nmov bh,1']) {
        assert.throws(() => run('compiled', `${setup}\nint 10h\nhlt`, {com1: true}), {code: 'UNSUPPORTED_BOOT_OPCODE'});
    }
    assert.throws(() => run('compiled', 'mov ax,1a00h\nint 10h\nhlt', {com1: true, systemServices: false}),
        {code: 'UNSUPPORTED_BOOT_OPCODE'});
});

test('the system services change only the vectors and add their handlers to the ROM', () => {
    const options = {int13: true, serialTeletype: true, pit: true, rtc: true, atPIC: true, npx: true};
    const stock = createI80386DXFloppyBootROM(options);
    const extended = createI80386DXFloppyBootROM({...options, systemServices: true});
    const changed = [...stock.keys()].filter(index => stock[index] !== extended[index]);
    assert.ok(changed.length > 0);
    assert.ok(changed.every(index => (index >= 0x800 && index < 0xa00) || (index >= 0x1b00 && index < 0x1c00)));
    assert.throws(() => run('compiled', 'int 15h\nhlt', {systemServices: false}), {code: 'UNINITIALIZED_BOOT_VECTOR'});
    assert.throws(() => createI80386DXMemoryBoard({enabled: true, systemServices: true}), /systemServices requires/);
});
