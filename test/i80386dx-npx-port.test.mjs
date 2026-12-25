import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {Wired386DXNPX} from '../src/experimental/i80386dx-npx.js';
import {I80386DXPGA} from '../src/experimental/i80386dx-pga.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const OPTIONS = {
    cpuPackage: 'pga132', floppy: true, floppyBIOS: true, atDMA: true, pic: true, interrupts: true, atPIC: true, npx: true
};

function media(program) {
    const floppyImage = new Uint8Array(512);
    floppyImage.set(assembleRaw(`
        xor ax,ax
        mov ds,ax
        mov ss,ax
        mov sp,7000h
        ${program}`, 0x7c00, {longJumps: true}));
    floppyImage.set([0x55, 0xaa], 0x1fe);
    return {floppyImage, floppyGeometry: {cylinders: 1, heads: 1, sectors: 1, bytesPerSector: 512}};
}

function boot(netBackend, program, options) {
    const board = createI80386DXMemoryBoard({enabled: true, netBackend, ...OPTIONS, ...media(program), ...options});
    if (!options?.checkpoint) board.stepPhase({reset: true});
    return board;
}

const ended = ({postByte}) => postByte === 0xa5 || postByte === 0xff;

function run(board, budget = 64, limit = 120000) {
    let state = board.snapshot();
    const end = state.phases + limit;
    while (!ended(state) || state.cpu.status !== 'halted') {
        assert.ok(state.phases < end, `the program did not end, POST ${state.postByte}`);
        state = board.runPhases(budget);
    }
    return state;
}

const code = (...bytes) => `
    db ${bytes.join(',')}`;
const at = (first, group, address) => code(first, (group << 3) | 6, address & 0xff, address >>> 8);
const WAIT = code(0x9b), FNCLEX = code(0xdb, 0xe2), FNSTSW_AX = code(0xdf, 0xe0);
const FLD1 = code(0xd9, 0xe8), FLDZ = code(0xd9, 0xee), FDIVP = code(0xde, 0xf9);
const ending = `
    cli
    mov al,0a5h
    out 80h,al
    hlt
failed:
    cli
    mov al,0ffh
    out 80h,al
    hlt`;
const control = word => `
    mov word ptr [600h],${word}
    ${at(0xd9, 5, 0x600)}`;
const vector = (number, label) => `
    mov ax,offset ${label}
    mov [${4 * number}],ax
    mov word ptr [${4 * number + 2}],0`;
// Counts numeric errors and keeps the status word.
const HANDLER = `
numeric:
    push ax
    ${FNSTSW_AX}
    mov [612h],ax
    ${FNCLEX}
    inc word ptr [610h]
    pop ax
    iret`;
const setup = number => `
    mov word ptr [610h],0
    ${vector(number, 'numeric')}
    ${vector(16, 'failed')}
    ${control(0x037b)}
    sti`;
// The next numeric instruction follows the division at once, so the CPU is already waiting for BUSY#.
const DIVIDE = `${FLD1}${FLDZ}${FDIVP}${WAIT}`;
const check = `
    cmp word ptr [610h],2
    jne failed
    test word ptr [612h],4
    je failed
    ${FNSTSW_AX}
    test ax,ax
    js failed
    ${ending}`;
const TWO_ERRORS = `${setup(2)}${DIVIDE}${DIVIDE}${check}${HANDLER}`;

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: a numeric error reaches INT 02h through IRQ13`, () => {
        const state = run(boot(backend, TWO_ERRORS));
        assert.equal(state.postByte, 0xa5);
        assert.equal(state.npx.irq13, false);
        assert.deepEqual([state.picSecondary.isr, state.pic.isr], [0, 0]);
    });

    test(`${backend}: BUSY# stays low until port F0h is written`, () => {
        // With interrupts off nobody writes the port, and the CPU waits.
        const board = boot(backend, `${setup(2)}
            cli
            ${DIVIDE}${ending}${HANDLER}`);
        const state = board.runPhases(60000);
        assert.deepEqual([state.postByte, state.npx.irq13, state.npx.busy], [null, true, false]);

        const cleared = run(boot(backend, `${setup(2)}
            cli
            ${FLD1}${FLDZ}${FDIVP}
            mov cx,100
        delay:
            loop delay
            out 0f0h,al
            ${WAIT}${ending}${HANDLER}`));
        assert.deepEqual([cleared.postByte, cleared.npx.irq13, cleared.npx.error], [0xa5, false, true]);
    });

    test(`${backend}: the request follows its wire`, () => {
        // On IR3 of the secondary PIC the same error is interrupt 73h.
        const program = `
            mov word ptr [610h],0
            ${vector(0x73, 'moved')}
            mov al,0f7h
            out 0a1h,al
            ${control(0x037b)}
            sti
            ${DIVIDE}${DIVIDE}${check}
        moved:
            push ax
            ${FNSTSW_AX}
            mov [612h],ax
            ${FNCLEX}
            out 0f0h,al
            inc word ptr [610h]
            mov al,20h
            out 0a0h,al
            out 20h,al
            pop ax
            iret`;
        const swap = {ir3: 'ir5', ir5: 'ir3'};
        const editWires = wires => wires.map(link => link.to === 'pic_secondary' && swap[link.toTerminal] ?
            {...link, toTerminal: swap[link.toTerminal]} : link);
        assert.equal(run(boot(backend, program, {editWires})).postByte, 0xa5);
    });
}

