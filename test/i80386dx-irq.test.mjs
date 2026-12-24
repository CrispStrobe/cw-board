import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runToException} from './i80386dx-fault-entry.mjs';
import {createI80386DXMemoryBoard, createI80386DXTimerInterruptROM} from '../src/experimental/i80386dx-memory-board.js';

const boot = (netBackend, options) => {
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, pic: true, pit: true,
        interrupts: true, rom: createI80386DXTimerInterruptROM(), ...options
    });
    board.stepPhase({reset: true});
    return board;
};

function until(board, predicate) {
    for (let phase = 0; phase < 640; phase++) {
        const receipt = board.stepPhase();
        if (receipt && predicate(receipt)) return receipt;
    }
    assert.fail('386DX ROM did not reach the expected bus transfer');
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: timer wakes HLT, reads the wired IVT, stacks the return state and executes IRET`, () => {
        const board = boot(backend);
        const transfers = [];
        for (let phase = 0; phase < 640 && board.snapshot().postWrites === 0; phase++) {
            const receipt = board.stepPhase();
            if (receipt) transfers.push(receipt);
        }
        const {cpu, pic, postByte} = board.runPhases(64);
        assert.equal(cpu.status, 'halted');
        assert.equal(cpu.interruptCount, 1);
        assert.equal(cpu.lastVector, 8);
        assert.equal(cpu.sp, 0x8000);
        assert.equal(cpu.eflags & 0x200, 0);
        assert.equal(postByte, 0x86);
        assert.equal(pic.isr, 0);

        const start = transfers.findIndex(({kind}) => kind === 'interrupt-acknowledge');
        assert.ok(start >= 0);
        assert.deepEqual(transfers.slice(start, start + 6).map(({kind, address}) => [kind, address]), [
            ['interrupt-acknowledge', 4], ['interrupt-acknowledge', 0], ['memory-read', 0x20],
            ['memory-write', 0x7ffe], ['memory-write', 0x7ffc], ['memory-write', 0x7ffa]
        ]);
        assert.equal(transfers[start + 2].value, 0xf0000200);
        assert.deepEqual(transfers.filter(({kind, address}) => kind === 'memory-read' &&
            [0x7ffa, 0x7ffc, 0x7ffe].includes(address)).map(({value}) => value), [0x123, 0xf000, 0x202]);
    });

    test(`${backend}: an odd SP splits stack words at the physical bus boundary`, () => {
        const rom = createI80386DXTimerInterruptROM();
        rom[0x101] = 1; // MOV SP,8001h
        const board = boot(backend, {rom});
        const stack = [];
        for (let phase = 0; phase < 640 && board.snapshot().postWrites === 0; phase++) {
            const receipt = board.stepPhase();
            if (receipt?.address >= 0x7ffb && receipt.address <= 0x8000) stack.push(receipt);
        }
        const result = board.runPhases(64);
        assert.equal(result.postByte, 0x86);
        assert.equal(result.cpu.sp, 0x8001);
        assert.equal(result.cpu.interruptCount, 1);
        const physical = ({address, width}) => [address, width];
        assert.deepEqual(stack.filter(t => t.kind === 'memory-write').map(physical),
            [[0x7fff, 1], [0x8000, 1], [0x7ffd, 2], [0x7ffb, 1], [0x7ffc, 1]]);
        assert.deepEqual(stack.filter(t => t.kind === 'memory-read').map(physical),
            [[0x7ffb, 1], [0x7ffc, 1], [0x7ffd, 2], [0x7fff, 1], [0x8000, 1]]);
    });

    test(`${backend}: a reset between split push beats preserves just the acknowledged byte`, () => {
        const rom = createI80386DXTimerInterruptROM();
        rom[0x101] = 1;
        const board = boot(backend, {rom});
        const low = until(board, t => t.kind === 'memory-write' && t.address === 0x7fff);
        assert.equal(low.width, 1);
        for (let i = 0; i < 10; i++) assert.equal(board.stepPhase({holdReady: true}), null);
        assert.equal(board.snapshot().cpu.sp, 0x8001);
        assert.equal(board.snapshot().cpu.interruptCount, 0);
        board.stepPhase({reset: true});
        assert.equal(board.inspectMemory('ram3').bytes[0x7fff >>> 2], 0x02);
        assert.equal(board.inspectMemory('ram0').bytes[0x8000 >>> 2], 0x00);
        assert.equal(board.runPhases(640).postByte, 0x86);
    });

    test(`${backend}: real-mode IRET wraps SP between individually valid words`, () => {
        const rom = createI80386DXTimerInterruptROM();
        rom.set([
            0xbc, 0xfc, 0xff,                   // MOV SP,FFFCh
            0x66, 0xb8, 0x00, 0x03, 0x00, 0xf0, // MOV EAX,F0000300h
            0x66, 0xa3, 0xfc, 0xff,             // Set saved IP and CS
            0xb8, 0x02, 0x00, 0xa3, 0x00, 0x00, // Store saved FLAGS at SS:0000
            0xcf                                // IRET
        ], 0x100);
        rom.set([0xb0, 0x42, 0xe6, 0x80, 0xf4], 0x300);
        const board = boot(backend, {rom});
        const result = board.runPhases(350);
        assert.equal(result.postByte, 0x42);
        assert.equal(result.cpu.sp, 2);
        assert.equal(result.cpu.eip, 0x305);
    });

    test(`${backend}: a return word straddling the end of SS raises exception 12 before the stack read`, () => {
        const rom = createI80386DXTimerInterruptROM();
        rom.set([0xbc, 0xff, 0xff, 0xcf], 0x100);
        const board = boot(backend, {rom});
        assert.deepEqual(runToException(() => board.stepPhase()), {vector: 12, before: []});
        assert.equal(board.snapshot().cpu.sp, 0xffff);
        assert.equal(board.snapshot().cpu.eip, 0x103);
    });

    test(`${backend}: grounding PGA INTR leaves the PIC pending and the CPU sleeping`, () => {
        const board = boot(backend, {editWires: wires => wires.map(link => link.from !== 'pic' ||
            link.fromTerminal !== 'int' || link.to !== 'cpu' ? link : {
            ...link, from: 'inputs', fromTerminal: 'gnd'
        })});
        const snapshot = board.runPhases(640);
        assert.equal(snapshot.cpu.status, 'halted');
        assert.equal(snapshot.cpu.interruptCount, 0);
        assert.equal(snapshot.pic.int, 1);
        assert.equal(snapshot.pic.irr, 1);
        assert.equal(snapshot.postByte, null);
    });

    test(`${backend}: removing PIC INTA# faults before acknowledging the pending request`, () => {
        const board = boot(backend, {editWires: wires => wires.filter(link => link.to !== 'pic' ||
            link.toTerminal !== 'inta_n')});
        assert.throws(() => board.runPhases(640), /FLOATING: pic\.inta_n/);
        assert.equal(board.snapshot().pic.irr, 1);
        assert.equal(board.snapshot().pic.isr, 0);
        assert.equal(board.snapshot().cpu.interruptCount, 0);
    });

    test(`${backend}: READY# can stall the first stack write without publishing the handler state`, () => {
        const board = boot(backend);
        until(board, receipt => receipt.kind === 'memory-read' && receipt.address === 0x20);
        for (let phase = 0; phase < 12; phase++) assert.equal(board.stepPhase({holdReady: true}), null);
        const before = board.snapshot().cpu;
        assert.equal(before.cs, 0xf000);
        assert.equal(before.eip, 0x123);
        assert.equal(before.sp, 0x8000);
        assert.equal(before.interruptCount, 0);
        const stack = until(board, receipt => receipt.kind === 'memory-write' && receipt.address === 0x7ffe);
        assert.ok(stack.waits > 0);
        assert.equal(board.snapshot().cpu.interruptCount, 0);
        assert.equal(board.runPhases(320).postByte, 0x86);
    });

    test(`${backend}: STI defers an already pending IRQ until after the following HLT`, () => {
        const rom = createI80386DXTimerInterruptROM();
        rom[0x11e] = 1; // Shorten the timer so IRQ0 is pending before STI.
        const board = boot(backend, {rom});
        until(board, receipt => receipt.kind === 'interrupt-acknowledge' && receipt.beat === 1);
        assert.equal(board.snapshot().cpu.eip, 0x123);
        assert.equal(board.snapshot().cpu.status, 'halted');
        assert.equal(board.runPhases(320).postByte, 0x86);
    });

    test(`${backend}: RESET between the two acknowledges restarts the full lesson`, () => {
        const board = boot(backend);
        until(board, receipt => receipt.kind === 'interrupt-acknowledge' && receipt.beat === 1);
        assert.equal(board.snapshot().pic.isr, 1);
        board.stepPhase({reset: true});
        assert.equal(board.snapshot().pic.isr, 0);
        const result = board.runPhases(640);
        assert.equal(result.cpu.interruptCount, 1);
        assert.equal(result.postWrites, 1);
        assert.equal(result.postByte, 0x86);
    });
}

