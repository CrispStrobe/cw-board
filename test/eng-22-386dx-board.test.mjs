import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {
    createI80386DXCOM1EchoROM, createI80386DXFloppyDemoImage, createI80386DXFloppyROM, createI80386DXMemoryBoard,
    createI80386DXTimerInterruptROM, createI80386DXTimerPollROM
} from '../src/experimental/i80386dx-memory-board.js';
import * as memoryBoard from '../src/experimental/i80386dx-memory-board.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';
import {createProtectedModeROM, PROTECTED} from './helpers/i80386dx-protected-rom.mjs';

const BUDGETS = [1, 4, 7, 33, 250, 1021];
const HARDWARE = {
    irq: {pit: true, pic: true, interrupts: true},
    protectedMode: {pit: true, pic: true, interrupts: true, dma: true}
};

const stockBoard = (hardware, software) => {
    const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', ...hardware, ...software});
    board.stepPhase({reset: true});
    return board;
};
const drawnBoard = (drawing, software) => {
    const result = createI80386DXCircuitBoard(drawing.document, software);
    result.board.stepPhase({reset: true});
    return result.board;
};
// A program ends with interrupts off; before that HLT only waits for one.
const ended = ({cpu}) => cpu.status === 'halted' && (cpu.eflags & 0x200) === 0;

/** Step a board phase by phase and keep its ordered transfers. */
function trace(board, {limit = 3000, held = () => false, before = () => {}} = {}) {
    const receipts = [];
    for (let phase = 0; phase < limit && !ended(board.snapshot()); phase++) {
        before(board, phase);
        const receipt = board.stepPhase({holdReady: held(phase)});
        if (receipt) receipts.push(receipt);
    }
    return receipts;
}

function memory(board) {
    return board.describeTopology().parts.filter(({id}) => /^(ram|rom|text)\d+$/.test(id))
        .map(({id}) => [id, board.inspectMemory(id)]);
}

function readRAM(board, address, length) {
    return Array.from({length}, (_, index) => {
        const at = address + index;
        return board.inspectMemory(`ram${at & 3}`).bytes[at >>> 2];
    });
}
const readWord = (board, address) => {
    const [low, high] = readRAM(board, address, 2);
    return low + high * 256;
};

/** Accelerated batches must agree with a clock-stepped board after every batch. */
function compare(accelerated, stepped, {limit, prepare = () => {}} = {}) {
    let state = accelerated.snapshot();
    for (let turn = 0; state.phases < limit && !ended(state); turn++) {
        for (const board of [accelerated, stepped]) prepare(board, turn);
        const {phases} = state;
        state = accelerated.runPhases(BUDGETS[turn % BUDGETS.length]);
        assert.ok(state.phases > phases);
        while (stepped.snapshot().phases < state.phases) stepped.stepPhase();
        assert.deepEqual(state, stepped.snapshot());
    }
    assert.deepEqual(memory(accelerated), memory(stepped));
    return state;
}

for (const seed of [1, 2, 3]) test(`SRAM and POST: breadboard ${seed} runs like the stock wiring`, () => {
    const drawing = draw386Board({}, {seed});
    const stock = stockBoard({}), drawn = drawnBoard(drawing), reference = drawnBoard(drawing, {netBackend: 'reference'});
    const expected = trace(stock);
    assert.ok(expected.length > 20);
    assert.deepEqual(trace(drawn), expected);
    assert.deepEqual(trace(reference), expected);
    assert.equal(drawn.snapshot().postByte, stock.snapshot().postByte);
    assert.deepEqual(memory(drawn), memory(stock));
});

test('COM1: the drawn UART echoes', () => {
    const software = {rom: createI80386DXCOM1EchoROM()};
    const run = board => {
        board.runPhases(1000);
        board.serialIn(0x41);
        board.runPhases(4000);
        return [board.drainSerial(), board.snapshot()];
    };
    const [bytes, state] = run(drawnBoard(draw386Board({com1: true}), software));
    assert.deepEqual([...bytes], [0x41]);
    assert.deepEqual([bytes, state], run(stockBoard({com1: true}, software)));
});

test('PIC and PIT: the drawn timer is programmed and polled through its ports', () => {
    const hardware = {pit: true, pic: true}, software = {rom: createI80386DXTimerPollROM()};
    const drawing = draw386Board(hardware);
    const expected = trace(stockBoard(hardware, software));
    assert.ok(expected.some(({kind, address}) => kind === 'io-write' && address === 0x43));
    assert.deepEqual(trace(drawnBoard(drawing, software)), expected);
    compare(drawnBoard(drawing, software), drawnBoard(drawing, {...software, netBackend: 'reference'}), {limit: 3000});
});

