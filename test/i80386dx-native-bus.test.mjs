import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {I80386DXBus} from '../src/experimental/i80386dx-bus.js';
import {NativeI80386DXBus} from '../src/experimental/wired-kernel/i80386dx-bus.js';
import {
    createI80386DXMemoryBoard, createI80386DXFloppyDemoImage, createI80386DXFloppyROM
} from '../src/experimental/i80386dx-memory-board.js';

const wasm = process.env.HARRIS_NET_WASM;
const module = wasm && new WebAssembly.Module(readFileSync(wasm));
const enabled = {enabled: true, hold: true};
const busTest = (name, action) => test(name, {skip: module ? false : 'set HARRIS_NET_WASM to a wired kernel build'}, action);
const readPins = ({reset = 0, ready = 0, narrow = 0, hold = 0, data = 0} = {}) => pin =>
    ({reset, ready_n: ready, bs16_n: 1 - narrow, hold})[pin] ?? (data >>> Number(pin.slice(1))) & 1;

busTest('Wasm 386DX phase batches match the packed JS bus through READY waits, BS16 and INTA', () => {
    const reference = new I80386DXBus(enabled);
    const native = new NativeI80386DXBus({...enabled, module});
    for (const bus of [reference, native]) {
        const reset = readPins({reset: 1});
        bus.beginPhase(reset, 'vector');
        bus.endPhase(reset);
        const idle = readPins();
        bus.beginPhase(idle, 'vector');
        bus.endPhase(idle);
        bus.beginPhase(idle, 'vector');
        bus.endPhase(idle);
        assert.equal(bus.canSubmit, true);
    }
    const compareBatch = inputs => {
        const drives = [];
        let transfer = null;
        for (const inputsAtPhase of inputs) {
            const read = readPins(inputsAtPhase);
            drives.push(reference.beginPhase(read, 'vector'));
            transfer = reference.endPhase(read);
            if (transfer) break;
        }
        assert.deepEqual(native.runResolvedPhases(inputs, {trace: true}), {
            phases: drives.length, transfer, drives
        });
        assert.equal(native.canSubmit, reference.canSubmit);
        return transfer;
    };
    for (const transaction of [
        {kind: 'code-read', address: 0xfffffff0, width: 1},
        {kind: 'memory-read', address: 0x500, width: 4, locked: true},
        {kind: 'memory-write', address: 0x503, width: 1, value: 0x39, locked: true},
        {kind: 'io-read', address: 0x3f8, width: 1},
        {kind: 'io-write', address: 0x3f8, width: 1, value: 0xaa}
    ]) {
        for (const bus of [reference, native]) bus.submit(transaction);
        const inputs = Array.from({length: 16}, (_, i) => ({
            ready: Number(i < 6), narrow: Number(transaction.width === 4), data: i < 10 ? 0x11223344 : 0x55667788
        }));
        assert.equal(compareBatch(inputs).kind, transaction.kind);
        if (transaction.locked) for (const bus of [reference, native]) bus.releaseLock();
    }
    compareBatch(Array.from({length: 2}, () => ({hold: 1})));
    compareBatch([{}, {}]);
    for (const bus of [reference, native]) bus.submitInterruptAcknowledge();
    const inputs = Array.from({length: 20}, () => ({data: 0x33}));
    assert.equal(compareBatch(inputs).beat, 1);
    assert.deepEqual(compareBatch(inputs), {
        kind: 'interrupt-acknowledge', address: 0, width: 1, waits: 0, beat: 2, value: 0x33
    });
});

