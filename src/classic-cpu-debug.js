// SPDX-License-Identifier: MIT
//
// Shared boundary-A/B plumbing for the small administrative CPU machines
// (I8085Machine, Cdp1802Machine, M6809Trainer). Those cores are deliberately
// pure instruction-stepping models; this file gives each a debug target and a
// standalone adapter without embedding board pins or UI state in the core.

export function createClassicCpuAdapter({
    machine,
    clockHz = 1_000_000,
    loadRom,
    reset,
    sendSerial,
    romBase = 0,
    memorySize = machine?.mem?.length ?? 0x10000,
} = {}) {
    if (!machine) throw new TypeError('classic CPU adapter requires a machine');
    let board = null;
    let destroyed = false;
    let serialListener = null;
    let rom = null;
    let boardOffset = 0n;
    const stats = { pinChangeCount: 0, advanceToCount: 0 };
    const clock = Number.isFinite(clockHz) && clockHz > 0 ? clockHz : 1_000_000;
    const timeNs = () => BigInt(Math.round((machine.cycles || 0) * 1e9 / clock));
    const previousSerial = machine.hooks?.onSerial;
    const forwardSerial = (byte) => {
        previousSerial?.(byte);
        serialListener?.(byte & 0xff);
    };
    if (sendSerial && machine.hooks) machine.hooks.onSerial = forwardSerial;
    const alignBoardClock = () => {
        boardOffset = board?.getTime ? board.getTime() - timeNs() : 0n;
    };
    const syncBoard = () => {
        if (!board?.advanceTo) return;
        board.advanceTo(boardOffset + timeNs());
        stats.advanceToCount++;
    };
    const canStep = () => (!machine.halted || machine.canAcceptInterrupt?.()) && !machine.fault && !machine.waiting
        && (machine.mode === undefined || machine.mode === 'run');

    const adapter = {
        machine,
        clockHz: clock,
        romBase,
        stats,
        get board() { return board; },
        capabilities: Object.freeze({ serial: !!sendSerial }),
        unloggedBoardInputs: () => false,
        onSerial(cb) { serialListener = typeof cb === 'function' ? cb : null; },
        sendSerial(byte) {
            if (destroyed || typeof sendSerial !== 'function') return false;
            return sendSerial(byte & 0xff) !== false;
        },
        timeNs,
        syncInputs() {},
        attachBoard(nextBoard) {
            board = nextBoard || null;
            alignBoardClock();
            syncBoard();
            return adapter;
        },
        detachBoard() { board = null; },
        step() {
            if (destroyed) return 0;
            const cycles = machine.step();
            syncBoard();
            return cycles;
        },
        reset() {
            if (destroyed) return;
            if (rom) loadRom(rom.image, rom.at);
            else reset();
            alignBoardClock();
        },
        loadRom(bytes, at = romBase) {
            if (destroyed) return;
            const image = new Uint8Array(bytes);
            if (!image.length || !Number.isSafeInteger(at) || at < 0 || at + image.length > memorySize) {
                throw new RangeError('ROM image must fit in machine memory');
            }
            loadRom(image, at);
            rom = {image, at};
            alignBoardClock();
        },
        advanceNs(deltaNs) {
            if (destroyed) return 0;
            const delta = Number(deltaNs);
            if (!Number.isFinite(delta) || delta <= 0) return 0;
            const maxCycles = Math.ceil(delta * clock / 1e9);
            let used = 0;
            while (used < maxCycles && canStep()) {
                const before = machine.cycles;
                adapter.step();
                const elapsed = machine.cycles - before;
                if (elapsed <= 0) break;
                used += elapsed;
            }
            return used;
        },
        advanceTo(targetNs) {
            return adapter.advanceNs(Number(targetNs) - Number(timeNs()));
        },
        destroy() {
            destroyed = true;
            board = null;
            serialListener = null;
            if (machine.hooks?.onSerial === forwardSerial) machine.hooks.onSerial = previousSerial;
        },
        memorySize,
    };
    return adapter;
}