test('interrupt acknowledge: IRQ0 gives two INTA beats on the drawn board', () => {
    const software = {rom: createI80386DXTimerInterruptROM()}, drawing = draw386Board(HARDWARE.irq, {seed: 5});
    const drawn = drawnBoard(drawing, software);
    const receipts = trace(drawn);
    assert.deepEqual(receipts.filter(({kind}) => kind === 'interrupt-acknowledge').map(({beat}) => beat), [1, 2]);
    assert.deepEqual(receipts, trace(stockBoard(HARDWARE.irq, software)));
    assert.equal(drawn.snapshot().postByte, 0x86);
    compare(drawnBoard(drawing, software), drawnBoard(drawing, {...software, netBackend: 'reference'}), {limit: 3000});
});

test('ISA: the drawn diskette controller fills SRAM through both 8237s and IRQ6', () => {
    const hardware = {floppy: true, atDMA: true, pic: true};
    const software = {rom: createI80386DXFloppyROM({count: 4, pic: true}), ...createI80386DXFloppyDemoImage()};
    const drawing = draw386Board(hardware, {seed: 7});
    const stock = stockBoard(hardware, software), drawn = drawnBoard(drawing, software);
    const expected = trace(stock, {limit: 8000});
    assert.equal(expected.filter(({master}) => master === 'dma').length, 4);
    assert.deepEqual(trace(drawn, {limit: 8000}), expected);
    assert.equal(drawn.snapshot().isa8237.transferred, 4);
    assert.deepEqual(memory(drawn), memory(stock));
    compare(drawnBoard(drawing, software), drawnBoard(drawing, {...software, netBackend: 'reference'}), {limit: 8000});
});

/** Results which the protected-mode program must leave, whatever the timing. */
function checkProtected(board) {
    const {cpu, postByte} = board.snapshot();
    assert.equal(cpu.status, 'halted');
    assert.equal(postByte, PROTECTED.exitPost);
    assert.ok(cpu.interruptCount >= 3);
    assert.equal(readWord(board, PROTECTED.ticks), cpu.interruptCount);
    assert.equal(readWord(board, PROTECTED.syscalls), 2);
    assert.equal(readWord(board, PROTECTED.emulated), 1);
    assert.equal(readWord(board, PROTECTED.faultAddress), 0x8000);
    assert.equal(readWord(board, PROTECTED.locked), 40);
    assert.equal(readWord(board, PROTECTED.sum), 820);
    assert.equal(readWord(board, PROTECTED.unmappedFrame), 0);
    assert.equal(readWord(board, PROTECTED.mappedFrame), PROTECTED.marker);
}

// A DMA master which writes, and reads back, beside the running task.
const DMA_BASE = 0x7800;
const requestDMA = (board, turn) => {
    if (turn % 3 === 0) board.requestDMA({kind: 'memory-write', address: DMA_BASE + (turn & 0xfc), width: 4, value: turn * 0x01010101 >>> 0});
    if (turn % 3 === 1) board.requestDMA({kind: 'memory-read', address: DMA_BASE, width: 4});
};

for (const pipelining of [false, true]) {
    const name = pipelining ? 'pipelined' : 'plain';
    const hardware = {...HARDWARE.protectedMode, pipelining}, software = {rom: createProtectedModeROM()};
    const drawing = draw386Board(hardware, {seed: pipelining ? 11 : 12});

    test(`protected mode (${name}): paging, faults, ring 3 and timer interrupts on the drawn board`, () => {
        const drawn = drawnBoard(drawing, software);
        const receipts = trace(drawn, {limit: 200_000});
        checkProtected(drawn);
        assert.deepEqual(receipts, trace(stockBoard(hardware, software), {limit: 200_000}));
        assert.equal(receipts.some(({pipelined}) => pipelined), pipelining);
    });

    test(`DMA grants (${name}): accelerated and clock-stepped protected mode agree beside DMA`, () => {
        const accelerated = drawnBoard(drawing, software), stepped = drawnBoard(drawing, {...software, netBackend: 'reference'});
        compare(accelerated, stepped, {limit: 200_000, prepare: requestDMA});
        checkProtected(accelerated);
        assert.ok(readRAM(accelerated, DMA_BASE, 64).some(Boolean));
    });

    test(`locked transfers (${name}): LOCK# keeps DMA out of a read and its write`, () => {
        const drawn = drawnBoard(drawing, software);
        const receipts = trace(drawn, {limit: 200_000, before: (board, phase) => {
            if (phase % 37 === 0) requestDMA(board, phase / 37);
        }});
        checkProtected(drawn);
        const updates = receipts.flatMap(({master, kind, address}, index) =>
            master !== 'dma' && kind === 'memory-read' && address === PROTECTED.locked ? [receipts.slice(index + 1, index + 3)] : []);
        assert.equal(updates.length, 40);
        for (const [{master, kind, address}] of updates) {
            assert.deepEqual([master === 'dma', kind, address], [false, 'memory-write', PROTECTED.locked]);
        }
        // Some grants had to wait for the end of the locked pair.
        assert.ok(updates.some(([, after]) => after.master === 'dma'));
        assert.ok(receipts.filter(({master}) => master === 'dma').length > 100);
    });

    test(`waits (${name}): a slow READY# changes no result and both solvers agree`, () => {
        const held = phase => phase % 13 < 5;
        const drawn = drawnBoard(drawing, software), reference = drawnBoard(drawing, {...software, netBackend: 'reference'});
        const limit = 20_000;
        const receipts = trace(drawn, {limit, held});
        assert.deepEqual(trace(reference, {limit, held}), receipts);
        assert.deepEqual(reference.snapshot(), drawn.snapshot());
        assert.ok(receipts.some(({waits}) => waits > 1));
        trace(drawn, {limit: 300_000, held});
        checkProtected(drawn);
    });
}

