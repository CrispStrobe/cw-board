// SPDX-License-Identifier: MIT
// Boundary-A adapter for Cdp1802Machine. Loading a ROM image enters RUN at
// entry (default 0) after installing the bytes; reset restores that image,
// because Cdp1802Machine.reset() is the panel CLEAR and erases memory.
import { Cdp1802Machine } from './cdp1802.js';
import { createClassicCpuAdapter } from './classic-cpu-debug.js';

export function createCdp1802Adapter(options = {}) {
    const machine = options.machine ?? new Cdp1802Machine(options);
    if (!(machine instanceof Cdp1802Machine)) throw new TypeError('CDP1802 adapter requires a Cdp1802Machine');
    const clockHz = options.clockHz ?? 1_000_000;
    const adapter = createClassicCpuAdapter({
        machine,
        clockHz,
        romBase: options.romAt ?? 0,
        loadRom(bytes, at) {
            machine.reset();
            machine.mem.set(bytes, at);
            machine.start(options.entry ?? at);
        },
        reset: () => machine.reset(),
    });
    if (options.rom) adapter.loadRom(options.rom);
    return adapter;
}

export default createCdp1802Adapter;
