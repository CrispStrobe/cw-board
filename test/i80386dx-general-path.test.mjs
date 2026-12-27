import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ExperimentalI80386} from '../src/experimental/i80386.js';
import {I80386DXBootCPU} from '../src/experimental/i80386dx-boot-cpu.js';
import {createDecodedInstructions, STAMP_LINES, stampOf} from '../src/experimental/i80386dx-direct-instructions.js';
import {createFetchedInstructions, i80386InstructionLength} from '../src/experimental/i80386dx-general-path.js';
import {bitPins, readBits} from '../src/experimental/digital-circuit.js';

const ADDRESS = bitPins('a', 32).slice(2);
const DATA = bitPins('d', 32);
const MEMORY_BYTES = 0x100000;
const GDT = 0x1000, IDT = 0x2000, TSS = 0x3000, SECOND_TSS = 0x3fc0, LDT = 0x4800, HANDLERS = 0x5000;
const CODE = 0x10000, DATA_BASE = 0x20000, STACK = 0x30000, PAGES = 0x80000;
const CODE_PAGES = PAGES + 0x1000 + (CODE >>> 10);
const SELECTORS = {code16: 0x08, code32: 0x10, data: 0x18, userCode: 0x20, userData: 0x28, tss: 0x30, tss2: 0x38, ldt: 0x40,
    callGate: 0x48, taskGate: 0x50, conforming: 0x58, absent: 0x60, small: 0x68, down: 0x70};

function random(seed) {
    return (limit = 0x100000000) => {
        seed = (seed + 0x6d2b79f5) >>> 0;
        let value = Math.imul(seed ^ (seed >>> 15), seed | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) % limit;
    };
}

const memoryAt = bytes => ({
    bytes,
    read: address => bytes[address & (MEMORY_BYTES - 1)],
    write: (address, value) => { bytes[address & (MEMORY_BYTES - 1)] = value; }
});
const inputByte = port => (port * 37 + 11) & 0xff;

/** The bare core, with the memory accesses and port bytes it makes. */
function bareCore(bytes) {
    const memory = memoryAt(bytes), ports = [], written = new Set();
    const cpu = new ExperimentalI80386({
        read: memory.read,
        write: (address, value) => {
            written.add(address & (MEMORY_BYTES - 1));
            memory.write(address, value);
        },
        inPort: (port, width) => {
            let value = 0;
            for (let i = 0; i < width / 8; i++) {
                ports.push(['io-read', (port + i) & 0xffff, inputByte(port + i)]);
                value += inputByte(port + i) * 2 ** (8 * i);
            }
            return value;
        },
        outPort: (port, value, width) => {
            for (let i = 0; i < width / 8; i++) ports.push(['io-write', (port + i) & 0xffff, (value >>> (8 * i)) & 255]);
        }
    }, {hardwareReset: true, cpuProfile: 'strict386', deliverFaults: true});
    return {cpu, ports, written, memory: bytes};
}

/** The wired CPU against memory on its pins, or partly through a direct store. */
function wiredCPU(bytes, {direct = null, waits = () => 0, options = {}} = {}) {
    const memory = memoryAt(bytes), transfers = [], cycles = [], ports = [], written = new Set();
    const cpu = new I80386DXBootCPU({enabled: true, hold: true, ...options});
    const pins = {reset: 0, ready_n: 0, bs16_n: 1, hold: 0, nmi: 0, intr: 0};
    let drives = {}, wait = 0, lockedCycles = 0;
    const word = address => {
        let value = 0;
        for (let i = 0; i < 4; i++) value += memory.read(address + i) * 2 ** (8 * i);
        return value;
    };
    const read = pin => {
        if (pin in pins) return pins[pin];
        const address = readBits(ADDRESS, name => drives[name]) * 4;
        let value;
        if (drives.m_io === 0 && drives.d_c === 0) value = pins.vector ?? 0;
        else if (drives.m_io === 0) {
            const lane = ['be0_n', 'be1_n', 'be2_n', 'be3_n'].findIndex(name => drives[name] === 0);
            value = inputByte(address + lane) * 2 ** (8 * lane);
        } else value = word(address);
        return Math.floor(value / 2 ** Number(pin.slice(1))) & 1;
    };
    const note = ({kind, address, width, value}) => {
        transfers.push({kind, address, width});
        if (kind.startsWith('io')) ports.push([kind, address, value]);
        if (kind === 'memory-write') for (let i = 0; i < width; i++) {
            written.add((address + i) & (MEMORY_BYTES - 1));
            memory.write(address + i, (value >>> (8 * i)) & 255);
            store.stamps[stampOf(address + i)]++;
        }
    };
    const phase = () => {
        drives = cpu.beginPhase(read);
        if (drives.lock_n === 0) lockedCycles++;
        pins.ready_n = Number(wait > 0);
        const writing = drives.w_r === 1;
        const data = writing ? readBits(DATA, name => drives[name] === 'Z' ? 0 : drives[name]) : 0;
        const {lock_n: lockLevel} = drives, result = cpu.endPhase(read);
        if (wait) wait--;
        else if (drives.ads_n === 0) wait = 2 * waits();
        if (!result) return;
        if (result.kind.endsWith('write')) {
            result.value = Math.floor(data / 2 ** (8 * (result.address & 3))) % 2 ** (8 * result.width);
        }
        note(result);
        const {kind, address, width, value} = result;
        cycles.push({kind, address, width, value, locked: lockLevel === 0});
    };
    const store = {
        completed: 0, lockedAt: 0, paused: false, last: {}, ramBytes: 0, interruptLevel: 0,
        stamps: new Int32Array(STAMP_LINES), decoded: createDecodedInstructions(), fetched: createFetchedInstructions(),
        begin() { this.completed = this.lockedAt = 0; },
        peekCode: () => -1,
        readCode(address) { return this.read(address, 1); },
        readBack(kind, address, width) { return this.read(address, width); },
        answersFromPicture: () => false,
        canWrite: address => direct(address),
        read(address, width) {
            if (!direct(address)) return -1;
            let value = 0;
            for (let i = 0; i < width; i++) value += memory.read(address + i) * 2 ** (8 * i);
            transfers.push({kind: 'read', address, width});
            return value;
        },
        write(address, width, value) {
            if (!direct(address)) return false;
            note({kind: 'memory-write', address, width, value});
            return true;
        },
        pollPort(port) {
            const value = direct(port) ? inputByte(port) : -1;
            if (value >= 0) note({kind: 'io-read', address: port, width: 1, value});
            return value;
        },
        sendPort(port, value) {
            if (!direct(port)) return false;
            note({kind: 'io-write', address: port, width: 1, value});
            return true;
        }
    };
    // HOLD keeps the CPU from fetching before a caller loads its own state.
    pins.reset = pins.hold = 1;
    phase();
    pins.reset = 0;
    for (let i = 0; i < 4; i++) phase();
    pins.hold = 0;
    phase();
    phase();
    assert.equal(cpu.canCheckpoint, true);
    return {
        cpu, memory: bytes, pins, phase, store, transfers, cycles, ports, written, get lockedCycles() { return lockedCycles; },
        step(limit = 100000) {
            const {retired, status} = cpu.snapshot();
            let started = false;
            for (let count = 0; count < limit; count++) {
                store.begin();
                // One cycle at a time, to stop at the end of the instruction.
                if (direct) cpu.runMemoryCycles(1, 0, store);
                if (!store.completed) phase();
                if (!cpu.canCheckpoint) started = true;
                else if (started || cpu.snapshot().retired !== retired || cpu.snapshot().status !== status) return;
            }
            assert.fail('the instruction did not finish');
        }
    };
}

