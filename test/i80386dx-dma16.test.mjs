import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    createI80386DX8237ROM, createI80386DX8237WordROM, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

const payload = Uint16Array.of(0xcdef, 0x89ab);
const writePort = (port, value) => [0xb0, value, 0xe6, port];

function boot(netBackend, options, stream = payload) {
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, atDMA: true,
        rom: createI80386DX8237WordROM(), ...options
    });
    board.stepPhase({reset: true});
    assert.ok(board.stageDMA8237(stream, {channel: 5}));
    return board;
}

function until(board, predicate) {
    for (let phase = 0; phase < 850; phase++) {
        const receipt = board.stepPhase();
        if (predicate(receipt, board.snapshot())) return;
    }
    assert.fail('386DX did not reach expected DMA state');
}

const memory = (board, address) => board.inspectMemory('ram' + (address & 3)).bytes[address >>> 2];

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: channel 5 writes aligned words and asserts TC5 once with cascade masked`, () => {
        const board = boot(backend);
        const transfers = [];
        until(board, (receipt, result) => {
            if (receipt?.master === 'dma') {
                assert.equal(receipt.channel, 5);
                assert.equal(result.hlda, 1);
                assert.equal(result.atDMA.dack4_n, 1);
                assert.equal(result.dma16.handshake.dack5_n, 0);
                transfers.push([receipt.address, receipt.width, result.dma16.handshake.tc5]);
            }
            return result.cpu.status === 'halted';
        });
        const done = board.snapshot();
        assert.deepEqual(transfers, [[0x502, 2, 0], [0x504, 2, 1]]);
        assert.equal(done.atDMA.masked, true);
        assert.equal(done.dma16.channel5.curAddr, 0x283);
        assert.equal(done.dma16.channel5.curCount, 0xffff);
        assert.equal(done.dma16.terminalCounts, 1);
        assert.equal(done.cpu.eax, 0x89abcdef);
        assert.equal(done.postByte, 0xef);
        assert.equal(done.hlda, 0);
    });

    test(`${backend}: channel 5 reads full words through the peripheral data pins`, () => {
        const rom = createI80386DX8237WordROM();
        rom[0x117] = 0x49;
        rom.copyWithin(0x140, 0x100, 0x130);
        rom.set([0x66, 0xb8, 0xef, 0xcd, 0xab, 0x89, 0x66, 0xa3, 0x02, 0x05, 0xea, 0x40, 0x01, 0x00, 0xf0], 0x100);
        const board = boot(backend, {rom}, 2);
        const result = board.runPhases(850);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.dma16.transferred, 2);
        assert.deepEqual(board.dma8237Output(5), payload);
        assert.deepEqual(board.dma8237Output(), new Uint8Array());
    });

    test(`${backend}: a pending cascade takes priority and the two grants remain exclusive`, () => {
        const rom = createI80386DX8237ROM();
        rom.set([
            ...writePort(0xd0, 4), ...writePort(0xd6, 0xc0), ...writePort(0xd4, 0),
            ...rom.slice(0x100, 0x11e), ...createI80386DX8237WordROM().slice(0x100, 0x11e),
            ...writePort(0xd0, 0), 0xf4
        ], 0x100);
        const board = boot(backend, {rom});
        assert.ok(board.stageDMA8237(Uint8Array.of(1, 2, 3, 4)));
        const serviced = [];
        until(board, (receipt, result) => {
            if (receipt?.master === 'dma') {
                const primary = receipt.channel === 2;
                assert.equal(result.atDMA.dack4_n, Number(!primary));
                assert.equal(result.isa8237.handshake.dack2_n, Number(!primary));
                assert.equal(result.dma16.handshake.dack5_n, Number(primary));
                serviced.push(receipt.channel);
            }
            return serviced.length === 6 && result.hlda === 0;
        });
        assert.deepEqual(serviced, [2, 2, 2, 2, 5, 5]);
    });

    test(`${backend}: a cut DACK5# cannot write SRAM or advance the word count`, () => {
        const board = boot(backend, {editWires: wires => wires.filter(link => link.to !== 'dma_word_peripheral' ||
            link.fromTerminal !== 'dack5_n')});
        assert.throws(() => board.runPhases(850), /FLOATING: dma_word_peripheral\.dack5_n/);
        assert.equal(board.snapshot().dma16.transferred, 0);
        assert.equal(board.snapshot().dma16.channel5.curCount, 1);
        assert.equal(memory(board, 0x502), 0);
        assert.equal(memory(board, 0x503), 0);
    });

    test(`${backend}: grounding DREQ5 prevents a staged word from acquiring the bus`, () => {
        const board = boot(backend, {editWires: wires => wires.map(link => link.to !== 'dma_secondary' ||
            link.toTerminal !== 'dreq5' ? link : {...link, from: 'inputs', fromTerminal: 'gnd'})});
        const done = board.runPhases(850);
        assert.equal(done.dma16.requesting, true);
        assert.equal(done.dma16.transferred, 0);
        assert.equal(done.atDMA.hold, 0);
        assert.equal(done.hlda, 0);
        assert.equal(memory(board, 0x502), 0);
    });

    test(`${backend}: READY# delays a word without changing the address or count`, () => {
        const board = boot(backend);
        until(board, (_, result) => result.dma16.handshake.dack5_n === 0);
        for (let phase = 0; phase < 8; phase++) assert.equal(board.stepPhase({holdReady: true}), null);
        const waiting = board.snapshot();
        assert.equal(waiting.dma16.channel5.curAddr, 0x281);
        assert.equal(waiting.dma16.channel5.curCount, 1);
        assert.equal(memory(board, 0x502), 0);
        until(board, receipt => receipt?.channel === 5);
        assert.equal(board.snapshot().dma16.channel5.curCount, 0);
        assert.equal(memory(board, 0x503), 0xcd);
        board.stepPhase({reset: true});
        const reset = board.snapshot();
        assert.equal(reset.dma16.channel5.masked, true);
        assert.equal(reset.dma16.requesting, false);
        assert.equal(reset.hlda, 0);
        assert.equal(memory(board, 0x503), 0xcd);
        assert.equal(memory(board, 0x504), 0);
    });

    test(`${backend}: a channel 5 word outside the SRAM address range faults before a transfer`, () => {
        const rom = createI80386DX8237WordROM();
        rom[0x107] = 0x00;
        rom[0x10b] = 0x80;
        const board = boot(backend, {rom});
        assert.throws(() => board.runPhases(850), /DMA_SRAM_SELECT/);
        assert.equal(board.snapshot().dma16.transferred, 0);
        assert.equal(board.snapshot().dma16.channel5.curAddr, 0x8000);
    });
}
