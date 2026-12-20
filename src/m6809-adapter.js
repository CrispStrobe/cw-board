// SPDX-License-Identifier: MIT
// Boundary-A adapter for M6809Trainer. The trainer is config-driven; this
// wrapper exposes its ROM region through the common media loader, forwards
// ACIA serial bytes through the adapter's onSerial hook, and bridges any
// seated PIA/VIA port pins on a wired board: input bits sample the pin nets on
// a port read and output bits drive the matching P*,Q* nets on a port write.
import { M6809Trainer, M6809_TRAINER } from './m6809-trainer.js';
import { createClassicCpuAdapter } from './classic-cpu-debug.js';

export function createM6809Adapter(options = {}) {
    const config = options.config ?? M6809_TRAINER;
    const rom = options.rom;
    if (!(rom instanceof Uint8Array)) {
        throw new RangeError('m6809 adapter requires opts.rom (2..4096 bytes mapped at the trainer ROM region)');
    }
    let board = null;
    let serialListener = null;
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
        rom,
        config,
        clockHz: options.clockHz,
        onSerial: (byte) => serialListener?.(byte & 0xff),
        onPortChange: (chipName, port, value, ddr) => publishPort(chipName, port, value, ddr),
        onPortRead: (chipName, port, ddr) => samplePort(chipName, port, ddr),
    });
    if (!(machine instanceof M6809Trainer)) throw new TypeError('m6809 adapter requires an M6809Trainer');
    const clockHz = options.clockHz ?? machine.clockHz ?? config.clockHz ?? 1_000_000;
    const romRegion = (config.regions || []).find((region) => region.kind === 'rom');
    const romBase = romRegion?.start ?? 0xf000;
    const adapter = createClassicCpuAdapter({
        machine,
        clockHz,
        loadRom(bytes, at = romBase) {
            const target = at & 0xffff;
            machine.mem.set(bytes, target);
            machine.reset();
        },
        reset() {
            machine.reset();
        },
        sendSerial(byte) {
            return machine.sendSerial(byte & 0xff);
        },
    });
    adapter.onSerial = (cb) => { serialListener = typeof cb === 'function' ? cb : null; };

    const attachBoard = adapter.attachBoard.bind(adapter);
    adapter.attachBoard = (nextBoard) => {
        board = nextBoard || null;
        attachBoard(nextBoard);
        return adapter;
    };
    adapter.detachBoard = () => {
        board = null;
    };
    return adapter;
}

export default createM6809Adapter;
