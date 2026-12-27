import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {createI80386DXBootROM, createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {I80386DXPGA} from '../src/experimental/i80386dx-pga.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const DONE = 0x5a, BUDGETS = [1, 7, 250, 4001];
const PC = {atDMA: true, floppy: true, pic: true, interrupts: true, atPIC: true, com1: true};
const BIOS = {...PC, floppyBIOS: true, systemServices: true};
const text = bytes => String.fromCharCode(...bytes);
const ending = `
    mov al,${DONE}
    out 80h,al
    cli
    hlt`;

/** A board whose ROM is only the program. */
function bare(source, extra) {
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(source + ending, 0x100), 0x100);
    return {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', printer: true, rom, ...extra};
}

/** A PC which starts the program from its diskette. */
function pc(source, extra) {
    const media = createI80386DXFloppyBootImage();
    const code = assembleRaw(`
        xor ax,ax
        mov ds,ax
        mov es,ax
        ${source}${ending}`, 0x7c00);
    assert.ok(code.length <= 510);
    media.floppyImage.set(code);
    return {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', printer: true, ...BIOS, ...media, ...extra};
}

function start(options) {
    const board = createI80386DXMemoryBoard(options);
    board.stepPhase({reset: true});
    return board;
}

function finish(board, budget = 250, limit = 4e6) {
    let state = board.snapshot();
    while (state.postByte !== DONE || state.cpu.status !== 'halted') {
        const {phases} = state;
        state = board.runPhases(budget);
        assert.ok(state.phases < limit && state.phases !== phases, `the program did not end: ${state.postByte}, ${state.cpu.eip.toString(16)}`);
    }
    return state;
}

const bytes = (board, address, count) => Array.from({length: count}, (_, index) =>
    board.inspectMemory(`ram${(address + index) & 3}`).bytes[(address + index) >>> 2]);

// The levels a program sees while it prints one byte, then a line sent by polling.
const POLLED = `
    xor ax,ax
    mov ds,ax
    mov di,600h
    mov dx,37ah
    in al,dx
    mov [600h],al
    dec dx
    in al,dx
    mov [601h],al
    inc dx
    mov al,0ch
    out dx,al
    in al,dx
    mov [602h],al
    dec dx
    in al,dx
    mov [603h],al
    dec dx
    mov al,0a5h
    out dx,al
    in al,dx
    mov [604h],al
    mov bl,20h
send:
    mov dx,379h
wait_ready:
    in al,dx
    test al,80h
    jz wait_ready
    dec dx
    mov al,bl
    out dx,al
    inc dx
    inc dx
    mov al,0dh
    out dx,al
    dec dx
    in al,dx
    mov [605h],al
    inc dx
    mov al,0ch
    out dx,al
    inc bl
    cmp bl,28h
    jne send
    dec dx
wait_ack:
    in al,dx
    test al,40h
    jnz wait_ack
    mov [606h],al
wait_end:
    in al,dx
    test al,40h
    jz wait_end
    mov [607h],al
`;

// Direct status reads in batches, over all boards of this file.
let polls = 0;
const counted = new WeakSet();
const {runMemoryCycles} = I80386DXPGA.prototype;
I80386DXPGA.prototype.runMemoryCycles = function(limit, interruptLevel, store) {
    if (!counted.has(store)) {
        counted.add(store);
        const {pollPort} = store;
        store.pollPort = function(address, ...rest) {
            if (address === 0x379) polls++;
            return pollPort.call(this, address, ...rest);
        };
    }
    return runMemoryCycles.call(this, limit, interruptLevel, store);
};

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: a program prints by polling the port`, () => {
        const board = start(bare(POLLED, {netBackend}));
        finish(board);
        // Until INIT# goes high the printer is busy.
        assert.deepEqual(bytes(board, 0x600, 8), [0xe0, 0x5f, 0xec, 0xdf, 0xa5, 0x5f, 0x1f, 0xdf]);
        assert.equal(text(board.drainPrinter()), ' !"#$%&\'');
        assert.deepEqual(board.drainPrinter(), []);
        assert.deepEqual(board.snapshot().printer, {online: true, paper: true, busy: false, printed: 8});
    });

    test(`${netBackend}: the printer follows its wires`, () => {
        const swapped = wires => wires.map(link => link.to !== 'printer' || !['pd0', 'pd1'].includes(link.toTerminal) ? link :
            {...link, toTerminal: link.toTerminal === 'pd0' ? 'pd1' : 'pd0'});
        const board = start(bare(POLLED, {netBackend, editWires: swapped}));
        finish(board);
        assert.equal(text(board.drainPrinter()), ' "!#$&%\'');

        // An open BUSY line reads as busy, and so does a cable without a printer.
        for (const isCut of [link => link.fromTerminal === 'busy', link => link.to === 'printer' || link.from === 'printer']) {
            const unplugged = start(bare(POLLED, {netBackend, editWires: wires => wires.filter(link => !isCut(link))}));
            unplugged.runPhases(5000);
            assert.deepEqual(bytes(unplugged, 0x603, 1), [0x5f | (isCut({to: 'printer'}) ? 0x20 : 0)]);
            assert.notEqual(unplugged.snapshot().postByte, DONE);
            assert.deepEqual(unplugged.drainPrinter(), []);
        }
    });
}

test('every budget and both solvers print in the same phases', () => {
    const states = BUDGETS.flatMap(budget => ['reference', 'compiled'].map(netBackend => {
        const board = start(bare(POLLED, {netBackend}));
        while (board.snapshot().phases < 5003) board.runPhases(Math.min(budget, 5003 - board.snapshot().phases));
        return JSON.stringify([board.snapshot(), board.drainPrinter(), bytes(board, 0x600, 8)]);
    }));
    assert.equal(new Set(states).size, 1);
    assert.ok(polls > 100, `${polls} direct status reads`);
});

const INTERRUPTS = `
    mov word ptr [3ch],offset next
    mov word ptr [3eh],0
    mov si,offset line
    in al,21h
    and al,7fh
    out 21h,al
    mov dx,37ah
    mov al,1ch                  ; The edge of the enabled ACK# asks for the first byte.
    out dx,al
    sti
idle:
    hlt
    cmp byte ptr [si],0
    jne idle
    jmp finished
next:
    push ax
    push dx
    mov dx,379h
    in al,dx
    test al,80h
    jz no_byte
    dec dx
    lodsb
    out dx,al
    inc dx
    inc dx
    mov al,1dh
    out dx,al
    mov al,1ch
    out dx,al
no_byte:
    mov al,20h
    out 20h,al
    pop dx
    pop ax
    iret
line:
    db 'By interrupt', 0
finished:`;

test('IRQ7 asks for the next byte as ACK# ends', () => {
    const ends = ['reference', 'compiled'].map(netBackend => {
        const board = start(pc(INTERRUPTS, {netBackend}));
        const state = finish(board);
        assert.equal(text(board.drainPrinter()), 'By interrupt');
        return state;
    });
    assert.deepEqual(ends[0], ends[1]);
    const loose = start(pc(INTERRUPTS, {editWires: wires => wires.map(link => link.fromTerminal === 'irq7' ?
        {...link, from: 'inputs', fromTerminal: 'gnd'} : link)}));
    loose.runPhases(200000);
    assert.notEqual(loose.snapshot().postByte, DONE);
    assert.deepEqual(loose.drainPrinter(), []);
});

test('a fitted 387 cannot consume the pending printer edge between batches', () => {
    const options = pc(INTERRUPTS, {npx: true, npxPort: true});
    const ends = [1, 600, 500000].map(budget => {
        const board = start(options);
        const state = finish(board, budget, 1000000);
        assert.equal(text(board.drainPrinter()), 'By interrupt');
        return state;
    });
    assert.deepEqual(ends[1], ends[0]);
    assert.deepEqual(ends[2], ends[0]);
});

const SERVICES = `
    mov di,600h
    int 11h
    stosw
    mov ax,[408h]
    stosw
    mov ax,200h
    xor dx,dx
    int 17h
    stosw
    mov si,offset line
print:
    lodsb
    mov ah,0
    int 17h
    or byte ptr [si],0
    jnz print
    stosw
    mov ax,133h
    int 17h
    stosw
    mov ax,234h
    mov dx,1                    ; No second printer.
    int 17h
    stosw
    mov ax,535h
    mov dx,0
    int 17h
    stosw
    jmp finished
line:
    db 'INT 17h', 0
finished:`;

test('INT 17h prints, initializes the port and reads the status', () => {
    const board = start(pc(SERVICES));
    finish(board);
    const words = bytes(board, 0x600, 16);
    assert.deepEqual(Array.from({length: 8}, (_, index) => words[2 * index] | words[2 * index + 1] << 8),
        [0x4201, 0x378, 0x9000, 0x1068, 0x9033, 0x2934, 0x2935, 0]);
    assert.equal(text(board.drainPrinter()), 'INT 17h');
});

test('INT 17h gives up on a printer without paper and carries on once it has some', () => {
    const source = `
        mov byte ptr [478h],1
        mov ax,41h
        xor dx,dx
        int 17h
        mov [600h],ah
        mov al,11h
        out 80h,al
        mov byte ptr [478h],0
        mov ax,42h
        int 17h
        mov [601h],ah`;
    const board = start(pc(source));
    board.setPrinter({paper: false});
    while (board.snapshot().postByte !== 0x11) board.runPhases(1000);
    assert.deepEqual(bytes(board, 0x600, 1), [0x39]);
    assert.deepEqual(board.drainPrinter(), []);
    board.runPhases(100000);
    assert.notEqual(board.snapshot().postByte, DONE);
    assert.equal(board.setPrinter({paper: true}), true);
    finish(board, 1000, 2e7);
    assert.deepEqual(bytes(board, 0x601, 1), [0x10]);
    assert.equal(text(board.drainPrinter()), 'B');
});

test('a checkpoint in the middle of a byte prints the rest', () => {
    const options = pc(INTERRUPTS), whole = start(options);
    const end = finish(whole), output = text(whole.drainPrinter());
    const first = start(options);
    while (first.snapshot().printer.printed < 5) first.runPhases(1);
    assert.equal(first.snapshot().printer.busy, true);
    while (!first.canCheckpoint()) first.stepPhase();
    const second = createI80386DXMemoryBoard({...options, checkpoint: first.saveCheckpoint()});
    assert.deepEqual(finish(second), end);
    assert.equal(text(second.drainPrinter()), output);
    assert.throws(() => createI80386DXMemoryBoard({...pc(INTERRUPTS, {printer: false}), checkpoint: first.saveCheckpoint()}), /CHECKPOINT_MISMATCH/);
});

test('a drawn printer port works like the stock one', () => {
    const options = pc(INTERRUPTS), stock = start(options);
    const {floppyImage, floppyGeometry, floppyBIOS, systemServices} = options;
    const {document} = draw386Board(options, {seed: 6});
    // The pins alone tell the port and the printer.
    for (const part of document.parts) if (/lpt|printer/.test(part.id) && part.params.role) delete part.params.role;
    const {board, options: derived} = createI80386DXCircuitBoard(document, {floppyImage, floppyGeometry, floppyBIOS, systemServices});
    assert.equal(derived.printer, true);
    board.stepPhase({reset: true});
    assert.deepEqual(finish(board), finish(stock));
    assert.equal(text(board.drainPrinter()), 'By interrupt');
});

test('the option checks what it needs', () => {
    assert.throws(() => createI80386DXMemoryBoard({enabled: true, printer: 1}), /printer/);
    assert.throws(() => createI80386DXMemoryBoard({...pc(''), systemServices: false}), /printer with floppyBIOS requires systemServices/);
    const without = createI80386DXMemoryBoard({enabled: true});
    assert.equal(without.setPrinter({online: false}), false);
    assert.deepEqual(without.drainPrinter(), []);
    assert.equal('printer' in without.snapshot(), false);
});
