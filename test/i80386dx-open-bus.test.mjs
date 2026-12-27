import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {CompiledDigitalCircuit} from '../src/experimental/compiled-digital-circuit.js';
import {DigitalCircuit} from '../src/experimental/digital-circuit.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {I80386DXPGA} from '../src/experimental/i80386dx-pga.js';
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

// A program which draws into the memory of an absent display, and the last bytes of SRAM.
const DRAW = `
    xor ax,ax
    mov ds,ax
    mov ax,0d000h
    mov es,ax
    mov ax,9001h
    db 8eh, 0e0h
    cld
    mov bp,3
frame:
    xor di,di
    mov ax,bp
    mov cx,40
    db 0f3h
    stosw
    mov cx,9
    db 0f3h, 66h, 0abh
    mov si,7c00h
    mov cx,21
    db 0f3h
    movsb
    mov cx,30
dot:
    mov [600h],cx
    mov es:[di],cl
    mov es:[di+3],cx
    db 26h, 66h, 89h, 45h, 1
    inc word ptr es:[di]
    cmp [600h],cx
    jne failed
    cmp word ptr es:[di],0ffffh
    jne failed
    add di,3
    loop dot
    db 64h, 0c7h, 6, 0efh, 0ffh, 34h, 12h
    db 64h, 80h, 3eh, 0efh, 0ffh, 34h
    jne failed
    dec bp
    jnz frame
    mov al,5ah
    jmp report
failed:
    mov al,0ffh
report:
    out 80h,al
    hlt
`;

// Writes to empty memory which direct batches carried out.
let dropped = 0;
// Reads of empty memory and of absent ports which direct batches carried out.
let direct = 0, directPorts = 0;
const counted = new WeakSet();
const {runMemoryCycles} = I80386DXPGA.prototype;
I80386DXPGA.prototype.runMemoryCycles = function(limit, interruptLevel, store) {
    if (!counted.has(store)) {
        counted.add(store);
        const {read, write, pollPort} = store;
        store.write = function(address, width, value) {
            const taken = write.call(this, address, width, value);
            if (taken && address >= 0xd0000 && address < 0xe0000) dropped++;
            return taken;
        };
        store.read = function(address, width) {
            if (address >= 0xd0000 && address < 0xe0000) direct++;
            return read.call(this, address, width);
        };
        store.pollPort = function(address, width) {
            const value = pollPort.call(this, address, width);
            if (value >= 0 && address >= 0x160 && address < 0x1f0) directPorts++;
            return value;
        };
    }
    return runMemoryCycles.call(this, limit, interruptLevel, store);
};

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

test('direct batches drop writes to empty memory at the phase the nets do', () => {
    for (const options of [{}, FULL]) {
        dropped = 0;
        const stepped = start(DRAW, options), batched = start(DRAW, options);
        let state = batched.snapshot();
        for (let turn = 0; state.postByte === null || state.cpu.status !== 'halted'; turn++) {
            assert.ok(state.phases < 120000);
            state = batched.runPhases(BUDGETS[turn % BUDGETS.length]);
            while (stepped.snapshot().phases < state.phases) stepped.stepPhase();
            assert.deepEqual(state, stepped.snapshot());
        }
        assert.equal(state.postByte, PASS);
        assert.ok(dropped > 300, String(dropped));
        assert.deepEqual(finish(start(DRAW, {...options, netBackend: 'reference'})), finish(start(DRAW, options)));
    }
});

test('direct batches and checkpoints keep every phase', () => {
    direct = 0;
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
    assert.ok(direct > 4, String(direct));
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

// Read-modify-write, code fetches and addresses above the last bank.
test('batches leave the same state behind an empty address', () => {
    const source = `
        cli
        xor ax,ax
        mov ds,ax
        mov al,2
        out 92h,al
        mov word ptr [5f0h],15
        mov word ptr [5f2h],600h
        mov word ptr [5f4h],0
        mov word ptr [608h],0ffffh
        mov word ptr [60ah],0
        mov word ptr [60ch],9200h
        mov word ptr [60eh],0cfh
        db 0fh, 01h, 16h, 0f0h, 05h     ; lgdt [5f0h]
        db 0fh, 20h, 0c0h               ; mov eax,cr0
        or al,1
        db 0fh, 22h, 0c0h
        jmp short flush
    flush:
        mov bx,8
        mov es,bx
        and al,0feh
        db 0fh, 22h, 0c0h
        mov cx,40
        db 66h, 0bfh
        dd 2ffff9h                      ; mov edi,2ffff9h
    scan:
        db 26h, 67h, 66h, 8bh, 07h      ; mov eax,es:[edi]
        db 66h, 01h, 0c5h               ; add ebp,eax
        db 26h, 67h, 0feh, 07h          ; inc byte ptr es:[edi]
        db 26h, 67h, 0f7h, 17h          ; not word ptr es:[edi]
        db 66h, 47h                     ; inc edi
        loop scan
        mov ax,0d000h
        mov ds,ax
        xor si,si
        mov cx,20
    copy:
        lodsw
        add dx,ax
        loop copy
        mov al,5ah
        out 80h,al
        hlt
    `;
    const [stepped, batched] = [0, 1].map(() => start(source, FULL));
    const state = batched.runPhases(60000);
    while (stepped.snapshot().phases < state.phases) stepped.stepPhase();
    assert.equal(state.postByte, PASS);
    assert.deepEqual(state, stepped.snapshot());
    // The last byte of memory, 2FFFFFh. The writes past it went nowhere.
    assert.equal(batched.inspectMemory('xram3').bytes[0x3ffff], 0xff);
    for (let lane = 0; lane < 4; lane++) assert.deepEqual(batched.inspectMemory(`xram${lane}`), stepped.inspectMemory(`xram${lane}`));
});

test('batches read absent ports in real and protected mode', () => {
    const scan = count => `
        mov cx,${count}
    scan${count}:
        mov dx,177h
        in al,dx
        add bl,al
        mov dx,1efh
        in al,dx
        adc bh,al
        mov dx,3fdh
        in al,dx
        mov dx,16fh
        mov di,700h
        db 6ch                          ; insb
        in ax,dx
        add bp,ax
        in al,21h
        out 21h,al
        loop scan${count}
    `;
    const source = `
        cli
        xor ax,ax
        mov ds,ax
        mov es,ax
        cld
        ${scan(30)}
        db 0fh, 20h, 0c0h               ; mov eax,cr0
        or al,1
        db 0fh, 22h, 0c0h
        ${scan(31)}
        mov al,5ah
        out 80h,al
        hlt
    `;
    directPorts = 0;
    const [stepped, batched] = [0, 1].map(() => start(source, FULL));
    let state = batched.snapshot();
    for (let turn = 0; state.postByte === null || state.cpu.status !== 'halted'; turn++) {
        assert.ok(state.phases < 120000);
        state = batched.runPhases(BUDGETS[turn % BUDGETS.length]);
        while (stepped.snapshot().phases < state.phases) stepped.stepPhase();
        assert.deepEqual(state, stepped.snapshot());
    }
    assert.equal(state.postByte, PASS);
    assert.equal(state.cpu.eax & 0xff, PASS);
    assert.ok(directPorts > 100, String(directPorts));
});
