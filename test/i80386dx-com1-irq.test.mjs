import {test} from 'node:test';
import {NS16C550} from '../src/ns16c550.js';
import assert from 'node:assert/strict';
import {
    createI80386DXBootROM, createI80386DXCOM1InterruptROM, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, options) {
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, com1: true,
        pic: true, interrupts: true, rom: createI80386DXCOM1InterruptROM(), ...options
    });
    board.stepPhase({reset: true});
    return board;
}

function until(board, predicate) {
    for (let phase = 0; phase < 850; phase++) {
        const transfer = board.stepPhase();
        if (predicate(transfer, board.snapshot())) return transfer;
    }
    assert.fail('386DX ROM did not reach expected interrupt state');
}

const sleep = (board, count = 0) => until(board, (_, {cpu, pic}) =>
    cpu.status === 'halted' && cpu.interruptCount === count && pic.isr === 0);

function romWithUARTValue(port, value) {
    const rom = createI80386DXCOM1InterruptROM();
    const offset = rom.findLastIndex((byte, i) => byte === 0xba && rom[i + 1] === port &&
        rom[i + 2] === 0x03 && rom[i + 3] === 0xb0 && rom[i + 5] === 0xee);
    assert.ok(offset > 0);
    rom[offset + 4] = value;
    return rom;
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: IRQ4 wakes the CPU, drains a binary UART burst and returns to HLT`, () => {
        const board = boot(backend);
        assert.ok(board.describeTopology().wires.some(wire => wire.from === 'com1' &&
            wire.fromTerminal === 'irq' && wire.to === 'pic' && wire.toTerminal === 'ir4'));
        sleep(board);
        for (const byte of [0, 0xff, 0xa5]) assert.equal(board.serialIn(byte), true);
        const inta = until(board, transfer => transfer?.kind === 'interrupt-acknowledge' && transfer.beat === 2);
        assert.equal(inta.value, 0x0c);
        assert.equal(board.snapshot().pic.isr, 1 << 4);
        sleep(board, 1);
        assert.equal(board.snapshot().cpu.sp, 0x8000);
        assert.deepEqual(board.drainSerial(), [0, 0xff, 0xa5]);
        assert.equal(board.snapshot().pic.inputs, 0);
        board.serialIn(0x5a);
        sleep(board, 2);
        assert.deepEqual(board.drainSerial(), [0x5a]);
    });

    test(`${backend}: a PIC poll clears the wired INT line on the acknowledged read`, () => {
        const rom = createI80386DXCOM1InterruptROM();
        const idle = rom.findIndex((byte, i) => byte === 0xfb && rom[i + 1] === 0xf4 &&
            rom[i + 2] === 0xeb && rom[i + 3] === 0xfd);
        assert.ok(idle > 0);
        rom.set([0xfa, 0xb0, 0x0c, 0xe6, 0x20, 0xe4, 0x20, 0xf4], idle); // CLI; arm poll; read; HLT
        const board = boot(backend, {rom});
        until(board, t => t?.kind === 'code-read' && t.address === 0xf0000 + idle);
        assert.equal(board.serialIn(0x41), true);

        until(board, t => t?.kind === 'io-write' && t.address === 0x20);
        assert.equal(board.snapshot().pic.int, 1);
        const poll = until(board, t => t?.kind === 'io-read' && t.address === 0x20);
        assert.equal(poll.value, 0x84);
        assert.equal(board.snapshot().pic.int, 0);
        assert.equal(board.snapshot().pic.isr, 1 << 4);
        assert.equal(board.snapshot().cpu.interruptCount, 0);
    });

    test(`${backend}: READY# holds a UART read while IRQ4 remains in service`, () => {
        const board = boot(backend);
        sleep(board);
        board.serialIn(0x83);
        until(board, transfer => transfer?.kind === 'code-read' && transfer.address === 0xf020b);
        for (let phase = 0; phase < 12; phase++) assert.equal(board.stepPhase({holdReady: true}), null);
        assert.equal(board.snapshot().pic.inputs, 1 << 4);
        assert.equal(board.snapshot().pic.isr, 1 << 4);
        assert.deepEqual(board.drainSerial(), []);
        const input = until(board, transfer => transfer?.kind === 'io-read' && transfer.address === 0x3f8);
        assert.ok(input.waits > 0);
        assert.equal(input.value, 0x83);
        assert.equal(board.snapshot().pic.inputs, 0);
        sleep(board, 1);
        assert.deepEqual(board.drainSerial(), [0x83]);
    });

    for (const [label, port, value] of [['OUT2 clear', 0xfc, 0], ['UART interrupts disabled', 0xf9, 0],
        ['UART loopback', 0xfc, 0x18]]) {
        test(`${backend}: ${label} keeps buffered input from waking the CPU`, () => {
            const board = boot(backend, {rom: romWithUARTValue(port, value)});
            sleep(board);
            board.serialIn(0x41);
            const state = board.runPhases(240);
            assert.equal(state.cpu.status, 'halted');
            assert.equal(state.cpu.interruptCount, 0);
            assert.equal(state.pic.irr, 0);
            assert.deepEqual(board.drainSerial(), []);
        });
    }

    test(`${backend}: a disconnected data pin faults before a UART read consumes input`, () => {
        const rom = createI80386DXBootROM();
        rom.set([0xba, 0xf8, 0x03, 0xec, 0xf4], 0x100);
        const board = boot(backend, {
            rom,
            editWires: wires => wires.filter(link => link.to !== 'com1' || link.toTerminal !== 'd0')
        });
        assert.equal(board.serialIn(0x41, {waitForRoom: true}), true);
        assert.throws(() => board.runPhases(240), {code: 'FLOATING'});
        assert.equal(board.serialIn(0x42, {waitForRoom: true}), false);
    });

    test(`${backend}: removing UART IRQ faults at the disconnected PIC pin`, () => {
        const board = boot(backend, {editWires: wires => wires.filter(link => link.to !== 'pic' ||
            link.toTerminal !== 'ir4')});
        assert.throws(() => board.stepPhase(), /FLOATING: pic\.ir4/);
    });
}

