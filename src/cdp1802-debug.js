// SPDX-License-Identifier: MIT
// Debug target for Cdp1802Machine, sharing the classic CPU stepper.
import { createCdp1802Adapter } from './cdp1802-adapter.js';
import { createClassicCpuDebugTarget } from './classic-cpu-debug.js';

export function createCdp1802DebugTarget(adapterOrOptions = {}, options = {}) {
    const adapter = typeof adapterOrOptions?.machine?.step === 'function'
        ? adapterOrOptions
        : createCdp1802Adapter(adapterOrOptions);
    const machine = adapter.machine;
    const getPc = () => machine.r[machine.p & 0xf] & 0xffff;
    return createClassicCpuDebugTarget(adapter, {
        ...options,
        kind: 'cdp1802',
        cpuId: options.cpuId || 'cdp1802',
        memorySize: options.memorySize ?? machine.memoryBytes,
        getPc,
        setPc: (value) => { machine.r[machine.p & 0xf] = value & 0xffff; },
        regs: () => ({
            pc: getPc(), d: machine.d, df: machine.df, q: machine.q,
            p: machine.p, x: machine.x, ie: machine.ie,
            r: Array.from(machine.r), ef: Array.from(machine.ef), mode: machine.mode,
            cycles: machine.cycles,
        }),
        isHalted: () => machine.mode !== 'run',
        isWaiting: () => machine.waiting,
        isFaulted: () => !!machine.fault,
        faultOf: () => machine.fault,
    });
}

export default createCdp1802DebugTarget;
