import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    createI80386DX8237ROM, createI80386DX8237WordROM, createI80386DX8237WordWrapROM,
    createI80386DXMemoryBoard, createI80386DXBootROM
} from '../src/experimental/i80386dx-memory-board.js';

const words = Uint16Array.of(0xcdef, 0x89ab);

function boot(netBackend, options) {
    const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', netBackend, atDMA: true, ...options});
    board.stepPhase({reset: true});
    return board;
}

function readPhysicalByte(board, address) {
    const bank = address >>> 17;
    const lane = address & 3;
    return board.inspectMemory('ram' + (bank * 4 + lane)).bytes[(address & 0x1ffff) >>> 2];
}

function transfers(board, limit) {
    const addresses = [];
    for (let phase = 0; phase < 850; phase++) {
        const receipt = board.stepPhase();
        if (receipt?.master === 'dma') addresses.push(receipt.address);
        if (addresses.length === limit) return addresses;
    }
    assert.fail('386DX did not complete the expected DMA transfers');
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: AT word address crosses 64 KiB through the SRAM A14 wires`, () => {
        const rom = createI80386DX8237WordROM();
        rom[0x107] = 0xff;
        rom[0x10b] = 0x7f; // Word address 7FFFh
        const board = boot(backend, {rom, sramBytes: 0x20000});
        assert.ok(board.stageDMA8237(words, {channel: 5}));
        assert.deepEqual(transfers(board, 2), [0xfffe, 0x10000]);
        assert.equal(board.snapshot().dmaWords[5].channel5.curAddr, 0x8001);
        assert.equal(readPhysicalByte(board, 0xfffe), 0xef);
        assert.equal(readPhysicalByte(board, 0xffff), 0xcd);
        assert.equal(readPhysicalByte(board, 0x10000), 0xab);
        assert.equal(readPhysicalByte(board, 0x10001), 0x89);
        assert.equal(readPhysicalByte(board, 0), 0);
    });

    test(`${backend}: grounding SRAM A14 makes the upper word alias the lower half`, () => {
        const rom = createI80386DX8237WordROM();
        rom[0x107] = 0;
        rom[0x10b] = 0x80;
        const board = boot(backend, {rom, sramBytes: 0x20000,
            editWires: wires => wires.map(link => !link.to.startsWith('ram') || link.toTerminal !== 'a14' ?
                link : {...link, from: 'inputs', fromTerminal: 'gnd'})});
        assert.ok(board.stageDMA8237(words, {channel: 5}));
        assert.deepEqual(transfers(board, 2), [0x10000, 0x10002]);
        assert.deepEqual([0, 1, 2, 3].map(address => readPhysicalByte(board, address)), [0xef, 0xcd, 0xab, 0x89]);
        assert.equal(readPhysicalByte(board, 0x10000), 0);
    });

    test(`${backend}: the word counter wraps inside its selected 128 KiB page`, () => {
        const board = boot(backend, {rom: createI80386DX8237WordWrapROM(), sramBytes: 0x40000});
        assert.ok(board.stageDMA8237(words, {channel: 6}));
        assert.deepEqual(transfers(board, 2), [0x3fffe, 0x20000]);
        const done = board.runPhases(240);
        assert.equal(done.cpu.status, 'halted');
        assert.equal(done.cpu.eax, 0x89ab);
        assert.equal(done.postWrites, 2);
        assert.equal(done.postByte, 0xab);
        assert.equal(done.dmaWords[6].channel6.curAddr, 1);
        assert.equal(done.dmaWords[6].channel6.page, 3);
        assert.equal(readPhysicalByte(board, 0x3fffe), 0xef);
        assert.equal(readPhysicalByte(board, 0x3ffff), 0xcd);
        assert.equal(readPhysicalByte(board, 0x20000), 0xab);
        assert.equal(readPhysicalByte(board, 0x20001), 0x89);
        assert.equal(readPhysicalByte(board, 0), 0);
    });

    test(`${backend}: a word peripheral reads the CPU's writes across a high-page wrap`, () => {
        const rom = createI80386DX8237WordWrapROM({channel: 7});
        rom[0x117] = 0x4b; // Channel 7 single read from memory
        rom.copyWithin(0x140, 0x100, 0x124);
        rom[0x164] = 0xf4;
        rom.set([
            0xb8, 0x00, 0x30, 0x8e, 0xd8, 0xb8, 0xef, 0xcd, 0xa3, 0xfe, 0xff,
            0xb8, 0x00, 0x20, 0x8e, 0xd8, 0xb8, 0xab, 0x89, 0xa3, 0x00, 0x00,
            0xea, 0x40, 0x01, 0x00, 0xf0
        ], 0x100);
        const board = boot(backend, {rom, sramBytes: 0x40000});
        assert.ok(board.stageDMA8237(2, {channel: 7}));
        assert.deepEqual(transfers(board, 2), [0x3fffe, 0x20000]);
        assert.equal(board.runPhases(240).cpu.status, 'halted');
        assert.deepEqual(board.dma8237Output(7), words);
    });

    test(`${backend}: raw DMA moves an unaligned dword across the two physical SRAM banks`, () => {
        const board = boot(backend, {atDMA: false, dma: true, sramBytes: 0x40000});
        assert.equal(board.runPhases(240).cpu.status, 'halted');
        const address = 0x1ffff;
        const value = 0x89abcdef;
        assert.ok(board.requestDMA({kind: 'memory-write', address, width: 4, value}));
        assert.deepEqual(transfers(board, 2), [address, 0x20000]);
        assert.deepEqual([0, 1, 2, 3].map(offset => readPhysicalByte(board, address + offset)), [0xef, 0xcd, 0xab, 0x89]);
        assert.ok(board.requestDMA({kind: 'memory-read', address, width: 4}));
        assert.equal(board.runPhases(160).dma.readValue, value);
        assert.throws(() => board.requestDMA({kind: 'memory-read', address: 0x3fffe, width: 4}), /fit in SRAM/);
    });

    test(`${backend}: word and raw DMA reach the memory from 1 MiB up`, () => {
        const options = {sramBytes: 0xa0000, extendedMemory: true};
        const rom = createI80386DX8237WordWrapROM();
        rom[rom.findIndex((byte, at) => byte === 0xb0 && rom[at + 1] === 3 && rom[at + 2] === 0xe6 && rom[at + 3] === 0x89) + 1] = 0x2f;
        const board = boot(backend, {rom, ...options});
        assert.ok(board.stageDMA8237(words, {channel: 6}));
        assert.deepEqual(transfers(board, 2), [0x2ffffe, 0x2e0000]);
        const at = address => board.inspectMemory(`xram${address & 3}`).bytes[(address & 0x1fffff) >>> 2];
        assert.deepEqual([0x2ffffe, 0x2fffff, 0x2e0000, 0x2e0001].map(at), [0xef, 0xcd, 0xab, 0x89]);

        const raw = boot(backend, {atDMA: false, dma: true, ...options});
        assert.equal(raw.runPhases(240).cpu.status, 'halted');
        assert.ok(raw.requestDMA({kind: 'memory-write', address: 0x100001, width: 4, value: 0x89abcdef}));
        assert.deepEqual(transfers(raw, 2), [0x100001, 0x100004]);
        assert.ok(raw.requestDMA({kind: 'memory-read', address: 0x100001, width: 4}));
        assert.equal(raw.runPhases(160).dma.readValue, 0x89abcdef);
        for (const address of [0x9fffe, 0xa0000, 0xffffe, 0x2ffffe]) {
            assert.throws(() => raw.requestDMA({kind: 'memory-read', address, width: 4}), /fit in SRAM/);
        }
    });

    test(`${backend}: the selected word page must be backed by SRAM`, () => {
        const board = boot(backend, {rom: createI80386DX8237WordWrapROM(), sramBytes: 0x20000});
        assert.ok(board.stageDMA8237(words, {channel: 6}));
        assert.throws(() => board.runPhases(240), /UNSUPPORTED_DMA_PAGE/);
        assert.equal(board.snapshot().dmaWords[6].transferred, 0);
    });

    test(`${backend}: primary byte DMA still wraps within its separate 64 KiB page`, () => {
        const rom = createI80386DX8237ROM({cascade: true});
        rom[0x109] = 1;    // Page 1
        rom[0x10f] = 0xff; // Offset FFFFh
        rom[0x113] = 0xff;
        rom[0x117] = 1;    // Two bytes
        const board = boot(backend, {rom, sramBytes: 0x20000});
        assert.ok(board.stageDMA8237(Uint8Array.of(0xef, 0xcd)));
        assert.deepEqual(transfers(board, 2), [0x1ffff, 0x10000]);
        assert.equal(board.snapshot().isa8237.channel2.curAddr, 1);
        assert.equal(board.snapshot().isa8237.channel2.page, 1);
        assert.equal(readPhysicalByte(board, 0x1ffff), 0xef);
        assert.equal(readPhysicalByte(board, 0x10000), 0xcd);
        assert.equal(readPhysicalByte(board, 0), 0);
    });

    test(`${backend}: MOV DS loads its selector from SRAM`, () => {
        const rom = createI80386DXBootROM();
        rom.set([
            0xbb, 0x03, 0x06,                   // MOV BX,0603h
            0xc7, 0x07, 0x34, 0x12,             // MOV WORD [BX],1234h
            0x8e, 0x1f, 0x8c, 0xd8, 0xf4        // MOV DS,[BX] / MOV AX,DS / HLT
        ], 0x100);
        const {cpu} = boot(backend, {rom}).runPhases(400);
        assert.equal(cpu.status, 'halted');
        assert.equal(cpu.eax & 0xffff, 0x1234);
    });
}
