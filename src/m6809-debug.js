// SPDX-License-Identifier: MIT
// Debug target for M6809Trainer, sharing the classic CPU stepper.
import { createM6809Adapter } from './m6809-adapter.js';
import { createClassicCpuDebugTarget } from './classic-cpu-debug.js';

export function createM6809DebugTarget(adapterOrOptions = {}, options = {}) {
    const adapter = typeof adapterOrOptions?.machine?.step === 'function'
        ? adapterOrOptions
        : createM6809Adapter(adapterOrOptions);
    const machine = adapter.machine;
    return createClassicCpuDebugTarget(adapter, {
        ...options,
        kind: 'm6809',
        cpuId: options.cpuId || 'm6809',
        memorySize: options.memorySize ?? 0x10000,
        getPc: () => machine.pc & 0xffff,
        setPc: (value) => { machine.pc = value & 0xffff; },
        regs: () => ({ ...machine.registers(), cycles: machine.cycles }),
        isFaulted: () => !!machine.fault,
        faultOf: () => machine.fault,
    });
}

export default createM6809DebugTarget;