/** Remove every connection of one pin from a drawing. */
function cut({document, names}, id, terminal) {
    const name = names.get(id);
    const parts = document.parts.map(part => {
        if (part.id !== name || !part.seat) return part;
        const {[terminal]: _, ...leadMap} = part.seat.leadMap;
        return {...part, seat: {...part.seat, leadMap}};
    });
    return {document: {...document, parts}, names};
}

test('faults: a lifted chip leg gives the same fault accelerated and clock-stepped', () => {
    const drawing = cut(draw386Board({}, {seed: 4}), 'rom2', 'd5');
    const fault = run => {
        try {
            run();
        } catch ({code, message}) {
            return [code, message];
        }
        return assert.fail('the board ran without the wire');
    };
    const accelerated = fault(() => drawnBoard(drawing).runPhases(2000));
    assert.equal(accelerated[0], 'FLOATING');
    assert.deepEqual(accelerated, fault(() => drawnBoard(drawing, {netBackend: 'reference'}).runPhases(2000)));
    assert.deepEqual(accelerated, fault(() => trace(drawnBoard(drawing))));
});

test('A16 on the SRAMs selects 128 KiB, and eight chips 256 KiB', () => {
    for (const sramBytes of [0x10000, 0x20000, 0x40000]) for (const pipelining of [false, true]) {
        const {options} = createI80386DXCircuitBoard(draw386Board({sramBytes, pipelining}).document);
        assert.equal(options.sramBytes, sramBytes);
        assert.equal(options.pipelining, pipelining);
    }
});

test('derived nets of the editor are accepted in place of the wires', () => {
    const {document} = draw386Board({}, {seed: 9});
    const {board, ids} = createI80386DXCircuitBoard(document);
    const names = Object.fromEntries(Object.entries(ids).map(([name, id]) => [id, name]));
    const nets = board.describeTopology().wires.map(({from, fromTerminal, to, toTerminal}, index) => ({
        id: `n${index}`,
        terminals: [{part: names[from], terminal: fromTerminal}, {part: names[to], terminal: toTerminal}]
    }));
    const parts = document.parts.filter(({kind}) => kind !== 'breadboard').map(({seat, ...part}) => part);
    const again = createI80386DXCircuitBoard({parts, nets}).board;
    again.stepPhase({reset: true});
    assert.deepEqual(trace(again), trace(stockBoard({})));
});

test('hosts find the builder on the memory-board module', () => {
    assert.equal(memoryBoard.createI80386DXCircuitBoard, createI80386DXCircuitBoard);
});

test('the supply symbols of the editor feed the chips they are wired to', () => {
    const {document, names} = draw386Board({}, {seed: 4});
    const {board, ids} = createI80386DXCircuitBoard(document);
    const drawnName = Object.fromEntries(Object.entries(ids).map(([name, id]) => [id, name]));
    const supply = volts => {
        const parts = document.parts.filter(({kind}) => kind !== 'breadboard').map(({seat, ...part}) => part);
        parts.push({id: 'V1', kind: 'vcc', params: {volts}}, {id: 'G1', kind: 'gnd', params: {}});
        // Every wire from the inputs' supply pins now starts at a symbol.
        const symbol = {vcc: 'V1', gnd: 'G1'};
        const wires = board.describeTopology().wires.map((wire, index) => {
            const end = (part, terminal) => [part === 'inputs' && symbol[terminal] || drawnName[part], terminal];
            const [from, fromTerminal] = end(wire.from, wire.fromTerminal), [to, toTerminal] = end(wire.to, wire.toTerminal);
            return {id: `w${index}`, from, fromTerminal, to, toTerminal};
        });
        return {parts, wires};
    };
    const drawing = supply(5);
    assert.ok(drawing.wires.some(({from, to}) => from === 'V1' || to === 'V1'));
    assert.ok(drawing.wires.some(({from, to}) => from === 'G1' || to === 'G1'));
    const run = drawn => {
        const again = createI80386DXCircuitBoard(drawn).board;
        again.stepPhase({reset: true});
        return trace(again);
    };
    assert.deepEqual(run(drawing), trace(stockBoard({})));
    for (const symbol of ['V1', 'G1']) assert.throws(() => run({...drawing, wires: drawing.wires.filter(({from, to}) =>
        ![from, to].includes(symbol) || ![from, to].includes(names.get('cpu')))}), /FLOATING|UNPOWERED|power/i);
    assert.throws(() => run(supply(3.3)), /"V1" is not a 5 V supply/);
    assert.throws(() => run({...drawing, wires: [...drawing.wires,
        {id: 'bad', from: 'V1', fromTerminal: 'gnd', to: 'G1', toTerminal: 'gnd'}]}), /"V1" has no pin "gnd"/);
});

