import test from 'node:test';
import assert from 'node:assert/strict';
import {ExperimentalI80386} from '../src/experimental/i80386.js';

function machine(code, bus = {}) {
    const memory = new Uint8Array(0x20000);
    memory.set(code, 0x1000);
    const writes = [];
    const cpu = new ExperimentalI80386({
        read: address => memory[address],
        write: (address, value) => { writes.push([address, value]); memory[address] = value; },
        ...bus
    }, {cpuProfile: 'strict386'});
    cpu.reset();
    Object.assign(cpu, {cs: 0, ds: 0x100, es: 0x200, ss: 0x300, eip: 0x1000});
    for (const [id, base] of [0x2000, 0, 0x3000, 0x1000].entries()) {
        cpu.segmentCaches[id] = {...cpu.segmentCaches[id], base, limit: 0xffff};
    }
    return {cpu, memory, writes};
}

test('every 386 condition code matches its flag equation', () => {
    const CF = 1, PF = 4, ZF = 0x40, SF = 0x80, OF = 0x800;
    const met = flags => {
        const [c, p, z, s, o] = [CF, PF, ZF, SF, OF].map(bit => Boolean(flags & bit));
        return [o, !o, c, !c, z, !z, c || z, !(c || z), s, !s, p, !p, s !== o, s === o, z || s !== o, !z && s === o];
    };
    for (let bits = 0; bits < 32; bits++) {
        const flags = [CF, PF, ZF, SF, OF].reduce((sum, bit, index) => bits & (1 << index) ? sum | bit : sum, 2);
        for (let code = 0; code < 16; code++) {
            const {cpu} = machine([0x70 + code, 0x10]);
            cpu.eflags = flags;
            cpu.step();
            assert.equal(cpu.eip, met(flags)[code] ? 0x1012 : 0x1002, `jcc ${code} with flags ${flags.toString(16)}`);
        }
    }
});

test('byte registers address the low and high halves of the first four registers', () => {
    for (let index = 0; index < 8; index++) {
        const {cpu, writes} = machine([0xb0 + index, 0x5a, 0x88, 0x06 | (index << 3), 0x00, 0x04]);
        Object.assign(cpu, {eax: 0x81828384, ecx: 0x91929394, edx: 0xa1a2a3a4, ebx: 0xb1b2b3b4});
        const before = [cpu.eax, cpu.ecx, cpu.edx, cpu.ebx];
        cpu.step();
        const shift = index < 4 ? 0 : 8;
        before[index & 3] = ((before[index & 3] & ~(0xff << shift)) | (0x5a << shift)) >>> 0;
        assert.deepEqual([cpu.eax, cpu.ecx, cpu.edx, cpu.ebx], before);
        cpu.step();
        assert.deepEqual(writes, [[0x1400, 0x5a]]);
    }
});

test('16-bit addressing forms keep their base registers and default segments', () => {
    const forms = [0x1000 + 0x100 + 0x20, 0x1000 + 0x100 + 0x40, 0x3000 + 0x200 + 0x20, 0x3000 + 0x200 + 0x40,
        0x1000 + 0x20, 0x1000 + 0x40, 0x3000 + 0x200, 0x1000 + 0x100];
    for (let rm = 0; rm < 8; rm++) {
        const {cpu, writes} = machine([0x89, 0x40 | rm, 0xfe]);
        Object.assign(cpu, {eax: 0x1234, ebx: 0x100, ebp: 0x200, esi: 0x20, edi: 0x40});
        cpu.step();
        assert.deepEqual(writes, [[forms[rm] - 2, 0x34], [forms[rm] - 1, 0x12]], `rm ${rm}`);
    }
});

test('staged instructions and word callbacks match bytewise bus access', () => {
    let seed = 0x386;
    const random = limit => {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
        return Math.floor(seed / 0x100000000 * limit);
    };
    const run = ({cpu, writes}) => {
        let outcome;
        try { outcome = cpu.step(); } catch (error) { outcome = `${error.name}: ${error.message}`; }
        return {outcome, writes, bytes: cpu._instructionBytes, state: cpu._snapshotInstruction()};
    };
    const prefixes = [[], [], [], [0x66], [0x67], [0x66, 0x67], [0x2e], [0xf3]];
    let retired = 0, staged = 0, words = 0;
    for (let round = 0; round < 40; round++) {
        for (let opcode = 0; opcode < 256; opcode++) {
            const code = [...prefixes[random(prefixes.length)], opcode];
            while (code.length < 15) code.push(random(256));
            const registers = Object.fromEntries(['eax', 'ecx', 'edx', 'ebx', 'esp', 'ebp', 'esi', 'edi']
                .map(name => [name, random(0x8000)]));
            const plain = machine(code);
            // A stage may also end early and leave the rest to the fetch callback.
            const count = random(4) ? 15 : random(15);
            const fetched = [];
            const fast = machine(code, {
                stagedInstruction: {bytes: Uint8Array.from(code), count},
                fetch: address => { fetched.push(address); return fast.memory[address]; },
                readWord: address => { words++; return fast.memory[address] | (fast.memory[address + 1] << 8); },
                writeWord: (address, value) => {
                    words++;
                    fast.writes.push([address, value & 0xff], [address + 1, value >>> 8]);
                    fast.memory[address] = value;
                    fast.memory[address + 1] = value >>> 8;
                }
            });
            for (const {cpu} of [plain, fast]) Object.assign(cpu, registers);
            const expected = run(plain);
            assert.deepEqual(run(fast), expected, code.map(byte => byte.toString(16)).join(' '));
            // An operand which crosses the end of the stage is fetched whole.
            assert.ok(fetched.every(address => address > 0x1000 + count - 4), 'staged bytes are not fetched again');
            if (expected.outcome) retired++;
            if (!fetched.length) staged++;
        }
    }
    assert.ok(retired > 5000 && staged > 5000 && words > 1000,
        `${retired} retired, ${staged} fully staged, ${words} word callbacks`);
});
