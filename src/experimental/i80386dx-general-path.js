import {CircuitFault} from './digital-circuit.js';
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
 */

const MAX_INSTRUCTION_BYTES = 15;
// The 80386 TLB holds 32 pages.
const TLB_ENTRIES = 32;
const PAGE_PRESENT = 1, PAGE_WRITABLE = 2, PAGE_USER = 4, PAGE_ACCESSED = 0x20, PAGE_DIRTY = 0x40;

// Thrown through the core, which only catches its own faults.
const BLOCKED = Object.freeze({name: 'blocked'});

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
    #software = false;
    #store = null;
    #limit = 0;
    #transfer = {kind: null, address: 0, width: 0, value: 0, locked: false};
    // Pages by address-space generation, so that a replay before a CR3 load
    // still finds the pages of the old address space.
    #tlb = new Map();
    #generation = 0;

    /** Take over the core's translation and its count of delivered interrupts. */
    attach(cpu, staged) {
        this.#cpu = cpu;
        this.#staged = staged;
        cpu._translate = (linear, options) => (cpu.cr0 & 0x80000000) ? this.#translate(linear, options) : linear >>> 0;
        cpu.invalidateTranslationCache = () => { this.#generation++; };
        cpu._deliver = (vector, returnEip, errorCode, options) => {
            this.#locking = false;
            ExperimentalI80386.prototype._deliver.call(cpu, vector, returnEip, errorCode, options);
            if (options?.software) this.#software = true;
        };
    }

    /** An operation has started and has not retired. */
    get busy() { return this.#busy; }
    /** The core is executing for this path, so its accesses belong here. */
    active = false;
    get enteredSoftwareInterrupt() { return this.#software; }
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
    runOn(store, limit) {
        this.#store = store;
        this.#limit = limit;
    }

    /** Continue with the store; true once the operation has retired. */
    advance() {
        return this.#drain() && this.#run();
    }

    /** The bus cycle which the operation waits for. */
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
        const transfer = this.#transfer;
        const {address, width} = entry;
        const updating = entry.kind === 'page-update';
        transfer.kind = updating ? (entry.reading ? 'memory-read' : 'memory-write') : entry.kind;
        const port = entry.kind === 'io-read' || entry.kind === 'io-write';
        transfer.address = port ? (address + done) & 0xffff : (address + done) >>> 0;
        transfer.width = port ? 1 : laneWidth(transfer.address, width - done);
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
            if (store === null || store.completed >= this.#limit || store.paused) return false;
            const {kind, address, width, value, locked} = this.request;
            if (locked) return false;
            let result = value;
            if (kind === 'io-read') result = store.pollPort(address);
            else if (kind === 'io-write') {
                if (!store.sendPort(address, value)) return false;
            } else if (kind === 'memory-write') {
                if (!store.write(address, width, value)) return false;
            } else result = store.read(address, width);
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
        this.#software = false;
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
        for (const key of this.#tlb.keys()) {
            if (this.#tlb.size <= TLB_ENTRIES && key >= this.#generation * 0x100000) break;
            this.#tlb.delete(key);
        }
        if (this.#generation && !this.#tlb.size) this.#generation = 0;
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
        const index = this.#cpu._instructionBytes;
        return index < this.#staged.count ? this.#staged.bytes[index] : this.#fetchByte(address);
    }

    read(address, width) { return this.#input('memory-read', address, width); }
    write(address, width, value) { this.#output('memory-write', address, width, value); }
    // The devices sit on an 8-bit bus: a wider port access is ordered bytes.
    inPort(address, width) { return this.#input('io-read', address, width >>> 3); }
    outPort(address, value, width) { this.#output('io-write', address, width >>> 3, value); }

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