test('a drawing which is no board is refused with the reason', () => {
    const {document, names} = draw386Board(HARDWARE.irq, {seed: 3});
    const change = edit => {
        const copy = structuredClone(document);
        edit(copy, id => copy.parts.find(part => part.id === names.get(id)));
        return () => createI80386DXCircuitBoard(copy);
    };
    const without = id => change(copy => {
        const name = names.get(id);
        copy.parts = copy.parts.filter(part => part.id !== name);
        copy.wires = copy.wires.filter(({from, to}) => ![from, to].some(end => end === name || end.part === name));
    });
    assert.throws(without('cpu'), /no 386DX/);
    assert.throws(without('pit_clock'), /lacks the pit_clock part/);
    assert.throws(without('ram1'), /3 SRAM chips/);
    assert.throws(change(copy => copy.parts.push({id: 'R1', kind: 'resistor'})), /no model for "R1" \(resistor\)/);
    assert.throws(change(copy => copy.parts.push({id: 'extra', kind: 'i80386dx_fixture', params: {pins: ['in']}})), /params\.role/);
    assert.throws(change(copy => copy.parts.push({...copy.parts[0]})), /two parts have the id/);
    assert.throws(change((copy, part) => { part('pit').params.role = 'pic'; }), /cannot|both the pic part/);
    assert.throws(change(copy => copy.holeWires.push({ref: 'j', boardId: 'bb1', a: 'a64', b: 'a1'})), /jumper j has no hole "a64"/);
    assert.throws(change(copy => copy.wires.push({id: 'w', from: 'nobody', fromTerminal: 'x', to: 'nobody', toTerminal: 'y'})), /wire w has no pin/);
    assert.throws(change((copy, part) => copy.wires.push(
        {id: 'w', from: part('control').id, fromTerminal: 'q9', to: part('control').id, toTerminal: 'ready_n'})), /no pin "q9"/);
    assert.throws(change(copy => { copy.vcc = 3.3; }), /5 V/);
});

test('a split rail and the gutter separate what a drawing does not join', () => {
    const {document} = draw386Board({}, {seed: 6});
    const split = structuredClone(document);
    for (const part of split.parts) if (part.kind === 'breadboard') part.params.splitRails = true;
    const run = drawn => {
        const {board} = createI80386DXCircuitBoard(drawn);
        board.stepPhase({reset: true});
        return trace(board).length;
    };
    assert.ok(run(document) > 20);
    assert.throws(() => run(split), /FLOATING|UNPOWERED|power/i);
});

const image = process.env.I80386DX_FREEDOS_IMAGE;
test('DOS: FreeDOS reaches its prompt and runs VER on the breadboarded wiring', {
    skip: image ? false : 'set I80386DX_FREEDOS_IMAGE to a FreeDOS image which starts its shell on COM1'
}, () => {
    const hardware = {com1: true, pit: true, pic: true, interrupts: true, atDMA: true, floppy: true, sramBytes: 0xa0000};
    const software = {floppyImage: new Uint8Array(readFileSync(image)), floppyBIOS: true};
    const drawing = draw386Board({...hardware, ...software}, {seed: 8});
    const run = board => {
        let output = '';
        const until = (text, limit) => {
            const start = output.length;
            for (let phases = 0; phases < limit && !output.slice(start).includes(text); phases += 65_536) {
                board.runPhases(65_536);
                output += String.fromCharCode(...board.drainSerial());
            }
            assert.ok(output.slice(start).includes(text), output.slice(-400));
        };
        until('A:\\>', 90_000_000);
        for (const char of 'VER\r') {
            board.serialIn(char.charCodeAt(0));
            board.runPhases(200_000);
        }
        until('A:\\>', 20_000_000);
        return [output, board.snapshot()];
    };
    const [output, state] = run(drawnBoard(drawing, software));
    assert.match(output, /FreeCom|FreeDOS/i);
    assert.deepEqual([output, state], run(stockBoard(hardware, software)));
});
