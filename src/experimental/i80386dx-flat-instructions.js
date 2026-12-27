/*
 * Common protected-mode and virtual-8086 instructions from a decoded plan.
 * Real mode uses them while its code or stack segment is a 32-bit one.
 *
 * `planFlat` turns the bytes of an instruction into a plan, or null for one
 * which only the core executes. `runFlat` checks everything which could stop
 * the plan before it changes anything. False means that nothing has changed,
 * and the core then executes the instruction and raises any fault.
 */

const LOAD = 0, STORE = 1, STORE_IMMEDIATE = 2, ADDRESS = 3, TO_MEMORY = 4, TO_REGISTER = 5, IMMEDIATE = 6,
    TEST = 7, TEST_IMMEDIATE = 8, STEP = 9, JUMP_IF = 10, JUMP = 11, CALL = 12, RETURN = 13, PUSH = 14,
    PUSH_IMMEDIATE = 15, POP = 16, SHIFT = 17, EXTEND = 18, MULTIPLY = 19, JUMP_TO = 20, CALL_TO = 21, SET_IF = 22,
    NOT = 23, NEGATE = 24, LEAVE = 25, EXCHANGE = 26, WIDEN = 27, SIGN = 28, STRING = 29,
    FLAGS = 30, LOOP = 31, TRANSLATE = 32, ENTER = 33, FROM_SEGMENT = 34, TO_SEGMENT = 35, PUSH_SEGMENT = 36,
    POP_SEGMENT = 37, FAR_POINTER = 38, INPUT = 39, OUTPUT = 40, INPUT_STRING = 41, OUTPUT_STRING = 42;

const ES = 0, CS = 1, SS = 2, DS = 3, FS = 4, GS = 5;
const SEGMENTS = new Map([[0x26, 0], [0x2e, 1], [0x36, 2], [0x3e, 3], [0x64, 4], [0x65, 5]]);
const COMPARE = 0x38;
const CARRY = 0x01, ZERO = 0x40, DIRECTION = 0x400, OVERFLOW = 0x800;
const COUNT_IN_CL = -1, PORT_IN_DX = -1;
// The base and index registers of 16-bit addresses.
const BASES = [3, 3, 5, 5, 6, 7, 5, 3], INDEXES = [6, 7, 6, 7, -1, -1, -1, -1];

/** The most bus cycles which a plan takes after its code bytes: a port permission, the port and a memory operand. */
export const FLAT_CYCLES = 7;

const signed8 = value => (value << 24) >> 24;
const signed16 = value => (value << 16) >> 16;

