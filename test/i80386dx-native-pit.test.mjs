import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {createI80386DXMemoryBoard, createI80386DXTimerInterruptROM} from '../src/experimental/i80386dx-memory-board.js';
import {NativeI80386DXPIT} from '../src/experimental/wired-kernel/i80386dx-pit.js';
import {I8254} from '../src/i8254.js';

const wasm = process.env.HARRIS_NET_WASM;
const module = wasm && new WebAssembly.Module(readFileSync(wasm));
const pitTest = (name, action) => test(name, {skip: module ? false : 'set HARRIS_NET_WASM to a wired kernel build'}, action);

pitTest('Wasm PIT matches gated binary modes, port previews, latched counts and restore', () => {
    const expectedEdges = [], edges = [];
    const reference = new I8254({holdMode2Low: true, onOutput: (_, level) => expectedEdges.push(level)});
    const native = new NativeI80386DXPIT(module, (_, level) => edges.push(level));
    const compare = () => {
        assert.deepEqual(native.getState(), reference.getState());
        assert.deepEqual(edges, expectedEdges);
    };
    const write = (address, value) => {
        reference.write(address, value);
        native.write(address, value);
        compare();
    };
    const ticks = count => {
        for (let i = 0; i < count; i++) {
            reference.counters[0].advance(1);
            native.tick();
            compare();
        }
    };
    for (const [mode, count] of [[0, 3], [2, 4], [3, 5], [2, 0]]) {
        write(3, 0x30 | (mode << 1));
        write(0, count);
        write(0, 0);
        ticks(7);
        write(3, 0);
        const snapshot = reference.getState();
        assert.equal(native.peek(), reference.read(0));
        reference.setState(snapshot);
        compare();
        ticks(2);
        for (let i = 0; i < 2; i++) assert.equal(native.read(), reference.read(0));
        compare();
        for (const level of [0, 1]) {
            native.setGate(level);
            reference.counters[0].setGate(level);
            ticks(10);
        }
        native.setState(reference.getState());
        compare();
    }
    // A count written while OUT is low.
    for (const mode of [2, 3]) {
        write(3, 0x30 | (mode << 1));
        write(0, 5);
        write(0, 0);
        while (reference.counters[0].out) ticks(1);
        write(0, 7);
        write(0, 0);
        ticks(20);
    }
});

pitTest('Wasm PIT drives wired IRQ0 through waits and can resume in the JS timer', () => {
    const options = {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', pit: true,
        pic: true, interrupts: true, rom: createI80386DXTimerInterruptROM()};
    const js = createI80386DXMemoryBoard(options);
    const native = createI80386DXMemoryBoard({...options, nativePITModule: module});
    let restored;
    for (let phase = 0; phase < 1200; phase++) {
        const input = {reset: phase === 0, holdReady: phase % 17 === 7};
        const transfer = js.stepPhase(input);
        assert.deepEqual(native.stepPhase(input), transfer);
        const state = native.snapshot();
        assert.deepEqual(state, js.snapshot());
        if (restored) {
            assert.deepEqual(restored.stepPhase(input), transfer);
            assert.deepEqual(restored.snapshot(), state);
        } else if (state.pit.ticks >= 25 && native.canCheckpoint()) {
            restored = createI80386DXMemoryBoard({...options, checkpoint: native.saveCheckpoint()});
        }
        if (state.postByte === 0x86 && state.cpu.status === 'halted') {
            assert.ok(restored);
            assert.equal(state.cpu.interruptCount, 1);
            return;
        }
    }
    assert.fail('timer interrupt ROM did not finish');
});
