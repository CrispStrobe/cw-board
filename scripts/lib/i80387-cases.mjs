/*
 * Reproducible 80387 cases: a register file, an instruction and its operand.
 * Records have the layout which scripts/i80387-host-oracle.c describes.
 */
import {I80387, UnsupportedI80387, i80387Operand} from '../../src/experimental/i80387.js';

export const INPUT_BYTES = 108, OUTPUT_BYTES = 96;
const INTEGER_BIT = 1n << 63n, ALL = (1n << 64n) - 1n;

/** F2XM1, FYL2X, FPTAN, FPATAN, FYL2XP1, FSINCOS, FSIN and FCOS. */
const TRANSCENDENTAL = new Set([0x1f0, 0x1f1, 0x1f2, 0x1f3, 0x1f9, 0x1fb, 0x1fe, 0x1ff]);
export const isTranscendental = opcode => TRANSCENDENTAL.has(opcode);

/** Every defined opcode with a plain operand, the numeric ones several times. */
function opcodes() {
    const list = [];
    for (let opcode = 0; opcode < 0x800; opcode++) {
        const memory = (opcode & 0xc0) !== 0xc0;
        // Memory forms address the operand by [RDI].
        if (memory && (opcode & 0xc7) !== 7) continue;
        const operand = i80387Operand(opcode);
        if (operand === null || typeof operand === 'string') continue;
        try {
            new I80387().execute(opcode, new Uint8Array(operand.load));
        } catch (error) {
            if (error instanceof UnsupportedI80387) continue;
            throw error;
        }
        const weight = memory ? 6 : opcode >= 0x1d0 && opcode < 0x200 ? 5 : 1;
        for (let i = 0; i < weight; i++) list.push(opcode);
    }
    return list;
}

export function i80387Cases(count, seed) {
    const next = () => {
        seed = (seed + 0x6d2b79f5) >>> 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return (t ^ (t >>> 14)) >>> 0;
    };
    const pick = list => list[next() % list.length];
    const oneIn = n => next() % n === 0;

    const significand = () => {
        const value = (BigInt(next()) << 32n) | BigInt(next());
        switch (next() % 6) {
            case 0: return INTEGER_BIT;
            case 1: return ALL;
            case 2: return INTEGER_BIT | (value & 0xffn);
            case 3: return INTEGER_BIT | ((value << 40n) & ALL);
            default: return INTEGER_BIT | value;
        }
    };
    const register = () => {
        const kind = next() % 32, sign = next() & 1;
        let sig = significand(), exp = 0x3fff - 20 + next() % 90;
        if (kind === 0) [exp, sig] = [0, 0n];
        else if (kind === 1) [exp, sig] = [0, sig >> BigInt(next() % 63)];
        else if (kind === 2) [exp, sig] = [0x7fff, INTEGER_BIT];
        else if (kind === 3) [exp, sig] = [0x7fff, sig | (1n << 62n)];
        else if (kind === 4) [exp, sig] = [0x7fff, (sig & ~(1n << 62n)) | 1n];
        else if (kind === 5) [exp, sig] = [pick([0x7fff, 5, 0x3fff]), sig & ~INTEGER_BIT];
        else if (kind < 8) exp = pick([2, 3, 64, 0x7ffd, 0x7ffe]);
        else if (kind < 10) exp = 2 + next() % 0x7ffd;
        // Around the ends of the single and double ranges.
        else if (kind < 12) exp = 0x3fff + pick([-1074, -1023, -1022, -150, -149, -127, -126, 127, 128, 1023, 1024]);
        else if (kind < 15) {
            const whole = BigInt(1 + next() % 200), bits = whole.toString(2).length;
            [exp, sig] = [0x3fff + bits - 1, whole << BigInt(64 - bits)];
        }
        const bytes = Buffer.alloc(10);
        bytes.writeBigUInt64LE(sig);
        bytes.writeUInt16LE((sign << 15) | exp, 8);
        return bytes;
    };

    const available = opcodes(), input = Buffer.alloc(INPUT_BYTES * count), list = [];
    for (let i = 0; i < count; i++) {
        const record = input.subarray(INPUT_BYTES * i, INPUT_BYTES * (i + 1)), opcode = pick(available);
        const masks = pick([0x3f, 0x3f, 0x3f, next() & 0x3f, 0]);
        record.writeUInt16LE(masks | 0x40 | (pick([0, 2, 3, 3, 3]) << 8) | ((next() & 3) << 10), 0);
        const top = next() & 7, full = oneIn(12);
        record.writeUInt16LE((top << 11) | (next() & 1 ? 0x4700 : 0), 2);
        let tag = 0;
        for (let j = 0; j < 8; j++) {
            record.set(register(), 6 + 10 * j);
            if (j < 2 ? oneIn(40) : j === 7 ? !full : oneIn(5)) tag |= 3 << (2 * ((top + j) & 7));
        }
        record.writeUInt16LE(tag, 4);
        if (oneIn(8)) {
            // Equal, opposite or neighbouring operands.
            record.copyWithin(16, 6, 16);
            if (next() & 1) record[25] ^= 0x80;
            if (next() & 1) record[16] ^= 1;
        }
        record[86] = 0xd8 + (opcode >>> 8);
        record[87] = opcode & 0xff;
        const {load} = i80387Operand(opcode);
        for (let j = 88; j < 98; j++) record[j] = next();
        if (load === 4 && oneIn(4)) {
            record.writeUInt32LE(pick([0, 0x80000000, 1, 0x7fffff, 0x7f800000, 0xff800000, 0x7f800001, 0x7fc00000]), 88);
        } else if (load === 8 && oneIn(3)) {
            record.writeUInt32LE(next() & 1, 88);
            record.writeUInt32LE(pick([0, 0x80000000, 1, 0xfffff, 0x7ff00000, 0xfff00000, 0x7ff80000, 0x3ff00000]), 92);
        } else if (opcode === 0x727) {
            for (let j = 88; j < 97; j++) record[j] = ((next() % 10) << 4) | next() % 10;
        } else if (load === 10) record.set(register(), 88);
        list.push({opcode, record});
    }
    return {cases: list, input};
}

/** Run one input record on the JavaScript unit; the result is an output record. */
export function runI80387Case({opcode, record}) {
    const unit = new I80387(), output = Buffer.alloc(OUTPUT_BYTES);
    unit.loadEnvironment({control: record.readUInt16LE(0), status: record.readUInt16LE(2), tag: record.readUInt16LE(4)});
    unit.loadRegisterBytes(record, 6);
    const {load} = i80387Operand(opcode);
    const stored = unit.execute(opcode, load ? record.subarray(88, 88 + load) : null);
    output.set(record.subarray(88, 98), 86);
    // FNSTSW AX has no memory operand.
    if (stored && opcode !== 0x7e0) output.set(stored, 86);
    output.writeUInt16LE(unit.control, 0);
    output.writeUInt16LE(unit.status, 2);
    output.writeUInt16LE(unit.tag, 4);
    output.set(unit.registerBytes(), 6);
    return output;
}