/** Read `length` bytes as code with 32-bit or 16-bit operands and addresses by default. */
export function planFlat(bytes, length, default32 = true) {
    const native = default32 ? 32 : 16;
    let index = 0, width = native, override = -1, repeat = 0;
    for (;; index++) {
        if (bytes[index] === 0x66) width = 48 - native;
        else if (bytes[index] === 0xf2 || bytes[index] === 0xf3) repeat = bytes[index];
        else if (SEGMENTS.has(bytes[index])) override = SEGMENTS.get(bytes[index]);
        else break;
    }
    const opcode = bytes[index] === 0x0f ? 0x100 | bytes[++index] : bytes[index];
    index++;
    const plan = {
        kind: LOAD, width, native, mask: default32 ? -1 : 0xffff, length, register: 0, operand: 0, inMemory: false, segment: DS, base: -1, scaled: -1, shift: 0,
        displacement: 0, immediate: 0, operation: 0, repeat
    };
    const form = (kind, fields) => Object.assign(plan, {kind}, fields);
    const immediate = size => {
        const first = index;
        index += size;
        if (size === 1) return signed8(bytes[first]);
        const low = bytes[first] | (bytes[first + 1] << 8);
        return size === 2 ? signed16(low) : low | (bytes[first + 2] << 16) | (bytes[first + 3] << 24);
    };
    const operandBytes = () => plan.width >>> 3;
    // False for the undocumented scale without an index.
    const modRM = () => {
        const byte = bytes[index++], mode = byte >>> 6, rm = byte & 7;
        plan.register = (byte >>> 3) & 7;
        plan.operand = rm;
        if (mode === 3) return true;
        plan.inMemory = true;
        if (!default32) {
            if (rm === 6 && mode === 0) plan.displacement = immediate(2);
            else {
                plan.base = BASES[rm];
                plan.scaled = INDEXES[rm];
                if (plan.base === 5) plan.segment = SS;
                if (mode) plan.displacement = immediate(mode);
            }
            if (override >= 0) plan.segment = override;
            return true;
        }
        let base = rm;
        if (rm === 4) {
            const sib = bytes[index++];
            base = sib & 7;
            if (((sib >>> 3) & 7) !== 4) {
                plan.scaled = (sib >>> 3) & 7;
                plan.shift = sib >>> 6;
            } else if (sib >>> 6) return false;
        }
        if (base === 5 && mode === 0) plan.displacement = immediate(4);
        else {
            plan.base = base;
            if (base === 4 || base === 5) plan.segment = SS;
            if (mode === 1) plan.displacement = immediate(1);
            else if (mode === 2) plan.displacement = immediate(4);
        }
        if (override >= 0) plan.segment = override;
        return true;
    };
    const byteForm = !(opcode & 1);

    if (opcode >= 0xa4 && opcode < 0xb0 && (opcode & 0xfe) !== 0xa8) {
        return form(STRING, {
            width: byteForm ? 8 : width, segment: override >= 0 ? override : DS, operation: opcode & 0xfe
        });
    }
    if (opcode >= 0x6c && opcode < 0x70) {
        if (byteForm) plan.width = 8;
        return plan.width === 32 ? null : form(opcode < 0x6e ? INPUT_STRING : OUTPUT_STRING, {segment: override >= 0 ? override : DS});
    }
    if (repeat) return null;
    if (opcode < 0x40) {
        const operation = opcode & 0x38, layout = opcode & 7;
        // 32-bit code reads a selector as part of a dword.
        if (layout > 5) {
            if (opcode > 0x1f || width === 32) return null;
            if (layout === 6) return form(PUSH_SEGMENT, {operand: opcode >>> 3});
            return opcode === 0x17 ? null : form(POP_SEGMENT, {operand: opcode >>> 3});
        }
        if (byteForm) plan.width = 8;
        if (layout > 3) return form(IMMEDIATE, {operation, immediate: immediate(operandBytes())});
        return modRM() ? form(layout > 1 ? TO_REGISTER : TO_MEMORY, {operation}) : null;
    }
    if (opcode < 0x50) return form(STEP, {operand: opcode & 7, operation: opcode & 8});
    if (opcode < 0x58) return form(PUSH, {operand: opcode & 7});
    if (opcode < 0x60) return form(POP, {operand: opcode & 7});
    // With a 16-bit operand the branches in 32-bit code cut EIP.
    const nearBranch = width === native;
    if (opcode >= 0x70 && opcode < 0x80) {
        return nearBranch ? form(JUMP_IF, {operation: opcode & 15, immediate: immediate(1)}) : null;
    }
    if (opcode >= 0x90 && opcode < 0x98) return form(EXCHANGE, {operand: opcode & 7});
    if (opcode >= 0xb0 && opcode < 0xc0) {
        if (opcode < 0xb8) plan.width = 8;
        return form(STORE_IMMEDIATE, {operand: opcode & 7, immediate: immediate(operandBytes())});
    }
    if (opcode >= 0x180 && opcode < 0x190) {
        return nearBranch ? form(JUMP_IF, {operation: opcode & 15, immediate: immediate(operandBytes())}) : null;
    }
    if (opcode >= 0x190 && opcode < 0x1a0) {
        plan.width = 8;
        return modRM() ? form(SET_IF, {operation: opcode & 15}) : null;
    }
    switch (opcode) {
    case 0x68: return form(PUSH_IMMEDIATE, {immediate: immediate(operandBytes())});
    case 0x6a: return form(PUSH_IMMEDIATE, {immediate: immediate(1)});
    case 0x69: case 0x6b:
        return modRM() ? form(MULTIPLY, {operation: 1, immediate: immediate(opcode === 0x6b ? 1 : operandBytes())}) : null;
    case 0x1af: return modRM() ? form(MULTIPLY) : null;
    case 0x80: case 0x81: case 0x83:
        if (byteForm) plan.width = 8;
        return modRM() ? form(IMMEDIATE, {
            operation: plan.register << 3, immediate: immediate(opcode === 0x83 ? 1 : operandBytes())
        }) : null;
    case 0x84: case 0x85:
        if (byteForm) plan.width = 8;
        return modRM() ? form(TEST) : null;
    case 0x86: case 0x87:
        if (byteForm) plan.width = 8;
        // With memory it locks the bus.
        return modRM() && !plan.inMemory ? form(EXCHANGE) : null;
    case 0x88: case 0x89: case 0x8a: case 0x8b:
        if (byteForm) plan.width = 8;
        return modRM() ? form(opcode & 2 ? LOAD : STORE) : null;
    case 0x8c:
        if (!modRM() || plan.register > GS) return null;
        if (plan.inMemory) plan.width = 16;
        return form(FROM_SEGMENT);
    case 0x8e: return modRM() && plan.register !== CS && plan.register !== SS && plan.register <= GS ? form(TO_SEGMENT) : null;
    case 0x8d: return modRM() && plan.inMemory ? form(ADDRESS) : null;
    case 0x98: return form(WIDEN);
    case 0x99: return form(SIGN);
    case 0xa0: case 0xa1: case 0xa2: case 0xa3:
        if (byteForm) plan.width = 8;
        return form(opcode & 2 ? STORE : LOAD, {
            inMemory: true, segment: override >= 0 ? override : DS, displacement: immediate(native >>> 3)
        });
    case 0xa8: case 0xa9:
        if (byteForm) plan.width = 8;
        return form(TEST_IMMEDIATE, {immediate: immediate(operandBytes())});
    case 0xc0: case 0xc1: case 0xd0: case 0xd1: case 0xd2: case 0xd3:
        if (byteForm) plan.width = 8;
        return modRM() ? form(SHIFT, {
            operation: plan.register, immediate: opcode < 0xd0 ? immediate(1) & 31 : opcode < 0xd2 ? 1 : COUNT_IN_CL
        }) : null;
    case 0xc2: return nearBranch ? form(RETURN, {immediate: immediate(2) & 0xffff}) : null;
    case 0xc3: return nearBranch ? form(RETURN) : null;
    case 0xc6: case 0xc7:
        if (byteForm) plan.width = 8;
        return modRM() && plan.register === 0 ? form(STORE_IMMEDIATE, {immediate: immediate(operandBytes())}) : null;
    case 0xc4: case 0xc5: case 0x1b4: case 0x1b5:
        return modRM() && plan.inMemory ?
            form(FAR_POINTER, {operand: [ES, DS][opcode - 0xc4] ?? (opcode === 0x1b4 ? FS : GS)}) : null;
    case 0xc8: {
        const allocation = immediate(2) & 0xffff;
        return nearBranch && !(bytes[index] & 31) ? form(ENTER, {immediate: allocation}) : null;
    }
    case 0xc9: return nearBranch ? form(LEAVE) : null;
    case 0xd7: return form(TRANSLATE, {segment: override >= 0 ? override : DS});
    case 0xe0: case 0xe1: case 0xe2: case 0xe3:
        return nearBranch ? form(LOOP, {operation: opcode & 3, immediate: immediate(1)}) : null;
    case 0xe4: case 0xe5: case 0xe6: case 0xe7: case 0xec: case 0xed: case 0xee: case 0xef:
        if (byteForm) plan.width = 8;
        return plan.width === 32 ? null : form(opcode & 2 ? OUTPUT : INPUT, {operand: opcode & 8 ? PORT_IN_DX : bytes[index]});
    case 0xe8: return nearBranch ? form(CALL, {immediate: immediate(operandBytes())}) : null;
    case 0xe9: return nearBranch ? form(JUMP, {immediate: immediate(operandBytes())}) : null;
    case 0xeb: return nearBranch ? form(JUMP, {immediate: immediate(1)}) : null;
    // The flags keep `immediate` and change by `operation`.
    case 0xf5: return form(FLAGS, {immediate: -1, operation: CARRY});
    case 0xf8: case 0xf9: return form(FLAGS, {immediate: ~CARRY, operation: opcode & 1 ? CARRY : 0});
    case 0xfc: case 0xfd: return form(FLAGS, {immediate: ~DIRECTION, operation: opcode & 1 ? DIRECTION : 0});
    case 0xf6: case 0xf7:
        if (byteForm) plan.width = 8;
        if (!modRM() || plan.register > 3) return null;
        return plan.register < 2 ? form(TEST_IMMEDIATE, {immediate: immediate(operandBytes())}) :
            form(plan.register === 2 ? NOT : NEGATE);
    case 0xfe: case 0xff:
        if (byteForm) plan.width = 8;
        if (!modRM()) return null;
        if (plan.register < 2) return form(STEP, {operation: plan.register << 3});
        if (byteForm) return null;
        if (plan.register === 6) return form(PUSH);
        return nearBranch && (plan.register === 2 || plan.register === 4) ?
            form(plan.register === 2 ? CALL_TO : JUMP_TO) : null;
    case 0x1a0: case 0x1a8: return width === 16 ? form(PUSH_SEGMENT, {operand: opcode === 0x1a0 ? FS : GS}) : null;
    case 0x1a1: case 0x1a9: return width === 16 ? form(POP_SEGMENT, {operand: opcode === 0x1a1 ? FS : GS}) : null;
    // `operation` 1 extends the sign, and `immediate` is the source's width.
    case 0x1b6: case 0x1b7: case 0x1be: case 0x1bf:
        return modRM() ? form(EXTEND, {operation: Number(opcode >= 0x1be), immediate: byteForm ? 8 : 16}) : null;
    default: return null;
    }
}

