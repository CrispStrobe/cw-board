import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    createI80386DX8237ROM, createI80386DX8237WordROM, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

const bytes = Uint8Array.of(0xef, 0xcd, 0xab, 0x89);
const words = Uint16Array.of(0xcdef, 0x89ab);
const memory = (board, address) => board.inspectMemory('ram' + (address & 3)).bytes[address >>> 2];
const inspect = (state, channel) => channel === 2 ? state.isa8237 : state.dmaWords[channel];

function boot(netBackend, channel, {autoInit = false, ...options} = {}) {
    const rom = channel === 2 ? createI80386DX8237ROM({cascade: true, mode: 'block', autoInit}) :
        createI80386DX8237WordROM({channel, mode: 'block', autoInit});
    const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', netBackend, atDMA: true, rom, ...options});
    board.stepPhase({reset: true});
    assert.ok(board.stageDMA8237(channel === 2 ? bytes : words, {channel}));
    return board;
}

function waitForGrant(board, channel) {
    const pin = `dack${channel}_n`;
    for (let phase = 0; phase < 850; phase++) {
        board.stepPhase();
        if (inspect(board.snapshot(), channel).handshake[pin] === 0) return;
    }
    assert.fail('386DX did not grant DMA');
}

function pulseWhileWaiting(board, controller) {
    assert.ok(board.setDMA8237EOP(controller, true));
    assert.equal(board.stepPhase({holdReady: true}), null);
    assert.ok(board.setDMA8237EOP(controller, false));
    assert.equal(board.stepPhase({holdReady: true}), null);
}

