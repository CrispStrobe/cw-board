// SPDX-License-Identifier: MIT
// Boundary-A adapter for M6809Trainer. The trainer is config-driven; this
// wrapper exposes its ROM region through the common media loader and forwards
// ACIA serial bytes through the adapter's onSerial hook.
import { M6809Trainer, M6809_TRAINER } from './m6809-trainer.js';
import { createClassicCpuAdapter } from './classic-cpu-debug.js';

export function createM6809Adapter(options = {}) {
    const machine = options.machine ?? new M6809Trainer({
        rom: options.rom,
        config: options.config ?? M6809_TRAINER,
        clockHz: options.clockHz,
        onSerial: options.onSerial,
    });
    if (!(machine instanceof M6809Trainer)) throw new TypeError('M6809 adapter requires an M6809Trainer');
    const {onPortChange, onPortRead} = machine.hooks;
    const publishPort = (name, port, value, ddr) => {
        if (!adapter.board) return;
        for (let bit = 0; bit < 8; bit++) {
            const pin = name + '.P' + port.toUpperCase() + bit;
            const output = !!(ddr & (1 << bit));
            adapter.board.setPin(pin, output ? 'pushpull' : 'input', output && !!(value & (1 << bit)));
        }
    };
    machine.hooks.onPortChange = (name, port, value, ddr) => {
        onPortChange?.(name, port, value, ddr);
        publishPort(name, port, value, ddr);
    };
    machine.hooks.onPortRead = (name, port, ddr) => {
        onPortRead?.(name, port, ddr);
        const chip = machine.chips[name];
        if (!adapter.board || !chip?.setInput) return;
        for (let bit = 0; bit < 8; bit++) {
            if (!(ddr & (1 << bit))) chip.setInput(port, bit, adapter.board.readPin(name + '.P' + port.toUpperCase() + bit));
        }
    };
    const {start, end} = machine.config.regions.find((region) => region.kind === 'rom');
    const adapter = createClassicCpuAdapter({
        machine,
        clockHz: options.clockHz ?? machine.clockHz,
        romBase: start,
        loadRom(bytes, at) {
            if (bytes.length < 2 || at < start || at + bytes.length > end + 1) {
                throw new RangeError('MC6809 ROM image must fit in the trainer ROM region');
            }
            machine.mem.fill(0, start, end + 1);
            machine.mem.set(bytes, at);
            machine.reset();
        },
        reset: () => machine.reset(),
        sendSerial: machine.acia ? byte => machine.sendSerial(byte) : undefined,
    });
    if (options.rom) adapter.loadRom(options.rom);
    return adapter;
}

export default createM6809Adapter;