function register(cpu, index, width) { return width === 8 ? cpu._reg8(index) : cpu._reg(index, width); }

function setRegister(cpu, index, width, value) {
    if (width === 8) cpu._setReg8(index, value);
    else cpu._setReg(index, width, value);
}

function offsetOf(plan, cpu) {
    let offset = plan.displacement;
    if (plan.base >= 0) offset += cpu._reg(plan.base, 32);
    if (plan.scaled >= 0) offset += cpu._reg(plan.scaled, 32) << plan.shift;
    return (offset & plan.mask) >>> 0;
}

/** The linear address of an operand, or -1 where the core has to look. */
function linearOf(cpu, segment, offset, bytes, write) {
    const cache = cpu.segmentCaches[segment];
    if (cache.null || !cache.present || cache.expandDown || offset + bytes - 1 > cache.limit ||
        (write ? !cache.writable && !cpu.virtual8086 : cache.code && !cache.readable)) return -1;
    return (cache.base + offset) >>> 0;
}

/** The value of the register or memory operand, or -1. */
function operandOf(plan, cpu, memory, width) {
    if (!plan.inMemory) return register(cpu, plan.operand, width);
    const bytes = width >>> 3, linear = linearOf(cpu, plan.segment, offsetOf(plan, cpu), bytes, false);
    return linear < 0 ? -1 : memory.readFlat(linear, bytes);
}