test('changing the UART FIFO threshold re-evaluates IRQ for buffered bytes', () => {
    const edges = [];
    const uart = new NS16C550({onIrqChange: level => edges.push(level)});
    uart.write(1, 1);
    uart.write(2, 0x41);
    uart.rxPush(0x71);
    assert.equal(uart.irqAsserted, false);
    uart.write(2, 0x01);
    assert.equal(uart.irqAsserted, true);
    uart.write(2, 0x41);
    assert.equal(uart.irqAsserted, false);
    assert.equal(uart.read(0), 0x71);
    assert.deepEqual(edges, [true, false]);
});

test('UART previews preserve received bytes, line errors and transmit interrupts until read', () => {
    const edges = [];
    const uart = new NS16C550({onIrqChange: level => edges.push(level)});
    uart.write(1, 0x07);
    uart.rxPush(0x41);
    uart.rxPush(0x42); // In single-byte mode this overwrites RBR and sets overrun.
    const before = uart.getState();
    assert.equal(uart.peek(0), 0x42);
    assert.equal(uart.peek(5), 0x63);
    assert.equal(uart.peek(2), 0x06);
    assert.deepEqual(uart.getState(), before);
    assert.deepEqual(edges, [true]);

    assert.equal(uart.read(5), 0x63);
    assert.equal(uart.peek(5), 0x61);
    assert.equal(uart.peek(2), 0x04);
    assert.equal(uart.read(0), 0x42);
    assert.equal(uart.peek(2), 0x02);
    assert.equal(uart.read(2), 0x02);
    assert.equal(uart.peek(2), 0x01);
    assert.deepEqual(edges, [true, false]);

    uart.rxPush(0x43);
    uart.write(3, 0x80);
    uart.write(0, 0x34);
    uart.write(1, 0x12);
    assert.equal(uart.peek(0), 0x34);
    assert.equal(uart.peek(1), 0x12);
    assert.equal(uart.read(0), 0x34);
    uart.write(3, 0);
    assert.equal(uart.read(0), 0x43);
});
