// SPDX-License-Identifier: MIT
// Boundary-A adapter for I8085Machine. The core owns instructions and bus
// traces; this wrapper supplies machine-time, ROM loading and serial refusal.
import { I8085Machine } from './i8085.js';
import { createClassicCpuAdapter } from './classic-cpu-debug.js';

export function createI8085Adapter(options = {}) {
    const machine = options.machine ?? new I8085Machine(options);
    if (!(machine instanceof I8085Machine)) throw new TypeError('I8085 adapter requires an I8085Machine');
    let input = null;
    let output = null;
    const publishOut = value => {
        if (!adapter.board || !output) return;
        for (let bit = 0; bit < 8; bit++) {
            adapter.board.setPin(output + '.q' + bit, 'pushpull', Boolean(value & (1 << bit)));
        }
    };
    const {onIoRead, onIoWrite} = machine.hooks;
    machine.hooks = {
        onIoRead(port) {
            if (!adapter.board || !input) return onIoRead?.(port);
            let value = 0;
            for (let bit = 0; bit < 8; bit++) {
                const pin = input + '.' + (bit < 4 ? '1a' : '2a') + (bit & 3);
                if (adapter.board.readPin(pin)) value |= 1 << bit;
            }
            return value;
        },
        onIoWrite(port, byte) {
            onIoWrite?.(port, byte);
            publishOut(byte);
        }
    };
    const clockHz = options.clockHz ?? 1_000_000;
    const adapter = createClassicCpuAdapter({
        machine,
        clockHz,
        romBase: options.romAt ?? 0,
        loadRom(bytes, at = 0) {
            machine.mem.set(bytes, at & 0xffff);
            machine.reset();
        },
        reset() {
            machine.reset();
        },
    });
    const attachBoard = adapter.attachBoard;
    adapter.attachBoard = board => {
        const parts = board?.getParts?.() || board?.parts || [];
        const classicCpu = parts.some(part => part.kind === 'i8085');
        input = classicCpu ? parts.find(part => part.kind === '74hc244')?.id : null;
        output = classicCpu ? parts.find(part => part.kind === '74hc374')?.id : null;
        attachBoard(board);
        publishOut(machine.ioWrites.at(-1)?.value ?? 0);
        return adapter;
    };
    if (options.rom) adapter.loadRom(options.rom);
    return adapter;
}

export default createI8085Adapter;
