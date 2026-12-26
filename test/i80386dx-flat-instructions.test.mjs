import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ExperimentalI80386} from '../src/experimental/i80386.js';
import {planFlat, runFlat} from '../src/experimental/i80386dx-flat-instructions.js';
import {i80386InstructionLength} from '../src/experimental/i80386dx-general-path.js';

const CODE = 0x1000, TASK = 0x2000, OPERANDS = 0x4000, STACK = 0x6000, MEMORY_BYTES = 0x10000;
const RUNS = Number(process.env.I80386DX_FLAT_RUNS ?? 60);

function random(seed) {
    return limit => {
        seed = (seed + 0x6d2b79f5) >>> 0;
        let value = Math.imul(seed ^ (seed >>> 15), seed | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) % limit;
    };
}

/**
 * The core with a list of its accesses, byte by byte, in flat 32-bit segments,
 * in flat 16-bit ones or in virtual-8086 mode.
 */
function machine(bytes, mode) {
    const accesses = [];
    const cpu = new ExperimentalI80386({
        read: address => {
            accesses.push(`r${address}`);
            return bytes[address] ?? 0;
        },
        write: (address, value) => {
            accesses.push(`w${address}=${value}`);
            bytes[address] = value;
        },
        fetch: address => bytes[address] ?? 0,
        inPort: (port, width) => {
            accesses.push(`i${port}/${width}`);
            return inputAt(port, width);
        },
        outPort: (port, value, width) => accesses.push(`o${port}/${width}=${value}`)
    }, {cpuProfile: 'strict386'});
    cpu.cr0 = 1;
    cpu.tr = {...cpu.tr, base: TASK, limit: 0x67 + 0x2001, type: 11, present: true};
    for (let id = 0; id < 6; id++) {
        cpu.segmentCaches[id] = {
            base: id === 4 ? 0x100 : 0, limit: MEMORY_BYTES - 1, default32: mode === 'protected32', present: true, code: id === 1, expandDown: false,
            readable: true, writable: id !== 1, access: id === 1 ? 0x9b : 0x93, address: 0
        };
    }
    if (mode === 'virtual') {
        cpu.eflags = 0x20002;
        for (let id = 0; id < 6; id++) cpu._loadSeg(id, id === 4 ? 0x10 : 0);
    }
    let place = 0, width = 0;
    const memory = {
        readFlat: (linear, count) => {
            let value = 0;
            for (let i = 0; i < count; i++) {
                accesses.push(`r${linear + i}`);
                value += (bytes[linear + i] ?? 0) * 2 ** (8 * i);
            }
            return value;
        },
        reserveFlat: (linear, count) => {
            place = linear;
            width = count;
            return true;
        },
        writeFlat: value => {
            for (let i = 0; i < width; i++) {
                const byte = (value >>> (8 * i)) & 255;
                accesses.push(`w${place + i}=${byte}`);
                bytes[place + i] = byte;
            }
        },
        // Every seventh port only answers the core.
        readPort: (port, count) => {
            if (port % 7 === 0) return -1;
            accesses.push(`i${port}/${8 * count}`);
            return inputAt(port, 8 * count);
        },
        writePort: (port, count, value) => {
            if (port % 7 === 0) return false;
            accesses.push(`o${port}/${8 * count}=${value}`);
            return true;
        }
    };
    return {cpu, bytes, memory, accesses};
}

const inputAt = (port, width) => (port * 37 + 11) & (2 ** width - 1);

const REGISTERS = ['eax', 'ecx', 'edx', 'ebx', 'esp', 'ebp', 'esi', 'edi'];
const VALUES = [0, 1, 2, 0x7f, 0x80, 0xff, 0x7fff, 0x8000, 0xffff, 0x7fffffff, 0x80000000, 0xffffffff];