const descriptor = (base, limit, access, flags = 0) => [
    limit & 255, (limit >>> 8) & 255, base & 255, (base >>> 8) & 255, (base >>> 16) & 255,
    access, (flags << 4) | ((limit >>> 16) & 15), base >>> 24
];
const gate = (selector, offset, access, words = 0) => [
    offset & 255, (offset >>> 8) & 255, selector & 255, selector >>> 8, words, access, (offset >>> 16) & 255, offset >>> 24
];

function putWord(bytes, address, value, size = 4) {
    for (let i = 0; i < size; i++) bytes[address + i] = (value >>> (8 * i)) & 255;
}

/** Descriptor tables, tasks, handlers and page tables around random data. */
function systemImage(next) {
    const bytes = new Uint8Array(MEMORY_BYTES);
    for (let address = DATA_BASE - 0x100; address < DATA_BASE + 0x10100; address++) bytes[address] = next(256);
    for (let address = STACK - 0x100; address < STACK + 0x10100; address++) bytes[address] = next(4) ? next(256) : 0;
    const entries = [
        [0, 0, 0], [CODE, 0xffff, 0x9a], [CODE, 0xfffff, 0x9a, 4], [DATA_BASE, 0xffff, 0x92, 4],
        [CODE, 0xfffff, 0xfa, 4], [DATA_BASE, 0x1ffff, 0xf2, 4], [TSS, 0x67 + 32, 0x89], [SECOND_TSS, 0x67, 0xe9],
        [LDT, 0x2f, 0x82], null, null, [CODE, 0xffff, 0x9e, 4], [DATA_BASE, 0xffff, 0x12], [DATA_BASE, 0x1f, 0x92],
        [DATA_BASE, 0x0fff, 0x96, 4]
    ];
    entries.forEach((entry, index) => { if (entry) bytes.set(descriptor(...entry), GDT + 8 * index); });
    bytes.set(gate(SELECTORS.code32, 0x9000, 0xec, 2), GDT + SELECTORS.callGate);
    bytes.set(gate(SELECTORS.tss2, 0, 0xe5), GDT + SELECTORS.taskGate);
    bytes.set(bytes.subarray(GDT, GDT + 0x30), LDT);
    for (let vector = 0; vector < 48; vector++) {
        const access = vector === 9 ? 0xe5 : vector === 10 ? 0x8e : vector % 5 === 4 ? 0xe6 : vector % 3 ? 0xee : 0xef;
        bytes.set(gate(vector === 9 ? SELECTORS.tss2 : access === 0xe6 ? SELECTORS.code16 : SELECTORS.code32,
            0x9000 + 16 * vector, access), IDT + 8 * vector);
        // The real-mode vector table is at zero.
        putWord(bytes, 4 * vector, (CODE << 12) | (0x9000 + 16 * vector));
    }
    for (let address = CODE + 0x9000; address < CODE + 0x9400; address++) bytes[address] = 0x90;
    putWord(bytes, TSS + 4, STACK - DATA_BASE + 0x8000);
    putWord(bytes, TSS + 8, SELECTORS.data);
    putWord(bytes, TSS + 0x66, 0x68, 2);
    for (const [offset, value] of [[4, 0x17000], [8, SELECTORS.data], [0x1c, PAGES], [0x20, 0x9100], [0x24, 2],
        [0x28, 1], [0x2c, 2], [0x30, 3], [0x34, 4], [0x38, 0x17800], [0x3c, 5], [0x40, 6], [0x44, 7],
        [0x48, SELECTORS.data], [0x4c, SELECTORS.code32], [0x50, SELECTORS.data], [0x54, SELECTORS.data], [0x64, 0x680000]]) {
        putWord(bytes, SECOND_TSS + offset, value);
    }
    // The first megabyte is identity-mapped, in part with restricted pages.
    for (let table = 0; table < 1024; table++) putWord(bytes, PAGES + 4 * table, table ? 0 : (PAGES + 0x1000) | 7);
    for (let page = 0; page < 256; page++) {
        const address = page << 12, ordinary = address < DATA_BASE + 0x1000 || address >= PAGES;
        const rights = ordinary ? 7 : [7, 7, 7, 7, 5, 3, 0x67, 0][next(8)];
        putWord(bytes, PAGES + 0x1000 + 4 * page, address | rights);
    }
    return bytes;
}

