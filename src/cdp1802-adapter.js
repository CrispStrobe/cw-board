// SPDX-License-Identifier: MIT
// Boundary-A adapter for Cdp1802Machine. Loading a ROM image enters RUN at
// entry (default 0) after installing the bytes; reset restores that image,
// because Cdp1802Machine.reset() is the panel CLEAR and erases memory.
import { Cdp1802Machine } from './cdp1802.js';
import { createClassicCpuAdapter } from './classic-cpu-debug.js';

export function createCdp1802Adapter(options = {}) {
    const machine = options.machine ?? new Cdp1802Machine(options);
    if (!(machine instanceof Cdp1802Machine)) throw new TypeError('CDP1802 adapter requires a Cdp1802Machine');
    let cpuId = null;
    const syncSwitches = () => {
        if (!cpuId || !adapter.board) return;
        for (let flag = 1; flag <= 4; flag++) {
            machine.setEF(flag, adapter.board.readPin(cpuId + '.ef' + flag));
        }
    };
    const publishQ = level => {
        if (cpuId && adapter.board) adapter.board.setPin(cpuId + '.q', 'pushpull', Boolean(level));
    };
    const {beforeStep, onQChange} = machine.hooks;
    machine.hooks = {
        ...machine.hooks,
        beforeStep() { beforeStep?.(); syncSwitches(); },
        onQChange(level, cycles) { onQChange?.(level, cycles); publishQ(level); }
    };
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
    const attachBoard = adapter.attachBoard;
    adapter.attachBoard = board => {
        const parts = board?.getParts?.() || board?.parts || [];
        cpuId = parts.find(part => part.kind === 'cdp1802')?.id ?? null;
        attachBoard(board);
        syncSwitches();
        publishQ(machine.q);
        return adapter;
    };
    adapter.syncInputs = syncSwitches;
    if (options.rom) adapter.loadRom(options.rom);
    return adapter;
}

export default createCdp1802Adapter;
