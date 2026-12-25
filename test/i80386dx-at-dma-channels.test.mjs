import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    createI80386DX8237ROM, createI80386DX8237WordROM, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

const payload = Uint16Array.of(0xcdef, 0x89ab);
const writePort = (port, value) => [0xb0, value, 0xe6, port];

function boot(netBackend, options) {
    const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', netBackend, atDMA: true, ...options});
    board.stepPhase({reset: true});
    return board;
}

function wordSetup(channel, address) {
    const program = createI80386DX8237WordROM({channel}).slice(0x100, 0x11e);
    program[7] = address >>> 1 & 0xff;
    program[11] = address >>> 9;
    return program;
}

function combinedROM(channels, primary = false) {
    const rom = createI80386DX8237ROM();
    const cascade = primary ? [...writePort(0xd6, 0xc0), ...writePort(0xd4, 0), ...rom.slice(0x100, 0x11e)] : [];
    rom.set([
        ...writePort(0xd0, 4), ...cascade,
        ...channels.flatMap(channel => Array.from(wordSetup(channel, 0x600 + (channel - 5) * 4))),
        ...writePort(0xd0, 0), 0xf4
    ], 0x100);
    return rom;
}

const memory = (board, address) => board.inspectMemory('ram' + (address & 3)).bytes[address >>> 2];