test('a wait right after STI is interruptible', () => {
    const program = `${setup(2)}
        cli
        ${FLD1}${FLDZ}${FDIVP}
        mov cx,100
    delay:
        loop delay
        sti
        ${WAIT}
        cmp word ptr [610h],1
        jne failed
        ${ending}${HANDLER}`;
    assert.equal(run(boot('compiled', program)).postByte, 0xa5);
});

test('a store which ends in an error completes and raises IRQ13', () => {
    // FISTP of 1/0 to an integer, with only the invalid operation unmasked.
    const program = `${setup(2)}
        ${control(0x037e)}
        ${FLD1}${FLDZ}${FDIVP}
        ${at(0xdf, 3, 0x620)}
        ${WAIT}
        cmp word ptr [610h],1
        jne failed
        test word ptr [612h],1
        je failed
        ${ending}${HANDLER}`;
    for (const backend of ['reference', 'compiled']) assert.equal(run(boot(backend, program)).postByte, 0xa5);
});

test('both solvers agree in every phase', () => {
    const [left, right] = ['reference', 'compiled'].map(backend => boot(backend, TWO_ERRORS));
    for (let state = left.snapshot(); !ended(state);) {
        assert.deepEqual(right.stepPhase(), left.stepPhase());
        state = left.snapshot();
        assert.deepEqual(right.snapshot(), state);
        assert.ok(state.phases < 80000);
    }
});

test('the batch length changes nothing', () => {
    const states = [['reference', 5000], ['compiled', 1], ['compiled', 7], ['compiled', 64], ['compiled', 5000]]
        .map(([backend, budget]) => run(boot(backend, TWO_ERRORS), budget));
    for (const state of states) assert.deepEqual(state, states[0]);
});

// Memory operands, a wait on every result and one instruction which runs on beside the 387.
const NUMBERS = `
    ${setup(2)}
    mov word ptr [600h],3
    mov cx,12
again:
    ${at(0xdf, 0, 0x600)}
    ${code(0xd8, 0xc8, 0xd9, 0xfa)}
    ${at(0xdb, 7, 0x620)}
    ${at(0xdb, 5, 0x620)}
    ${at(0xdf, 6, 0x630)}
    inc word ptr [600h]
    ${at(0xdd, 6, 0x640)}
    ${at(0xdd, 4, 0x640)}
    dec cx
    jz done
    jmp again
done:
    ${WAIT}
    cmp word ptr [630h],14h
    jne failed
    ${ending}${HANDLER}`;

for (const [name, program, options, share] of [
    ['operands', NUMBERS, {}, 0.95],
    ['operands under a timer interrupt', NUMBERS, {pit: true, com1: true}, 0.95],
    ['errors through IRQ13', TWO_ERRORS, {}, 0],
    ['errors on ERROR#', `${setup(16).replace(vector(16, 'failed'), '')}${DIVIDE}${DIVIDE}${check}${HANDLER}`, {npxPort: false}, 0]
]) {
    test(`batches carry the 387 like single phases: ${name}`, t => {
        let batching = false, inside = 0, total = 0;
        const {runMemoryCycles} = I80386DXPGA.prototype;
        t.mock.method(I80386DXPGA.prototype, 'runMemoryCycles', function(...args) {
            batching = true;
            try { return runMemoryCycles.apply(this, args); } finally { batching = false; }
        });
        const {write} = Wired386DXNPX.prototype;
        t.mock.method(Wired386DXNPX.prototype, 'write', function(...args) {
            total++;
            inside += Number(batching);
            return write.apply(this, args);
        });
        const budgets = [250, 4, 97, 5, 31, 1000, 13, 8, 3, 64, 33];
        const batched = boot('compiled', program, options), stepped = boot('compiled', program, options);
        const inProgram = ({cpu}) => cpu.cs === 0 && cpu.eip >= 0x7c00 && cpu.eip < 0x7e00;
        let state = batched.snapshot(), counted = 0;
        while (!inProgram(state)) state = batched.runPhases(64);
        while (stepped.snapshot().phases < state.phases) stepped.stepPhase();
        total = 0;
        for (let turn = 0; !ended(state) || state.cpu.status !== 'halted'; turn++) {
            const before = total;
            state = batched.runPhases(budgets[turn % budgets.length]);
            counted += total - before;
            while (stepped.snapshot().phases < state.phases) stepped.stepPhase();
            assert.deepEqual(state, stepped.snapshot());
            assert.equal(batched.canCheckpoint(), stepped.canCheckpoint());
            // This includes the drivers of every net.
            if (batched.canCheckpoint()) assert.deepEqual(batched.saveCheckpoint(), stepped.saveCheckpoint());
            assert.ok(state.phases < 400000);
        }
        assert.equal(state.postByte, 0xa5);
        assert.ok(counted > 8 && inside >= share * counted, `${inside} of ${counted}`);
        t.diagnostic(`${inside} of ${counted}`);
    });
}