for (const backend of ['reference', 'compiled']) {
    for (const [channel, controller, address, count, statusBit] of [
        [2, 'primary', 0x503, 3, 4], [6, 'secondary', 0x502, 1, 4]
    ]) {
        test(`${backend}, channel ${channel}: external EOP waits for READY# before ending the block`, () => {
            const board = boot(backend, channel);
            waitForGrant(board, channel);
            pulseWhileWaiting(board, controller);
            const waiting = inspect(board.snapshot(), channel);
            assert.equal(waiting.transferred, 0);
            assert.equal(waiting[`channel${channel}`].curCount, count);
            assert.equal(memory(board, address), 0);
            let ended;
            for (let phase = 0; phase < 16; phase++) {
                const receipt = board.stepPhase();
                if (receipt?.channel === channel) {
                    ended = inspect(board.snapshot(), channel);
                    break;
                }
            }
            assert.ok(ended);
            assert.equal(ended.transferred, 1);
            assert.equal(ended.externalEnds, 1);
            assert.equal(ended.terminalCounts, 0);
            assert.equal(ended.handshake[channel === 2 ? 'tc' : 'tc6'], 0);
            assert.equal(ended.status & statusBit, statusBit);
            assert.equal(ended[`channel${channel}`].masked, true);
            assert.equal(ended[`channel${channel}`].curCount, count - 1);
            const done = board.runPhases(240);
            assert.equal(done.cpu.status, 'halted');
            assert.equal(done.hlda, 0);
            assert.equal(memory(board, address), 0xef);
            assert.equal(memory(board, address + (channel === 2 ? 1 : 2)), 0);
        });

        test(`${backend}, channel ${channel}: auto-initialize reloads at TC and services a second buffer`, () => {
            const board = boot(backend, channel, {autoInit: true});
            const first = board.runPhases(850);
            assert.equal(first.cpu.eax, 0x89abcdef);
            const firstDMA = inspect(first, channel);
            assert.equal(firstDMA.terminalCounts, 1);
            assert.equal(firstDMA[`channel${channel}`].curCount, count);
            assert.equal(firstDMA[`channel${channel}`].curAddr, channel === 2 ? 0x503 : 0x281);
            assert.equal(firstDMA[`channel${channel}`].masked, false);
            const refill = channel === 2 ? Uint8Array.of(0x34, 0x12, 0x78, 0x56) : Uint16Array.of(0x1234, 0x5678);
            assert.ok(board.stageDMA8237(refill, {channel}));
            const second = board.runPhases(240);
            assert.equal(second.cpu.status, 'halted');
            assert.equal(second.cpu.retired, first.cpu.retired);
            assert.equal(inspect(second, channel).terminalCounts, 2);
            assert.deepEqual([0, 1, 2, 3].map(offset => memory(board, address + offset)), [0x34, 0x12, 0x78, 0x56]);
        });
    }

    test(`${backend}: EOP with auto-initialize drops the old buffer and reloads the base registers`, () => {
        const board = boot(backend, 6, {autoInit: true});
        waitForGrant(board, 6);
        pulseWhileWaiting(board, 'secondary');
        const stopped = board.runPhases(240);
        assert.equal(stopped.dmaWords[6].transferred, 1);
        assert.equal(stopped.dmaWords[6].externalEnds, 1);
        assert.equal(stopped.dmaWords[6].channel6.curAddr, 0x281);
        assert.equal(stopped.dmaWords[6].channel6.curCount, 1);
        assert.equal(stopped.dmaWords[6].channel6.masked, false);
        assert.ok(board.stageDMA8237(Uint16Array.of(0x1234, 0x5678), {channel: 6}));
        const restarted = board.runPhases(240);
        assert.equal(restarted.dmaWords[6].transferred, 3);
        assert.equal(restarted.dmaWords[6].externalEnds, 1);
        assert.equal(restarted.dmaWords[6].terminalCounts, 1);
        assert.deepEqual([0, 1, 2, 3].map(offset => memory(board, 0x502 + offset)), [0x34, 0x12, 0x78, 0x56]);
    });

    test(`${backend}: the primary EOP input cannot terminate secondary word DMA`, () => {
        const board = boot(backend, 6);
        waitForGrant(board, 6);
        pulseWhileWaiting(board, 'primary');
        const done = board.runPhases(240);
        assert.equal(done.dmaWords[6].externalEnds, 0);
        assert.equal(done.dmaWords[6].terminalCounts, 1);
        assert.equal(done.cpu.eax, 0x89abcdef);
    });

    test(`${backend}: rewiring the secondary EOP input high isolates the fixture switch`, () => {
        const board = boot(backend, 6, {editWires: wires => wires.map(link => link.to !== 'dma_secondary' ||
            link.toTerminal !== 'eop_n' ? link : {...link, from: 'inputs', fromTerminal: 'vcc'})});
        waitForGrant(board, 6);
        pulseWhileWaiting(board, 'secondary');
        const done = board.runPhases(240);
        assert.equal(done.dmaWords[6].externalEnds, 0);
        assert.equal(done.dmaWords[6].terminalCounts, 1);
        assert.equal(done.cpu.eax, 0x89abcdef);
    });

    test(`${backend}: an open EOP input faults before the memory write is acknowledged`, () => {
        const board = boot(backend, 6, {editWires: wires => wires.filter(link => link.to !== 'dma_secondary' ||
            link.toTerminal !== 'eop_n')});
        assert.throws(() => board.runPhases(850), /FLOATING: dma_secondary\.eop_n/);
        assert.equal(board.snapshot().dmaWords[6].transferred, 0);
        assert.equal(memory(board, 0x502), 0);
    });

    test(`${backend}: EOP concurrent with TC completes the final unit only once`, () => {
        const board = boot(backend, 6, {autoInit: true});
        for (let phase = 0; phase < 850; phase++) {
            if (board.stepPhase()?.channel === 6) break;
        }
        assert.equal(board.snapshot().dmaWords[6].transferred, 1);
        assert.ok(board.setDMA8237EOP('secondary', true));
        const done = board.runPhases(240);
        assert.equal(done.dmaWords[6].transferred, 2);
        assert.equal(done.dmaWords[6].externalEnds, 1);
        assert.equal(done.dmaWords[6].terminalCounts, 1);
        assert.equal(done.dmaWords[6].channel6.curAddr, 0x281);
        assert.equal(done.dmaWords[6].channel6.curCount, 1);
        assert.equal(done.cpu.eax, 0x89abcdef);
    });

    test(`${backend}: reset cancels a latched EOP and its unacknowledged transfer`, () => {
        const board = boot(backend, 6);
        waitForGrant(board, 6);
        pulseWhileWaiting(board, 'secondary');
        board.stepPhase({reset: true});
        const reset = board.snapshot();
        assert.equal(reset.hlda, 0);
        assert.equal(reset.dmaWords[6].externalEnds, 0);
        assert.equal(reset.dmaWords[6].transferred, 0);
        assert.equal(memory(board, 0x502), 0);
        assert.ok(board.stageDMA8237(words, {channel: 6}));
        const done = board.runPhases(850);
        assert.equal(done.dmaWords[6].externalEnds, 0);
        assert.equal(done.cpu.eax, 0x89abcdef);
    });
}
