// SPDX-License-Identifier: MIT
// Boundary-A adapter for M6809Trainer. The trainer is config-driven; this
// wrapper exposes its ROM region through the common media loader, forwards
// ACIA serial bytes through the adapter's onSerial hook, and bridges any
// seated PIA/VIA port pins on a wired board: input bits sample the pin nets on
// a port read and output bits drive the matching P*,Q* nets on a port write.
import { M6809Trainer, M6809_TRAINER } from './m6809-trainer.js';
import { createClassicCpuAdapter } from './classic-cpu-debug.js';

export function createM6809Adapter(options = {}) {
    let board = null;
    let machine = null;

    const publishPort = (chipName, port, value, ddr) => {
        if (!board) return;
        const upper = port.toUpperCase();
        for (let bit = 0; bit < 8; bit++) {
            const pin = `${chipName}.P${upper}${bit}`;
            if (ddr & (1 << bit)) board.setPin(pin, 'pushpull', !!(value & (1 << bit)));
            else board.setPin(pin, 'input', false);
        }
    };

    const samplePort = (chipName, port, ddr) => {
        if (!board || ddr === 0xff) return;
        const chip = machine?.chips?.[chipName];
        if (!chip || typeof chip.setInput !== 'function') return;
        const upper = port.toUpperCase();
        for (let bit = 0; bit < 8; bit++) {
            if (ddr & (1 << bit)) continue;
            chip.setInput(port, bit, board.readPin(`${chipName}.P${upper}${bit}`));
        }
    };

    machine = options.machine ?? new M6809Trainer({
        rom: options.rom,
        config: options.config ?? M6809_TRAINER,
        clockHz: options.clockHz,
        // The common adapter forwards these to adapter.onSerial listeners.
        onSerial: options.onSerial,
        onPortChange: (chipName, port, value, ddr) => publishPort(chipName, port, value, ddr),
        onPortRead: (chipName, port, ddr) => samplePort(chipName, port, ddr),
    });
    if (!(machine instanceof M6809Trainer)) throw new TypeError('M6809 adapter requires an M6809Trainer');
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

    const attachBoard = adapter.attachBoard.bind(adapter);
    adapter.attachBoard = (nextBoard) => {
        board = nextBoard || null;
        attachBoard(nextBoard);
        return adapter;
    };
    adapter.detachBoard = () => {
        board = null;
    };

    if (options.rom) adapter.loadRom(options.rom);
    return adapter;
}

export default createM6809Adapter;