test('a wait can be the last thing before a cycle on the nets', () => {
    // The wait is the last byte of the SRAM, and nothing answers the fetch behind it.
    const program = `
        mov ax,1800h
        mov es,ax
        mov word ptr es:[7ffah],0e8d9h
        mov word ptr es:[7ffch],0e0d9h
        mov word ptr es:[7ffeh],9b90h
        db 0eah
        dw 7ffah, 1800h`;
    const [batched, stepped] = [5000, 1].map(budget => {
        const board = boot('compiled', program, {sramBytes: 0x20000});
        assert.throws(() => run(board, budget), {code: 'FLOATING'});
        return board.snapshot();
    });
    assert.equal(batched.cpu.eip, 0x8000);
    assert.deepEqual(batched, stepped);
});

test('checkpoints carry the held BUSY# and the request', () => {
    const expected = run(boot('compiled', TWO_ERRORS));
    const first = boot('compiled', TWO_ERRORS);
    let held = 0;
    for (let state = first.snapshot(); !ended(state); state = first.runPhases(37)) {
        if (!state.npx.irq13) continue;
        while (!first.canCheckpoint()) first.stepPhase();
        held += Number(first.snapshot().npx.irq13);
        assert.deepEqual(run(boot('compiled', TWO_ERRORS, {checkpoint: first.saveCheckpoint()})), expected);
    }
    assert.ok(held > 0);
});

const RESET_NPX = `
    ${control(0x037b)}
    ${FLD1}
    out 0f1h,al
    db 0dbh,0e3h
    ${WAIT}
    ${at(0xd9, 7, 0x600)}
    ${WAIT}
    cmp word ptr [600h],37fh
    jne failed
    ${ending}`;

test('a write to port F1h resets the 387', () => {
    const states = [['reference', 64], ['compiled', 1], ['compiled', 7], ['compiled', 5000]].map(([backend, budget]) =>
        run(boot(backend, RESET_NPX), budget));
    assert.equal(states[0].postByte, 0xa5);
    assert.deepEqual([states[0].npx.tag, states[0].npx.irq13], [0xffff, false]);
    for (const state of states) assert.deepEqual(state, states[0]);

    // FNINIT also gives the default control word, so look at the 387 before it.
    const waiting = `${control(0x037b)}${FLD1}
        out 0f1h,al
        mov cx,50
    delay:
        loop delay
        ${ending}`;
    assert.deepEqual([run(boot('compiled', waiting))].map(({npx}) => [npx.tag, npx.error]), [[0xffff, true]]);
    // Without its wire the 387 keeps its stack.
    const editWires = wires => wires.map(link => link.fromTerminal === 'npx_reset' ?
        {...link, from: 'inputs', fromTerminal: 'reset'} : link);
    assert.notEqual(run(boot('compiled', waiting, {editWires})).npx.tag, 0xffff);
});

test('a drawn port works like the stock one', () => {
    const {document} = draw386Board({...OPTIONS, ...media(TWO_ERRORS)});
    const {board, options} = createI80386DXCircuitBoard(document, {floppyBIOS: true, ...media(TWO_ERRORS)});
    assert.deepEqual([options.npx, options.npxPort], [true, true]);
    board.stepPhase({reset: true});
    assert.deepEqual(run(board), run(boot('compiled', TWO_ERRORS)));
});

test('without the port ERROR# still raises vector 16', () => {
    const program = `
        ${vector(16, 'trapped')}
        ${control(0x037b)}
        ${DIVIDE}
        jmp failed
    trapped:
        ${FNCLEX}
        ${ending}`;
    assert.equal(run(boot('compiled', program, {npxPort: false})).postByte, 0xa5);
    assert.throws(() => createI80386DXMemoryBoard({enabled: true, npxPort: true}), /npxPort requires/);
});