const cache = (base, limit, extra = {}) => ({
    base, limit, default32: false, present: true, code: false, expandDown: false, readable: true, writable: true,
    access: 0x93, address: 0, ...extra
});

function machineState(template, mode, next) {
    const state = structuredClone(template), {instruction} = state;
    const near = () => [next(0x40), 0x800 + next(0x100), 0xffc + next(8), 0xfff8 + next(16), next()][next(5)];
    for (const name of ['eax', 'ecx', 'edx', 'ebx', 'ebp', 'esi', 'edi']) instruction[name] = near();
    if (next(2)) instruction.ecx = next(4);
    instruction.esp = 0x4000 + next(64) * (next(4) ? 2 : 1);
    instruction.eflags = 2 | (next() & 0xcd5) | (next(12) ? 0 : 0x100) | (next(2) ? 0x200 : 0);
    const real = selector => cache(selector << 4, 0xffff);
    if (mode === 'real' || mode === 'wideReal') {
        const segments = [DATA_BASE, CODE, STACK, DATA_BASE + 0x800, DATA_BASE, 0].map(base => base >>> 4);
        ['es', 'cs', 'ss', 'ds', 'fs', 'gs'].forEach((name, id) => {
            instruction[name] = segments[id];
            instruction.segmentCaches[id] = real(segments[id]);
        });
        if (!next(4)) instruction.segmentCaches[3].limit = 0x0fff;
        if (!next(6)) instruction.segmentCaches[2].limit = 0x4010;
        // A boot loader comes back from protected mode with the segments it had there.
        if (mode === 'wideReal') {
            for (const id of [0, 2, 3]) Object.assign(instruction.segmentCaches[id], {limit: 0xffffffff, default32: true});
            if (!next(8)) instruction.segmentCaches[1].default32 = true;
        }
        state.idtr = {base: 0, limit: next(8) ? 0x3ff : 0x1f};
    } else {
        const user = mode === 'user' || mode === 'virtual', wide = mode !== 'protected16';
        const data = user ? SELECTORS.userData | 3 : SELECTORS.data;
        const code = user ? SELECTORS.userCode | 3 : wide ? SELECTORS.code32 : SELECTORS.code16;
        for (const [id, name] of ['es', 'cs', 'ss', 'ds', 'fs', 'gs'].entries()) {
            instruction[name] = name === 'cs' ? code : data;
            instruction.segmentCaches[id] = cache(DATA_BASE, user ? 0x1ffff : 0xffff, {default32: true, access: user ? 0xf3 : 0x93});
        }
        instruction.segmentCaches[1] = cache(CODE, wide ? 0xfffff : 0xffff,
            {default32: wide, code: true, writable: false, access: user ? 0xfb : 0x9b});
        if (!next(8)) Object.assign(instruction.segmentCaches[3], {limit: 0x83f});
        if (mode === 'virtual') {
            instruction.eflags |= 0x20000 | (next(2) ? 0x3000 : 0);
            for (const [id, name] of ['es', 'cs', 'ss', 'ds', 'fs', 'gs'].entries()) {
                const base = name === 'cs' ? CODE : name === 'ss' ? STACK : DATA_BASE;
                instruction[name] = base >>> 4;
                instruction.segmentCaches[id] = {...real(base >>> 4), dpl: 3};
            }
        }
        state.cr0 = mode === 'paged' || user ? 0x80000001 : 1;
        state.cr3 = PAGES;
        state.gdtr = {base: GDT, limit: 0x7f};
        state.idtr = {base: IDT, limit: next(16) ? 48 * 8 - 1 : 0x3f};
        instruction.tr = {selector: SELECTORS.tss, base: TSS, limit: 0x87, present: true, type: 11, address: GDT + SELECTORS.tss, access: 0x8b};
        instruction.ldtr = {selector: SELECTORS.ldt, base: LDT, limit: 0x2f, present: true};
    }
    instruction.eip = 0x100 + next(8);
    if (!next(8)) instruction.eip = 0xff8 + next(8);
    return state;
}

const PREFIX_BYTES = [0x66, 0x67, 0x26, 0x2e, 0x36, 0x3e, 0x64, 0x65, 0xf2, 0xf3, 0xf0];
const SYSTEM_CODE = [[0xf4], [0xcd, 0x21], [0xcc], [0xcf], [0xcb], [0x9d], [0x9c], [0x60], [0x61], [0x0f, 0xa2], [0x0f, 0x20, 0xc0],
    [0x0f, 0x22, 0xd8], [0x0f, 0x22, 0xc0], [0x0f, 0x00, 0xd0], [0x0f, 0x00, 0xd8], [0x0f, 0x01, 0xf0], [0x8e, 0xd8], [0x8e, 0xd0],
    [0xea, 0, 0x90, 0, 0, SELECTORS.tss2, 0], [0x9a, 0, 0x90, 0, 0, SELECTORS.callGate, 0], [0xea, 0, 0x90, SELECTORS.taskGate, 0],
    [0x9a, 0, 0x90, 0, 0, SELECTORS.code32, 0], [0xcd, 9], [0xc8, 8, 0, 3], [0x1f], [0x07], [0x17], [0xf0, 0x87, 0x06]];

