import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {ExperimentalI80386, I80386Fault} from '../src/experimental/i80386.js';
import {I80386DXCoprocessorInterface, NPX_BUSY_N, NPX_ERROR_N, NPX_PEREQ} from '../src/experimental/i80386dx-npx-cpu.js';
import {NPX_OPCODE_PORT, Wired386DXNPX} from '../src/experimental/i80386dx-npx.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const OPTIONS = {
    cpuPackage: 'pga132', floppy: true, floppyBIOS: true, atDMA: true, pic: true, interrupts: true, npx: true
};

function imageOf(program) {
    const image = new Uint8Array(512);
    image.set(assembleRaw(`
        xor ax,ax
        mov ds,ax
        mov ss,ax
        mov sp,7000h
        ${program}`, 0x7c00, {longJumps: true}));
    image.set([0x55, 0xaa], 0x1fe);
    return image;
}

const media = program => ({
    floppyImage: imageOf(program), floppyGeometry: {cylinders: 1, heads: 1, sectors: 1, bytesPerSector: 512}
});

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
// Memory operands are [disp16] forms, so each instruction is spelled as bytes.
const at = (first, group, address) => code(first, (group << 3) | 6, address & 0xff, address >>> 8);
const store = (address, ...words) => words.map((word, i) => `
    mov word ptr [${address + 2 * i}],${word}`).join('');
const expect = (address, ...words) => words.map((word, i) => `
    cmp word ptr [${address + 2 * i}],${word}
    jne failed`).join('');
const WAIT = code(0x9b), FNINIT = code(0xdb, 0xe3), FNCLEX = code(0xdb, 0xe2), FNSTSW_AX = code(0xdf, 0xe0);
const FLD1 = code(0xd9, 0xe8), FLDZ = code(0xd9, 0xee);
const READ_CR0 = code(0x0f, 0x20, 0xc0), WRITE_CR0 = code(0x0f, 0x22, 0xc0);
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

// Integer, single, double, extended and BCD operands, and the values they leave.
const ARITHMETIC = `
    ${store(0x600, 3, 4)}
    ${at(0xdf, 0, 0x600)}
    ${code(0xd8, 0xc8)}
    ${at(0xdf, 0, 0x602)}
    ${code(0xd8, 0xc8, 0xde, 0xc1, 0xd9, 0xfa)}
    ${at(0xdd, 2, 0x610)}
    ${at(0xd9, 2, 0x618)}
    ${at(0xdb, 7, 0x620)}
    ${at(0xdb, 5, 0x620)}
    ${at(0xdf, 6, 0x630)}
    ${WAIT}
    ${expect(0x610, 0, 0, 0, 0x4014)}
    ${expect(0x618, 0, 0x40a0)}
    ${expect(0x620, 0, 0, 0, 0xa000, 0x4001)}
    ${expect(0x630, 5, 0, 0, 0, 0)}
    ${FNSTSW_AX}
    test ax,ax
    jne failed
    ${ending}`;

