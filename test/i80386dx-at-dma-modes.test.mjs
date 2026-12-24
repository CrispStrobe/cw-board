import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    createI80386DX8237ROM, createI80386DX8237WordROM, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

const bytes = Uint8Array.of(0xef, 0xcd, 0xab, 0x89);
const words = Uint16Array.of(0xcdef, 0x89ab);
const memory = (board, address) => board.inspectMemory('ram' + (address & 3)).bytes[address >>> 2];

function boot(netBackend, mode, channel, {atDMA = true, ...options} = {}) {
    const rom = channel === 2 ? createI80386DX8237ROM({cascade: atDMA, mode}) :
        createI80386DX8237WordROM({channel, mode});
    const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', netBackend,
        isa8237: true, atDMA, rom, ...options});
    board.stepPhase({reset: true});
    return board;
}

function until(board, predicate) {
    for (let phase = 0; phase < 850; phase++) {
        const receipt = board.stepPhase();
        if (predicate(receipt, board.snapshot())) return;
    }
    assert.fail('386DX did not reach expected DMA mode state');
}

const inspect = (state, channel) => channel === 2 ? state.isa8237 : state.dmaWords[channel];

for (const backend of ['reference', 'compiled']) {
    for (const [channel, atDMA] of [[2, false], [2, true], [6, true]]) {
        const label = `${backend}, channel ${channel}${channel === 2 && atDMA ? ' through cascade' : ''}`;
        const payload = channel === 2 ? bytes : words;

        test(`${label}: demand holds the grant while DREQ is asserted and resumes after a pause`, () => {
            const board = boot(backend, 'demand', channel, {atDMA});
            assert.ok(board.stageDMA8237(payload, {channel}));
            until(board, receipt => receipt?.channel === channel);
            assert.ok(board.setDMA8237Request(channel, false));
            assert.equal(board.stageDMA8237(payload, {channel}), false);
            until(board, (_, state) => state.hlda === 0);
            const paused = inspect(board.runPhases(70), channel);
            assert.equal(paused.transferred, 1);
            assert.equal(paused.requesting, false);
            assert.equal(paused[`channel${channel}`].curCount, payload.length - 2);
            assert.ok(board.setDMA8237Request(channel, true));
            until(board, receipt => receipt?.channel === channel);
            until(board, (_, state) => {
                const complete = inspect(state, channel).transferred === payload.length;
                assert.ok(complete || state.hlda === 1);
                if (channel === 2 && atDMA && !complete) assert.equal(state.atDMA.dack4_n, 0);
                return complete;
            });
            const done = board.runPhases(240);
            assert.equal(done.cpu.status, 'halted');
            assert.equal(done.cpu.eax, 0x89abcdef);
            assert.equal(inspect(done, channel).terminalCounts, 1);
            assert.equal(done.hlda, 0);
        });

        test(`${label}: block keeps HLDA until TC even when DREQ drops during a READY# wait`, () => {
            const board = boot(backend, 'block', channel, {atDMA});
            assert.ok(board.stageDMA8237(payload, {channel}));
            const ack = `dack${channel}_n`;
            until(board, (_, state) => inspect(state, channel).handshake[ack] === 0);
            assert.ok(board.setDMA8237Request(channel, false));
            for (let phase = 0; phase < 5; phase++) assert.equal(board.stepPhase({holdReady: true}), null);
            assert.equal(inspect(board.snapshot(), channel).transferred, 0);
            until(board, (receipt, state) => {
                assert.equal(state.hlda, 1);
                if (channel === 2 && atDMA) assert.equal(state.atDMA.dack4_n, 0);
                return receipt?.channel === channel && inspect(state, channel).transferred === payload.length;
            });
            const done = board.runPhases(240);
            assert.equal(done.cpu.status, 'halted');
            assert.equal(done.cpu.eax, 0x89abcdef);
            assert.equal(inspect(done, channel).terminalCounts, 1);
            assert.equal(done.hlda, 0);
        });
    }

    test(`${backend}: demand finishes the in-flight word when DREQ drops during READY#`, () => {
        const board = boot(backend, 'demand', 6);
        assert.ok(board.stageDMA8237(words, {channel: 6}));
        until(board, (_, state) => state.dmaWords[6].handshake.dack6_n === 0);
        board.setDMA8237Request(6, false);
        for (let phase = 0; phase < 6; phase++) assert.equal(board.stepPhase({holdReady: true}), null);
        assert.equal(board.snapshot().dmaWords[6].channel6.curCount, 1);
        until(board, receipt => receipt?.channel === 6);
        until(board, (_, state) => state.hlda === 0);
        const waiting = board.runPhases(240);
        assert.equal(waiting.dmaWords[6].transferred, 1);
        assert.equal(waiting.dmaWords[6].channel6.curCount, 0);
        assert.equal(waiting.dmaWords[6].terminalCounts, 0);
        assert.equal(memory(board, 0x502), 0xef);
        assert.equal(memory(board, 0x504), 0);
    });

    test(`${backend}: a higher-priority pending word waits for the current block to finish`, () => {
        const rom = createI80386DX8237WordROM({channel: 7, mode: 'block'});
        const lowerPrioritySetup = rom.slice(0x100, 0x11e);
        const higherPrioritySetup = createI80386DX8237WordROM({channel: 5}).slice(0x100, 0x11e);
        higherPrioritySetup[7] = 0x01;
        higherPrioritySetup[11] = 0x03; // Physical address 0602h
        rom.set([...higherPrioritySetup, ...lowerPrioritySetup, 0xf4], 0x100);
        const board = boot(backend, 'block', 7, {rom});
        assert.ok(board.stageDMA8237(words, {channel: 7}));
        until(board, receipt => receipt?.channel === 7);
        assert.ok(board.stageDMA8237(words, {channel: 5}));
        until(board, receipt => {
            if (receipt?.master !== 'dma') return false;
            assert.equal(receipt.channel, 7);
            return true;
        });
        const done = board.runPhases(240);
        assert.equal(done.dmaWords[7].transferred, 2);
        assert.equal(done.dmaWords[5].transferred, 2);
        assert.equal(memory(board, 0x504), 0xab);
        assert.equal(memory(board, 0x604), 0xab);
    });

    test(`${backend}: demand releases on stream exhaustion and a new segment completes the programmed count`, () => {
        const board = boot(backend, 'demand', 6);
        assert.ok(board.stageDMA8237(words.subarray(0, 1), {channel: 6}));
        until(board, receipt => receipt?.channel === 6);
        until(board, (_, state) => state.hlda === 0);
        assert.equal(board.snapshot().dmaWords[6].terminalCounts, 0);
        assert.ok(board.stageDMA8237(words.subarray(1), {channel: 6}));
        const done = board.runPhases(240);
        assert.equal(done.cpu.eax, 0x89abcdef);
        assert.equal(done.dmaWords[6].terminalCounts, 1);
    });

    test(`${backend}: block underrun faults before writing an unstaged word`, () => {
        const board = boot(backend, 'block', 6);
        assert.ok(board.stageDMA8237(words.subarray(0, 1), {channel: 6}));
        assert.throws(() => board.runPhases(850), /DMA_PERIPHERAL_UNDERRUN/);
        assert.equal(board.snapshot().dmaWords[6].transferred, 1);
        assert.equal(memory(board, 0x502), 0xef);
        assert.equal(memory(board, 0x504), 0);
    });

    test(`${backend}: reset drops a held block and preserves only acknowledged SRAM writes`, () => {
        const board = boot(backend, 'block', 6);
        assert.ok(board.stageDMA8237(words, {channel: 6}));
        until(board, receipt => receipt?.channel === 6);
        assert.equal(board.snapshot().hlda, 1);
        board.stepPhase({reset: true});
        const reset = board.snapshot();
        assert.equal(reset.hlda, 0);
        assert.equal(reset.dmaWords[6].transferred, 0);
        assert.equal(reset.dmaWords[6].requesting, false);
        assert.equal(memory(board, 0x502), 0xef);
        assert.equal(memory(board, 0x504), 0);
    });
}