function randomCode(next) {
    const code = [];
    while (code.length < 40) {
        while (!next(4)) code.push(PREFIX_BYTES[next(PREFIX_BYTES.length)]);
        if (!next(5)) code.push(...SYSTEM_CODE[next(SYSTEM_CODE.length)]);
        else {
            if (!next(4)) code.push(0x0f);
            code.push(next(256), next(256));
            if (next(2)) code.push(next(256), next(256));
        }
    }
    return code;
}

const registersOf = state => {
    const {instruction, cycles, cr0, cr2, cr3, gdtr, idtr, shutdown} = state;
    return {...instruction, cycles, cr0, cr2, cr3, gdtr, idtr, shutdown, debugRegisters: [...instruction.debugRegisters]};
};
function loadBare(cpu, state) {
    const {instruction, cycles, cr0, cr2, cr3, cr4, gdtr, idtr, shutdown} = structuredClone(state);
    cpu._restoreInstruction(instruction);
    Object.assign(cpu, {cycles, cr0, cr2, cr3, cr4, gdtr, idtr, shutdown});
}
const bareRegisters = cpu => registersOf(structuredClone({
    instruction: cpu._snapshotInstruction(), cycles: cpu.cycles, cr0: cpu.cr0, cr2: cpu.cr2, cr3: cpu.cr3,
    gdtr: cpu.gdtr, idtr: cpu.idtr, shutdown: cpu.shutdown
}));

const TASK_JUMP = [0xea, 0, 0x90, 0, 0, SELECTORS.tss2, 0];
const DEBUG_CODE = [[0xf1], [0x0f, 0x23, 0xf8], [0x0f, 0x23, 0xc0], [0x0f, 0x21, 0xf0], [0x0f, 0x21, 0xe8], [0xf3, 0xa4], [0xf3, 0xab],
    [0xa5], [0x8e, 0xd0], [0x50], [0x58], [0x90], [0xcf],
    TASK_JUMP, [0xcd, 9]];

/** Breakpoints around the code, the operands and the stack, and a task which traps when it starts. */
function addBreakpoints(state, image, code, next) {
    const {instruction} = state;
    instruction.ebx = 0x800 + next(0x700);
    const base = id => instruction.segmentCaches[id].base;
    const near = () => (next(3) ? base(3) + instruction.ebx + next(24) : next(2) ? base(2) + instruction.esp - 8 + next(16) :
        base(1) + instruction.eip + next(24)) >>> 0;
    const registers = new Uint32Array([near(), near(), near(), near(), 0, 0, 0, 0]);
    for (let n = 0; n < 4; n++) {
        if (registers[n] >= CODE && registers[n] < CODE + 0x10000) registers[7] |= next(3) << (2 * n);
        else registers[7] |= next(4) << (2 * n) | [1, 3, 3, next(16)][next(4)] << (16 + 4 * n) | next(4) << (18 + 4 * n);
    }
    if (!next(6)) registers[7] |= 0x2000;
    instruction.debugRegisters = registers;
    if (next(2)) instruction.esi = instruction.edi = instruction.ebx + next(16);
    if (next(2)) image[SECOND_TSS + 0x64] = 1;
    for (let count = next(4); count > 0; count--) {
        const piece = DEBUG_CODE[next(DEBUG_CODE.length)];
        code.splice(next(16), piece.length, ...piece);
    }
    // Some runs start with a jump to the task which traps.
    if (!next(12)) {
        image[SECOND_TSS + 0x64] = 1;
        code.splice(0, TASK_JUMP.length, ...TASK_JUMP);
    }
}

/** Run random code on both CPUs; every retired instruction must leave the same machine. */
function compareWithBareCore(mode, seed, instructions = 8, stats = null, direct = seed % 3 ? null : address => (address & 0x1c) !== 0x14, breakpoints = false) {
    const next = random(seed), image = systemImage(next);
    const bare = bareCore(image.slice());
    const wired = wiredCPU(image.slice(), {direct, waits: seed % 5 ? undefined : () => seed % 4});
    const state = machineState(wired.cpu.saveState(), mode, next);
    // The page before DATA_BASE is present, so code crosses only good pages.
    const code = breakpoints && seed % 4 ? loopCode(next, state.instruction.segmentCaches[1].default32, mode) :
        randomCode(next);
    const start = CODE + state.instruction.eip;
    if (breakpoints) {
        addBreakpoints(state, image, code, next);
        for (const {memory} of [bare, wired]) memory[SECOND_TSS + 0x64] = image[SECOND_TSS + 0x64];
    }
    bare.memory.set(code, start);
    wired.memory.set(code, start);
    loadBare(bare.cpu, state);
    wired.cpu.restoreState(structuredClone(state));
    for (let count = 0; count < instructions; count++) {
        const {cs, eip} = bare.cpu;
        const at = `${mode} seed ${seed} instruction ${count} at ${cs.toString(16)}:${eip.toString(16)}`;
        if (bare.cpu.halted || bare.cpu.shutdown) break;
        let unsupported = null;
        try { bare.cpu.step(); } catch (error) { unsupported = error; }
        if (unsupported) {
            assert.throws(() => wired.step(), error => error.code === 'UNSUPPORTED_CPU_STATE' && error.message.includes(unsupported.message),
                `${at}: ${unsupported.stack}`);
            if (stats) stats.unsupported.add(unsupported.message);
            break;
        }
        wired.step();
        assert.deepEqual(registersOf(wired.cpu.saveState()), bareRegisters(bare.cpu), at);
        assert.deepEqual(wired.ports, bare.ports, at);
        for (const address of new Set([...bare.written, ...wired.written])) {
            // Prefetch can mark the next code page accessed although the
            // instruction ends in a fault before it.
            const prefetched = address >= CODE_PAGES && address < CODE_PAGES + 0x40 && !(address & 3) ? 0x20 : 0;
            assert.equal(wired.memory[address] | prefetched, bare.memory[address] | prefetched, `${at} memory ${address.toString(16)}`);
        }
        bare.written.clear();
        wired.written.clear();
        if (stats) stats.instructions++;
    }
    if (breakpoints) {
        const status = bare.cpu._debugRegisters[6];
        stats.reported |= status;
        stats.hits += Number((status & 15) !== 0);
    }
}

