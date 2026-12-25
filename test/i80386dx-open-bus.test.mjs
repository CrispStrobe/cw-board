import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {CompiledDigitalCircuit} from '../src/experimental/compiled-digital-circuit.js';
import {DigitalCircuit} from '../src/experimental/digital-circuit.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const PASS = 0x5a;
const BUDGETS = [1, 4, 7, 33, 250, 1021];
const HARDWARE = {sramBytes: 0xa0000, atDMA: true, floppy: true, pic: true, interrupts: true, openBus: true};
const FULL = {com1: true, pit: true, speaker: true, rtc: true, atPIC: true, npx: true, resetPort: true, extendedMemory: true};

// Mixed widths and alignments, with SRAM and device cycles between them.
const PROBE = `
    xor ax,ax
    mov ds,ax
    mov ax,0d000h
    mov es,ax
    mov cx,3
again:
    mov word ptr es:[10h],1234h
    mov byte ptr es:[13h],56h
    mov [600h],cx
    cmp word ptr es:[10h],0ffffh
    jne failed
    cmp word ptr es:[13h],0ffffh
    jne failed
    cmp byte ptr es:[12h],0ffh
    jne failed
    cmp [600h],cx
    jne failed
    mov dx,5658h
    mov al,cl
    out dx,al
    xor ax,ax
    in al,dx
    cmp ax,0ffh
    jne failed
    inc dx
    in ax,dx
    cmp ax,0ffffh
    jne failed
    in al,21h
    mov bl,al
    out 21h,al
    in al,21h
    cmp al,bl
    jne failed
    loop again
    mov al,5ah
    jmp report
failed:
    mov al,0ffh
report:
    out 80h,al
    hlt
`;

function software(source) {
    const media = createI80386DXFloppyBootImage();
    media.floppyImage.set(assembleRaw(source, 0x7c00, {longJumps: true}));
    return {floppyBIOS: true, systemServices: true, ...media};
}

function start(source, options = {}) {
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', ...HARDWARE, ...software(source), ...options
    });
    if (!options.checkpoint) board.stepPhase({reset: true});
    return board;
}

function finish(board) {
    const state = board.runPhases(120000);
    assert.equal(state.cpu.status, 'halted');
    return state;
}

test('both solvers let any driver override a pull-up', () => {
    const parts = [
        {id: 'a', pins: ['out', 'free'], outputs: ['out', 'free']}, {id: 'b', pins: ['out'], outputs: ['out']},
        {id: 'pack', pins: ['r1', 'r2', 'spare'], pullups: ['r1', 'spare']}
    ];
    const wires = [
        {from: 'a', fromTerminal: 'out', to: 'pack', toTerminal: 'r1'},
        {from: 'b', fromTerminal: 'out', to: 'pack', toTerminal: 'r1'},
        {from: 'a', fromTerminal: 'free', to: 'pack', toTerminal: 'r2'}
    ];
    const circuits = [DigitalCircuit, CompiledDigitalCircuit].map(Circuit => new Circuit({enabled: true, parts, wires}));
    const read = (circuit, pin) => {
        try {
            return circuit.require('pack', pin);
        } catch (error) {
            return error.code;
        }
    };
    const levels = [0, 1, 'Z', 'X'];
    for (const a of [...levels, ...levels.toReversed()]) {
        for (const b of levels) {
            const seen = circuits.map(circuit => {
                circuit.drive('a', {out: a});
                circuit.drive('b', {out: b});
                circuit.settle();
                return ['r1', 'r2', 'spare'].map(pin => read(circuit, pin));
            });
            assert.deepEqual(seen[1], seen[0], `${a} ${b}`);
            if (a === 'Z' && b === 'Z') assert.deepEqual(seen[0], [1, 'FLOATING', 1]);
            if (a === 0 && b === 'Z') assert.equal(seen[0][0], 0);
            if (a === 0 && b === 1) assert.notEqual(typeof seen[0][0], 'number');
        }
    }
});

for (const [hardware, options] of [['plain', {}], ['full', FULL], ['pipelined', {pipelining: true}]]) {
    test(`both solvers agree on a ${hardware} board`, () => {
        const [reference, compiled] = ['reference', 'compiled'].map(netBackend =>
            finish(start(PROBE, {...options, netBackend})));
        assert.equal(compiled.postByte, PASS);
        assert.deepEqual(compiled, reference);
    });
}

test('direct batches and checkpoints keep every phase', () => {
    const stepped = start(PROBE, FULL), batched = start(PROBE, FULL), saved = [];
    let state = batched.snapshot();
    for (let turn = 0; state.postByte === null || state.cpu.status !== 'halted'; turn++) {
        assert.ok(state.phases < 120000);
        state = batched.runPhases(BUDGETS[turn % BUDGETS.length]);
        while (stepped.snapshot().phases < state.phases) {
            stepped.stepPhase();
            if (stepped.canCheckpoint() && stepped.snapshot().phases % 5 === 0) saved.push(stepped.saveCheckpoint());
        }
        assert.deepEqual(state, stepped.snapshot());
    }
    assert.equal(state.postByte, PASS);
    assert.ok(saved.length > 5);
    for (const checkpoint of saved.slice(-10)) {
        assert.deepEqual(start(PROBE, {...FULL, checkpoint}).runPhases(120000), state);
    }
    assert.throws(() => start(PROBE, {...FULL, openBus: false, checkpoint: saved.at(-1)}));
});

test('the resistors only work as they are wired', () => {
    const cut = pin => wires => wires.filter(link => link.to !== 'data_pullups' || link.toTerminal !== pin);
    for (const netBackend of ['reference', 'compiled']) {
        for (const pin of ['common', 'd5']) {
            const board = start(PROBE, {netBackend, editWires: cut(pin)});
            assert.throws(() => board.runPhases(120000), {code: 'FLOATING'}, pin);
        }
    }
});

test('a drawn circuit has the resistors', () => {
    const {board, options} = createI80386DXCircuitBoard(draw386Board(HARDWARE).document, software(PROBE));
    assert.equal(options.openBus, true);
    board.stepPhase({reset: true});
    assert.deepEqual(finish(board), finish(start(PROBE)));
});

test('a board without the option still faults', () => {
    const run = source => start(source, {openBus: false}).runPhases(120000);
    assert.throws(() => run('mov dx,5658h\nin al,dx\nhlt'), {code: 'FLOATING'});
    assert.throws(() => run('mov dx,5658h\nout dx,al\nhlt'), {code: 'UNMAPPED_CYCLE'});
    assert.throws(() => start(PROBE, {openBus: 1}), TypeError);
    assert.throws(() => start(PROBE, {nativeBusModule: {}}), RangeError);
});