/** Both ways through one instruction; true if the plan ran. */
function compare(code, next, mode = 'protected32') {
    const image = new Uint8Array(MEMORY_BYTES);
    for (let address = OPERANDS - 0x200; address < STACK + 0x200; address++) image[address] = next(4) ? next(256) : 0;
    image.set(code, CODE);
    // Half of the runs in virtual-8086 mode may use every port.
    const permissions = next(2) ? 0 : 0x55;
    image.set([0x68, 0], TASK + 0x66);
    image.fill(permissions, TASK + 0x68, TASK + 0x68 + 0x2000);
    const core = machine(image.slice(), mode), planned = machine(image.slice(), mode);
    const registers = REGISTERS.map(name => name === 'esp' ? STACK + next(64) : name === 'ecx' && next(2) ? next(40) :
        next(3) ? OPERANDS + next(256) : next(2) ? VALUES[next(VALUES.length)] : next(0x100000000));
    // 16-bit code ignores the upper halves, except for those it keeps.
    if (mode !== 'protected32') registers.forEach((value, index) => {
        // The stack pointer now and then passes 0.
        const low = index === 4 && !next(4) ? (next(16) - 8) & 0xffff : value;
        registers[index] = next(2) ? (low | next(0x10000) << 16) >>> 0 : low;
    });
    const eflags = 2 | (next(0x1000) & 0xcd5) | (mode === 'virtual' ? 0x20000 : 0);
    for (const {cpu} of [core, planned]) {
        REGISTERS.forEach((name, index) => { cpu[name] = registers[index]; });
        cpu.eflags = eflags;
        cpu.eip = CODE;
    }
    let length = 1;
    while (i80386InstructionLength(code, length, mode === 'protected32') > length) length++;
    const plan = planFlat(code, length, mode === 'protected32');
    if (plan === null) return false;
    const at = `${mode}: ${code.slice(0, length).map(byte => byte.toString(16).padStart(2, '0')).join(' ')}`;
    let fault = false;
    if (plan.repeat && registers[1] > 1 && next(2)) {
        // A repetition which has started before.
        for (const {cpu} of [core, planned]) cpu._repeatContext = {cs: cpu.cs, eip: CODE, flags: eflags};
    }
    const before = planned.cpu._snapshotInstruction();
    try { core.cpu.step(); } catch { fault = true; }
    if (!runFlat(plan, planned.cpu, planned.memory)) {
        assert.deepEqual(planned.cpu._snapshotInstruction(), before, `${at} changed the CPU`);
        assert.deepEqual(planned.bytes, image, `${at} changed the memory`);
        return false;
    }
    assert.equal(fault, false, `${at} has to fault`);
    assert.deepEqual(planned.cpu._snapshotInstruction(), core.cpu._snapshotInstruction(), at);
    assert.deepEqual(planned.accesses, core.accesses, at);
    return true;
}

const COMMON = [0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x11, 0x1b, 0x39, 0x3b, 0x40, 0x4f, 0x50, 0x58, 0x5c, 0x68, 0x69,
    0x6a, 0x6b, 0x6c, 0x6d, 0x6e, 0x6f, 0x74, 0x7f, 0x80, 0x81, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x8b, 0x8c, 0x8d, 0x90, 0x97, 0x98,
    0x99, 0xa1, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa9, 0xaa, 0xab, 0xac, 0xad, 0xae, 0xaf, 0xb0, 0xb8, 0xc1, 0xc6, 0xc7, 0xd1,
    0xd3, 0xd7, 0xe0, 0xe1, 0xe2, 0xe3, 0xeb, 0xe4, 0xe5, 0xe6, 0xe7, 0xec, 0xed, 0xee, 0xef, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfc, 0xfd, 0xfe, 0xff, 0x184, 0x195, 0x1af,
    0x1b6, 0x1b7, 0x1be, 0x1bf];