for (const backend of ['reference', 'compiled']) {
    for (const channel of [6, 7]) {
        test(`${backend}: AT channel ${channel} writes two words through its own grant and TC wire`, () => {
            const board = boot(backend, {rom: createI80386DX8237WordROM({channel})});
            assert.ok(board.stageDMA8237(payload, {channel}));
            const transfers = [];
            for (let phase = 0; phase < 850; phase++) {
                const receipt = board.stepPhase();
                const state = board.snapshot();
                if (receipt?.master === 'dma') {
                    const handshake = state.dmaWords[channel].handshake;
                    assert.equal(receipt.channel, channel);
                    assert.equal(state.hlda, 1);
                    assert.equal(state.atDMA.dack4_n, 1);
                    assert.equal(state.dmaWords[5].handshake.dack5_n, 1);
                    assert.equal(handshake[`dack${channel}_n`], 0);
                    transfers.push([receipt.address, receipt.width, handshake[`tc${channel}`]]);
                }
                if (state.cpu.status === 'halted') break;
            }
            const result = board.snapshot();
            assert.deepEqual(transfers, [[0x502, 2, 0], [0x504, 2, 1]]);
            assert.equal(result.dmaWords[channel][`channel${channel}`].curAddr, 0x283);
            assert.equal(result.dmaWords[channel].terminalCounts, 1);
            assert.equal(result.dma16.transferred, 0);
            assert.equal(result.postByte, 0xef);
            assert.equal(result.cpu.eax, 0x89abcdef);
        });

        test(`${backend}: AT channel ${channel} reads full words while preserving the page latch's unused low bit`, () => {
            const rom = createI80386DX8237WordROM({channel});
            rom[0x101] = 1;
            rom[0x117] = 0x48 | (channel - 4);
            rom.copyWithin(0x140, 0x100, 0x130);
            rom.set([0x66, 0xb8, 0xef, 0xcd, 0xab, 0x89, 0x66, 0xa3, 0x02, 0x05, 0xea, 0x40, 0x01, 0x00, 0xf0], 0x100);
            const board = boot(backend, {rom});
            assert.ok(board.stageDMA8237(2, {channel}));
            const result = board.runPhases(850);
            assert.equal(result.cpu.status, 'halted');
            assert.equal(result.dmaWords[channel][`channel${channel}`].page, 1);
            assert.equal(result.dma16.channel5.page, 0);
            const otherChannel = channel === 6 ? 7 : 6;
            assert.equal(result.dmaWords[otherChannel][`channel${otherChannel}`].page, 0);
            assert.deepEqual(board.dma8237Output(channel), payload);
        });

        test(`${backend}: AT channel ${channel} moves words downward`, () => {
            const rom = createI80386DX8237WordROM({channel});
            rom[0x107] = 0x82; // Byte address 0504h
            rom[0x117] |= 0x20;
            const board = boot(backend, {rom});
            assert.ok(board.stageDMA8237(payload, {channel}));
            const result = board.runPhases(850);
            assert.equal(result.cpu.status, 'halted');
            assert.equal(result.dmaWords[channel][`channel${channel}`].curAddr, 0x280);
            assert.equal(result.cpu.eax, 0xcdef89ab);
        });

        test(`${backend}: a cut DACK${channel}# faults before touching either byte lane`, () => {
            const board = boot(backend, {rom: createI80386DX8237WordROM({channel}),
                editWires: wires => wires.filter(link => link.to !== `dma_word_peripheral_${channel}` ||
                    link.fromTerminal !== `dack${channel}_n`)});
            assert.ok(board.stageDMA8237(payload, {channel}));
            assert.throws(() => board.runPhases(850), /FLOATING: dma_word_peripheral_/);
            assert.equal(board.snapshot().dmaWords[channel].transferred, 0);
            assert.equal(memory(board, 0x502), 0);
            assert.equal(memory(board, 0x503), 0);
        });
    }

    test(`${backend}: the cascade and simultaneous word requests run in fixed channel priority`, () => {
        const board = boot(backend, {rom: combinedROM([7, 6, 5], true)});
        assert.ok(board.stageDMA8237(Uint8Array.of(1, 2, 3, 4)));
        for (const channel of [7, 6, 5]) assert.ok(board.stageDMA8237(Uint16Array.of(0x1200 | channel, 0xab00 | channel), {channel}));
        const order = [];
        for (let phase = 0; phase < 850; phase++) {
            const receipt = board.stepPhase();
            const state = board.snapshot();
            if (receipt?.master === 'dma') {
                order.push(receipt.channel);
                assert.equal(state.atDMA.dack4_n, Number(receipt.channel !== 2));
                for (const channel of [5, 6, 7]) {
                    assert.equal(state.dmaWords[channel].handshake[`dack${channel}_n`], Number(receipt.channel !== channel));
                }
            }
            if (state.cpu.status === 'halted' && state.hlda === 0 && order.length === 10) break;
        }
        assert.deepEqual(order, [2, 2, 2, 2, 5, 5, 6, 6, 7, 7]);
        assert.equal(board.snapshot().cpu.status, 'halted');
        assert.equal(board.snapshot().hlda, 0);
        board.stepPhase({reset: true});
        const reset = board.snapshot();
        assert.equal(reset.atDMA.masked, true);
        assert.equal(reset.hlda, 0);
        for (const channel of [5, 6, 7]) {
            const state = reset.dmaWords[channel];
            assert.equal(state[`channel${channel}`].masked, true);
            assert.equal(state.requesting, false);
            assert.equal(state.transferred, 0);
            const address = 0x600 + (channel - 5) * 4;
            assert.deepEqual([0, 1, 2, 3].map(offset => memory(board, address + offset)), [channel, 0x12, channel, 0xab]);
        }
    });

    test(`${backend}: grounded DREQ6 leaves channel 7 serviceable`, () => {
        const board = boot(backend, {rom: combinedROM([6, 7]),
            editWires: wires => wires.map(link => link.to !== 'dma_secondary' || link.toTerminal !== 'dreq6' ?
                link : {...link, from: 'inputs', fromTerminal: 'gnd'})});
        assert.ok(board.stageDMA8237(payload, {channel: 6}));
        assert.ok(board.stageDMA8237(payload, {channel: 7}));
        const result = board.runPhases(650);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.dmaWords[6].requesting, true);
        assert.equal(result.dmaWords[6].transferred, 0);
        assert.equal(result.dmaWords[7].transferred, 2);
        assert.equal(memory(board, 0x604), 0);
        assert.equal(memory(board, 0x608), 0xef);
    });
}
