import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {I80386DXBootCPU} from '../src/experimental/i80386dx-boot-cpu.js';
import {createI80386DXMemoryBoard, createI80386DXBootROM, createI80386DXCOM1EchoROM} from '../src/experimental/i80386dx-memory-board.js';

const wasmBytes = process.env.HARRIS_NET_WASM && new Uint8Array(readFileSync(process.env.HARRIS_NET_WASM));
const regionTest = (name, action) => test(name, {skip: wasmBytes ? false : 'set HARRIS_NET_WASM to a wired kernel build'}, action);

regionTest('batched native memory reads the reset ROM and matches the JS board SRAM write', async () => {
    const rom = createI80386DXBootROM();
    const board = createI80386DXMemoryBoard({enabled: true, netBackend: 'compiled', rom});
    const region = await board.createNativeMemoryRegion(wasmBytes);
    assert.equal(region.resetMemoryBus(), 3);
    region.submitMemory({kind: 'code-read', address: 0xfffffff0, width: 1});
    assert.deepEqual(region.runMemory(4, {holdReady: true}), {phases: 4, transfer: null});
    assert.deepEqual(region.runMemory(16), {
        phases: 2, transfer: {kind: 'code-read', address: 0xfffffff0, width: 1, value: rom[0xfff0], waits: 1}
    });

    board.stepPhase({reset: true});
    assert.equal(board.runPhases(512).cpu.status, 'halted');
    for (const [address, value] of [[0x503, 0x5a], [0x504, 0xc3], [0x505, 0x96], [0x506, 0x17]]) {
        region.submitMemory({kind: 'memory-write', address, width: 1, value});
        assert.deepEqual(region.runMemory(16), {
            phases: 4, transfer: {kind: 'memory-write', address, width: 1, value: undefined, waits: 0}
        });
    }
    for (let lane = 0; lane < 4; lane++) {
        const memory = region.inspectMemory(lane);
        const expected = board.inspectMemory(`ram${lane}`);
        assert.deepEqual(memory.bytes, expected.bytes);
        assert.equal(memory.writes, expected.writes);
    }
    await assert.rejects(() => board.createNativeMemoryRegion(wasmBytes), {code: 'UNSUPPORTED_NATIVE_REGION'});
});

