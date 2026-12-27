import {CircuitFault} from './digital-circuit.js';
import {stampOf} from './i80386dx-direct-instructions.js';
import {FLAT_CYCLES, planFlat, runFlat} from './i80386dx-flat-instructions.js';
import {NPX_BUSY_N, NPX_ERROR_N, NPX_PEREQ} from './i80386dx-npx-cpu.js';
import {ExperimentalI80386, I80386Fault, UnsupportedI80386} from './i80386.js';

/*
 * Every 80386 instruction, interrupt entry and fault through the wired bus.
 *
 * The core executes synchronously, but a bus cycle takes several clock phases.
 * An operation therefore runs until it reads something which has not arrived
 * yet. The core is then restored, the cycle runs on the pins and the operation
 * starts again with the completed cycles replayed from a log. Writes do not
 * stop it: they are logged and go out in order before the next read, or at the
 * end. Each cycle happens once, in the order in which the core asked for it.
 *
 * A direct store can answer a whole instruction at once. `runWhole` keeps its
 * writes aside until the instruction has ended, so that one which needs
 * anything more can still be taken back and started as above.
 */

const SUPERVISOR = Object.freeze({supervisor: true});
const MAX_INSTRUCTION_BYTES = 15;
// The 80386 TLB holds 32 pages.
const TLB_ENTRIES = 32;
const PAGE_PRESENT = 1, PAGE_WRITABLE = 2, PAGE_USER = 4, PAGE_ACCESSED = 0x20, PAGE_DIRTY = 0x40;

// Thrown through the core, which only catches its own faults.
const BLOCKED = Object.freeze({name: 'blocked'});

const BREAKPOINT_ENABLES = 0xff;
const TRACE_FLAG = 0x100, INTERRUPT_FLAG = 0x200, RESUME_FLAG = 0x10000;
const WHOLE_STEP = Object.freeze({type: 'step'});

const OPERAND_SIZE = 0x66, ADDRESS_SIZE = 0x67, LOCK = 0xf0;
const PREFIXES = new Set([OPERAND_SIZE, ADDRESS_SIZE, LOCK, 0x26, 0x2e, 0x36, 0x3e, 0x64, 0x65, 0xf2, 0xf3]);

// What follows each opcode: a ModRM byte, and immediate bytes, where W is an
// operand-sized value and A an address-sized one.
const HAS_MODRM = 0x80, W = 0x10, A = 0x20, REGISTERS_ONLY = 0x40;
const LAYOUT = new Uint8Array(512);
{
    const set = (value, ...ranges) => {
        for (const [first, last = first] of ranges) for (let op = first; op <= last; op++) LAYOUT[op] = value;
    };
    for (let op = 0; op < 0x40; op += 8) {
        set(HAS_MODRM, [op, op + 3]);
        set(1, [op + 4]);
        set(W, [op + 5]);
    }
    set(HAS_MODRM, [0x62, 0x63], [0x84, 0x8f], [0xc4, 0xc5], [0xd0, 0xd3], [0xd8, 0xdf], [0xf6, 0xf7], [0xfe, 0xff]);
    set(HAS_MODRM | 1, [0x6b], [0x80], [0x82, 0x83], [0xc0, 0xc1], [0xc6]);
    set(HAS_MODRM | W, [0x69], [0x81], [0xc7]);
    set(1, [0x6a], [0x70, 0x7f], [0xa8], [0xb0, 0xb7], [0xcd], [0xd4, 0xd5], [0xe0, 0xe7], [0xeb]);
    set(W, [0x68], [0xa9], [0xb8, 0xbf], [0xe8, 0xe9]);
    set(W | 2, [0x9a], [0xea]);
    set(A, [0xa0, 0xa3]);
    set(2, [0xc2], [0xca]);
    set(3, [0xc8]);
    const two = (value, ...ranges) => set(value, ...ranges.map(range => range.map(op => 0x100 | op)));
    two(HAS_MODRM, [0x00, 0x03], [0x90, 0x9f], [0xa3], [0xa5], [0xab], [0xad], [0xaf], [0xb2, 0xb7], [0xbb, 0xbf]);
    two(HAS_MODRM | REGISTERS_ONLY, [0x20, 0x26]);
    two(HAS_MODRM | 1, [0xa4], [0xac], [0xba]);
    two(W, [0x80, 0x8f]);
}

/** The instruction length as far as these bytes tell; more than `count` asks for more. */
export function i80386InstructionLength(bytes, count, default32 = false) {
    let index = 0, operand32 = default32, address32 = default32;
    while (index < count && PREFIXES.has(bytes[index])) {
        if (bytes[index] === OPERAND_SIZE) operand32 = !default32;
        else if (bytes[index] === ADDRESS_SIZE) address32 = !default32;
        index++;
    }
    if (index >= count) return index + 1;
    let opcode = bytes[index++];
    if (opcode === 0x0f) {
        if (index >= count) return index + 1;
        opcode = 0x100 | bytes[index++];
    }
    const layout = LAYOUT[opcode];
    let immediate = (layout & 3) + (layout & W ? (operand32 ? 4 : 2) : 0) + (layout & A ? (address32 ? 4 : 2) : 0);
    if (!(layout & HAS_MODRM)) return index + immediate;
    if (index >= count) return index + 1 + immediate;
    const modRM = bytes[index++], mode = modRM >>> 6, rm = modRM & 7;
    // Only TEST has an immediate among the group 3 operations.
    if ((opcode === 0xf6 || opcode === 0xf7) && (modRM & 0x38) < 0x10) {
        immediate = opcode === 0xf6 ? 1 : operand32 ? 4 : 2;
    }
    if (mode === 3 || (layout & REGISTERS_ONLY)) return index + immediate;
    if (!address32) return index + immediate + (mode === 0 ? (rm === 6 ? 2 : 0) : mode);
    let base = rm;
    if (rm === 4) {
        if (index >= count) return index + 1 + immediate;
        base = bytes[index++] & 7;
    }
    return index + immediate + (mode === 0 ? (base === 5 ? 4 : 0) : mode === 1 ? 1 : 4);
}

