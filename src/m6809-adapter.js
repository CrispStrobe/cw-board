// SPDX-License-Identifier: MIT
// Boundary-A adapter for M6809Trainer. The trainer is config-driven; this
// wrapper exposes its ROM region through the common media loader and forwards
// ACIA serial bytes through the adapter's onSerial hook.
import { M6809Trainer, M6809_TRAINER } from './m6809-trainer.js';
import { createClassicCpuAdapter } from './classic-cpu-debug.js';

export function createM6809Adapter(options = {}) {
    const config = options.config ?? M6809_TRAINER;
    const rom = options.rom;
    if (!(rom instanceof Uint8Array)) {
        throw new RangeError('M6809 adapter requires opts.rom (2..4096 bytes mapped at the trainer ROM region)');
    }
    let serialListener = null;
    const machine = options.machine ?? new M6809Trainer({
        rom,
        config,
        clockHz: options.clockHz,
        onSerial: (byte) => serialListener?.(byte & 0xff),
    });
    if (!(machine instanceof M6809Trainer)) throw new TypeError('M6809 adapter requires an M6809Trainer');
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
    return adapter;
}

export default createM6809Adapter;