busTest('native closing phases sample only the pins enabled by READY#', () => {
    const bus = new NativeI80386DXBus({...enabled, module});
    const clock = inputs => {
        const read = readPins(inputs);
        const sampled = [];
        bus.beginPhase(read, 'vector');
        const transfer = bus.endPhase(pin => {
            sampled.push(pin);
            return read(pin);
        });
        return {sampled, transfer};
    };
    assert.deepEqual(clock({reset: 1}).sampled, ['reset']);
    for (let phase = 0; phase < 2; phase++) clock();
    bus.submit({kind: 'memory-read', address: 0x500, width: 4});
    for (let phase = 0; phase < 3; phase++) {
        assert.deepEqual(clock({ready: 1}), {sampled: ['reset'], transfer: null});
    }
    assert.deepEqual(clock({ready: 1}), {sampled: ['reset', 'ready_n'], transfer: null});
    assert.deepEqual(clock(), {sampled: ['reset'], transfer: null});

    const {sampled, transfer} = clock({data: 0x89abcdef});
    assert.deepEqual(sampled.slice(0, 3), ['reset', 'ready_n', 'bs16_n']);
    assert.deepEqual(sampled.slice(3), Array.from({length: 32}, (_, bit) => `d${bit}`));
    assert.deepEqual(transfer, {kind: 'memory-read', address: 0x500, width: 4, waits: 1, value: 0x89abcdef});

    bus.submitInterruptAcknowledge();
    const beats = [];
    for (let phase = 0; phase < 20 && beats.length < 2; phase++) {
        const result = clock({data: 0x89abcd33});
        if (result.transfer) beats.push(result);
    }
    assert.deepEqual(beats.map(({transfer}) => [transfer.beat, transfer.value]), [[1, undefined], [2, 0x33]]);
    assert.deepEqual(beats[0].sampled, ['reset', 'ready_n']);
    assert.deepEqual(beats[1].sampled, ['reset', 'ready_n', ...Array.from({length: 8}, (_, bit) => `d${bit}`)]);
});

busTest('native clock order follows the live Wasm state across batches and restore', () => {
    const bus = new NativeI80386DXBus({...enabled, module});
    const unexpectedRead = () => assert.fail('clock order must be checked before sampling a pin');
    assert.throws(() => bus.endPhase(unexpectedRead), {code: 'CLOCK_ORDER'});
    const reset = readPins({reset: 1});
    bus.beginPhase(reset, 'vector');
    assert.throws(() => bus.beginPhase(unexpectedRead), {code: 'CLOCK_ORDER'});
    assert.throws(() => bus.runResolvedPhases([{}]), {code: 'CLOCK_ORDER'});
    assert.throws(() => bus.saveState(), {code: 'CHECKPOINT_BUSY'});
    assert.equal(bus.endPhase(reset), null);

    const closed = bus.saveState();
    bus.beginPhase(reset, 'vector');
    bus.restoreState(closed);
    assert.throws(() => bus.endPhase(unexpectedRead), {code: 'CLOCK_ORDER'});
    assert.equal(bus.runResolvedPhases([{}, {}]).phases, 2);
    bus.beginPhase(readPins(), 'vector');
    assert.equal(bus.endPhase(readPins()), null);
});

busTest('Wasm CPU and DMA bus sequencers preserve every wired floppy phase', () => {
    const options = {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', pit: true,
        floppy: true, atDMA: true, pic: true, rom: createI80386DXFloppyROM({count: 4, pic: true}),
        ...createI80386DXFloppyDemoImage()};
    const js = createI80386DXMemoryBoard(options);
    const wasm = createI80386DXMemoryBoard({...options, nativeBusModule: module});
    for (let i = 0; i < 1600; i++) {
        const inputs = {reset: i === 0, holdReady: i % 17 === 2};
        assert.deepEqual(wasm.stepPhase(inputs), js.stepPhase(inputs));
        const report = wasm.snapshot();
        assert.deepEqual(report, js.snapshot());
        if (report.cpu.status === 'halted') {
            assert.equal(report.isa8237.transferred, 4);
            for (let lane = 0; lane < 4; lane++)
                assert.deepEqual(wasm.inspectMemory(`ram${lane}`), js.inspectMemory(`ram${lane}`));
            return;
        }
    }
    assert.fail('floppy DMA ROM did not finish');
});

busTest('a wired checkpoint can switch between native and JavaScript sequencers', () => {
    const options = {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', pit: true,
        floppy: true, atDMA: true, pic: true, rom: createI80386DXFloppyROM({count: 4, pic: true}),
        ...createI80386DXFloppyDemoImage()};
    for (const [source, target] of [[undefined, module], [module, undefined]]) {
        const original = createI80386DXMemoryBoard({...options, nativeBusModule: source});
        original.stepPhase({reset: true});
        for (let n = 0; n < 1800 && !original.canCheckpoint(); n++) original.stepPhase();
        const restored = createI80386DXMemoryBoard({...options, nativeBusModule: target, checkpoint: original.saveCheckpoint()});
        assert.deepEqual(restored.snapshot(), original.snapshot());
        for (let i = 0; i < 1200; i++) {
            assert.deepEqual(restored.stepPhase(), original.stepPhase());
            assert.deepEqual(restored.snapshot(), original.snapshot());
            if (original.snapshot().cpu.status === 'halted') break;
        }
        assert.equal(restored.snapshot().postByte, 0x5a);
    }
});
