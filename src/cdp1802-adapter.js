// SPDX-License-Identifier: MIT
// Boundary-A adapter for Cdp1802Machine. Loading a ROM image enters RUN at
// entry (default 0) after installing the bytes; reset restores that image,
// because Cdp1802Machine.reset() is the panel CLEAR and erases memory.
//
// On a wired COSMAC ELF the adapter bridges the two front-panel ports: EF1-EF4
// switches are sampled from the CPU pin nets before each instruction and the Q
// output flip-flop drives the CPU Q pin (where an LED or probe can see it).
import { Cdp1802Machine } from './cdp1802.js';
import { createClassicCpuAdapter } from './classic-cpu-debug.js';

export function createCdp1802Adapter(options = {}) {
    let board = null;
    let cpuId = null;

    const syncSwitches = () => {
        if (!board || !cpuId) return;
        for (let which = 1; which <= 4; which++) {
            const level = board.readPin(`${cpuId}.ef${which}`) ? 1 : 0;
            machine.setSwitch(which, level);
        }
    };

    const publishQ = (level) => {
        if (!board || !cpuId) return;
        board.setPin(`${cpuId}.q`, 'pushpull', !!level);
    };

    const originalOnQChange = options.onQChange;
    const machine = options.machine ?? new Cdp1802Machine({
        ...options,
        onQChange: (level, cycles) => {
            publishQ(level);
            originalOnQChange?.(level, cycles);
        },
        beforeStep: syncSwitches,
    });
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
            publishQ(machine.q);
        },
        reset() {
            machine.reset();
            publishQ(machine.q);
        },
    });

    const attachBoard = adapter.attachBoard.bind(adapter);
    adapter.attachBoard = (nextBoard) => {
        board = nextBoard || null;
        const parts = board?.getParts?.() || board?.parts || [];
        cpuId = parts.find((part) => part.kind === 'cdp1802')?.id ?? null;
        attachBoard(nextBoard);
        syncSwitches();
        publishQ(machine.q);
        return adapter;
    };
    adapter.detachBoard = () => {
        board = null;
        cpuId = null;
    };

    if (options.rom) adapter.loadRom(options.rom);
    return adapter;
}

export default createCdp1802Adapter;