// Unmask the division by zero: the next waiting instruction traps, with its own address.
const TRAP = `
    mov ax,offset trap
    mov [40h],ax
    mov word ptr [42h],0
    ${store(0x600, 0x037b)}
    ${at(0xd9, 5, 0x600)}
    ${FLD1}
    ${FLDZ}
    ${code(0xde, 0xf9)}
faulting:
    ${FLD1}
    ${ending}
trap:
    pop ax
    cmp ax,offset faulting
    jne failed
    ${FNSTSW_AX}
    and ax,84h
    cmp ax,84h
    jne failed
    ${FNCLEX}
    ${WAIT}
    ${FNSTSW_AX}
    test ax,ax
    js failed
    mov al,0a5h
    out 80h,al
    hlt`;

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: the 387 computes with operands in memory`, () => {
        const state = run(boot(backend, ARITHMETIC));
        assert.equal(state.postByte, 0xa5);
        assert.deepEqual([state.npx.busy, state.npx.error, state.npx.control], [false, false, 0x37f]);
    });

    test(`${backend}: an unmasked exception traps the next waiting instruction`, () => {
        assert.equal(run(boot(backend, TRAP)).postByte, 0xa5);
    });

    test(`${backend}: the 387 follows its wires`, () => {
        const rewire = change => run(boot(backend, ARITHMETIC, {editWires: wires => wires.map(link =>
            link.to === 'npx' || link.from === 'npx' ? {...link, ...change(link)} : link)}));
        // Without its chip select no 387 answers the opcode.
        assert.throws(() => rewire(({toTerminal}) => toTerminal === 'sten' ? {fromTerminal: 'gnd'} : {}), /UNMAPPED_CYCLE/);
        // A2 tells opcodes from operands.
        assert.throws(() => rewire(({toTerminal}) => toTerminal === 'cmd0_n' ? {from: 'inputs', fromTerminal: 'vcc'} : {}), /NPX_PROTOCOL/);
        assert.throws(() => run(boot(backend, ARITHMETIC, {editWires: wires => wires.filter(({from, fromTerminal}) =>
            from !== 'npx' || fromTerminal !== 'busy_n')})), /FLOATING/);
        // With BUSY# held low the CPU waits for ever.
        assert.throws(() => run(boot(backend, ARITHMETIC, {editWires: wires => wires.map(link =>
            link.from === 'npx' && link.fromTerminal === 'busy_n' ? {...link, from: 'inputs', fromTerminal: 'gnd'} : link)})),
        /did not end/);
    });
}

test('the result does not depend on the solver or the batch length', () => {
    for (const program of [ARITHMETIC, TRAP]) {
        const states = [['reference', 5000], ['compiled', 1], ['compiled', 7], ['compiled', 64], ['compiled', 5000]]
            .map(([backend, budget]) => run(boot(backend, program), budget));
        for (const state of states) assert.deepEqual(state, states[0]);
    }
});

test('both solvers agree in every phase', () => {
    const [left, right] = ['reference', 'compiled'].map(backend => boot(backend, TRAP));
    for (let state = left.snapshot(); !ended(state);) {
        assert.deepEqual(right.stepPhase(), left.stepPhase());
        state = left.snapshot();
        assert.deepEqual(right.snapshot(), state);
        assert.ok(state.phases < 60000);
    }
});

test('instructions take the clocks which the data sheet gives them', () => {
    const setup = FNINIT + FLD1 + FLD1 + store(0x600, 0, 0x3f80, 1, 0) + store(0x608, 0, 0, 0, 0x3ff0);
    const phases = (instruction, count) => run(boot('compiled', setup + instruction.repeat(count) + WAIT + ending),
        4096, 200000).phases;
    const each = instruction => (phases(instruction, 24) - phases(instruction, 8)) / 16 / 2;
    const fetches = each(at(0x89, 0, 0x610)) - 2; // MOV [610h],AX and its write cycle
    for (const [name, instruction, low, high] of [
        ['FADD ST,ST(1)', code(0xd8, 0xc1), 12, 26], ['FMUL ST(1),ST', code(0xdc, 0xc9), 46, 54],
        ['FDIV ST,ST(1)', code(0xd8, 0xf1), 77, 80], ['FSQRT', code(0xd9, 0xfa), 97, 111],
        ['FCHS', code(0xd9, 0xe0), 17, 24], ['FYL2XP1 of a zero', FLDZ + code(0xd9, 0xf9), 220, 464],
        ['FADD single', at(0xd8, 0, 0x600), 12, 29], ['FMUL double', at(0xdc, 1, 0x608), 23, 53],
        ['FIADD word', at(0xde, 0, 0x604), 38, 64], ['FIDIV double word', at(0xda, 6, 0x604), 101, 114],
        ['FST single', at(0xd9, 2, 0x610), 25, 43], ['FST double', at(0xdd, 2, 0x610), 32, 44],
        ['FIST word', at(0xdf, 2, 0x610), 58, 76], ['FNSTCW', at(0xd9, 7, 0x610), 15, 15],
        ['FNSTENV', code(0x66) + at(0xd9, 6, 0x620), 103, 105] // Its prefix is a fifth byte to fetch.
    ]) {
        // The sheet leaves out the fetches with which the CPU follows a write.
        const clocks = each(instruction) - (/^FN?I?ST/.test(name) ? fetches : 0);
        assert.ok(clocks >= low && clocks <= high, `${name}: ${clocks} clocks`);
    }
});

test('pipelined cycles reach the 387 through the address latch', () => {
    const states = ['reference', 'compiled'].map(backend => run(boot(backend, ARITHMETIC, {pipelining: true})));
    assert.equal(states[0].postByte, 0xa5);
    assert.deepEqual(states[1], states[0]);
});

test('environment and state images hold the pointers of the last numeric instruction', () => {
    const program = `
        ${store(0x600, 7)}
    numeric:
        ${at(0xdf, 0, 0x600)}
        ${at(0xd9, 6, 0x640)}
        ${code(0x66)}${at(0xdd, 6, 0x660)}
        ${FNSTSW_AX}
        test ax,ax
        jne failed
        ${code(0x66)}${at(0xdd, 4, 0x660)}
        ${at(0xdf, 3, 0x602)}
        ${WAIT}
        ${expect(0x602, 7)}
        ${expect(0x640, 0x37f, 0x3800, 0x3fff)}
        mov ax,offset numeric
        cmp [646h],ax
        jne failed
        ${expect(0x648, 0x706, 0x600, 0)}
        ${expect(0x660, 0x37f, 0xffff, 0x3800, 0xffff, 0x3fff, 0xffff)}
        cmp [66ch],ax
        jne failed
        ${expect(0x66e, 0xffff, 0x706, 0, 0x600, 0xffff, 0, 0)}
        ${ending}`;
    for (const backend of ['reference', 'compiled']) assert.equal(run(boot(backend, program)).postByte, 0xa5);
});

test('a checkpoint carries the 387, also while it is executing', () => {
    const expected = run(boot('compiled', ARITHMETIC));
    const first = boot('compiled', ARITHMETIC);
    let saved = 0, busy = 0;
    for (let state = first.snapshot(); !ended(state); state = first.runPhases(97)) {
        if (state.npx.tag === 0xffff) continue;
        while (!first.canCheckpoint()) first.stepPhase();
        saved++;
        busy += Number(first.snapshot().npx.busy);
        assert.deepEqual(run(boot('compiled', ARITHMETIC, {checkpoint: first.saveCheckpoint()})), expected);
    }
    assert.ok(busy > 0 && busy < saved, `${busy} of ${saved} checkpoints while busy`);
});

test('the BIOS reports the 387 and has initialised it', () => {
    const program = `
        ${WAIT}
        int 11h
        test al,2
        je failed
        ${READ_CR0}
        test al,10h
        je failed
        ${ending}`;
    const state = run(boot('compiled', program));
    assert.equal(state.postByte, 0xa5);
    assert.deepEqual([state.npx.control, state.npx.status, state.npx.tag], [0x37f, 0, 0xffff]);
});

test('a drawn 387 works like the stock one', () => {
    const expected = run(boot('compiled', ARITHMETIC));
    const {document} = draw386Board({...OPTIONS, ...media(ARITHMETIC)});
    const {board, options} = createI80386DXCircuitBoard(document, {floppyBIOS: true, ...media(ARITHMETIC)});
    assert.equal(options.npx, true);
    board.stepPhase({reset: true});
    assert.deepEqual(run(board), expected);
});

test('the board refuses what its 387 cannot do', () => {
    assert.throws(() => createI80386DXMemoryBoard({enabled: true, npx: 1}), /npx/);
    assert.throws(() => createI80386DXMemoryBoard({enabled: true, npx: true, nativeBusModule: {}}), /JavaScript bus/);
    assert.throws(() => run(boot('compiled', code(0xd9, 0xd1) + ending)), /UNSUPPORTED_NPX_OPCODE/);
    // Software which clears ET asks for the protocol of an 80287.
    assert.throws(() => run(boot('compiled', `
        ${READ_CR0}
        and al,0efh
        ${WRITE_CR0}
        ${FNINIT}
        ${ending}`)), /80287/);
});

// The CPU's side alone, with a 387 which needs no time.
function coreWith387(program) {
    const memory = new Uint8Array(0x20000), chip = new Wired386DXNPX(), opcodes = [];
    memory.set(program);
    const cpu = new ExperimentalI80386({
        read: address => memory[address],
        write: (address, value) => { memory[address] = value; },
        inPort: port => {
            const value = chip.peek(port);
            chip.read(port);
            return value;
        },
        outPort: (port, value) => {
            if (port === NPX_OPCODE_PORT) opcodes.push(value);
            chip.write(port, value, 0);
        }
    }, {cpuProfile: 'strict386'});
    cpu._npx = new I80386DXCoprocessorInterface(cpu, () => {
        chip.sync(Infinity);
        return Number(!chip.busy) * NPX_BUSY_N | Number(!chip.error) * NPX_ERROR_N | Number(chip.requesting) * NPX_PEREQ;
    });
    cpu.cr0 |= 0x10;
    return {cpu, memory, chip, opcodes, steps(count) { while (count--) cpu.step(); }};
}

const faults = vector => error => error instanceof I80386Fault && error.vector === vector;

test('a fault comes before the 387 learns about the instruction', () => {
    for (const operand of [[0xdf, 0x06, 0xff, 0xff], [0xdd, 0x1e, 0xfc, 0xff], [0xd9, 0x36, 0xf8, 0xff]]) {
        const {cpu, memory, opcodes, steps} = coreWith387([0xdb, 0xe3, 0xd9, 0xe8, ...operand]);
        steps(2);
        const before = memory.slice();
        assert.throws(() => cpu.step(), faults(13));
        assert.deepEqual([opcodes, memory], [[0x3e3, 0x1e8], before]);
    }
    const {cpu, opcodes, steps} = coreWith387([0xdb, 0xe3, 0xd9, 0xe8]);
    steps(1);
    cpu.cr0 |= 8;
    assert.throws(() => cpu.step(), faults(7));
    assert.deepEqual(opcodes, [0x3e3]);
});

test('a store which ends in an unmasked exception leaves memory alone', () => {
    // FLDCW unmasks the invalid operation, and FSTP finds an empty stack.
    const {cpu, memory, steps} = coreWith387([0xdb, 0xe3, 0xd9, 0x2e, 0x00, 0x06, 0xdd, 0x1e, 0x00, 0x07, 0x9b]);
    memory.set([0x7e, 0x03], 0x600);
    memory.fill(0x55, 0x700, 0x708);
    steps(3);
    assert.deepEqual([...memory.subarray(0x700, 0x708)], Array(8).fill(0x55));
    assert.throws(() => cpu.step(), faults(16));
});

test('protected-mode images hold selectors and survive a reload', () => {
    // FNINIT, FILD [600], FNSTENV [640], FNSTENV32 [660], FNINIT, FLDENV32 [660], FNSTENV32 [680]
    const {cpu, memory, steps} = coreWith387([0xdb, 0xe3, 0xdf, 0x06, 0x00, 0x06, 0xd9, 0x36, 0x40, 0x06,
        0x66, 0xd9, 0x36, 0x60, 0x06, 0xdb, 0xe3, 0x66, 0xd9, 0x26, 0x60, 0x06, 0x66, 0xd9, 0x36, 0x80, 0x06]);
    cpu.cr0 |= 1;
    cpu.cs = 0x08;
    cpu.ds = 0x10;
    steps(4);
    const view = new DataView(memory.buffer);
    assert.deepEqual([3, 4, 5, 6].map(i => view.getUint16(0x640 + 2 * i, true)), [2, 0x08, 0x600, 0x10]);
    assert.deepEqual([3, 4, 5, 6].map(i => view.getUint32(0x660 + 4 * i, true)), [2, 0x07060008, 0x600, 0xffff0010]);
    steps(3);
    // FNSTENV masked the exceptions after it had stored the control word.
    assert.deepEqual(memory.slice(0x680, 0x69c), memory.slice(0x660, 0x67c));
});