/** Whether the bus stays locked from the first operand read to the last write. */
function locksBus(bytes, count) {
    let index = 0;
    while (index < count && PREFIXES.has(bytes[index])) if (bytes[index++] === LOCK) return true;
    return index + 1 < count && (bytes[index] & 0xfe) === 0x86 && bytes[index + 1] < 0xc0;
}

/** Whether the core cannot repeat the instruction: it accesses a port, which can have an effect, or is the debug trap F1. */
function needsPath(bytes, count) {
    let index = 0;
    while (index < count && PREFIXES.has(bytes[index])) index++;
    return (bytes[index] & 0xf4) === 0xe4 || (bytes[index] & 0xfc) === 0x6c || bytes[index] === 0xf1;
}

/**
 * Whether whole instructions can run here. The planned forms of real mode need
 * 16-bit code and stack segments. At 0:0 the caller looks for a missing handler.
 */
function runsWhole(cpu) {
    if (cpu.cr0 & 1) return true;
    const {segmentCaches: caches} = cpu;
    return (caches[1].default32 || caches[2].default32) && (cpu.eip !== 0 || cpu.cs !== 0);
}

// DOS, the BIOS and a memory manager use the same low address bits. With 16 K entries they evicted each other.
const FETCHED_ENTRIES = 65536;
const unfetched = () => ({
    address: -1, default32: false, firstStamp: 0, lastStamp: 0, length: 0, locks: false, whole: false,
    plan: null, bytes: new Uint8Array(MAX_INSTRUCTION_BYTES)
});

/** Instruction bytes by physical address, valid while the stamps of their first and last line stay. */
export const createFetchedInstructions = () => new Array(FETCHED_ENTRIES).fill(null);

/** Fetch the instruction at `address` from the store; false if it does not end within `available` bytes. */
function fetchWhole(entry, store, address, available, default32) {
    const {bytes} = entry, known = entry.default32 === default32 ? entry.length : 0;
    entry.address = -1;
    entry.length = 0;
    // A write next to the instruction leaves its bytes and what follows from them.
    let count = 0, length = 1, same = true;
    while (count < length) {
        if (length > available) return false;
        while (count < length) {
            const byte = store.readCode(address + count);
            if (byte < 0) return false;
            if (bytes[count] !== byte) same = false;
            bytes[count++] = byte;
        }
        length = same && known ? known : i80386InstructionLength(bytes, count, default32);
    }
    entry.default32 = default32;
    entry.length = length;
    if (!same || !known) {
        entry.locks = locksBus(bytes, length);
        entry.whole = !needsPath(bytes, length);
        entry.plan = planFlat(bytes, length, default32);
    }
    entry.firstStamp = store.stamps[stampOf(address)];
    entry.lastStamp = store.stamps[stampOf(address + length - 1)];
    entry.address = address;
    return true;
}

const createWrites = () => Array.from({length: 16}, () => ({address: 0, width: 0, value: 0}));

// Samples of the coprocessor's status pins. They wait for a level, not for a cycle.
const NPX_READY = 'npx-ready', NPX_TRANSFER = 'npx-transfer';
const isSample = ({kind}) => kind === NPX_READY || kind === NPX_TRANSFER;
// A31 on an I/O cycle selects the coprocessor, beyond the 64 KiB of ports.
const COPROCESSOR_PORTS = 0x80000000;

function laneWidth(address, bytesLeft) { return Math.min(bytesLeft, 4 - (address & 3)); }

export class I80386DXGeneralPath {
    #cpu;
    #staged;
    #busy = false;
    #operation = null;
    #core = null;
    #log = [];
    // The operation has replayed `#cursor` entries; `#issued` have completed.
    #cursor = 0;
    #issued = 0;
    #fetching = false;
    #finished = false;
    #locking = false;
    #softwareInterrupts = 0;
    // The instruction runs whole; its writes wait and its cycles are only counted.
    #whole = false;
    #writes = createWrites();
    #writeCount = 0;
    #cycles = 0;
    #lastKind = '';
    #portValue = 0;
    #lastAddress = 0;
    #lastWidth = 0;
    // Where `writeFlat` puts its value.
    #flatAddress = 0;
    #flatBytes = 0;
    #store = null;
    #transfer = {kind: null, address: 0, width: 0, value: 0, locked: false};
    // Pages by address-space generation, so that a replay before a CR3 load
    // still finds the pages of the old address space.
    #tlb = new Map();
    #generation = 0;
    // The page which the instruction of a batch has brought into the TLB, or -1.
    #walked = -1;
    #limit = 0;

