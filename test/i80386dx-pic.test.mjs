import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const command = 0x20, data = 0x21;
const out = (port, byte) => [0xb0, byte, 0xe6, port];
const input = port => [0xe4, port];
const post = [0xe6, 0x80];
const initialize = [...out(command, 0x13), ...out(data, 0x08), ...out(data, 0x01)];
const startTimer = [...out(0x43, 0x10), ...out(0x40, 3)];
const armPoll = out(command, 0x0c);
const sample = [...input(command), ...post];

function boot(backend, program, options) {
    const rom = createI80386DXBootROM();
    rom.set([...program, 0xf4], 0x100);
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend: backend, pic: true, pit: true, rom, ...options
    });
    board.stepPhase({reset: true});
    return board;
}

function until(board, kind, address) {
    for (let phase = 0; phase < 400; phase++) {
        const transfer = board.stepPhase();
        if (transfer?.kind === kind && transfer.address === address) return transfer;
    }
    assert.fail('386DX ROM did not reach the expected bus transfer');
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: PIT OUT reaches PIC IR0 and the ROM polls, inspects ISR and sends EOI`, () => {
        const board = boot(backend, [
            ...initialize, ...startTimer, ...armPoll, ...sample,
            ...out(command, 0x0b), ...sample,
            ...out(command, 0x20), ...sample, ...armPoll, ...sample
        ], {com1: true});
        until(board, 'io-write', 0x40);
        until(board, 'io-write', command);
        const firstPoll = 0xf0100 + initialize.length + startTimer.length + armPoll.length;
        until(board, 'code-read', firstPoll + 1);
        assert.deepEqual(board.snapshot().pic, {int: 1, inputs: 1, irr: 1, isr: 0, mask: 0});
        until(board, 'io-write', 0x80);
        assert.equal(board.snapshot().postByte, 0x80);
        assert.deepEqual(board.snapshot().pic, {int: 0, inputs: 1, irr: 0, isr: 1, mask: 0});
        until(board, 'io-write', 0x80);
        assert.equal(board.snapshot().postByte, 1);
        until(board, 'io-write', 0x80);
        assert.equal(board.snapshot().postByte, 0);
        until(board, 'io-write', 0x80);
        assert.equal(board.snapshot().postByte, 0);
    });

    test(`${backend}: buffered mode polls like any other`, () => {
        for (const icw4 of [0x09, 0x0d]) {
            const board = boot(backend, [...initialize.slice(0, -4), ...out(data, icw4), ...startTimer, ...armPoll, ...sample]);
            until(board, 'io-write', 0x80);
            assert.equal(board.snapshot().postByte, 0x80);
        }
    });

    test(`${backend}: masking hides a latched request until the ROM unmasks it`, () => {
        const board = boot(backend, [
            ...initialize, ...out(data, 1), ...startTimer, ...armPoll, ...sample,
            ...out(data, 0), ...armPoll, ...sample
        ]);
        until(board, 'io-write', 0x80);
        assert.equal(board.snapshot().postByte, 0);
        assert.deepEqual(board.snapshot().pic, {int: 0, inputs: 1, irr: 1, isr: 0, mask: 1});
        until(board, 'io-write', 0x80);
        assert.equal(board.snapshot().postByte, 0x80);
    });

    test(`${backend}: moving the timer wire to IR3 changes the poll result`, () => {
        const board = boot(backend, [...initialize, ...startTimer, ...armPoll, ...sample], {
            editWires: wires => wires.map(link => {
                if (link.to !== 'pic') return link;
                if (link.toTerminal === 'ir0') return {...link, toTerminal: 'ir3'};
                if (link.toTerminal === 'ir3') return {...link, toTerminal: 'ir0'};
                return link;
            })
        });
        until(board, 'io-write', 0x80);
        assert.equal(board.snapshot().postByte, 0x83);
        assert.equal(board.snapshot().pic.isr, 1 << 3);
    });

    test(`${backend}: a grounded IR0 leaves the PIT running while poll reports no request`, () => {
        const board = boot(backend, [...initialize, ...startTimer, ...armPoll, ...sample], {
            editWires: wires => wires.map(link => link.to !== 'pic' || link.toTerminal !== 'ir0' ?
                link : {...link, from: 'inputs', fromTerminal: 'gnd'})
        });
        assert.equal(board.runPhases(240).cpu.status, 'halted');
        assert.equal(board.snapshot().pit.out, 1);
        assert.equal(board.snapshot().postByte, 0);
    });

    test(`${backend}: grounding the INT probe changes the observation but the ROM still polls IRQ0`, () => {
        const board = boot(backend, [...initialize, ...startTimer, ...armPoll, ...sample], {
            editWires: wires => wires.map(link => link.to !== 'pic_probe' ? link : {
                ...link, from: 'inputs', fromTerminal: 'gnd'
            })
        });
        until(board, 'code-read', 0xf0100 + initialize.length + startTimer.length + armPoll.length + 1);
        assert.equal(board.snapshot().pic.int, 0);
        assert.equal(board.snapshot().pic.irr, 1);
        until(board, 'io-write', 0x80);
        assert.equal(board.snapshot().postByte, 0x80);
    });

    test(`${backend}: a disconnected interrupt line faults at the PIC pin`, () => {
        const board = boot(backend, initialize, {
            editWires: wires => wires.filter(link => link.to !== 'pic' || link.toTerminal !== 'ir0')
        });
        assert.throws(() => board.stepPhase(), /FLOATING: pic\.ir0/);
    });

    test(`${backend}: the PIC samples a held input again after reset`, () => {
        const board = boot(backend, initialize, {
            editWires: wires => wires.map(link => link.to !== 'pic' || link.toTerminal !== 'ir5' ?
                link : {...link, from: 'inputs', fromTerminal: 'vcc'})
        });
        board.stepPhase();
        assert.equal(board.snapshot().pic.inputs, 1 << 5);
        board.stepPhase({reset: true});
        assert.equal(board.snapshot().pic.inputs, 0);
        board.stepPhase();
        assert.equal(board.snapshot().pic.inputs, 1 << 5);
    });

    test(`${backend}: READY# holds a poll acknowledge, and RESET cancels the stalled cycle`, () => {
        const preamble = [...initialize, ...startTimer, ...armPoll];
        const board = boot(backend, [...preamble, ...sample]);
        until(board, 'code-read', 0xf0100 + preamble.length + 1);
        for (let phase = 0; phase < 20; phase++) {
            assert.equal(board.stepPhase({holdReady: true}), null);
            assert.equal(board.snapshot().pic.int, 1);
            assert.equal(board.snapshot().pic.isr, 0);
        }
        board.stepPhase({reset: true});
        assert.deepEqual(board.snapshot().pic, {int: 0, inputs: 0, irr: 0, isr: 0, mask: 0});
        until(board, 'io-write', 0x80);
        assert.equal(board.snapshot().postByte, 0x80);
    });

    test(`${backend}: an unsupported cascade ICW1 faults without accepting the write`, () => {
        const board = boot(backend, out(command, 0x11));
        assert.throws(() => board.runPhases(120), /UNSUPPORTED_PIC_MODE/);
        assert.equal(board.snapshot().cpu.retired, 2);
    });
}