/** Whether `store` can put a value in the operand. */
function reserved(plan, cpu, memory) {
    if (!plan.inMemory) return true;
    const bytes = plan.width >>> 3, linear = linearOf(cpu, plan.segment, offsetOf(plan, cpu), bytes, true);
    return linear >= 0 && memory.reserveFlat(linear, bytes);
}

/** As `operandOf`, for an operand which `store` then replaces. */
function changing(plan, cpu, memory) {
    return reserved(plan, cpu, memory) ? operandOf(plan, cpu, memory, plan.width) : -1;
}

function store(plan, cpu, memory, value) {
    if (plan.inMemory) memory.writeFlat(value);
    else setRegister(cpu, plan.operand, plan.width, value);
}

const stackWidth = cpu => cpu.segmentCaches[SS].default32 ? 32 : 16;

function push(cpu, memory, value, bytes) {
    const stack = stackWidth(cpu), next = stack === 32 ? (cpu.esp - bytes) >>> 0 : (cpu.esp - bytes) & 0xffff;
    const linear = linearOf(cpu, SS, next, bytes, true);
    if (linear < 0 || !memory.reserveFlat(linear, bytes)) return false;
    memory.writeFlat(value);
    cpu._setReg(4, stack, next);
    return true;
}

/** The value which register `index` points to on the stack, or -1. */
function stacked(cpu, memory, index, bytes) {
    const linear = linearOf(cpu, SS, cpu._reg(index, stackWidth(cpu)), bytes, false);
    return linear < 0 ? -1 : memory.readFlat(linear, bytes);
}

