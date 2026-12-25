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

test('the system services add only their handler and its vector to the ROM', () => {
    const options = {int13: true, serialTeletype: true, pit: true, rtc: true, atPIC: true, npx: true};
    const stock = createI80386DXFloppyBootROM(options);
    const extended = createI80386DXFloppyBootROM({...options, systemServices: true});
    const changed = [...stock.keys()].filter(index => stock[index] !== extended[index]);
    assert.ok(changed.length > 0);
    assert.ok(changed.every(index => (index >= 0x800 && index < 0xa00) || (index >= 0x1b00 && index < 0x1b40)));
    assert.throws(() => run('compiled', 'int 15h\nhlt', {systemServices: false}), {code: 'UNINITIALIZED_BOOT_VECTOR'});
    assert.throws(() => createI80386DXMemoryBoard({enabled: true, systemServices: true}), /systemServices requires/);
});
