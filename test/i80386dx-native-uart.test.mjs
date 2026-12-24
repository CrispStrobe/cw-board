import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {createI80386DXCOM1InterruptROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {NativeI80386DXUART} from '../src/experimental/wired-kernel/i80386dx-uart.js';
import {NS16C550} from '../src/ns16c550.js';

const wasm = process.env.HARRIS_NET_WASM;
const module = wasm && new WebAssembly.Module(readFileSync(wasm));
const uartTest = (name, action) => test(name, {skip: module ? false : 'set HARRIS_NET_WASM to a wired kernel build'}, action);

uartTest('Wasm COM1 matches JS FIFO, register, interrupt, and checkpoint behavior', () => {
    const expectedTX = [], actualTX = [];
    const reference = new NS16C550({onTx: byte => expectedTX.push(byte)});
    const native = new NativeI80386DXUART(module, byte => actualTX.push(byte));
    const compare = (operation, ...args) => {
        assert.equal(native[operation](...args), reference[operation](...args));
        assert.deepEqual(native.getState(), reference.getState());
        assert.equal(native.canReceiveByte, reference.canReceiveByte);
    };
    compare('write', 1, 7);
    compare('rxPush', 0x41);
    compare('rxPush', 0x42);
    for (const register of [2, 5, 0, 2, 2]) {
        compare('peek', register);
        compare('read', register);
    }
    compare('write', 3, 0x80);
    compare('write', 0, 0x34);
    compare('write', 1, 0x12);
    compare('read', 0);
    compare('read', 1);
    compare('write', 3, 0);
    compare('write', 2, 0x41);
    for (let i = 0; i < 17; i++) compare('rxPush', i);
    compare('read', 5);
    compare('write', 4, 0x1f);
    compare('read', 6);
    compare('write', 2, 3);
    compare('write', 0, 0x55);
    compare('read', 0);
    compare('write', 4, 0);
    compare('write', 0, 0);
    compare('write', 0, 255);
    assert.deepEqual(actualTX, expectedTX);
    const checkpoint = native.getState();
    native.reset();
    native.setState(checkpoint);
    compare('read', 2);
});

uartTest('Wasm COM1 echoes through the physical PIC IRQ4 wire and a JS checkpoint', () => {
    const options = {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', com1: true,
        pic: true, interrupts: true, rom: createI80386DXCOM1InterruptROM()};
    const js = createI80386DXMemoryBoard(options);
    js.stepPhase({reset: true});
    assert.equal(js.runPhases(512).cpu.status, 'halted');
    for (const byte of [0, 0xff, 0xa5]) assert.equal(js.serialIn(byte), true);
    const native = createI80386DXMemoryBoard({...options, nativeUARTModule: module, checkpoint: js.saveCheckpoint()});
    const expected = [0, 0xff, 0xa5];
    for (let phase = 0; phase < 850; phase++) {
        const input = {holdReady: phase % 17 === 7};
        assert.deepEqual(native.stepPhase(input), js.stepPhase(input));
        assert.deepEqual(native.snapshot(), js.snapshot());
        if (native.snapshot().cpu.status === 'halted' && native.snapshot().cpu.interruptCount === 1) {
            assert.deepEqual(js.drainSerial(), expected);
            assert.deepEqual(native.drainSerial(), expected);
            return;
        }
    }
    assert.fail('UART ROM did not finish its interrupt handler');
});