/** Leave ESP `bytes` above register `index`. */
function release(cpu, index, bytes) { cpu._setReg(4, stackWidth(cpu), cpu._reg(index, 32) + bytes); }

/** Whether a segment register takes its base from the selector, without a descriptor. */
const loadsPlainly = cpu => cpu.virtual8086 || !(cpu.cr0 & 1);

/** Whether the current task may use a port. If not, the core repeats the check and faults. */
function permits(cpu, port, width) {
    try {
        cpu._checkIo(port, width);
        return true;
    } catch {
        return false;
    }
}

const enters = (cpu, target) => target <= cpu.segmentCaches[CS].limit;

/** One transfer. A repetition keeps the core's record of the flags before it. */
function runString(plan, cpu, memory) {
    const {width, native, operation, repeat} = plan, bytes = width >>> 3, {eflags} = cpu;
    const next = (cpu.eip + plan.length) >>> 0, count = repeat ? cpu._reg(1, native) : 1;
    if (count === 0) {
        cpu._repeatContext = null;
        cpu.eip = next;
        return true;
    }
    const moves = operation === 0xa4, compares = operation === 0xa6, scans = operation === 0xae;
    const reads = moves || compares || operation === 0xac, stores = moves || operation === 0xaa;
    let value = 0;
    if (stores) {
        const target = linearOf(cpu, ES, cpu._reg(7, native), bytes, true);
        if (target < 0 || !memory.reserveFlat(target, bytes)) return false;
    }
    if (reads) {
        const source = linearOf(cpu, plan.segment, cpu._reg(6, native), bytes, false);
        if (source < 0) return false;
        value = memory.readFlat(source, bytes);
        if (value < 0) return false;
    } else value = register(cpu, 0, width);
    if (stores) memory.writeFlat(value);
    else if (compares || scans) {
        const target = linearOf(cpu, ES, cpu._reg(7, native), bytes, false);
        if (target < 0) return false;
        const other = memory.readFlat(target, bytes);
        if (other < 0) return false;
        cpu._add(value, other, width, true);
    } else setRegister(cpu, 0, width, value);
    const delta = eflags & DIRECTION ? -bytes : bytes;
    if (reads) cpu._setReg(6, native, cpu._reg(6, native) + delta);
    if (stores || compares || scans) cpu._setReg(7, native, cpu._reg(7, native) + delta);
    if (repeat) {
        const context = cpu._repeatContext;
        cpu._setReg(1, native, count - 1);
        if (count > 1 && (!(compares || scans) || (repeat === 0xf3) === ((cpu.eflags & ZERO) !== 0))) {
            if (!context || context.cs !== cpu.cs || context.eip !== cpu.eip) {
                cpu._repeatContext = {cs: cpu.cs, eip: cpu.eip, flags: eflags >>> 0};
            }
            return true;
        }
        cpu._repeatContext = null;
    }
    cpu.eip = next;
    return true;
}

