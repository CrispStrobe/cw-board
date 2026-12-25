import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ExperimentalI80386} from '../src/experimental/i80386.js';
import {planFlat, runFlat} from '../src/experimental/i80386dx-flat-instructions.js';
import {i80386InstructionLength} from '../src/experimental/i80386dx-general-path.js';

const CODE = 0x1000, OPERANDS = 0x4000, STACK = 0x6000, MEMORY_BYTES = 0x10000;
const RUNS = Number(process.env.I80386DX_FLAT_RUNS ?? 60);

function random(seed) {
    return limit => {
        seed = (seed + 0x6d2b79f5) >>> 0;
        let value = Math.imul(seed ^ (seed >>> 15), seed | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) % limit;
    };
}

/** The core with flat 32-bit segments and a list of its accesses, byte by byte. */
function machine(bytes) {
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
        inPort: () => 0, outPort: () => {}
    }, {cpuProfile: 'strict386'});
    cpu.cr0 = 1;
    for (let id = 0; id < 6; id++) {
        cpu.segmentCaches[id] = {
            base: id === 4 ? 0x100 : 0, limit: MEMORY_BYTES - 1, default32: true, present: true, code: id === 1, expandDown: false,
            readable: true, writable: id !== 1, access: id === 1 ? 0x9b : 0x93, address: 0
        };
    }
    let place = 0, width = 0;
    const memory = {
        readFlat: (linear, count) => {
            let value = 0;
            for (let i = 0; i < count; i++) {
                accesses.push(`r${linear + i}`);
                value += bytes[linear + i] * 2 ** (8 * i);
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
        }
    };
    return {cpu, bytes, memory, accesses};
}

const REGISTERS = ['eax', 'ecx', 'edx', 'ebx', 'esp', 'ebp', 'esi', 'edi'];
const VALUES = [0, 1, 2, 0x7f, 0x80, 0xff, 0x7fff, 0x8000, 0xffff, 0x7fffffff, 0x80000000, 0xffffffff];

/** Both ways through one instruction; true if the plan ran. */
function compare(code, next) {
    const image = new Uint8Array(MEMORY_BYTES);
    for (let address = OPERANDS - 0x200; address < STACK + 0x200; address++) image[address] = next(4) ? next(256) : 0;
    image.set(code, CODE);
    const core = machine(image.slice()), planned = machine(image.slice());
    const registers = REGISTERS.map(name => name === 'esp' ? STACK + next(64) : name === 'ecx' && next(2) ? next(40) :
        next(3) ? OPERANDS + next(256) : next(2) ? VALUES[next(VALUES.length)] : next(0x100000000));
    const eflags = 2 | (next(0x1000) & 0xcd5);
    for (const {cpu} of [core, planned]) {
        REGISTERS.forEach((name, index) => { cpu[name] = registers[index]; });
        cpu.eflags = eflags;
        cpu.eip = CODE;
    }
    let length = 1;
    while (i80386InstructionLength(code, length, true) > length) length++;
    const plan = planFlat(code, length);
    if (plan === null) return false;
    const at = code.slice(0, length).map(byte => byte.toString(16).padStart(2, '0')).join(' ');
    let fault = false;
    if (plan.repeat && registers[1] > 1 && next(4)) {
        // The core starts a repetition.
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

test('a plan does what the core does, or leaves the instruction to it', () => {
    const next = random(386), ran = new Map();
    for (let opcode = 0; opcode < 0x200; opcode++) for (let count = 0; count < RUNS; count++) {
        const code = [];
        if (!next(4)) code.push(0x66);
        if (!next(12)) code.push([0x26, 0x2e, 0x36, 0x3e, 0x64, 0x65][next(6)]);
        if (opcode >= 0xa4 && opcode < 0xb0 && next(2)) code.push(0xf3);
        if (opcode > 0xff) code.push(0x0f);
        code.push(opcode & 0xff);
        // Small displacements keep most operands in memory.
        code.push(next(256));
        while (code.length < 15) code.push(next(3) ? next(3) ? 0 : 0xff : next(256));
        if (compare(code, next)) ran.set(opcode, (ran.get(opcode) ?? 0) + 1);
    }
    if (process.env.I80386DX_FLAT_RUNS) console.log(ran);
    for (const opcode of [0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x11, 0x1b, 0x39, 0x3b, 0x40, 0x4f, 0x50, 0x58, 0x5c, 0x68, 0x69,
        0x6a, 0x6b, 0x74, 0x7f, 0x80, 0x81, 0x83, 0x84, 0x85, 0x88, 0x89, 0x8a, 0x8b, 0x8d, 0x90, 0x97, 0x98, 0x99, 0xa1, 0xa3,
        0xa4, 0xa5, 0xa9, 0xaa, 0xab, 0xb0, 0xb8, 0xc1, 0xc6, 0xc7, 0xd1, 0xd3, 0xeb, 0xf6, 0xf7, 0xfe, 0xff,
        0x184, 0x195, 0x1af, 0x1b6, 0x1b7, 0x1be, 0x1bf]) {
        assert.ok(ran.has(opcode), `${opcode.toString(16)} never ran`);
    }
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
