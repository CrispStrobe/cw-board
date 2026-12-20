// SPDX-License-Identifier: MIT
// Boundary-A adapter for I8085Machine. The core owns instructions and bus
// traces; this wrapper supplies machine-time, ROM loading and serial refusal.
import { I8085Machine } from './i8085.js';
import { createClassicCpuAdapter } from './classic-cpu-debug.js';

export function createI8085Adapter(options = {}) {
    const machine = options.machine ?? new I8085Machine(options);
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
    if (options.rom) adapter.loadRom(options.rom, options.romAt ?? 0);
    return adapter;
}

export default createI8085Adapter;