/** One transfer between a port and memory. This repetition leaves no record of the flags. */
function runPortString(plan, cpu, memory) {
    const {width, native, repeat} = plan, bytes = width >>> 3, input = plan.kind === INPUT_STRING;
    const next = (cpu.eip + plan.length) >>> 0, count = repeat ? cpu._reg(1, native) : 1;
    if (count !== 0) {
        const port = cpu.edx & 0xffff, pointer = input ? 7 : 6;
        if (!permits(cpu, port, width)) return false;
        const linear = linearOf(cpu, input ? ES : plan.segment, cpu._reg(pointer, native), bytes, input);
        if (linear < 0) return false;
        if (input) {
            const value = memory.reserveFlat(linear, bytes) ? memory.readPort(port, bytes) : -1;
            if (value < 0) return false;
            memory.writeFlat(value);
        } else {
            const value = memory.readFlat(linear, bytes);
            if (value < 0 || !memory.writePort(port, bytes, value)) return false;
        }
        cpu._setReg(pointer, native, cpu._reg(pointer, native) + (cpu.eflags & DIRECTION ? -bytes : bytes));
        if (repeat) cpu._setReg(1, native, count - 1);
        if (count > 1) return true;
    }
    cpu.eip = next;
    return true;
}

/**
 * Execute a plan at CS:EIP. `memory` reads linear addresses, answering -1 where
 * it cannot, and reserves the place of a write before `writeFlat` fills it. Its
 * ports answer or take a value at once, or refuse it and stay as they were.
 */
