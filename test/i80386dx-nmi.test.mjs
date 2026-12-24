import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    createI80386DXMemoryBoard, createI80386DXNMIROM, createI80386DXTimerInterruptROM
} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, options) {
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, nmi: true, rom: createI80386DXNMIROM(), ...options
    });
    board.stepPhase({reset: true});
    return board;
}

function until(board, predicate, options) {
    for (let phase = 0; phase < 850; phase++) {
        const transfer = board.stepPhase(options);
        if (predicate(transfer, board.snapshot())) return transfer;
    }
    assert.fail('386DX ROM did not reach expected NMI state');
}

const sleep = (board, count = 0, options) => until(board, (_, {cpu}) =>
    cpu.status === 'halted' && cpu.interruptCount === count, options);
const readIVT = transfer => transfer?.kind === 'memory-read' && transfer.address === 8;

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: a wired NMI wakes HLT with IF clear and fetches vector 2 without an INTA cycle`, () => {
        const board = boot(backend);
        sleep(board);
        assert.equal(board.snapshot().cpu.eflags & 0x200, 0);
        board.stepPhase({nmiLevel: true});
        const receipt = until(board, transfer => {
            assert.notEqual(transfer?.kind, 'interrupt-acknowledge');
            return readIVT(transfer);
        });
        assert.equal(receipt.value, 0xf0000200);
        const done = board.runPhases(240);
        assert.equal(done.cpu.status, 'halted');
        assert.equal(done.cpu.lastVector, 2);
        assert.equal(done.cpu.eflags & 0x200, 0);
        assert.equal(done.cpu.sp, 0x8000);
        assert.equal(done.postByte, 2);
    });

    test(`${backend}: holding NMI high services it once until another rising edge`, () => {
        const board = boot(backend);
        sleep(board);
        sleep(board, 1, {nmiLevel: true});
        for (let phase = 0; phase < 100; phase++) board.stepPhase({nmiLevel: true});
        assert.equal(board.snapshot().cpu.interruptCount, 1);
        assert.equal(board.snapshot().postWrites, 1);
        board.stepPhase();
        sleep(board, 2, {nmiLevel: true});
        assert.equal(board.snapshot().postWrites, 2);
    });

    test(`${backend}: a second NMI is remembered during the first handler and multiple edges coalesce`, () => {
        const board = boot(backend);
        sleep(board);
        board.stepPhase({nmiLevel: true});
        until(board, transfer => transfer?.kind === 'code-read' && transfer.address === 0xf0200);
        for (const nmiLevel of [true, false, true]) board.stepPhase({nmiLevel, holdReady: true});
        assert.equal(board.snapshot().cpu.interruptCount, 1);
        assert.equal(board.snapshot().cpu.nmiPending, true);
        sleep(board, 2);
        for (let phase = 0; phase < 100; phase++) board.stepPhase();
        assert.equal(board.snapshot().postWrites, 2);
        assert.equal(board.snapshot().cpu.sp, 0x8000);
    });

    test(`${backend}: NMI wins over a simultaneous maskable timer request`, () => {
        const rom = createI80386DXTimerInterruptROM();
        rom[0x11e] = 1;
        rom.copyWithin(0x140, 0x100, 0x130);
        rom.set([0x66, 0xb8, 0x00, 0x03, 0x00, 0xf0, 0x66, 0xa3, 0x08, 0x00,
            0xea, 0x40, 0x01, 0x00, 0xf0], 0x100);
        rom.set([0xb0, 2, 0xe6, 0x80, 0xcf], 0x300);
        const board = boot(backend, {pic: true, pit: true, interrupts: true, rom});
        sleep(board);
        assert.equal(board.snapshot().pic.int, 1);
        board.stepPhase({nmiLevel: true});
        until(board, transfer => {
            assert.notEqual(transfer?.kind, 'interrupt-acknowledge');
            return readIVT(transfer);
        });
        until(board, transfer => transfer?.kind === 'io-write' && transfer.address === 0x80);
        assert.equal(board.snapshot().postByte, 2);
        const final = board.runPhases(400);
        assert.equal(final.cpu.interruptCount, 2);
        assert.equal(final.cpu.lastVector, 8);
        assert.equal(final.postByte, 0x86);
    });

    test(`${backend}: grounding PGA NMI keeps a switch pulse from reaching the CPU`, () => {
        const board = boot(backend, {editWires: wires => wires.map(link => link.from !== 'nmi_switch' ? link : {
            ...link, from: 'inputs', fromTerminal: 'gnd'
        })});
        sleep(board);
        for (let phase = 0; phase < 16; phase++) board.stepPhase({nmiLevel: true});
        assert.equal(board.runPhases(150).cpu.interruptCount, 0);
        assert.equal(board.snapshot().postWrites, 0);
    });

    test(`${backend}: an open NMI link is a floating pin, and reset clears a latched pulse`, () => {
        const broken = boot(backend, {editWires: wires => wires.filter(link => link.from !== 'nmi_switch')});
        assert.throws(() => broken.stepPhase(), /FLOATING: cpu\.b8/);
        const board = boot(backend);
        sleep(board);
        board.stepPhase({nmiLevel: true, holdReady: true});
        assert.equal(board.snapshot().cpu.nmiPending, true);
        board.stepPhase({reset: true});
        sleep(board);
        assert.equal(board.snapshot().postWrites, 0);
        assert.equal(board.snapshot().cpu.nmiPending, false);
    });
}