// Far calls to a return and flag changes. Without IOPL 3 many of them fault.
const VIRTUAL_CODE = [
    [0x0e, 0xe8, 2, 0, 0xeb, 1, 0xcb], [0x9c, 0x0e, 0xe8, 2, 0, 0xeb, 1, 0xcf], [0x9c, 0x9d], [0xfa], [0xfb], [0xfb, 0xfb],
    [0x9f, 0x9e], [0x33, 0xd2, 0xf7, 0xf3], [0xf7, 0xeb], [0x0e, 0x68, 0, 0, 0x5a, 0x5a], [0x6a, 0x12, 0x8f, 0x07], [0xff, 0x1f]
];

// Segment registers which keep their value, and LES of whatever lies at [BX].
const REAL_CODE = [[0x1e, 0x1f], [0x06, 0x07], [0x16, 0x17], [0x8c, 0xd8, 0x8e, 0xd8], [0x8c, 0xd0, 0x8e, 0xd0], [0xc4, 0x37]];

/** A loop of instructions which mostly end without a fault, around [BX] or [EBX]. */
function loopCode(next, wide, mode) {
    const user = mode === 'user' || mode === 'virtual';
    const code = [], pick = list => list[next(list.length)];
    const register = () => pick([0, 1, 2, 5, 6, 7]);
    const operand = reg => next(3) ? [(reg << 3) | (wide ? 3 : 7)] : [0x40 | (reg << 3) | (wide ? 3 : 7), next(16)];
    const near = opcode => [opcode, ...Array(wide ? 4 : 2).fill(0)];
    // Every task may use the first ports. A repetition is up to four transfers.
    const ports = () => [0xb2, next(0xf0), 0xb6, 0, ...pick([
        [pick([0xec, 0xed, 0xee, 0xef])], [pick([0x6c, 0x6d, 0x6e, 0x6f])],
        [...(wide ? [0xb9, next(5), 0, 0, 0] : [0xb9, next(5), 0]), pick([0xf2, 0xf3]), pick([0x6c, 0x6d, 0x6e, 0x6f])]
    ])];
    while (code.length < 80) {
        const reg = register();
        if (!next(10)) code.push(0xf0, ...pick([[0xff, ...operand(0)], [0x01, ...operand(reg)], [0x0f, 0xab, ...operand(reg)]]));
        else if (!user && !next(12)) code.push(0x0f, 0x20, 0xd8, 0x0f, 0x22, 0xd8);
        else if (mode === 'virtual' && !next(5)) code.push(...pick(VIRTUAL_CODE));
        else if (mode === 'wideReal' && !next(4)) code.push(...pick([...VIRTUAL_CODE, ...REAL_CODE]));
        else {
            if (!next(4)) code.push(0x66);
            code.push(...pick([
                [pick([0x00, 0x01, 0x03, 0x11, 0x23, 0x29, 0x33, 0x39, 0x88, 0x89, 0x8b]), ...operand(reg)],
                [0x87, ...operand(reg)], [0xff, ...operand(next(2))], [0x0f, 0xb6, ...operand(reg)], [0xff, ...operand(6)],
                [0x83, ...operand(next(8)), next(256)], [0xd1, ...operand(4)], [0x0f, 0xaf, ...operand(reg)], [0x50 + reg],
                [0x58 + reg], [0xa5], [0xab], [0xad], [user ? 0x98 : 0x9c], [user ? 0x99 : pick([0xfa, 0xfb])], [0xeb, 0], [0x74, 1, 0x90], [0xc8, 4, 0, 0], [0x90],
                [pick([0xe4, 0xe5, 0xe6, 0xe7]), next(0xf0)], ports()
            ]));
            if (!next(8)) code.push(...near(0xe8), 0x58 + reg);
        }
    }
    return [...code, 0xeb, 0x100 - code.length - 2];
}

/**
 * Run random code in batches beside a CPU which stays on its pins. After each
 * batch both have made the same cycles and hold the same machine.
 */