test('both solvers decode INTA from the levels wired to the bus controller', () => {
    const run = (netBackend, editWires) => {
        const board = boot(netBackend, {editWires});
        const receipts = [];
        let error = null;
        try {
            for (let phase = 0; phase < 640; phase++) {
                const receipt = board.stepPhase();
                if (receipt) receipts.push([phase, receipt]);
            }
        } catch (fault) {
            error = fault.message;
        }
        return {receipts, error, state: board.snapshot()};
    };
    const compare = editWires => {
        const compiled = run('compiled', editWires);
        assert.deepEqual(compiled, run('reference', editWires));
        return compiled;
    };
    const rewire = (pins, source) => wires => wires.flatMap(wire =>
        wire.to !== 'control' || !pins.includes(wire.toTerminal) ? [wire] :
            source ? [{...wire, from: 'inputs', fromTerminal: source}] : []);
    const stock = compare(wires => wires);
    assert.equal(stock.error, null);
    assert.ok(stock.receipts.some(([, {kind}]) => kind === 'interrupt-acknowledge'));
    for (const pin of ['m_io', 'd_c', 'lock_n']) {
        for (const source of [null, 'vcc']) {
            const missed = compare(rewire([pin], source));
            assert.notEqual(missed.error, null, `${pin} at ${source}`);
            assert.ok(!missed.receipts.some(([, {kind}]) => kind === 'interrupt-acknowledge'));
        }
    }
    // With both pins grounded, the first code fetch looks like INTA.
    assert.match(compare(rewire(['m_io', 'lock_n'], 'gnd')).error, /INVALID_INTA_ADDRESS/);
});