const PUSH_SEGMENTS = [0x06, 0x0e, 0x16, 0x1e, 0x1a0, 0x1a8];
const LOAD_SEGMENTS = [0x07, 0x1f, 0x8e, 0xc4, 0xc5, 0x1a1, 0x1a9, 0x1b4, 0x1b5];
for (const [mode, expected, never] of [
    ['protected32', COMMON, LOAD_SEGMENTS],
    ['protected16', [...COMMON, ...PUSH_SEGMENTS], LOAD_SEGMENTS],
    ['virtual', [...COMMON, ...PUSH_SEGMENTS, ...LOAD_SEGMENTS], [0x17, 0x1b2, 0x9c, 0x9d, 0xcd, 0xcf, 0xfa, 0xfb]]
]) test(`a plan in ${mode} code does what the core does, or leaves the instruction to it`, () => {
    const next = random(386), ran = new Map();
    for (let opcode = 0; opcode < 0x200; opcode++) for (let count = 0; count < RUNS; count++) {
        const code = [];
        if (!next(4)) code.push(0x66);
        if (!next(12)) code.push([0x26, 0x2e, 0x36, 0x3e, 0x64, 0x65][next(6)]);
        if (((opcode >= 0xa4 && opcode < 0xb0) || (opcode >= 0x6c && opcode < 0x70)) && next(2)) code.push(next(2) ? 0xf3 : 0xf2);
        if (opcode > 0xff) code.push(0x0f);
        code.push(opcode & 0xff);
        // Small displacements keep most operands in memory.
        code.push(next(256));
        while (code.length < 15) code.push(next(3) ? next(3) ? 0 : 0xff : next(256));
        if (compare(code, next, mode)) ran.set(opcode, (ran.get(opcode) ?? 0) + 1);
    }
    if (process.env.I80386DX_FLAT_RUNS) console.log(ran);
    for (const opcode of expected) assert.ok(ran.has(opcode), `${opcode.toString(16)} never ran`);
    for (const opcode of never) assert.ok(!ran.has(opcode), `${opcode.toString(16)} is for the core`);
});

test('near calls, returns and indirect jumps reach the same place', () => {
    const next = random(80386);
    for (const code of [
        [0xe8, 0x10, 0, 0, 0], [0xe9, 0x10, 0, 0, 0], [0xe8, 0, 0, 1, 0], [0xc3], [0xc2, 8, 0], [0xc9], [0xff, 0x24, 0x24],
        [0xff, 0x14, 0x24], [0xff, 0x34, 0x24], [0xff, 0xd0], [0xff, 0xe0], [0x8f, 0x04, 0x24], [0x66, 0xc3], [0x66, 0xe8, 0, 0]
    ]) {
        let ran = 0;
        for (let count = 0; count < 40; count++) {
            const bytes = [...code, ...Array(15 - code.length).fill(0)];
            // Zeroes on the stack are often a target.
            if (compare(bytes, next)) ran++;
        }
        const refused = code[0] === 0x66 || code[0] === 0x8f || code[3] === 1;
        assert.equal(ran > 0, !refused, code.map(byte => byte.toString(16)).join(' '));
    }
});

test('16-bit code wraps its targets, its stack and its addresses at 64 KiB', () => {
    const next = random(8086);
    for (const mode of ['protected16', 'virtual']) for (const code of [
        [0xe8, 0x10, 0], [0xe9, 0x10, 0], [0xe8, 0, 0x80], [0xe9, 0xf0, 0xef], [0xc3], [0xc2, 8, 0], [0xc9], [0xc8, 8, 0, 0],
        [0xc8, 0, 0, 0], [0xff, 0xd3], [0xff, 0xe3], [0xff, 0x36, 0, 0x40], [0xff, 0x16, 0, 0x40], [0x0f, 0x84, 0, 0x90],
        [0x66, 0x50], [0x66, 0x5b], [0xc8, 0, 0, 1], [0x66, 0xc3], [0x66, 0xe8, 0, 0, 0, 0], [0x67, 0x8b, 0x03]
    ]) {
        let ran = 0;
        for (let count = 0; count < 40; count++) {
            if (compare([...code, ...Array(15 - code.length).fill(0)], next, mode)) ran++;
        }
        const refused = code[0] === 0x67 || (code[0] === 0x66 && code[1] > 0x5f) || code[3] === 1;
        assert.equal(ran > 0, !refused, `${mode}: ${code.map(byte => byte.toString(16)).join(' ')}`);
    }
});