    /** Take over the core's translation and its count of delivered interrupts. */
    attach(cpu, staged) {
        this.#cpu = cpu;
        this.#staged = staged;
        cpu._translate = (linear, options) => (cpu.cr0 & 0x80000000) ? this.#translate(linear, options) : linear >>> 0;
        cpu.invalidateTranslationCache = () => { this.#generation++; };
        // The core's own version makes the same two reads and builds the bytes through a callback,
        // which showed in systems that load their segments on every entry to the kernel.
        cpu._readDescriptor = address => {
            if (cpu._write32 === null) return ExperimentalI80386.prototype._readDescriptor.call(cpu, address);
            const low = cpu._readLinear(address, 4, SUPERVISOR), high = cpu._readLinear((address + 4) >>> 0, 4, SUPERVISOR);
            return [low & 255, (low >>> 8) & 255, (low >>> 16) & 255, low >>> 24,
                high & 255, (high >>> 8) & 255, (high >>> 16) & 255, high >>> 24];
        };
        cpu._deliver = (vector, returnEip, errorCode, options) => {
            this.#locking = false;
            ExperimentalI80386.prototype._deliver.call(cpu, vector, returnEip, errorCode, options);
            if (options?.software) this.#softwareInterrupts++;
        };
        // A fault after the switch would keep the new task.
        cpu._taskSwitch = (...switching) => {
            if (this.#whole) throw BLOCKED;
            return ExperimentalI80386.prototype._taskSwitch.apply(cpu, switching);
        };
    }

    /** An operation has started and has not retired. */
    get busy() { return this.#busy; }
    /** The core is executing for this path, so its accesses belong here. */
    active = false;
    /** The I/O address of a 16-bit data port, or null. */
    wordPort = null;
    /** INT instructions which entered their handler in the last operation or run. */
    get softwareInterrupts() { return this.#softwareInterrupts; }
    get operation() { return this.#operation; }

    reset() {
        this.#busy = this.active = false;
        this.#operation = this.#core = null;
        this.#log.length = 0;
        this.#tlb.clear();
        this.#generation = 0;
    }

    saveState() {
        return [...this.#tlb].map(([key, entry]) => [key - this.#generation * 0x100000, entry]);
    }

    restoreState(tlb = []) {
        this.reset();
        this.#tlb = new Map(structuredClone(tlb));
    }

    /**
     * Start `{type: 'step'}` with the instruction bytes already fetched,
     * `{type: 'interrupt', vector, nmi}` or `{type: 'fault', fault, eip}`.
     * True means that it has already retired.
     */
    start(operation, byteCount = 0) {
        const cpu = this.#cpu;
        this.#busy = true;
        this.#operation = operation;
        this.#fetching = operation.type === 'step';
        this.#finished = false;
        this.#staged.count = byteCount;
        this.#issued = 0;
        this.#core = {
            instruction: cpu._snapshotInstruction(), cr0: cpu.cr0, cr2: cpu.cr2, cr3: cpu.cr3,
            gdtr: cpu.gdtr, idtr: cpu.idtr, shutdown: cpu.shutdown, cycles: cpu.cycles, generation: this.#generation
        };
        return this.#run();
    }

    /** Perform cycles directly against this store while it can take them. */
    runOn(store) { this.#store = store; }

    /** Continue with the store; true once the operation has retired. */
    advance() {
        return this.#drain() && this.#run();
    }

    /** The operation waits for the coprocessor's status pins. */
    get sampling() { return this.#issued < this.#log.length && isSample(this.#log[this.#issued]); }

    /** The instruction waits for BUSY# and has done nothing yet, so an interrupt can come before it. */
    get waiting() { return this.sampling && this.#issued === 0 && this.#log[0].kind === NPX_READY; }

    /** Forget a waiting instruction. It starts again after the interrupt. */
    abandon() {
        this.#busy = false;
        this.#core = null;
        this.#log.length = this.#issued = 0;
    }

    /** Whether these levels end the wait of the operation. */
    #released(levels) {
        return (levels & (this.#log[this.#issued].kind === NPX_READY ? NPX_BUSY_N : NPX_BUSY_N | NPX_PEREQ)) !== 0;
    }

    /** Whether the operation goes on waiting at these levels. */
    waitsAt(levels) { return this.sampling && !this.#released(levels); }

    #takeSample(levels) {
        const entry = this.#log[this.#issued++];
        entry.value = levels;
        entry.done = 1;
    }

    /** Sample the status pins at the start of a bus state; true once the operation has retired. */
    sample(read) {
        const levels = read('busy_n') * NPX_BUSY_N | read('error_n') * NPX_ERROR_N | read('pereq') * NPX_PEREQ;
        while (this.#busy && this.sampling) {
            if (!this.#released(levels)) return false;
            this.#takeSample(levels);
            if (this.#issued === this.#log.length && this.#run()) return true;
        }
        return false;
    }

    /** The bus cycle which the operation waits for; null while it samples pins. */
    get request() {
        const entry = this.#log[this.#issued];
        return this.#transferAt(entry, entry.done);
    }

    /** The cycle after `request`, or null while that depends on its data. */
    get followingRequest() {
        const entry = this.#log[this.#issued];
        if (entry.kind === 'page-update') return null;
        const done = entry.done + this.request.width;
        if (done < entry.width) return this.#transferAt(entry, done);
        const next = this.#log[this.#issued + 1];
        return next ? this.#transferAt(next, 0) : null;
    }

    #transferAt(entry, done) {
        if (isSample(entry)) return null;
        const transfer = this.#transfer;
        const {address, width} = entry;
        const updating = entry.kind === 'page-update';
        transfer.kind = updating ? (entry.reading ? 'memory-read' : 'memory-write') : entry.kind;
        const port = entry.kind === 'io-read' || entry.kind === 'io-write';
        const byteWide = port && address < COPROCESSOR_PORTS && !(address + done === this.wordPort && width - done > 1);
        transfer.address = byteWide ? (address + done) & 0xffff : (address + done) >>> 0;
        transfer.width = byteWide ? 1 : port && address < COPROCESSOR_PORTS ? 2 : laneWidth(transfer.address, width - done);
        transfer.value = 0;
        if (transfer.kind === 'memory-write' || transfer.kind === 'io-write') {
            transfer.value = transfer.width === 4 ? entry.value :
                (entry.value >>> (8 * done)) & (2 ** (8 * transfer.width) - 1);
        }
        transfer.locked = entry.locked;
        return transfer;
    }

    /** Take a completed cycle; true once the operation has retired. */
    accept({kind, address, width, value}) {
        const request = this.request;
        if (kind !== request.kind || address !== request.address || width !== request.width) {
            throw new CircuitFault('BOOT_OPERAND_MISMATCH', 'unexpected bus transfer');
        }
        this.#complete(width, value);
        if (this.#issued < this.#log.length) return false;
        return this.#run();
    }

    #complete(width, value) {
        const entry = this.#log[this.#issued];
        if (entry.kind === 'page-update') {
            // Set the bits in the entry as it is now, with the bus held.
            if (entry.reading) {
                entry.value = (value | entry.bits) >>> 0;
                entry.reading = false;
                return;
            }
        } else if (entry.kind.endsWith('read')) {
            entry.value = (entry.value | (value << (8 * entry.done))) >>> 0;
        }
        entry.done += width;
        if (entry.done < entry.width) return;
        if (entry.kind === 'code-read') {
            this.#log.pop();
            this.#staged.bytes[this.#staged.count++] = entry.value;
        } else this.#issued++;
    }

    /** Issue logged cycles to the store; false leaves the rest to the pins. */
    #drain() {
        const store = this.#store, log = this.#log;
        while (this.#issued < log.length) {
            if (store === null || store.completed >= store.limit || store.paused) return false;
            if (this.sampling) {
                let levels = store.sampleCoprocessor();
                if (levels >= 0 && !this.#released(levels)) levels = store.awaitCoprocessor();
                if (levels < 0 || !this.#released(levels)) return false;
                this.#takeSample(levels);
                continue;
            }
            const {kind, address, width, value, locked} = this.request;
            if (locked) return false;
            let result = value;
            if (kind === 'io-read') result = store.pollPort(address, width);
            else if (kind === 'io-write') {
                if (!store.sendPort(address, value, width)) return false;
            } else if (kind === 'memory-write') {
                if (!store.write(address, width, value)) return false;
            } else result = kind === 'code-read' ? store.readCode(address) : store.read(address, width);
            if (result < 0) return false;
            const {last} = store;
            last.kind = kind;
            last.address = address;
            last.width = width;
            last.value = result;
            store.completed++;
            this.#complete(width, result);
        }
        return true;
    }

    #run() {
        const cpu = this.#cpu;
        if (!this.#finished) {
            this.active = true;
            cpu.deliverFaults = true;
            try {
                if (this.#fetching) this.#fetchInstruction();
                this.#replay();
                this.#perform();
                if (this.#cursor < Math.min(this.#issued, this.#log.length)) {
                    throw new CircuitFault('BOOT_OPERAND_MISMATCH', 'core did not repeat a completed transfer');
                }
            } catch (error) {
                if (error === BLOCKED) {
                    this.#restore();
                    return false;
                }
                if (error instanceof UnsupportedI80386) {
                    throw new CircuitFault('UNSUPPORTED_CPU_STATE', error.message);
                }
                throw error;
            } finally {
                this.active = false;
                cpu.deliverFaults = false;
            }
            this.#finished = true;
        }
        if (!this.#drain()) return false;
        this.#retire();
        return true;
    }

    #replay() {
        this.#cursor = 0;
        this.#softwareInterrupts = 0;
        this.#locking = this.#operation.type === 'step' && locksBus(this.#staged.bytes, this.#staged.count);
    }

    #restore() {
        const {instruction, generation, ...registers} = this.#core;
        this.#cpu._restoreInstruction(instruction);
        Object.assign(this.#cpu, registers);
        this.#generation = generation;
    }

    #perform() {
        const cpu = this.#cpu, operation = this.#operation;
        if (operation.type === 'step') cpu.step();
        else if (operation.type === 'interrupt') cpu.interrupt(operation.vector, {nmi: operation.nmi});
        else cpu._deliverFault(operation.fault, operation.eip);
    }

    #retire() {
        this.#busy = false;
        this.#core = null;
        this.#log.length = 0;
        this.#trimTLB();
    }

    #trimTLB() {
        for (const key of this.#tlb.keys()) {
            if (this.#tlb.size <= TLB_ENTRIES && key >= this.#generation * 0x100000) break;
            this.#tlb.delete(key);
        }
        if (this.#generation && !this.#tlb.size) this.#generation = 0;
    }

    /**
     * Execute protected-mode instructions which the store answers completely
     * within `limit` cycles, or real-mode ones with 32-bit segments left behind
     * by a boot loader. True means that the next one needs the ordinary
     * path. A fault, a task switch, a port which the store refuses, a second TLB
     * miss and one which has to update the page tables do.
     */
    runWhole(store, limit, interruptPending) {
        const cpu = this.#cpu, staged = this.#staged, {bytes} = staged;
        const {fetched, stamps, last} = store;
        this.#operation = WHOLE_STEP;
        this.#softwareInterrupts = 0;
        this.#store = store;
        this.#limit = limit;
        this.#walked = -1;
        this.active = this.#whole = true;
        let retired = false, blocked = false, length = 0, codeAddress = 0;
        // The last cycle of a retired instruction. One which is taken back leaves others behind.
        let operandKind = '', operandAddress = 0, operandWidth = 0;
        // The page of the last fetch, which stays while decoded instructions run.
        let codePage = -1, codeBase = 0;
        // The cycles of a walk for the code itself, taken before the instruction.
        let codeWalk = 0;
        // What the core's own record of an instruction leaves out.
        let {cr0, cr3, gdtr, idtr, cycles} = cpu;
        try {
            while (runsWhole(cpu) && !cpu.halted && store.completed < limit && !store.paused &&
                !(interruptPending && (cpu.eflags & INTERRUPT_FLAG) && !cpu._interruptShadow)) {
                blocked = true;
                if (cpu.eflags & TRACE_FLAG || cpu._debugRegisters[7] & BREAKPOINT_ENABLES) break;
                const code = cpu.segmentCaches[1], {eip} = cpu;
                if (!code.present || code.null || code.expandDown || eip > code.limit) break;
                const linear = (code.base + eip) >>> 0;
                if (linear >>> 12 !== codePage) {
                    this.#locking = false;
                    this.#writeCount = this.#cycles = 0;
                    codeBase = (cpu._translate(linear) & 0xfffff000) >>> 0;
                    codePage = linear >>> 12;
                    if (this.#walked >= 0) store.completed += codeWalk = this.#cycles;
                }
                const address = codeBase + (linear & 0xfff);
                let entry = fetched[address & (FETCHED_ENTRIES - 1)];
                if (entry === null || entry.address !== address || entry.default32 !== code.default32 ||
                    entry.firstStamp !== stamps[stampOf(address)] ||
                    entry.lastStamp !== stamps[stampOf(address + entry.length - 1)]) {
                    if (entry === null) entry = fetched[address & (FETCHED_ENTRIES - 1)] = unfetched();
                    if (!fetchWhole(entry, store, address, Math.min(MAX_INSTRUCTION_BYTES, 0x1000 - (address & 0xfff)),
                        code.default32)) break;
                }
                if ((!entry.whole && entry.plan === null) || entry.length - 1 > code.limit - eip ||
                    entry.length > 0x1000 - (address & 0xfff)) break;
                // No decoded instruction changes the state tested so far, so the next
                // one only needs its bytes and its room.
                if (entry.plan !== null && !(cpu.eflags & RESUME_FLAG) && !cpu._interruptShadow &&
                    !cpu._nmiShadow && !cpu._debugShadow && !cpu._debugArmed && !cpu._debugEvents) {
                    const {base, limit: codeLimit, default32} = code;
                    let {completed} = store, at = address, ran = false;
                    this.#writeCount = 0;
                    this.#locking = false;
                    while (completed + entry.length + FLAT_CYCLES <= limit) {
                        this.#cycles = 0;
                        // A port access needs its place in the batch.
                        store.completed = completed + entry.length;
                        if (!runFlat(entry.plan, cpu, this)) {
                            if (!codeWalk) this.#forgetWalk();
                            break;
                        }
                        ran = true;
                        cpu.cycles++;
                        cpu._instructionBytes = entry.length;
                        length = this.#cycles ? 0 : entry.length;
                        operandKind = this.#lastKind;
                        operandAddress = this.#lastAddress;
                        operandWidth = this.#lastWidth;
                        codeAddress = at;
                        completed += entry.length + this.#cycles;
                        if (this.#walked >= 0) {
                            // The page may have taken the place of the code's.
                            this.#keepWalk();
                            codePage = -1;
                            codeWalk = 0;
                            break;
                        }
                        const next = cpu.eip, nextLinear = (base + next) >>> 0;
                        if (nextLinear >>> 12 !== codePage || store.paused || next === 0) break;
                        at = codeBase + (nextLinear & 0xfff);
                        entry = fetched[at & (FETCHED_ENTRIES - 1)];
                        // The bytes of every plan lie in one page.
                        if (entry === null || entry.plan === null || entry.address !== at ||
                            entry.default32 !== default32 || next + entry.length - 1 > codeLimit ||
                            entry.firstStamp !== stamps[stampOf(at)] ||
                            entry.lastStamp !== stamps[stampOf(at + entry.length - 1)]) break;
                    }
                    store.completed = completed;
                    if (ran) {
                        blocked = false;
                        retired = true;
                        continue;
                    }
                }
                if (!entry.whole) break;
                codePage = -1;
                staged.bytes = entry.bytes;
                staged.count = entry.length;
                this.#locking = entry.locks;
                this.#writeCount = this.#cycles = 0;
                const generation = this.#generation, softwareInterrupts = this.#softwareInterrupts;
                ({cr0, cr3, gdtr, idtr, cycles} = cpu);
                let done = false;
                try {
                    cpu.step();
                    // The ordinary path reports an empty vector at the instruction which met it.
                    done = (cpu.eip !== 0 || cpu.cs !== 0) && store.completed + entry.length + this.#cycles <= limit;
                } catch (error) {
                    if (error !== BLOCKED && !(error instanceof I80386Fault) && !(error instanceof UnsupportedI80386)) throw error;
                }
                if (!done) {
                    cpu._restoreInstruction(cpu._instructionStart);
                    Object.assign(cpu, {cr0, cr3, gdtr, idtr, cycles});
                    this.#generation = generation;
                    this.#softwareInterrupts = softwareInterrupts;
                    break;
                }
                for (let i = 0; i < this.#writeCount; i++) {
                    const {address, width, value} = this.#writes[i];
                    store.write(address, width, value);
                }
                if (generation !== this.#generation || this.#walked >= 0) this.#keepWalk();
                codeWalk = 0;
                blocked = false;
                retired = true;
                length = this.#cycles ? 0 : entry.length;
                operandKind = this.#lastKind;
                operandAddress = this.#lastAddress;
                operandWidth = this.#lastWidth;
                codeAddress = address;
                store.completed += entry.length + this.#cycles;
                if (this.#cycles && this.#locking) store.lockedAt = store.completed;
            }
        } catch (error) {
            if (error !== BLOCKED) throw error;
        } finally {
            this.active = this.#whole = false;
            staged.bytes = bytes;
            this.#forgetWalk();
            store.completed -= codeWalk;
        }
        if (retired) {
            last.kind = length ? 'code-read' : operandKind;
            last.address = length ? codeAddress + length - 1 : operandAddress;
            last.width = length ? 1 : operandWidth;
            // Reading memory back gives the value which the last transfer left on the bus.
            last.value = last.kind.startsWith('io') ? this.#portValue : store.readBack(last.kind, last.address, last.width);
        }
        // Without progress the caller has to go on in another way.
        return blocked || !retired;
    }

    /**
     * The page of an address which the TLB does not hold, from two reads of the
     * tables, or undefined where the ordinary path has to look: for a fault, for
     * bits to set in the tables and for the second miss of an instruction, as a
     * plan may ask for its pages in another order than the core.
     */
    #walk(linear, write, user) {
        const store = this.#store, key = this.#generation * 0x100000 + (linear >>> 12);
        if (this.#walked >= 0 || this.#writeCount || this.#locking || this.#tlb.has(key) ||
            store.completed + this.#cycles + 2 + FLAT_CYCLES > this.#limit) return undefined;
        const pde = store.read(((this.#cpu.cr3 & 0xfffff000) + ((linear >>> 20) & 0xffc)) >>> 0, 4);
        if (pde < 0 || (pde & (PAGE_PRESENT | PAGE_ACCESSED)) !== (PAGE_PRESENT | PAGE_ACCESSED)) return undefined;
        const table = ((pde & 0xfffff000) + ((linear >>> 10) & 0xffc)) >>> 0, pte = store.read(table, 4);
        const bits = PAGE_PRESENT | PAGE_ACCESSED | (write ? PAGE_DIRTY : 0), rights = pde & pte;
        if (pte < 0 || (pte & bits) !== bits ||
            (user && (!(rights & PAGE_USER) || (write && !(rights & PAGE_WRITABLE))))) return undefined;
        const page = {
            base: (pte & 0xfffff000) >>> 0, user: !!(rights & PAGE_USER), writable: !!(rights & PAGE_WRITABLE), dirty: !!(pte & PAGE_DIRTY)
        };
        this.#tlb.set(key, page);
        this.#walked = key;
        this.#cycles += 2;
        this.#lastKind = 'memory-read';
        this.#lastAddress = table;
        this.#lastWidth = 4;
        return page;
    }

    /** The instruction has ended, and with it the walk. */
    #keepWalk() {
        this.#walked = -1;
        this.#trimTLB();
    }

    /** The instruction starts again on another path. */
    #forgetWalk() {
        if (this.#walked >= 0) this.#tlb.delete(this.#walked);
        this.#walked = -1;
    }

    /** The physical address of an operand inside one page, or -1. */
    #flatTranslation(linear, bytes, write) {
        const cpu = this.#cpu;
        // The core reads and writes across a page in single bytes.
        if ((linear & 0xfff) + bytes > 0x1000) return -1;
        if (!(cpu.cr0 & 0x80000000)) return linear;
        const user = cpu.currentPrivilegeLevel === 3;
        const page = this.#tlb.get(this.#generation * 0x100000 + (linear >>> 12)) ?? this.#walk(linear, write, user);
        if (page === undefined || (write && !page.dirty) ||
            (user && !(page.user && (!write || page.writable)))) return -1;
        return (page.base | (linear & 0xfff)) >>> 0;
    }

    /** The operand of a decoded instruction, or -1. */
    readFlat(linear, bytes) {
        const address = this.#flatTranslation(linear, bytes, false);
        if (address < 0) return -1;
        const store = this.#store, first = laneWidth(address, bytes);
        let value = store.read(address, first);
        if (value < 0) return -1;
        this.#lastAddress = address;
        this.#lastWidth = first;
        if (first !== bytes) {
            const rest = store.read(address + first, bytes - first);
            if (rest < 0) return -1;
            value += rest * 2 ** (8 * first);
            this.#lastAddress = address + first;
            this.#lastWidth = bytes - first;
            this.#cycles++;
        }
        this.#cycles++;
        this.#lastKind = 'memory-read';
        return value;
    }

    /** Whether `writeFlat` can put its value here. */
    reserveFlat(linear, bytes) {
        const address = this.#flatTranslation(linear, bytes, true);
        if (address < 0 || !this.#store.canWrite(address) || !this.#store.canWrite(address + bytes - 1)) return false;
        this.#flatAddress = address;
        this.#flatBytes = bytes;
        return true;
    }

    writeFlat(value) {
        const address = this.#flatAddress, bytes = this.#flatBytes, first = laneWidth(address, bytes);
        this.#writeLane(address, first, value);
        if (first !== bytes) this.#writeLane(address + first, bytes - first, value >>> (8 * first));
    }

    /** A port which the store answers in one cycle, or -1. */
    readPort(port, bytes) {
        // The core may use the port before it looks for the page.
        if (this.#walked >= 0) return -1;
        const value = bytes === 1 || port === this.wordPort ? this.#store.pollPort(port, bytes, this.#cycles) : -1;
        if (value >= 0) this.#notePort('io-read', port, bytes, value);
        return value;
    }

    /** Whether the store has taken a value for this port in one cycle. */
    writePort(port, bytes, value) {
        if (this.#walked >= 0 || (bytes !== 1 && port !== this.wordPort) || !this.#store.sendPort(port, value, bytes, this.#cycles)) return false;
        this.#notePort('io-write', port, bytes, value);
        return true;
    }

    #notePort(kind, port, bytes, value) {
        this.#cycles++;
        this.#lastKind = kind;
        this.#lastAddress = port;
        this.#lastWidth = bytes;
        this.#portValue = value;
    }

    #writeLane(address, width, value) {
        this.#store.write(address, width, width === 4 ? value >>> 0 : value & ((1 << (8 * width)) - 1));
        this.#cycles++;
        this.#lastKind = 'memory-write';
        this.#lastAddress = address;
        this.#lastWidth = width;
    }

    #wholeRead(address, width) {
        address >>>= 0;
        for (let i = 0; i < this.#writeCount; i++) {
            const write = this.#writes[i];
            if (address < write.address + write.width && write.address < address + width) throw BLOCKED;
        }
        // What a VGA gives depends on the writes before.
        if (this.#writeCount && this.#store.answersFromPicture(address)) throw BLOCKED;
        const first = laneWidth(address, width);
        const value = this.#store.read(address, first);
        if (value < 0) throw BLOCKED;
        this.#cycles++;
        this.#lastKind = 'memory-read';
        this.#lastAddress = address;
        this.#lastWidth = first;
        if (first === width) return value;
        return value + this.#wholeRead(address + first, width - first) * 2 ** (8 * first);
    }

    #wholeWrite(address, width, value) {
        address >>>= 0;
        if (this.#writeCount === this.#writes.length || !this.#store.canWrite(address)) throw BLOCKED;
        const first = laneWidth(address, width), write = this.#writes[this.#writeCount++];
        write.address = address;
        write.width = first;
        write.value = first === 4 ? value : value & ((1 << (8 * first)) - 1);
        this.#cycles++;
        this.#lastKind = 'memory-write';
        this.#lastAddress = address;
        this.#lastWidth = first;
        if (first !== width) this.#wholeWrite(address + first, width - first, value >>> (8 * first));
    }

    /** Fetch the whole instruction before its operands, as the prefetch unit would. */
    #fetchInstruction() {
        const cpu = this.#cpu, staged = this.#staged;
        this.#cursor = 0;
        this.#locking = false;
        const {default32} = cpu.segmentCaches[1];
        try {
            while (staged.count < Math.min(MAX_INSTRUCTION_BYTES,
                i80386InstructionLength(staged.bytes, staged.count, default32))) {
                this.#fetchByte(cpu._translate(cpu._linear(1, (cpu.eip + staged.count) >>> 0)));
            }
        } catch (error) {
            if (!(error instanceof I80386Fault)) throw error;
            // The core reports it if execution gets that far.
            cpu.cr2 = this.#core.cr2;
            this.#log.length = this.#issued = 0;
        }
        this.#fetching = false;
    }

    #fetchByte(address) {
        const index = this.#staged.count;
        this.#append('code-read', address, 1);
        this.#settle();
        return this.#staged.bytes[index];
    }

    /** The core's own fetch, for a byte which has not been staged. */
    fetch(address) {
        if (this.#whole) throw BLOCKED;
        const index = this.#cpu._instructionBytes;
        return index < this.#staged.count ? this.#staged.bytes[index] : this.#fetchByte(address);
    }

    read(address, width) {
        return this.#whole ? this.#wholeRead(address, width) : this.#input('memory-read', address, width);
    }

    write(address, width, value) {
        if (this.#whole) this.#wholeWrite(address, width, value);
        else this.#output('memory-write', address, width, value);
    }

    /** The levels of BUSY#, ERROR# and PEREQ once the awaited one is there. */
    levels(kind) {
        if (this.#whole) throw BLOCKED;
        return this.#input(kind, 0, 1, false);
    }

    // The devices sit on an 8-bit bus: a wider port access is ordered bytes,
    // except for the words at `wordPort`.
    inPort(address, width) {
        if (this.#whole) throw BLOCKED;
        return this.#input('io-read', address, width >>> 3);
    }

    outPort(address, value, width) {
        if (this.#whole) throw BLOCKED;
        this.#output('io-write', address, width >>> 3, value);
    }

    /** Push order: the last value of a frame has the highest address. */
    writeFrame(physical, bytes, values) {
        for (let index = values.length - 1; index >= 0; index--) {
            const first = index * bytes, start = physical[first];
            const value = bytes === 4 ? values[index] >>> 0 : values[index] & 0xffff;
            if (physical[first + bytes - 1] === start + bytes - 1) this.write(start, bytes, value);
            else for (let i = 0; i < bytes; i++) this.write(physical[first + i], 1, (value >>> (8 * i)) & 255);
        }
        return true;
    }

    #append(kind, address, width, value = 0, locked = false) {
        const entry = {kind, address: address >>> 0, width, value, done: 0, locked, reading: false, bits: 0};
        this.#log.push(entry);
        return entry;
    }

    #settle() { if (!this.#drain()) throw BLOCKED; }

    #recorded(kind, address, width) {
        const entry = this.#log[this.#cursor++];
        if (entry.kind !== kind || entry.address !== address >>> 0 || entry.width !== width) {
            throw new CircuitFault('BOOT_OPERAND_MISMATCH', 'core changed a completed transfer');
        }
        return entry;
    }

    #input(kind, address, width, locked = this.#locking) {
        if (this.#cursor < this.#log.length) return this.#recorded(kind, address, width).value;
        const entry = this.#append(kind, address, width, 0, locked);
        this.#cursor++;
        this.#settle();
        return entry.value;
    }

    #output(kind, address, width, value) {
        if (this.#cursor < this.#log.length) {
            if (this.#recorded(kind, address, width).value !== value) {
                throw new CircuitFault('BOOT_OPERAND_MISMATCH', 'core changed a completed write');
            }
            return;
        }
        this.#append(kind, address, width, value, this.#locking);
        this.#cursor++;
    }

    #translate(linear, options) {
        linear >>>= 0;
        const cpu = this.#cpu;
        const write = options?.write === true;
        const user = options?.supervisor !== true && cpu.currentPrivilegeLevel === 3;
        const key = this.#generation * 0x100000 + (linear >>> 12);
        const cached = this.#tlb.get(key);
        // Anything else walks the tables, which also reports the fault.
        if (cached !== undefined && (!write || cached.dirty) &&
            (!user || (cached.user && (!write || cached.writable)))) {
            return (cached.base | (linear & 0xfff)) >>> 0;
        }
        if (this.#whole) {
            const page = this.#walk(linear, write, user);
            if (page === undefined) throw BLOCKED;
            return (page.base | (linear & 0xfff)) >>> 0;
        }
        const start = this.#cursor;
        // A walk inside a locked operand sequence must not release the bus.
        const locked = this.#locking && start > 0 && this.#log[start - 1].locked;
        const directory = ((cpu.cr3 & 0xfffff000) + ((linear >>> 20) & 0xffc)) >>> 0;
        const pde = this.#input('memory-read', directory, 4, locked);
        if (!(pde & PAGE_PRESENT)) cpu._pageFault(linear, write, user, false);
        if (!(pde & PAGE_ACCESSED)) this.#updatePageEntry(directory, PAGE_ACCESSED);
        const table = ((pde & 0xfffff000) + ((linear >>> 10) & 0xffc)) >>> 0;
        const pte = this.#input('memory-read', table, 4, locked);
        if (!(pte & PAGE_PRESENT)) cpu._pageFault(linear, write, user, false);
        const rights = pde & pte;
        if (user && (!(rights & PAGE_USER) || (write && !(rights & PAGE_WRITABLE)))) {
            cpu._pageFault(linear, write, user, true);
        }
        const bits = PAGE_ACCESSED | (write ? PAGE_DIRTY : 0);
        if ((pte & bits) !== bits) this.#updatePageEntry(table, bits);
        // From here the TLB answers, so a replay does not walk again.
        this.#log.splice(start, this.#cursor - start);
        this.#issued -= this.#cursor - start;
        this.#cursor = start;
        const base = (pte & 0xfffff000) >>> 0;
        this.#tlb.delete(key);
        this.#tlb.set(key, {
            base, user: !!(rights & PAGE_USER), writable: !!(rights & PAGE_WRITABLE), dirty: !!((pte | bits) & PAGE_DIRTY)
        });
        return (base | (linear & 0xfff)) >>> 0;
    }

    /** A locked read-modify-write which completes before the walk continues. */
    #updatePageEntry(address, bits) {
        if (this.#cursor < this.#log.length) {
            this.#recorded('page-update', address, 4);
            return;
        }
        const entry = this.#append('page-update', address, 4, 0, true);
        entry.bits = bits;
        entry.reading = true;
        this.#cursor++;
        this.#settle();
    }
}
