// SPDX-License-Identifier: MIT
// Debug target for I8085Machine, sharing the classic CPU stepper.
import { createI8085Adapter } from './i8085-adapter.js';
import { createClassicCpuDebugTarget } from './classic-cpu-debug.js';

export function createI8085DebugTarget(adapterOrOptions = {}, options = {}) {
    const adapter = typeof adapterOrOptions?.loadRom === 'function'
        ? adapterOrOptions
        : createI8085Adapter(adapterOrOptions);
    const machine = adapter.machine;
    return createClassicCpuDebugTarget(adapter, {
        ...options,
        kind: 'i8085',
        cpuId: options.cpuId || 'i8085',
        memorySize: options.memorySize ?? 0x10000,
        getPc: () => machine.pc & 0xffff,
        setPc: (value) => { machine.pc = value & 0xffff; },
        regs: () => ({ ...machine.registers(), cycles: machine.cycles }),
        isHalted: () => machine.halted && !machine.canAcceptInterrupt(),
        isFaulted: () => !!machine.fault,
        faultOf: () => machine.fault,
    });
}

export default createI8085DebugTarget;