regionTest('native PGA region drives the full SRAM map and fences on the wired PIT', async () => {
    const options = {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', sramBytes: 640 * 1024, pit: true};
    const region = await createI80386DXMemoryBoard(options).createNativeMemoryRegion(wasmBytes);
    assert.equal(region.resetMemoryBus(), 3);
    const commands = [
        {kind: 'memory-write', address: 0x9fffc, width: 4, value: 0x89abcdef},
        {kind: 'memory-read', address: 0x9fffc, width: 4}
    ];
    const result = region.runMemoryBatch(commands);
    assert.equal(result.phases, 8);
    assert.equal(result.transfers[1].value, 0x89abcdef);
    for (const [lane, expected] of [0xef, 0xcd, 0xab, 0x89].entries()) {
        assert.equal(region.inspectMemory(16 + lane).bytes.at(-1), expected);
    }
    const timer = region.runMemoryBatch([{kind: 'io-write', address: 0x43, width: 1, value: 0x14}]);
    assert.deepEqual(timer.timerEdges, [1]);
    const rewired = createI80386DXMemoryBoard({
        ...options,
        editWires: wires => wires.filter(link => link.to !== 'cpu' || link.toTerminal !== 'A1')
    });
    await assert.rejects(() => rewired.createNativeMemoryRegion(wasmBytes),
        {code: 'UNSUPPORTED_NATIVE_REGION', message: /PGA A1/});
});

regionTest('native batch validates every request before driving the bus', async () => {
    const region = await createI80386DXMemoryBoard({enabled: true})
        .createNativeMemoryRegion(wasmBytes);
    region.resetMemoryBus();
    const write = {kind: 'memory-write', address: 0x500, width: 1, value: 0xa5};
    const read = {kind: 'memory-read', address: write.address, width: 1};
    const original = region.inspectMemory(0);
    assert.throws(() => region.runMemoryBatch([write, {...read, address: 0x503, width: 2}]), RangeError);
    assert.deepEqual(region.inspectMemory(0), original);

    const result = region.runMemoryBatch([write, read]);
    assert.deepEqual(result.transfers, [
        {...write, value: undefined, waits: 0},
        {...read, value: write.value, waits: 0}
    ]);
});

regionTest('fused native submission preserves pending transfers and READY waits', async () => {
    const region = await createI80386DXMemoryBoard({enabled: true}).createNativeMemoryRegion(wasmBytes);
    if (!region.submitAndRun) return; // ABI 3 kernels without the optional fused entry still work.
    region.resetMemoryBus();
    const request = {kind: 'code-read', address: 0xfffffff0, width: 1};
    assert.throws(() => region.submitAndRun(request, 0, true), RangeError);
    assert.deepEqual(region.submitAndRun(request, 4, true), {phases: 4, transfer: null});
    assert.throws(() => region.submitAndRun(request, 4, false), {code: 'BUS_UNAVAILABLE'});
    assert.deepEqual(region.runMemory(16), {
        phases: 2, transfer: {...request, value: createI80386DXBootROM()[0xfff0], waits: 1}
    });
});

regionTest('decoded fetch tails match single-byte reads across budgets and timer edges', async () => {
    const rom = createI80386DXBootROM();
    rom.set([
        0xb0, 0x14, 0xe6, 0x43,   // PIT mode 2, low-byte access
        0xb0, 0x04, 0xe6, 0x40,   // PIT count
        0xb8, 0x34, 0x12,         // MOV AX,1234h
        0xa3, 0x00, 0x05,         // MOV [0500h],AX
        0xeb, 0xf8                // Repeat.
    ], 0x100);
    const options = {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', rom, pit: true};
    const region = await createI80386DXMemoryBoard(options).createNativeMemoryRegion(wasmBytes);
    if (!region.fetchCodeTail) return;
    const scalar = await createI80386DXMemoryBoard(options).createNativeMemoryRegion(wasmBytes);
    let tails = 0, edges = 0;
    const batchedCPU = new I80386DXBootCPU({enabled: true});
    batchedCPU.initializeNativeRegion({...region, fetchCodeTail(address, count, trace) {
        tails++;
        return region.fetchCodeTail(address, count, trace);
    }});
    const scalarCPU = new I80386DXBootCPU({enabled: true});
    scalarCPU.initializeNativeRegion({...scalar, fetchCodeTail: undefined});
    for (let i = 0; i < 80; i++) {
        const budget = [41, 5, 65][i % 3];
        const flags = {trace: i % 2 === 0, holdReady: i % 11 === 7};
        const actual = batchedCPU.runNativePhases(budget, flags);
        assert.deepEqual(actual, scalarCPU.runNativePhases(budget, flags));
        edges += actual.timerEdges?.length ?? 0;
    }
    assert.ok(tails > 0);
    assert.ok(edges > 0);
    assert.deepEqual(region.inspectMemory(0), scalar.inspectMemory(0));
});

regionTest('a native fetch-tail fault reports only the completed physical fetches', async () => {
    const region = await createI80386DXMemoryBoard({enabled: true})
        .createNativeMemoryRegion(wasmBytes);
    if (!region.fetchCodeTail) return;
    region.resetMemoryBus();
    assert.throws(() => region.fetchCodeTail(0xffffe, 3), error => {
        assert.equal(error.code, 'FLOATING');
        assert.deepEqual(error.completedTransfers.map(transfer => transfer.address), [0xffffe, 0xfffff]);
        return true;
    });
});

regionTest('native memory resolves edited SRAM wires and faults on a disconnected data pin', async () => {
    const grounded = createI80386DXMemoryBoard({
        enabled: true, editWires: wires => wires.map(link => link.to === 'ram0' && link.toTerminal === 'a0' ?
            {...link, from: 'inputs', fromTerminal: 'gnd'} : link)
    });
    const native = await grounded.createNativeMemoryRegion(wasmBytes);
    native.resetMemoryBus();
    native.submitMemory({kind: 'memory-write', address: 0x504, width: 1, value: 0x31});
    assert.equal(native.runMemory(16).transfer.address, 0x504);
    assert.equal(native.inspectMemory(0).bytes[0x140], 0x31);
    assert.equal(native.inspectMemory(0).bytes[0x141], 0);

    const disconnected = createI80386DXMemoryBoard({
        enabled: true, editWires: wires => wires.filter(link => link.to !== 'ram0' || link.toTerminal !== 'd0')
    });
    const open = await disconnected.createNativeMemoryRegion(wasmBytes);
    open.resetMemoryBus();
    open.submitMemory({kind: 'memory-read', address: 0x504, width: 1});
    assert.throws(() => open.runMemory(16), {code: 'FLOATING', message: /cpu\.d0/});
});

regionTest('the native region samples COM1 wires, preserves READY waits, and returns TX bytes', async () => {
    const board = createI80386DXMemoryBoard({enabled: true, com1: true});
    const native = await board.createNativeMemoryRegion(wasmBytes);
    native.resetMemoryBus();
    const read = address => {
        native.submitMemory({kind: 'io-read', address, width: 1});
        return native.runMemory(16).transfer.value;
    };
    const write = (address, value) => {
        native.submitMemory({kind: 'io-write', address, width: 1, value});
        return native.runMemory(16).serialByte;
    };
    assert.equal(read(0x3fd), 0x60);
    assert.equal(native.serialIn(0xa5, {waitForRoom: true}), true);
    assert.equal(native.serialIn(0x5a, {waitForRoom: true}), false);
    native.submitMemory({kind: 'io-read', address: 0x3f8, width: 1});
    assert.deepEqual(native.runMemory(4, {holdReady: true}), {phases: 4, transfer: null});
    assert.equal(native.serialIn(0x5a, {waitForRoom: true}), false);
    assert.deepEqual(native.runMemory(16), {
        phases: 2, transfer: {kind: 'io-read', address: 0x3f8, width: 1, value: 0xa5, waits: 1}
    });
    assert.equal(read(0x3fd), 0x60);
    assert.equal(write(0x3f8, 0), 0);
    assert.equal(write(0x3f8, 0x7f), 0x7f);
    assert.equal(write(0x3fc, 0x10), undefined);
    assert.equal(write(0x3f8, 0x42), undefined);
    assert.equal(read(0x3f8), 0x42);
    assert.equal(read(0x3f8), 0);
    assert.throws(() => native.submitMemory({kind: 'io-read', address: 0x20, width: 1}), RangeError);
});

regionTest('a disconnected COM1 data wire faults before a native read consumes a byte', async () => {
    const board = createI80386DXMemoryBoard({
        enabled: true, com1: true,
        editWires: wires => wires.filter(link => link.to !== 'com1' || link.toTerminal !== 'd0')
    });
    const native = await board.createNativeMemoryRegion(wasmBytes);
    native.resetMemoryBus();
    native.serialIn(0xa5);
    native.submitMemory({kind: 'io-read', address: 0x3f8, width: 1});
    assert.throws(() => native.runMemory(16), {code: 'FLOATING', message: /cpu\.d0/});
    assert.equal(native.serialIn(0x42, {waitForRoom: true}), false);
});

regionTest('batches include memory receipts and stop before the command after a COM1 TX event', async () => {
    const native = await createI80386DXMemoryBoard({enabled: true, com1: true}).createNativeMemoryRegion(wasmBytes);
    native.resetMemoryBus();
    const commands = [
        {kind: 'memory-write', address: 0x500, width: 4, value: 0x67452301},
        {kind: 'memory-read', address: 0x502, width: 2},
        {kind: 'io-write', address: 0x3f8, width: 1, value: 0x7f},
        {kind: 'memory-write', address: 0x502, width: 1, value: 0x9a},
        {kind: 'memory-read', address: 0x500, width: 4}
    ];
    const first = native.runMemoryBatch(commands);
    assert.deepEqual(first, {
        phases: 12, serialByte: 0x7f, transfers: [
            {kind: 'memory-write', address: 0x500, width: 4, waits: 0, value: undefined},
            {kind: 'memory-read', address: 0x502, width: 2, waits: 0, value: 0x6745},
            {kind: 'io-write', address: 0x3f8, width: 1, waits: 0, value: undefined}
        ]
    });
    assert.equal(native.inspectMemory(2).bytes[0x140], 0x45);
    const rest = native.runMemoryBatch(commands.slice(first.transfers.length));
    assert.deepEqual(rest, {
        phases: 8, transfers: [
            {kind: 'memory-write', address: 0x502, width: 1, waits: 0, value: undefined},
            {kind: 'memory-read', address: 0x500, width: 4, waits: 0, value: 0x679a2301}
        ]
    });
});

regionTest('a fault reports the committed prefix of a native batch', async () => {
    const native = await createI80386DXMemoryBoard({enabled: true}).createNativeMemoryRegion(wasmBytes);
    native.resetMemoryBus();
    const prefix = {kind: 'memory-write', address: 0x500, width: 1, value: 0x72};
    assert.throws(() => native.runMemoryBatch([
        prefix, {kind: 'memory-write', address: 0x90000, width: 1, value: 0x3c}
    ]), error => {
        assert.equal(error.code, 'UNMAPPED_CYCLE');
        assert.equal(error.phases, 7);
        assert.deepEqual(error.completedTransfers, [{...prefix, waits: 0, value: undefined}]);
        return true;
    });
    assert.equal(native.inspectMemory(0).bytes[0x140], 0x72);
});

regionTest('PIT edges fence a pending transfer at its exact physical clock', async () => {
    const native = await createI80386DXMemoryBoard({enabled: true, pit: true}).createNativeMemoryRegion(wasmBytes);
    native.resetMemoryBus();
    const program = native.runMemoryBatch([
        {kind: 'io-write', address: 0x43, width: 1, value: 0x10},
        {kind: 'io-write', address: 0x40, width: 1, value: 1}
    ]);
    assert.equal(program.phases, 8);
    assert.equal(program.transfers.length, 2);
    assert.deepEqual(native.runIdle(5), {phases: 5});
    const write = {kind: 'memory-write', address: 0x500, width: 1, value: 0xfe};
    const reads = {kind: 'memory-read', address: 0x500, width: 1};
    assert.deepEqual(native.runMemoryBatch([write, reads]), {
        phases: 1, transfers: [], timerEdges: [1], pendingTransfer: true
    });
    assert.equal(native.inspectMemory(0).bytes[0x140], 0);
    assert.deepEqual(native.runMemory(16), {
        phases: 4, transfer: {...write, waits: 0, value: undefined}
    });
    assert.deepEqual(native.runMemoryBatch([reads]), {
        phases: 4, transfers: [{...reads, waits: 0, value: 0xfe}]
    });
});

regionTest('rewiring PIT GATE pauses native clocked output while COM1 continues', async () => {
    const board = createI80386DXMemoryBoard({
        enabled: true, pit: true, com1: true,
        editWires: wires => wires.map(link => link.to === 'pit' && link.toTerminal === 'gate0' ?
            {...link, from: 'inputs', fromTerminal: 'gnd'} : link)
    });
    const native = await board.createNativeMemoryRegion(wasmBytes);
    native.resetMemoryBus();
    const program = native.runMemoryBatch([
        {kind: 'io-write', address: 0x43, width: 1, value: 0x10},
        {kind: 'io-write', address: 0x40, width: 1, value: 1},
        {kind: 'io-write', address: 0x3f8, width: 1, value: 0x61}
    ]);
    assert.equal(program.phases, 12);
    assert.equal(program.serialByte, 0x61);
    assert.deepEqual(native.runIdle(64), {phases: 64});
});

regionTest('the interpreter finishes a wired ROM program through native physical memory phases', async () => {
    const rom = createI80386DXBootROM();
    // Replace the POST instruction, whose separate latch is outside admission.
    const post = rom.indexOf(0xe6, 0x100);
    assert.ok(post < 0x130);
    rom[post] = 0xf4;
    const options = {enabled: true, netBackend: 'compiled', rom};
    const oracle = createI80386DXMemoryBoard(options);
    const engine = await createI80386DXMemoryBoard(options).createNativeExecution(wasmBytes);
    oracle.stepPhase({reset: true});
    oracle.runPhases(2);
    const expected = [];
    for (let phase = 0; phase < 400 && oracle.snapshot().cpu.status !== 'halted'; phase++) {
        const receipt = oracle.stepPhase({holdReady: phase < 4});
        if (receipt) expected.push(receipt);
    }
    const actual = [];
    let snapshot = engine.runPhases(4, {holdReady: true, trace: true});
    actual.push(...snapshot.transfers);
    while (snapshot.cpu.status !== 'halted' && snapshot.totalPhases < 400) {
        snapshot = engine.runPhases(7, {trace: true});
        actual.push(...snapshot.transfers);
    }
    assert.equal(snapshot.cpu.status, 'halted');
    assert.equal(snapshot.cpu.eax, 0x1796c35a);
    assert.deepEqual(actual, expected);
    assert.deepEqual(snapshot.cpu, oracle.snapshot().cpu);
    assert.equal(snapshot.totalPhases, oracle.snapshot().phases);
    for (let lane = 0; lane < 4; lane++)
        assert.deepEqual(engine.inspectMemory(lane).bytes, oracle.inspectMemory(`ram${lane}`).bytes);
});

regionTest('an interpreted COM1 echo yields to the host before the next instruction', async () => {
    const rom = createI80386DXCOM1EchoROM();
    const board = createI80386DXMemoryBoard({enabled: true, com1: true, rom});
    const engine = await board.createNativeExecution(wasmBytes);
    engine.serialIn(0xa5);
    const result = engine.runPhases(1024, {trace: true});
    assert.equal(result.serialByte, 0xa5);
    assert.equal(result.transfers.at(-1).kind, 'io-write');
    assert.equal(result.transfers.at(-1).address, 0x3f8);
    engine.serialIn(0x5a);
    assert.equal(engine.runPhases(1024).serialByte, 0x5a);
});
