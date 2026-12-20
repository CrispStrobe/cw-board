// SPDX-License-Identifier: MIT
// Boundary-A adapter for I8085Machine. The core owns instructions and bus
// traces; this wrapper supplies machine-time, ROM loading, serial refusal and
// the board bridge for a wired 8085 trainer: I/O writes drive any seated
// 74HC374 output latch and I/O reads sample any seated 74HC244 input buffer.
import { I8085Machine } from './i8085.js';
import { createClassicCpuAdapter } from './classic-cpu-debug.js';

export function createI8085Adapter(options = {}) {
    let board = null;
    let outId = null;
    let inId = null;

    const publishOut = (value) => {
        if (!board || !outId) return;
        for (let bit = 0; bit < 8; bit++) {
            board.setPin(`${outId}.q${bit}`, 'pushpull', !!(value & (1 << bit)));
        }
    };

    const sampleIn = () => {
        if (!board || !inId) return null;
        let value = 0;
        for (let bit = 0; bit < 8; bit++) {
            const group = bit < 4 ? 1 : 2;
            const index = bit < 4 ? bit : bit - 4;
            if (board.readPin(`${inId}.${group}a${index}`)) value |= 1 << bit;
        }
        return value;
    };

    const machine = options.machine ?? new I8085Machine({
        aleConnected: options.aleConnected,
        onIoWrite: (port, value) => publishOut(value),
        onIoRead: (port) => sampleIn(),
    });
    if (!(machine instanceof I8085Machine)) throw new TypeError('I8085 adapter requires an I8085Machine');
    const clockHz = options.clockHz ?? 1_000_000;
    const adapter = createClassicCpuAdapter({
        machine,
        clockHz,
        loadRom(bytes, at = 0) {
            machine.mem.set(bytes, at & 0xffff);
            machine.reset();
        },
        reset() {
            machine.reset();
        },
        sendSerial() { return false; },
    });

    const attachBoard = adapter.attachBoard.bind(adapter);
    adapter.attachBoard = (nextBoard) => {
        board = nextBoard || null;
        const parts = board?.getParts?.() || board?.parts || [];
        outId = parts.find((part) => part.kind === '74hc374')?.id ?? null;
        inId = parts.find((part) => part.kind === '74hc244')?.id ?? null;
        attachBoard(nextBoard);
        if (board && outId) publishOut(0);
        return adapter;
    };
    adapter.detachBoard = () => {
        board = null;
        outId = null;
        inId = null;
    };

    if (options.rom) adapter.loadRom(options.rom, options.romAt ?? 0);
    return adapter;
}

export default createI8085Adapter;