function compareBatches(mode, seed, stats, cycleLimit = 600, breakpoints = false) {
    const next = random(seed), image = systemImage(next);
    // The planned real-mode forms take code only from whole regions.
    const direct = seed % 3 || mode === 'real' ? () => true : address => (address & 0x1c) !== 0x14;
    const batched = wiredCPU(image.slice(), {direct}), pins = wiredCPU(image.slice());
    const state = machineState(batched.cpu.saveState(), mode, next);
    const looping = seed % 4 !== 0;
    const code = looping ? loopCode(next, state.instruction.segmentCaches[1].default32, mode) :
        randomCode(next);
    if (looping) {
        state.instruction.ebx = 0x800 + next(0x700);
        if (next(8)) state.instruction.eflags &= ~0x100;
        if (next(4)) state.instruction.esi = state.instruction.edi = 0x900;
    }
    if (breakpoints) addBreakpoints(state, image, code, next);
    for (const wired of [batched, pins]) {
        if (breakpoints) wired.memory[SECOND_TSS + 0x64] = image[SECOND_TSS + 0x64];
        wired.memory.set(code, CODE + state.instruction.eip);
        wired.cpu.restoreState(structuredClone(state));
    }
    const {store} = batched;
    const attempt = action => {
        try { action(); } catch (error) { return error; }
        return null;
    };
    let taken = 0, reported = null;
    for (let turn = 0; taken + batched.cycles.length < cycleLimit; turn++) {
        const at = `${mode} seed ${seed} turn ${turn}`, before = batched.cpu.snapshot();
        store.begin();
        const error = attempt(() => {
            batched.cpu.runMemoryCycles(1 + next(next(2) ? 12 : 90), 0, store);
            if (!store.completed) batched.phase();
        });
        if (error) {
            assert.equal(error.code, 'UNSUPPORTED_CPU_STATE', `${at}: ${error.stack}`);
            while (!reported && pins.cycles.length < cycleLimit + 200) reported = attempt(() => pins.step());
            assert.equal(reported?.message, error.message, at);
            return;
        }
        taken += store.completed;
        const total = taken + batched.cycles.length;
        while (!reported && pins.cycles.length < total) reported = attempt(() => pins.step());
        if (store.completed) {
            const {locked, ...cycle} = pins.cycles[total - 1];
            assert.deepEqual({...store.last}, cycle, at);
            assert.equal(store.lockedAt === store.completed, locked, at);
        }
        if (!batched.cpu.canCheckpoint) continue;
        assert.equal(pins.cycles.length, total, at);
        // The board closes the bus after a batch, which this store does not.
        assert.deepEqual({...batched.cpu.saveState(), bus: null}, {...pins.cpu.saveState(), bus: null}, at);
        assert.deepEqual(batched.cpu.snapshot(), pins.cpu.snapshot(), at);
        assert.deepEqual(batched.ports, pins.ports, at);
        for (const address of new Set([...batched.written, ...pins.written])) {
            assert.equal(batched.memory[address], pins.memory[address], `${at} memory ${address.toString(16)}`);
        }
        const {retired, status} = batched.cpu.snapshot();
        if (retired - before.retired > 1) stats.whole += retired - before.retired;
        stats.locked += Number(store.lockedAt > 0);
        if (status !== 'running') return;
    }
}

const MODES = ['real', 'wideReal', 'protected16', 'protected32', 'paged', 'user', 'virtual'];
const RUNS = Number(process.env.I80386DX_GENERAL_RUNS ?? 120);
for (const mode of (process.env.I80386DX_GENERAL_MODES?.split(',') ?? MODES)) {
    test(`${mode}: random code leaves the bare core and the wired CPU equal`, () => {
        const stats = {instructions: 0, unsupported: new Set()};
        for (let seed = 1; seed <= RUNS; seed++) compareWithBareCore(mode, seed, 8, stats);
        if (process.env.I80386DX_GENERAL_RUNS) console.log(mode, stats);
        assert.ok(stats.instructions > RUNS, `${stats.instructions} instructions`);
    });
}

for (const mode of MODES) {
    test(`${mode}: batches make the cycles of the pins and leave the same machine`, () => {
        const stats = {whole: 0, locked: 0};
        for (let seed = 1; seed <= RUNS; seed++) compareBatches(mode, seed, stats);
        if (process.env.I80386DX_GENERAL_RUNS) console.log(mode, stats);
        assert.ok(stats.whole > RUNS, `${stats.whole} instructions`);
        if (mode !== 'real') assert.ok(stats.locked > RUNS / 8, `${stats.locked} locked`);
    });
}

for (const mode of MODES) {
    test(`${mode}: breakpoints leave the bare core, the pins and batches equal`, () => {
        const stats = {instructions: 0, unsupported: new Set(), reported: 0, hits: 0, whole: 0, locked: 0};
        for (let seed = 1; seed <= RUNS; seed++) {
            compareWithBareCore(mode, seed, 8, stats, undefined, true);
            if (seed % 3 === 0) compareBatches(mode, seed, stats, 200, true);
        }
        if (process.env.I80386DX_GENERAL_RUNS) console.log(mode, stats);
        assert.equal(stats.reported & 15, 15);
        // The T bit of the second task; real and virtual 8086 mode cannot jump to it.
        if (mode === 'protected32' || mode === 'paged') assert.ok(stats.reported & 0x8000);
        assert.ok(stats.hits > RUNS / 10, `${stats.hits} runs with a breakpoint`);
    });
}