export function runFlat(plan, cpu, memory) {
    const {kind, width} = plan;
    let next = (cpu.eip + plan.length) >>> 0;
    switch (kind) {
    case LOAD: {
        const value = operandOf(plan, cpu, memory, width);
        if (value < 0) return false;
        setRegister(cpu, plan.register, width, value);
        break;
    }
    case STORE: case STORE_IMMEDIATE: {
        const value = kind === STORE ? register(cpu, plan.register, width) : plan.immediate;
        if (!reserved(plan, cpu, memory)) return false;
        store(plan, cpu, memory, value);
        break;
    }
    case ADDRESS:
        cpu._setReg(plan.register, width, offsetOf(plan, cpu));
        break;
    case TO_MEMORY: case IMMEDIATE: {
        const compares = plan.operation === COMPARE;
        const left = compares ? operandOf(plan, cpu, memory, width) : changing(plan, cpu, memory);
        if (left < 0) return false;
        const result = cpu._alu(plan.operation, left,
            kind === IMMEDIATE ? plan.immediate : register(cpu, plan.register, width), width);
        if (!compares) store(plan, cpu, memory, result);
        break;
    }
    case TO_REGISTER: {
        const right = operandOf(plan, cpu, memory, width);
        if (right < 0) return false;
        const result = cpu._alu(plan.operation, register(cpu, plan.register, width), right, width);
        if (plan.operation !== COMPARE) setRegister(cpu, plan.register, width, result);
        break;
    }
    case TEST: case TEST_IMMEDIATE: {
        const value = operandOf(plan, cpu, memory, width);
        if (value < 0) return false;
        cpu._setLogic(value & (kind === TEST ? register(cpu, plan.register, width) : plan.immediate), width);
        break;
    }
    case STEP: {
        const value = changing(plan, cpu, memory);
        if (value < 0) return false;
        const carry = cpu.eflags & CARRY, result = cpu._add(value, 1, width, plan.operation !== 0);
        cpu.eflags = (cpu.eflags & ~CARRY) | carry;
        store(plan, cpu, memory, result);
        break;
    }
    case JUMP_IF:
        if (!cpu._condition(plan.operation)) break;
        // falls through
    case JUMP:
        next = ((next + plan.immediate) & plan.mask) >>> 0;
        if (!enters(cpu, next)) return false;
        break;
    case CALL: {
        const target = ((next + plan.immediate) & plan.mask) >>> 0;
        if (!enters(cpu, target) || !push(cpu, memory, next, width >>> 3)) return false;
        next = target;
        break;
    }
    case JUMP_TO: case CALL_TO: {
        const target = operandOf(plan, cpu, memory, width);
        if (target < 0 || !enters(cpu, target) || (kind === CALL_TO && !push(cpu, memory, next, width >>> 3))) return false;
        next = target;
        break;
    }
    case RETURN: {
        const target = stacked(cpu, memory, 4, width >>> 3);
        if (target < 0 || !enters(cpu, target)) return false;
        release(cpu, 4, (width >>> 3) + plan.immediate);
        next = target;
        break;
    }
    case PUSH: case PUSH_IMMEDIATE: {
        const value = kind === PUSH ? operandOf(plan, cpu, memory, width) : plan.immediate >>> 0;
        if (value < 0 || !push(cpu, memory, value, width >>> 3)) return false;
        break;
    }
    case POP: {
        const value = stacked(cpu, memory, 4, width >>> 3);
        if (value < 0) return false;
        release(cpu, 4, width >>> 3);
        cpu._setReg(plan.operand, width, value);
        break;
    }
    case LEAVE: {
        const value = stacked(cpu, memory, 5, width >>> 3);
        if (value < 0) return false;
        release(cpu, 5, width >>> 3);
        cpu._setReg(5, width, value);
        break;
    }
    case SHIFT: {
        const value = changing(plan, cpu, memory);
        if (value < 0) return false;
        const count = plan.immediate === COUNT_IN_CL ? cpu.ecx & 31 : plan.immediate;
        if (count) store(plan, cpu, memory, cpu._shift(value, width, plan.operation, count));
        break;
    }
    case EXTEND: {
        const value = operandOf(plan, cpu, memory, plan.immediate);
        if (value < 0) return false;
        cpu._setReg(plan.register, width, !plan.operation ? value : plan.immediate === 8 ? signed8(value) : signed16(value));
        break;
    }
    case MULTIPLY: {
        const value = operandOf(plan, cpu, memory, width);
        if (value < 0) return false;
        const signed = width === 32 ? value | 0 : signed16(value);
        const other = plan.operation ? plan.immediate :
            width === 32 ? cpu._reg(plan.register, 32) | 0 : signed16(cpu._reg(plan.register, 16));
        // A product which fits is exact, and one which does not stays outside when it rounds.
        const product = signed * other, result = width === 32 ? Math.imul(signed, other) : signed16(product);
        cpu._setReg(plan.register, width, result);
        cpu.eflags &= ~(CARRY | OVERFLOW);
        if (result !== product) cpu.eflags |= CARRY | OVERFLOW;
        break;
    }
    case SET_IF:
        if (!reserved(plan, cpu, memory)) return false;
        store(plan, cpu, memory, Number(cpu._condition(plan.operation)));
        break;
    case NOT: case NEGATE: {
        const value = changing(plan, cpu, memory);
        if (value < 0) return false;
        store(plan, cpu, memory, kind === NOT ? ~value : cpu._add(0, value, width, true));
        break;
    }
    case EXCHANGE: {
        const value = register(cpu, plan.operand, width);
        setRegister(cpu, plan.operand, width, register(cpu, plan.register, width));
        setRegister(cpu, plan.register, width, value);
        break;
    }
    case WIDEN:
        cpu._setReg(0, width, width === 32 ? signed16(cpu.eax) : signed8(cpu.eax));
        break;
    case SIGN:
        cpu._setReg(2, width, (width === 32 ? cpu.eax | 0 : signed16(cpu.eax)) < 0 ? -1 : 0);
        break;
    case FLAGS:
        cpu.eflags = (cpu.eflags & plan.immediate) ^ plan.operation;
        break;
    case LOOP: {
        // LOOPNE, LOOPE, LOOP and JCXZ.
        const {native, operation} = plan, count = operation === 3 ? cpu._reg(1, native) : (cpu._reg(1, native) - 1) & plan.mask;
        if (operation === 3 ? count === 0 :
            count !== 0 && (operation === 2 || (operation === 1) === ((cpu.eflags & ZERO) !== 0))) {
            next = ((next + plan.immediate) & plan.mask) >>> 0;
            if (!enters(cpu, next)) return false;
        }
        if (operation !== 3) cpu._setReg(1, native, count);
        break;
    }
    case TRANSLATE: {
        const linear = linearOf(cpu, plan.segment, ((cpu.ebx + (cpu.eax & 255)) & plan.mask) >>> 0, 1, false);
        const value = linear < 0 ? -1 : memory.readFlat(linear, 1);
        if (value < 0) return false;
        cpu._setReg8(0, value);
        break;
    }
    case ENTER: {
        const stack = stackWidth(cpu), bytes = width >>> 3, mask = stack === 32 ? -1 : 0xffff;
        const frame = ((cpu.esp - bytes) & mask) >>> 0, end = ((frame - plan.immediate) & mask) >>> 0;
        if ((plan.immediate && linearOf(cpu, SS, end, plan.immediate, false) < 0) ||
            !push(cpu, memory, cpu._reg(5, width), bytes)) return false;
        cpu._setReg(5, width, frame);
        cpu._setReg(4, stack, end);
        break;
    }
    case FROM_SEGMENT:
        if (!reserved(plan, cpu, memory)) return false;
        store(plan, cpu, memory, cpu._segValue(plan.register));
        break;
    case TO_SEGMENT: {
        const selector = loadsPlainly(cpu) ? operandOf(plan, cpu, memory, 16) : -1;
        if (selector < 0) return false;
        cpu._loadSeg(plan.register, selector);
        break;
    }
    case PUSH_SEGMENT:
        if (!push(cpu, memory, cpu._segValue(plan.operand), 2)) return false;
        break;
    case POP_SEGMENT: {
        const selector = loadsPlainly(cpu) ? stacked(cpu, memory, 4, 2) : -1;
        if (selector < 0) return false;
        release(cpu, 4, 2);
        cpu._loadSeg(plan.operand, selector);
        break;
    }
    case FAR_POINTER: {
        if (!loadsPlainly(cpu)) return false;
        const bytes = width >>> 3, offset = offsetOf(plan, cpu);
        const first = linearOf(cpu, plan.segment, offset, bytes, false);
        const second = linearOf(cpu, plan.segment, ((offset + bytes) & plan.mask) >>> 0, 2, false);
        if (first < 0 || second < 0) return false;
        const value = memory.readFlat(first, bytes);
        if (value < 0) return false;
        const selector = memory.readFlat(second, 2);
        if (selector < 0) return false;
        cpu._loadSeg(plan.operand, selector);
        cpu._setReg(plan.register, width, value);
        break;
    }
    case INPUT: case OUTPUT: {
        const port = plan.operand === PORT_IN_DX ? cpu.edx & 0xffff : plan.operand;
        if (!permits(cpu, port, width)) return false;
        if (kind === OUTPUT) {
            if (!memory.writePort(port, width >>> 3, register(cpu, 0, width))) return false;
            break;
        }
        const value = memory.readPort(port, width >>> 3);
        if (value < 0) return false;
        setRegister(cpu, 0, width, value);
        break;
    }
    case INPUT_STRING: case OUTPUT_STRING:
        return runPortString(plan, cpu, memory);
    default:
        return runString(plan, cpu, memory);
    }
    cpu.eip = next;
    return true;
}
