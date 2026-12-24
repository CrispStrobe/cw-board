import {test} from 'node:test';
import {i80386DXPackagePin} from '../src/experimental/i80386dx-pga.js';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const write = (address, value, width = 4) => ({kind: 'memory-write', address, width, value});
const read = (address, width = 4) => ({kind: 'memory-read', address, width});

function boot(netBackend, options) {
    const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', netBackend, dma: true, ...options});
    board.stepPhase({reset: true});
    return board;
}

function until(board, predicate, options) {
    for (let phase = 0; phase < 400; phase++) {
        const receipt = board.stepPhase(options);
        if (predicate(receipt, board.snapshot())) return receipt;
    }
    assert.fail('386DX did not reach expected DMA state');
}

const memory = (board, address) => board.inspectMemory('ram' + (address & 3)).bytes[address >>> 2];

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: a pending DMA read waits for all four bus transfers of an unaligned XCHG`, () => {
        const rom = createI80386DXBootROM();
        rom.set(assembleRaw(`
            mov word ptr [0503h],1234h
            mov ax,5678h
            stc
            xchg ax,[0503h]
            out 80h,al
            hlt
        `, 0x100), 0x100);
        const board = boot(backend, {rom});
        const first = until(board, receipt => receipt?.kind === 'memory-read' && receipt.address === 0x503);
        const before = board.snapshot().cpu;
        assert.equal(first.width, 1);
        assert.equal(board.requestDMA(read(0x503, 2)), true);
        for (let phase = 0; phase < 8; phase++) {
            assert.equal(board.stepPhase({holdReady: true}), null);
            assert.equal(board.snapshot().hlda, 0);
            assert.deepEqual(board.snapshot().cpu, before);
        }
        for (const [kind, address] of [['memory-read', 0x504], ['memory-write', 0x503], ['memory-write', 0x504]]) {
            const receipt = until(board, transfer => Boolean(transfer));
            assert.equal(receipt.kind, kind);
            assert.equal(receipt.address, address);
            assert.equal(receipt.width, 1);
            assert.equal(receipt.master, undefined);
            assert.equal(board.snapshot().hlda, 0);
        }
        const grant = until(board, receipt => Boolean(receipt));
        assert.equal(grant.master, 'dma');
        const result = board.runPhases(240);
        assert.equal(result.dma.readValue, 0x5678);
        assert.equal(result.postByte, 0x34);
        assert.equal(result.cpu.eax & 0xffff, 0x1234);
        assert.equal(result.cpu.eflags & 1, 1);
    });

    test(`${backend}: the DMA master writes an unaligned value that the CPU loads after release`, () => {
        const rom = createI80386DXBootROM();
        rom.set([0x66, 0xa1, 0x03, 0x05, 0xe6, 0x80, 0xf4], 0x100); // MOV EAX,[0503h]; OUT 80h,AL; HLT
        const board = boot(backend, {rom});
        assert.equal(board.requestDMA(write(0x503, 0x89abcdef)), true);
        assert.equal(board.requestDMA(read(0x503)), false);
        const first = until(board, receipt => receipt?.master === 'dma');
        assert.equal(board.snapshot().hlda, 1);
        assert.equal(board.snapshot().cpu.retired, 0);
        const second = until(board, receipt => receipt?.master === 'dma');
        assert.deepEqual([[first.address, first.width], [second.address, second.width]], [[0x503, 1], [0x504, 3]]);
        const done = board.runPhases(240);
        assert.equal(done.hlda, 0);
        assert.equal(done.dma.status, 'complete');
        assert.equal(done.cpu.eax, 0x89abcdef);
        assert.equal(done.postByte, 0xef);
    });

    test(`${backend}: DMA reads a word the CPU wrote and releases the bus while the CPU stays halted`, () => {
        const board = boot(backend);
        assert.equal(board.runPhases(240).cpu.status, 'halted');
        const retired = board.snapshot().cpu.retired;
        assert.equal(board.requestDMA(read(0x503)), true);
        const done = board.runPhases(240);
        assert.equal(done.dma.status, 'complete');
        assert.equal(done.dma.readValue, 0x1796c35a);
        assert.equal(done.hlda, 0);
        assert.equal(done.cpu.retired, retired);
    });

    test(`${backend}: READY# holds DMA write strobes and RESET discards the unacknowledged beat`, () => {
        const board = boot(backend);
        board.requestDMA(write(0x603, 0x12345678));
        const first = until(board, receipt => receipt?.master === 'dma');
        assert.equal(first.address, 0x603);
        assert.equal(memory(board, 0x603), 0x78);
        for (let phase = 0; phase < 16; phase++) assert.equal(board.stepPhase({holdReady: true}), null);
        assert.equal(memory(board, 0x604), 0);
        assert.equal(board.snapshot().dma.completed, 1);
        board.stepPhase({reset: true});
        assert.equal(board.snapshot().dma.status, 'cancelled');
        assert.equal(board.snapshot().hlda, 0);
        assert.equal(board.runPhases(240).postByte, 0x5a);
        assert.equal(memory(board, 0x603), 0x78);
        assert.equal(memory(board, 0x604), 0);
    });

    test(`${backend}: a disconnected grant or data wire cannot write SRAM`, () => {
        for (const [pin, pattern] of [['hlda', /FLOATING: dma\.hlda/], ['d0', /FLOATING|UNKNOWN/]]) {
            const board = boot(backend, {editWires: wires => wires.filter(link => !(link.to === 'dma' &&
                link.toTerminal === pin) && !(link.from === 'dma' && link.fromTerminal === pin))});
            board.requestDMA(write(0x600, 0xff, 1));
            assert.throws(() => board.runPhases(150), pattern);
            assert.equal(memory(board, 0x600), 0);
        }
    });

    test(`${backend}: DMA still samples a disconnected high lane during a byte read`, () => {
        const board = boot(backend, {editWires: wires => wires.filter(link =>
            !(link.from === 'dma' && link.fromTerminal === 'd31'))});
        assert.equal(board.runPhases(240).cpu.status, 'halted');
        assert.equal(board.requestDMA(read(0x503, 1)), true);
        assert.throws(() => board.runPhases(100), /FLOATING: dma\.d31/);
        assert.equal(board.snapshot().dma.completed, 0);
    });

    test(`${backend}: DMA refuses to commit when its memory-select signal is cut`, () => {
        const board = boot(backend, {editWires: wires => wires.filter(link => link.from !== 'dma' ||
            link.fromTerminal !== 'm_io')});
        board.requestDMA(write(0x600, 0xff, 1));
        assert.throws(() => board.runPhases(100), /DMA_SRAM_SELECT/);
        assert.equal(memory(board, 0x600), 0);
    });

    test(`${backend}: rewiring the DMA address changes the physical SRAM location`, () => {
        const swapped = {a2: i80386DXPackagePin('a3'), a3: i80386DXPackagePin('a2')};
        const board = boot(backend, {editWires: wires => wires.map(link => link.from === 'dma' &&
            Object.hasOwn(swapped, link.fromTerminal) ? {...link, toTerminal: swapped[link.fromTerminal]} : link)});
        board.requestDMA(write(0x604, 0x52, 1));
        const receipt = until(board, transfer => transfer?.master === 'dma');
        assert.equal(receipt.address, 0x604);
        assert.equal(memory(board, 0x604), 0);
        assert.equal(memory(board, 0x608), 0x52);
    });
}