/** Both CPUs in one mode with this code at CS:0100. */
function pair(mode, code, {seed = 7, direct = null, options, change = () => {}} = {}) {
    const next = random(seed), image = systemImage(next);
    image.set(code, CODE + 0x100);
    const bare = bareCore(image.slice());
    const wired = wiredCPU(image.slice(), {direct, options});
    const state = machineState(wired.cpu.saveState(), mode, next);
    Object.assign(state.instruction, {eip: 0x100, eax: 0, ebx: 0x800, esp: 0x4000});
    state.instruction.eflags = (state.instruction.eflags & 0x23000) | 0x202;
    state.instruction.segmentCaches[3].limit = 0xffff;
    if (mode === 'real') state.instruction.segmentCaches[2].limit = 0xffff;
    state.idtr.limit = mode === 'real' ? 0x3ff : 48 * 8 - 1;
    change(state);
    loadBare(bare.cpu, state);
    wired.cpu.restoreState(structuredClone(state));
    const equal = () => {
        assert.deepEqual(registersOf(wired.cpu.saveState()), bareRegisters(bare.cpu));
        for (const address of new Set([...bare.written, ...wired.written])) {
            assert.equal(wired.memory[address], bare.memory[address], address.toString(16));
        }
    };
    return {bare, wired, equal};
}

test('the length decoder agrees with the bytes which the core fetches', () => {
    const next = random(386);
    for (const default32 of [false, true]) {
        let compared = 0;
        for (let count = 0; count < 40000; count++) {
            const code = randomCode(next).slice(0, 15);
            const bytes = new Uint8Array(0x10000);
            bytes.set(code, 0x100);
            let fetched = 0;
            const cpu = new ExperimentalI80386({
                read: address => bytes[address & 0xffff], write: () => {}, inPort: () => 0, outPort: () => {},
                fetch: address => {
                    fetched = Math.max(fetched, address - 0xff);
                    return bytes[address & 0xffff];
                }
            }, {cpuProfile: 'strict386'});
            cpu.segmentCaches[1].default32 = default32;
            cpu.eip = 0x100;
            assert.equal(cpu._linear(1, 0x100), 0x100);
            cpu.ecx = 1;
            cpu.esp = 0x8000;
            try { cpu.step(); } catch { continue; }
            let length = 1;
            while (i80386InstructionLength(code, length, default32) > length) length++;
            // A repeated string instruction can end before its last iteration.
            assert.equal(length, fetched, code.map(byte => byte.toString(16)).join(' '));
            compared++;
        }
        assert.ok(compared > 10000, `${compared} compared`);
    }
});

for (const mode of MODES) for (const direct of [null, () => true]) {
    const path = direct ? 'direct store' : 'pins';
    test(`${mode}: NMI and INTR enter the same handler as the bare core (${path})`, () => {
        for (const vector of [2, 0x20, 0x21, 0x24, 0x2b]) {
            const {bare, wired, equal} = pair(mode, [0x90, 0x90], {direct, options: {interrupts: true, nmi: true}});
            wired.store.acknowledgeInterrupt = () => {
                wired.store.interruptLevel = 0;
                return vector;
            };
            wired.pins.vector = vector;
            if (vector === 2) wired.pins.nmi = 1;
            else wired.pins.intr = 1;
            bare.cpu.deliverFaults = true;
            bare.cpu.interrupt(vector, {nmi: vector === 2});
            for (let phases = 0; wired.cpu.snapshot().interruptCount !== 1; phases++) {
                assert.ok(phases < 5000, 'no interrupt entry');
                wired.phase();
                if (wired.transfers.length) wired.pins.intr = 0;
            }
            while (!wired.cpu.canCheckpoint) wired.phase();
            equal();
            assert.equal(wired.cpu.snapshot().lastVector, vector);
        }
    });
}

test('LOCK# covers the read, the write and nothing after them', () => {
    // LOCK INC DWORD [BX] / XCHG [BX],AX / INC DWORD [BX]
    const {bare, wired, equal} = pair('real', [0xf0, 0x66, 0xff, 0x07, 0x87, 0x07, 0x66, 0xff, 0x07]);
    for (const locked of [true, true, false]) {
        const before = wired.lockedCycles, {length} = wired.transfers;
        bare.cpu.step();
        wired.step();
        equal();
        assert.deepEqual(wired.transfers.slice(length).filter(({kind}) => kind !== 'code-read').map(({kind}) => kind),
            ['memory-read', 'memory-write']);
        assert.equal(wired.lockedCycles > before, locked);
    }
});

test('a TLB entry survives a checkpoint and ends with a CR3 load', () => {
    // MOV EAX,[EBX] twice / MOV EAX,CR3 / MOV CR3,EAX / MOV EAX,[EBX]
    const code = [0x8b, 0x03, 0x8b, 0x03, 0x0f, 0x20, 0xd8, 0x0f, 0x22, 0xd8, 0x8b, 0x03];
    const {wired} = pair('paged', code);
    const walks = () => {
        const {length} = wired.transfers;
        wired.step();
        return wired.transfers.slice(length).filter(({address}) => address >= PAGES).length;
    };
    assert.equal(walks() > 0, true);
    wired.cpu.restoreState(wired.cpu.saveState());
    assert.deepEqual([walks(), walks(), walks()], [0, 0, 0]);
    assert.equal(walks() > 0, true);
});

test('an unusable IDT shuts the CPU down until RESET', () => {
    for (const direct of [null, () => true]) {
        const {bare, wired, equal} = pair('protected32', [0x0f, 0x0b], {direct, change: state => { state.idtr.limit = 0; }});
        bare.cpu.step();
        assert.equal(bare.cpu.shutdown, true);
        wired.step();
        equal();
        assert.equal(wired.cpu.snapshot().status, 'shutdown');
        const {length} = wired.transfers;
        for (let i = 0; i < 40; i++) wired.phase();
        assert.equal(wired.transfers.length, length);
        assert.equal(wired.cpu.haltedWithoutWake, true);
        wired.pins.reset = 1;
        wired.phase();
        wired.pins.reset = 0;
        for (let i = 0; i < 8; i++) wired.phase();
        assert.equal(wired.transfers[length].address, 0xfffffff0);
    }
});

