import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXFloppyBootImage, createI80386DXFloppyBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

function board(netBackend, source, options = {}) {
    const media = createI80386DXFloppyBootImage();
    media.floppyImage.set(assembleRaw(source, 0x7c00));
    return createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, atDMA: true, floppy: true, floppyBIOS: true,
        pic: true, interrupts: true, com1: true, keyboardIRQ: true, ...media, ...options
    });
}

function boot(wired) {
    wired.stepPhase({reset: true});
    while (wired.snapshot().postByte !== 0x11) wired.stepPhase();
}

const text = wired => Buffer.from(wired.drainSerial()).toString('latin1');

// Reads the disk while the keys arrive, then echoes COUNT of them.
const typeAhead = count => `
    sti
    mov al,11h
    out 80h,al
    mov cx,3
again:
    push cx
    mov ax,0201h
    mov bx,8000h
    mov cx,1
    xor dx,dx
    int 13h
    pop cx
    loop again
    mov cx,${count}
echo:
    xor ah,ah
    int 16h
    mov ah,0eh
    int 10h
    loop echo
    mov al,5ah
    out 80h,al
    cli
    hlt
`;

for (const [name, options] of [['plain', {}], ['full', {pit: true, rtc: true, atPIC: true, npx: true, systemServices: true}]]) {
    test(`keys typed during disk work reach a ${name} board alike in both solvers`, () => {
        const [reference, compiled] = ['reference', 'compiled'].map(backend => {
            const wired = board(backend, typeAhead(8), options);
            boot(wired);
            for (const key of Buffer.from('type fox')) {
                wired.serialIn(key);
                wired.runPhases(3000);
            }
            const state = wired.runPhases(60000);
            return {state, output: text(wired)};
        });
        assert.equal(compiled.output, 'type fox');
        assert.equal(compiled.state.postByte, 0x5a);
        assert.deepEqual(compiled, reference);
    });
}

test('polling loses the same keys', () => {
    const wired = board('compiled', typeAhead(8), {keyboardIRQ: false});
    boot(wired);
    for (const key of Buffer.from('type fox')) {
        wired.serialIn(key);
        wired.runPhases(3000);
    }
    wired.runPhases(60000);
    assert.notEqual(text(wired), 'type fox');
});

test('a full queue holds a sender which waits for room, through a checkpoint', () => {
    const source = typeAhead(40);
    let wired = board('compiled', source);
    boot(wired);
    const keys = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyzABCD');
    let sent = 0, most = 0, output = '', resumed = false;
    for (let turn = 0; turn < 3000 && output.length < keys.length; turn++) {
        while (sent < keys.length && wired.serialIn(keys[sent], {waitForRoom: true})) sent++;
        wired.runPhases(256);
        output += text(wired);
        most = Math.max(most, sent - output.length);
        if (!resumed && sent - output.length === 16 && wired.canCheckpoint()) {
            resumed = true;
            wired = board('compiled', source, {checkpoint: wired.saveCheckpoint()});
        }
    }
    assert.equal(output, keys.toString());
    assert.ok(resumed);
    assert.ok(most >= 16);
});

test('INT 14h receives from the queue and reports it', () => {
    const wired = board('compiled', `
        mov ax,00e3h
        xor dx,dx
        int 14h
        sti
        mov al,11h
        out 80h,al
    wait_key:
        mov ah,3
        int 14h
        test ah,1
        jz wait_key
        mov ah,2
        int 14h
        out 80h,al
        mov ah,3
        int 14h
        mov bl,ah
        mov ah,2
        int 14h
        mov al,bl
        cli
        hlt
    `);
    boot(wired);
    wired.serialIn(0x6b);
    const state = wired.runPhases(60000);
    assert.equal(state.cpu.status, 'halted');
    assert.equal(state.postByte, 0x6b);
    // AL has the line status once the queue is empty, and AH the time-out.
    assert.equal(state.cpu.eax & 0x8081, 0x8000);
});

test('the option is strict and leaves the published ROM alone', () => {
    const options = {int13: true, serialTeletype: true, pit: true};
    assert.deepEqual(createI80386DXFloppyBootROM({...options, keyboardIRQ: false}), createI80386DXFloppyBootROM(options));
    assert.throws(() => board('compiled', 'hlt', {keyboardIRQ: 1}), TypeError);
    assert.throws(() => board('compiled', 'hlt', {com1: false}), /keyboardIRQ requires/);
});