export function createClassicCpuDebugTarget(adapter, options = {}) {
    const machine = adapter.machine;
    const cpuId = options.cpuId || 'classic-cpu';
    const memorySize = options.memorySize ?? machine.mem?.length ?? 0x10000;
    const maxCodeAddress = memorySize - 1;
    const clockHz = adapter.clockHz ?? options.clockHz ?? 1_000_000;
    const getPc = options.getPc || (() => machine.pc & 0xffff);
    const setPc = options.setPc || ((value) => { machine.pc = value & 0xffff; });
    const regsOf = options.regs || (() => machine.registers?.() || {pc: getPc()});
    const isHalted = options.isHalted || (() => !!machine.halted);
    const isWaiting = options.isWaiting || (() => !!machine.waiting);
    const isFaulted = options.isFaulted || (() => !!machine.fault);
    const faultOf = options.faultOf || (() => machine.fault || 'core fault');
    const memory = () => machine.mem;
    const codeRefusal = `code breakpoint addr must be in 0x0000..0x${maxCodeAddress.toString(16)}`;

    let running = false;
    let remaining = null;
    let destroyed = false;
    let skippedPc = null;
    let haltedPc = null;
    let nextBpId = 1;
    const breakpoints = new Map();
    const haltListeners = new Set();
    const eventListeners = new Set();
    const timeNs = () => adapter.timeNs?.() ?? BigInt(Math.round((machine.cycles || 0) * 1e9 / clockHz));

    function halt(cause, extra = {}) {
        running = false;
        remaining = null;
        haltedPc = cause === 'breakpoint' ? getPc() : null;
        const why = { pc: getPc(), tasks: [], tNs: timeNs(), skewNs: 0n, cause, ...extra };
        for (const listener of [...haltListeners]) listener(why);
    }

    function terminalReason() {
        if (isFaulted()) return ['fault', { fault: { name: 'MachineFault', message: String(faultOf()) } }];
        if (isHalted()) return ['halt'];
        if (isWaiting()) return ['waiting'];
        return null;
    }

    const target = {
        kind: options.kind || cpuId,
        adapter,
        get machine() { return machine; },
        capabilities() {
            return {
                steps: ['insn'],
                breakpoints: ['code'],
                timeFreezes: true,
                runTo: [{ kind: 'address', space: 'code', addressMin: 0, addressMax: maxCodeAddress,
                    stopSides: ['before'], installation: 'sync' }],
                consumes: [], events: [], recording: [], audio: [],
                spaces: {
                    code: { read: true, write: true, passiveRead: true },
                    program: { read: true, write: true, passiveRead: true },
                    mem: { read: true, write: true, passiveRead: true },
                },
                fidelity: { instruction: 'unsupported', memory: 'unsupported', cycle: 'unsupported' },
                extensions: {
                    cpuId,
                    addressUnit: 'byte',
                    checkpointRefusal: ['Machine snapshots are available; debugger event replay is not qualified.'],
                },
            };
        },
        state: () => destroyed ? 'detached' : running ? 'running' : 'halted',
        halted: () => !running,
        regs() {
            const regs = { ...regsOf() };
            if (regs.pc === undefined) regs.pc = getPc();
            return regs;
        },
        position: () => [],
        timeNs,
        snapshot: () => ({...regsOf(), pc: getPc(), cycles: machine.cycles || 0, timeNs: timeNs()}),
        control(verb, value) {
            if (destroyed) return false;
            if (verb === 'pause' || verb === 'halt') { target.halt(); return true; }
            if (verb === 'run') { target.run(); return true; }
            if (verb === 'reset') { target.reset(); return true; }
            if (verb === 'setPc' && !running && Number.isSafeInteger(value) &&
                value >= 0 && value <= maxCodeAddress) {
                setPc(value);
                skippedPc = haltedPc = null;
                return true;
            }
            return false;
        },
        loadProgram(image) {
            if (destroyed) return;
            adapter.loadRom(image);
            running = false;
            remaining = null;
            skippedPc = haltedPc = null;
        },
        onHalt(listener) {
            if (typeof listener !== 'function') throw new TypeError('Halt listener must be a function');
            if (!destroyed) haltListeners.add(listener);
            return () => haltListeners.delete(listener);
        },
        onEvent(listener) {
            if (typeof listener !== 'function') throw new TypeError('Event listener must be a function');
            if (!destroyed) eventListeners.add(listener);
            return () => eventListeners.delete(listener);
        },
        run() {
            if (destroyed) return { refused: 'debug target has been destroyed' };
            skippedPc = haltedPc !== null && haltedPc === getPc() ? haltedPc : null;
            haltedPc = null;
            remaining = null;
            running = true;
            return undefined;
        },
        halt() {
            if (destroyed) return;
            if (running) halt('pause');
        },
        reset() {
            if (destroyed) return { refused: 'debug target has been destroyed' };
            running = false;
            remaining = null;
            skippedPc = haltedPc = null;
            if (adapter.reset) adapter.reset(); else machine.reset();
        },
        step(kind, count = 1) {
            if (destroyed) return { unsupported: 'debug target has been destroyed' };
            if (kind !== 'insn') {
                return { unsupported: `unsupported step kind ${JSON.stringify(kind)}` };
            }
            if (!Number.isSafeInteger(count) || count < 1 || count > 1_000_000) {
                return { unsupported: 'instruction count must be an integer in 1..1000000' };
            }
            remaining = count;
            skippedPc = haltedPc === getPc() ? haltedPc : null;
            haltedPc = null;
            running = true;
            return undefined;
        },
        runFor(budgetNs) {
            if (destroyed || !running) return 'idle';
            if (typeof budgetNs !== 'number' || !Number.isFinite(budgetNs) || budgetNs < 0) {
                throw new RangeError('run budget must be a finite nonnegative number');
            }
            if (budgetNs === 0) return 'budget';
            const endCycles = (machine.cycles || 0) + Math.max(1, Math.floor(budgetNs * clockHz / 1e9));
            let guard = 0;
            while (running && guard++ < 2_000_000) {
                if ((machine.cycles || 0) >= endCycles) return 'budget';
                const beforeReason = terminalReason();
                if (beforeReason) { halt(...beforeReason); return 'halted'; }
                const pc = getPc();
                if (skippedPc === null || pc !== skippedPc) {
                    for (const [id, address] of breakpoints) {
                        if (address === pc) {
                            halt('breakpoint', { bp: id, bpKind: 'code' });
                            return 'halted';
                        }
                    }
                } else {
                    skippedPc = null;
                }
                try {
                    const before = machine.cycles || 0;
                    adapter.step();
                    if ((machine.cycles || 0) === before) {
                        halt('idle');
                        return 'halted';
                    }
                } catch (error) {
                    halt('fault', { fault: { name: error?.name || 'Error', message: error?.message || String(error) } });
                    return 'halted';
                }
                const reason = terminalReason();
                if (reason) { halt(...reason); return 'halted'; }
                if (remaining !== null) {
                    remaining--;
                    if (remaining <= 0) { halt('step'); return 'halted'; }
                }
            }
            return 'budget';
        },
        setBreakpoint(spec) {
            if (destroyed) return { unsupported: 'debug target has been destroyed' };
            if (spec?.kind !== 'code' || !Number.isSafeInteger(spec.addr) || spec.addr < 0 ||
                spec.addr > maxCodeAddress ||
                (spec.space !== undefined && !['code', 'program', 'mem'].includes(spec.space)) ||
                (spec.stopSide !== undefined && spec.stopSide !== 'before')) {
                return { unsupported: codeRefusal };
            }
            const id = nextBpId++;
            breakpoints.set(id, spec.addr);
            return id;
        },
        clearBreakpoint(id) { return breakpoints.delete(id); },
        readMem(space, addr, len) {
            if (destroyed) return { unsupported: 'debug target has been destroyed' };
            if (!['code', 'program', 'mem'].includes(space) ||
                !Number.isSafeInteger(addr) || !Number.isSafeInteger(len) ||
                addr < 0 || len < 0 || addr + len > memorySize) {
                return { unsupported: `invalid ${space} memory range` };
            }
            return Uint8Array.from(memory().subarray(addr, addr + len));
        },
        writeMem(space, addr, data) {
            if (destroyed) return { refused: 'debug target has been destroyed' };
            if (running) return { refused: 'pause before editing memory' };
            if (!['code', 'program', 'mem'].includes(space) || !(data instanceof Uint8Array) ||
                !Number.isSafeInteger(addr) || addr < 0 || addr + data.length > memorySize) {
                return { refused: `invalid ${space} memory write` };
            }
            memory().set(data, addr);
            return undefined;
        },
        destroy() {
            if (destroyed) return;
            destroyed = true;
            running = false;
            remaining = null;
            haltListeners.clear();
            eventListeners.clear();
            breakpoints.clear();
            adapter.detachBoard?.();
        },
    };
    return target;
}
