import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const POST_FIRST = 0x11, POST_SECOND = 0x5a;

// The first pass leaves a mark in SRAM and asks for a reset with a memory
// cycle right behind it. The second pass must find the mark, and no write from
// after the command.
const RESTART = `
    xor ax,ax
    mov ds,ax
    cmp word ptr [600h],1234h
    je second
    mov word ptr [600h],1234h
    mov al,11h
    out 80h,al
    in al,64h
    test al,3
    jnz failed
    mov al,0feh
    out 64h,al
    mov word ptr [600h],0
    mov word ptr [600h],0
    hlt
second:
    mov al,5ah
    out 80h,al
    hlt
failed:
    mov al,0ffh
    out 80h,al
    hlt
`;

function board(netBackend, source, options = {}) {
    const media = createI80386DXFloppyBootImage();
    media.floppyImage.set(assembleRaw(source, 0x7c00));
    return createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, atDMA: true, floppy: true, floppyBIOS: true,
        pic: true, interrupts: true, systemServices: true, resetPort: true, ...media, ...options
    });
}

const ALL = {com1: true, pit: true, speaker: true, rtc: true, atPIC: true, npx: true, nmi: true, haltCycle: true};
for (const [name, options] of [['plain', {}], ['full', ALL], ['pipelined', {pipelining: true}], ['387 without its port', {npx: true}]]) {
    test(`port 64h restarts a ${name} board alike in both solvers`, () => {
        const [reference, compiled] = ['reference', 'compiled'].map(backend => {
            const wired = board(backend, RESTART, options);
            wired.stepPhase({reset: true});
            return {wired, state: wired.runPhases(120000)};
        });
        assert.equal(compiled.state.cpu.status, 'halted');
        assert.equal(compiled.state.postByte, POST_SECOND);
        assert.deepEqual(compiled.state, reference.state);
        assert.deepEqual(compiled.wired.inspectMemory('ram0'), reference.wired.inspectMemory('ram0'));
    });
}

test('direct batches keep the phase of every reset', () => {
    const batched = board('compiled', RESTART, ALL);
    const stepped = board('compiled', RESTART, ALL);
    batched.stepPhase({reset: true});
    stepped.stepPhase({reset: true});
    const end = batched.runPhases(120000);
    while (stepped.snapshot().phases < end.phases) stepped.stepPhase();
    assert.deepEqual(stepped.snapshot(), end);
});

test('a checkpoint taken before or during the pulse restarts at the same phase', () => {
    const wired = board('compiled', RESTART, ALL);
    wired.stepPhase({reset: true});
    while (wired.snapshot().postByte !== POST_FIRST) wired.stepPhase();
    const saved = [];
    for (let phase = 0; phase < 400; phase++) {
        if (wired.canCheckpoint()) saved.push(wired.saveCheckpoint());
        wired.stepPhase();
    }
    const end = wired.runPhases(120000);
    assert.equal(end.postByte, POST_SECOND);
    assert.ok(saved.some(({resetPort}) => resetPort.remaining));
    for (const checkpoint of saved) {
        const resumed = board('compiled', RESTART, {...ALL, checkpoint});
        assert.deepEqual(resumed.runPhases(200000), end);
    }
});

test('the reset wire is what restarts the CPU', () => {
    const wired = board('compiled', RESTART, {
        editWires: wires => wires.map(link => link.from === 'reset_port' && link.to === 'cpu' ?
            {...link, from: 'inputs', fromTerminal: 'reset'} : link)
    });
    wired.stepPhase({reset: true});
    const state = wired.runPhases(120000);
    assert.equal(state.cpu.status, 'halted');
    assert.equal(state.postByte, POST_FIRST);
});

test('port 64h refuses other commands, and a board without the option has no port', () => {
    const other = RESTART.replace('mov al,0feh', 'mov al,0ddh');
    const wired = board('compiled', other);
    wired.stepPhase({reset: true});
    assert.throws(() => wired.runPhases(120000), {code: 'UNSUPPORTED_RESET_PORT_COMMAND'});
    const stock = board('compiled', RESTART, {resetPort: false});
    stock.stepPhase({reset: true});
    assert.throws(() => stock.runPhases(120000), {code: 'FLOATING'});
    assert.throws(() => board('compiled', RESTART, {resetPort: 1}), TypeError);
});
