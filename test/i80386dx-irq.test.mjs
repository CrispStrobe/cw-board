import {test} from 'node:test';
import assert from 'node:assert/strict';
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