test('a handler in a conforming segment keeps the privilege level', () => {
    for (const [mode, level] of [['protected32', 0], ['user', 3]]) {
        const {bare, wired, equal} = pair(mode, [0xcd, 0x30]);
        for (const {memory} of [bare, wired]) memory.set(gate(0x58, 0x9300, 0xee), IDT + 8 * 0x30);
        bare.cpu.idtr = {base: IDT, limit: 0x187};
        const state = wired.cpu.saveState();
        state.idtr = {base: IDT, limit: 0x187};
        wired.cpu.restoreState(state);
        bare.cpu.step();
        wired.step();
        equal();
        assert.equal(bare.cpu.cs, 0x58 | level);
        assert.equal(bare.cpu.eip, 0x9300);
    }
});

test('the test registers are refused by name', () => {
    const {wired} = pair('protected32', [0x0f, 0x24, 0xf0]);
    assert.throws(() => wired.step(), {code: 'UNSUPPORTED_CPU_STATE'});
});

test('batches run port instructions from their plans', () => {
    // in al,dx / out dx,al / in al,21h / out 21h,al / insb / outsb / dec cx / jnz
    const code = [0xec, 0xee, 0xe4, 0x21, 0xe6, 0x21, 0x6c, 0x6e, 0x49, 0x75, 0xf5, 0xf4];
    const {step} = ExperimentalI80386.prototype;
    for (const mode of ['protected16', 'protected32', 'paged', 'user', 'virtual']) {
        const {bare, wired, equal} = pair(mode, code, {direct: () => true, change: state => {
            Object.assign(state.instruction, {ecx: 20, edx: 0x61, esi: 0x800, edi: 0x900});
            state.instruction.eflags &= ~0x3400;
        }});
        const {cpu, store} = wired;
        for (let count = 0; count < 60; count++) wired.step();
        let steps = 0;
        ExperimentalI80386.prototype.step = function(...rest) {
            steps++;
            return step.apply(this, rest);
        };
        try {
            store.begin();
            cpu.runMemoryCycles(200, 0, store);
        } finally {
            ExperimentalI80386.prototype.step = step;
        }
        // The last instructions may lack the room for a plan.
        assert.ok(steps < 8, `${mode}: ${steps} steps`);
        assert.ok(store.completed > 190, `${mode}: ${store.completed} cycles`);
        wired.step();
        while (bare.cpu.cycles < cpu.saveState().cycles) bare.cpu.step();
        assert.deepEqual(wired.ports, bare.ports, mode);
        equal();
    }
});

test('batches walk the page tables for a missing page', () => {
    // mov eax,cr3 / mov cr3,eax / nop / mov eax,[ebx] / jmp
    const code = [0x0f, 0x20, 0xd8, 0x0f, 0x22, 0xd8, 0x90, 0x8b, 0x03, 0xeb, 0xf5];
    const {bare, wired, equal} = pair('paged', code, {direct: () => true});
    const {cpu, store} = wired, {step} = ExperimentalI80386.prototype;
    // The first round sets the accessed bits.
    for (let count = 0; count < 10; count++) wired.step();
    let steps = 0;
    ExperimentalI80386.prototype.step = function(...rest) {
        steps++;
        return step.apply(this, rest);
    };
    try {
        store.begin();
        cpu.runMemoryCycles(640, 0, store);
    } finally {
        ExperimentalI80386.prototype.step = step;
    }
    // Sixteen cycles a round, and only the two moves of CR3 need the core.
    assert.ok(store.completed > 600, `${store.completed} cycles`);
    assert.ok(steps < 90, `${steps} steps`);
    wired.step();
    while (bare.cpu.cycles < cpu.saveState().cycles) bare.cpu.step();
    equal();
});

// Virtual-8086 mode with IOPL 3 and a stack on a page without restrictions.
function ordinaryStack({instruction}) {
    instruction.ss = instruction.ds;
    instruction.segmentCaches[2] = {...instruction.segmentCaches[3]};
    instruction.esp = 0xf00;
    instruction.eflags |= 0x3000;
}

test('an interrupt waits for the instruction after STI and enters after POPF and IRET', () => {
    for (const [code, expected] of [
        [[0xfb, 0x40, 0x40, 0x40], 0x102], [[0xfb, 0xfb, 0x40, 0x40], 0x103], [[0xfb, 0xfa, 0xfb, 0x40], 0x104], [[0x9d, 0x40, 0x40, 0x40], 0x101], [[0xcf, 0x40, 0x40, 0x40], 0x300]
    ]) {
        const {wired} = pair('virtual', code, {direct: () => true, options: {interrupts: true}, change: state => {
            ordinaryStack(state);
            state.instruction.eflags &= ~0x200;
        }});
        // IP, CS and FLAGS for IRET; FLAGS for POPF.
        wired.memory.set(code[0] === 0xcf ? [0, 3, CODE >>> 4 & 255, CODE >>> 12, 2, 0x32] : [2, 0x32], DATA_BASE + 0xf00);
        const {cpu, store} = wired;
        let entered = null;
        store.acknowledgeInterrupt = () => {
            entered = cpu.saveState().instruction?.eip;
            store.interruptLevel = 0;
            return 0x21;
        };
        store.interruptLevel = 1;
        for (let turn = 0; turn < 400 && entered === null; turn++) {
            store.begin();
            cpu.runMemoryCycles(200, 1, store);
            // The pins walk the page tables.
            if (!store.completed) wired.phase();
        }
        assert.equal(entered, expected, code.map(byte => byte.toString(16)).join(' '));
    }
});
