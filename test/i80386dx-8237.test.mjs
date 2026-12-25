import {test} from 'node:test';
import {i80386DXPackagePin} from '../src/experimental/i80386dx-pga.js';
import {Wired386DX8237} from '../src/experimental/i80386dx-8237.js';
import assert from 'node:assert/strict';
import {createI80386DX8237ROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const payload = Uint8Array.of(0xef, 0xcd, 0xab, 0x89);
const memory = (board, address) => board.inspectMemory('ram' + (address & 3)).bytes[address >>> 2];

function boot(netBackend, options) {
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, isa8237: true, rom: createI80386DX8237ROM(), ...options
    });
    board.stepPhase({reset: true});
    return board;
}

function until(board, predicate, options) {
    for (let phase = 0; phase < 850; phase++) {
        const receipt = board.stepPhase(options);
        if (predicate(receipt, board.snapshot())) return receipt;
    }
    assert.fail('386DX did not reach expected 8237 state');
}

const modeByte = rom => rom.findIndex((byte, i) => byte === 0x46 && rom[i + 1] === 0xe6 && rom[i + 2] === 0x0b);

test('a steady wired DREQ keeps its level through mask changes and is sampled again after reset', () => {
    const stream = new Wired386DX8237();
    const {core} = stream;
    const driveRequest = core.dreq.bind(core);
    const sampled = [];
    core.dreq = (channel, level) => {
        sampled.push(level);
        driveRequest(channel, level);
    };
    stream.stage(payload);
    core.write(0x0b, 0x46);
    stream.sampleRequest(1);
    stream.sampleRequest(1);
    assert.deepEqual(sampled, [true]);
    assert.equal(core.hrq, false);

    core.write(0x0a, 2);
    stream.sampleRequest(1);
    assert.equal(core.hrq, true);
    assert.equal(stream.nextTransfer().width, 1);
    core.write(0x0a, 6);
    stream.sampleRequest(1);
    assert.equal(core.hrq, false);
    assert.equal(stream.nextTransfer(), null);
    assert.deepEqual(sampled, [true]);

    stream.reset();
    stream.stage(payload);
    stream.sampleRequest(1);
    stream.sampleRequest(0);
    stream.sampleRequest(0);
    assert.deepEqual(sampled, [true, true, false]);
    assert.equal(core.channels[2].dreqLevel, false);
});

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: ROM programming drives four single channel-2 grants and consumes TC once`, () => {
        const board = boot(backend);
        assert.equal(board.stageDMA8237(payload), true);
        assert.equal(board.stageDMA8237(payload), false);
        assert.equal(board.requestDMA({kind: 'memory-write', address: 0, width: 1}), false);
        const addresses = [];
        const grants = [];
        for (let phase = 0; phase < 850; phase++) {
            const receipt = board.stepPhase();
            const {hlda, cpu} = board.snapshot();
            if (hlda !== grants.at(-1)) grants.push(hlda);
            if (receipt?.master === 'dma') {
                assert.equal(receipt.width, 1);
                addresses.push(receipt.address);
            }
            if (cpu.status === 'halted') break;
        }
        assert.deepEqual(addresses, [0x503, 0x504, 0x505, 0x506]);
        assert.deepEqual(grants, [0, 1, 0, 1, 0, 1, 0, 1, 0]);
        const final = board.snapshot();
        assert.equal(final.postByte, 0xef);
        assert.equal(final.cpu.eax, 0x89abcdef);
        assert.equal(final.isa8237.terminalCounts, 1);
        assert.equal(final.isa8237.status, 0);
        assert.equal(final.isa8237.channel2.masked, true);
        assert.equal(final.isa8237.channel2.curCount, 0xffff);
        assert.equal(final.isa8237.channel2.curAddr, 0x507);
    });

    test(`${backend}: channel 2 acknowledges a zero data byte`, () => {
        const board = boot(backend);
        assert.equal(board.stageDMA8237(new Uint8Array(4)), true);
        const first = until(board, receipt => receipt?.master === 'dma');
        assert.equal(first.address, 0x503);
        assert.equal(first.width, 1);
        assert.equal(board.runPhases(240).isa8237.transferred, 4);
        assert.equal(board.snapshot().postByte, 0);
    });

    test(`${backend}: DACK2# is low for every beat and TC is high only on the last acknowledgement`, () => {
        const board = boot(backend);
        board.stageDMA8237(payload);
        const terminal = [];
        for (let byte = 0; byte < 4; byte++) {
            until(board, receipt => receipt?.master === 'dma');
            const {hlda, isa8237} = board.snapshot();
            assert.equal(hlda, 1);
            assert.equal(isa8237.handshake.dack2_n, 0);
            terminal.push(isa8237.handshake.tc);
        }
        assert.deepEqual(terminal, [0, 0, 0, 1]);
        const final = board.runPhases(240);
        assert.deepEqual(final.isa8237.handshake, {dack2_n: 1, tc: 0});
    });

    test(`${backend}: an open DACK2# wire prevents the SRAM write and counter update`, () => {
        const board = boot(backend, {editWires: wires => wires.filter(link => link.to !== 'dma_peripheral' ||
            link.toTerminal !== 'dack2_n')});
        board.stageDMA8237(payload);
        assert.throws(() => board.runPhases(500), /FLOATING: dma_peripheral\.dack2_n/);
        assert.equal(board.snapshot().isa8237.transferred, 0);
        assert.equal(board.snapshot().isa8237.channel2.curCount, 3);
        assert.equal(memory(board, 0x503), 0);
    });

    test(`${backend}: a cut TC wire leaves the peripheral requesting after internal terminal count`, () => {
        const board = boot(backend, {editWires: wires => wires.filter(link => link.to !== 'dma_peripheral' ||
            link.toTerminal !== 'tc')});
        board.stageDMA8237(Uint8Array.of(...payload, 0x55));
        const final = board.runPhases(850);
        assert.equal(final.postByte, 0xef);
        assert.equal(final.isa8237.terminalCounts, 1);
        assert.equal(final.isa8237.channel2.masked, true);
        assert.equal(final.isa8237.requesting, true);
        assert.equal(final.isa8237.handshake.tc, 'Z');
        assert.equal(board.stageDMA8237(payload), false);
    });

    test(`${backend}: swapping peripheral data pins changes what SRAM and the CPU see`, () => {
        const swapped = {d24: i80386DXPackagePin('d25'), d25: i80386DXPackagePin('d24')};
        const board = boot(backend, {editWires: wires => wires.map(link => link.from === 'dma_peripheral' &&
            Object.hasOwn(swapped, link.fromTerminal) ? {...link, toTerminal: swapped[link.fromTerminal]} : link)});
        board.stageDMA8237(Uint8Array.of(0x01, ...payload.slice(1)));
        const final = board.runPhases(850);
        assert.equal(memory(board, 0x503), 0x02);
        assert.equal(final.postByte, 0x02);
        assert.equal(final.cpu.eax, 0x89abcd02);
    });

    test(`${backend}: channel 2 can transfer CPU-written SRAM to the byte peripheral`, () => {
        const rom = createI80386DX8237ROM();
        rom[modeByte(rom)] = 0x4a;
        rom.copyWithin(0x140, 0x100, 0x130);
        rom.set([0x66, 0xb8, ...payload, 0x66, 0xa3, 0x03, 0x05, 0xea, 0x40, 0x01, 0, 0xf0], 0x100);
        const board = boot(backend, {rom});
        assert.equal(board.stageDMA8237(payload.length), true);
        assert.equal(board.runPhases(800).postByte, 0xef);
        assert.deepEqual(board.dma8237Output(), payload);
    });

    test(`${backend}: terminal count ends the peripheral stream even when data remains`, () => {
        const board = boot(backend);
        board.stageDMA8237(Uint8Array.of(...payload, 0x55, 0xaa));
        const final = board.runPhases(800);
        assert.equal(final.cpu.status, 'halted');
        assert.equal(final.isa8237.transferred, 4);
        assert.equal(memory(board, 0x507), 0);
        assert.equal(board.stageDMA8237(Uint8Array.of(0x61)), true);
    });

    test(`${backend}: READY# stalls the 8237 count and leaves SRAM untouched until acknowledgement`, () => {
        const board = boot(backend);
        board.stageDMA8237(payload);
        until(board, (_, state) => state.hlda === 1);
        for (let phase = 0; phase < 12; phase++) {
            assert.equal(board.stepPhase({holdReady: true}), null);
            assert.equal(board.snapshot().isa8237.channel2.curCount, 3);
            assert.equal(board.snapshot().isa8237.terminalCounts, 0);
            assert.equal(board.snapshot().isa8237.handshake.tc, 0);
            assert.equal(memory(board, 0x503), 0);
        }
        const transfer = until(board, receipt => receipt?.master === 'dma');
        assert.ok(transfer.waits > 0);
        assert.equal(board.snapshot().isa8237.channel2.curCount, 2);
        assert.equal(memory(board, 0x503), 0xef);
    });

    test(`${backend}: grounding DREQ prevents grants even with an unmasked channel`, () => {
        const board = boot(backend, {editWires: wires => wires.map(link => link.from !== 'dma_peripheral' || link.fromTerminal !== 'dreq' ? link : {
            ...link, from: 'inputs', fromTerminal: 'gnd'
        })});
        board.stageDMA8237(payload);
        const final = board.runPhases(500);
        assert.equal(final.isa8237.channel2.masked, false);
        assert.equal(final.isa8237.transferred, 0);
        assert.equal(final.hlda, 0);
        assert.equal(memory(board, 0x503), 0);
    });

    test(`${backend}: channel 2 wraps at FFFFh without carrying into the page`, () => {
        const rom = createI80386DX8237ROM();
        rom.set([0xff, 0xe6, 4, 0xb0, 0xff], 0x107); // address low and high
        rom[0x10f] = 1; // count low, two bytes
        const board = boot(backend, {rom});
        board.stageDMA8237(payload.slice(0, 2));
        board.runPhases(600);
        assert.equal(board.snapshot().isa8237.terminalCounts, 1);
        assert.equal(board.snapshot().isa8237.channel2.curAddr, 1);
        assert.equal(memory(board, 0xffff), 0xef);
        assert.equal(memory(board, 0), 0xcd);
    });

    test(`${backend}: a decrementing channel 2 stores bytes downward and wraps inside the page`, () => {
        const rom = createI80386DX8237ROM();
        rom.set([1, 0xe6, 4, 0xb0, 0], 0x107); // address low and high
        rom[modeByte(rom)] = 0x66;
        const board = boot(backend, {rom});
        board.stageDMA8237(payload);
        board.runPhases(850);
        const {channel2, terminalCounts} = board.snapshot().isa8237;
        assert.equal(terminalCounts, 1);
        assert.equal(channel2.curAddr, 0xfffd);
        assert.deepEqual([1, 0, 0xffff, 0xfffe].map(address => memory(board, address)), [...payload]);
    });

    test(`${backend}: unsupported channel modes or page addresses fault at the I/O write`, () => {
        for (const [offset, byte, expected] of [[0x101, 1, /UNSUPPORTED_DMA_PAGE/],
            [modeByte(createI80386DX8237ROM()), 0xc6, /UNSUPPORTED_DMA_MODE/]]) {
            const rom = createI80386DX8237ROM();
            rom[offset] = byte;
            const board = boot(backend, {rom});
            board.stageDMA8237(payload);
            assert.throws(() => board.runPhases(500), expected);
            assert.equal(board.snapshot().isa8237.transferred, 0);
        }
    });
}
