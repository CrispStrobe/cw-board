/*
 * Common 32-bit protected-mode instructions from a decoded plan.
 *
 * `planFlat` turns the bytes of an instruction into a plan, or null for one
 * which only the core executes. `runFlat` checks everything which could stop
 * the plan before it changes anything. False means that nothing has changed,
 * and the core then executes the instruction and raises any fault.
 */

const LOAD = 0, STORE = 1, STORE_IMMEDIATE = 2, ADDRESS = 3, TO_MEMORY = 4, TO_REGISTER = 5, IMMEDIATE = 6,
    TEST = 7, TEST_IMMEDIATE = 8, STEP = 9, JUMP_IF = 10, JUMP = 11, CALL = 12, RETURN = 13, PUSH = 14,
    PUSH_IMMEDIATE = 15, POP = 16, SHIFT = 17, EXTEND = 18, MULTIPLY = 19, JUMP_TO = 20, CALL_TO = 21, SET_IF = 22,
    NOT = 23, NEGATE = 24, LEAVE = 25, EXCHANGE = 26, WIDEN = 27, SIGN = 28, STRING = 29;

const ES = 0, CS = 1, SS = 2, DS = 3;
const SEGMENTS = new Map([[0x26, 0], [0x2e, 1], [0x36, 2], [0x3e, 3], [0x64, 4], [0x65, 5]]);
const COMPARE = 0x38;
const CARRY = 0x01, DIRECTION = 0x400, OVERFLOW = 0x800;
const COUNT_IN_CL = -1;

/** The most bus cycles which a plan takes after its code bytes. */
export const FLAT_CYCLES = 4;

const signed8 = value => (value << 24) >> 24;
const signed16 = value => (value << 16) >> 16;

/** Read `length` bytes as code with 32-bit operands and addresses by default. */
export function planFlat(bytes, length) {
    let index = 0, width = 32, override = -1, repeat = false;
    for (;; index++) {
        if (bytes[index] === 0x66) width = 16;
        else if (bytes[index] === 0xf3) repeat = true;
        else if (SEGMENTS.has(bytes[index])) override = SEGMENTS.get(bytes[index]);
        else break;
    }
    const opcode = bytes[index] === 0x0f ? 0x100 | bytes[++index] : bytes[index];
    index++;
    const plan = {
        kind: LOAD, width, length, register: 0, operand: 0, inMemory: false, segment: DS, base: -1, scaled: -1, shift: 0,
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

    if (opcode === 0xa4 || opcode === 0xa5 || opcode === 0xaa || opcode === 0xab) {
        return form(STRING, {
            width: byteForm ? 8 : width, segment: override >= 0 ? override : DS, operation: opcode & 0xfe
        });
    }
    if (repeat) return null;
    if (opcode < 0x40) {
        const operation = opcode & 0x38, layout = opcode & 7;
        if (layout > 5) return null;
        if (byteForm) plan.width = 8;
        if (layout > 3) return form(IMMEDIATE, {operation, immediate: immediate(operandBytes())});
        return modRM() ? form(layout > 1 ? TO_REGISTER : TO_MEMORY, {operation}) : null;
    }
    if (opcode < 0x50) return form(STEP, {operand: opcode & 7, operation: opcode & 8});
    if (opcode < 0x58) return form(PUSH, {operand: opcode & 7});
    if (opcode < 0x60) return form(POP, {operand: opcode & 7});
    // With a 16-bit operand the branches cut EIP.
    const nearBranch = width === 32;
    if (opcode >= 0x70 && opcode < 0x80) {
        return nearBranch ? form(JUMP_IF, {operation: opcode & 15, immediate: immediate(1)}) : null;
    }
    if (opcode >= 0x90 && opcode < 0x98) return form(EXCHANGE, {operand: opcode & 7});
    if (opcode >= 0xb0 && opcode < 0xc0) {
        if (opcode < 0xb8) plan.width = 8;
        return form(STORE_IMMEDIATE, {operand: opcode & 7, immediate: immediate(operandBytes())});
    }
    if (opcode >= 0x180 && opcode < 0x190) {
        return nearBranch ? form(JUMP_IF, {operation: opcode & 15, immediate: immediate(4)}) : null;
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
    case 0x88: case 0x89: case 0x8a: case 0x8b:
        if (byteForm) plan.width = 8;
        return modRM() ? form(opcode & 2 ? LOAD : STORE) : null;
    case 0x8d: return modRM() && plan.inMemory ? form(ADDRESS) : null;
    case 0x98: return form(WIDEN);
    case 0x99: return form(SIGN);
    case 0xa0: case 0xa1: case 0xa2: case 0xa3:
        if (byteForm) plan.width = 8;
        return form(opcode & 2 ? STORE : LOAD, {
            inMemory: true, segment: override >= 0 ? override : DS, displacement: immediate(4)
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
    case 0xc9: return nearBranch ? form(LEAVE) : null;
    case 0xe8: return nearBranch ? form(CALL, {immediate: immediate(4)}) : null;
    case 0xe9: return nearBranch ? form(JUMP, {immediate: immediate(4)}) : null;
    case 0xeb: return nearBranch ? form(JUMP, {immediate: immediate(1)}) : null;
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
    return offset >>> 0;
}

/** The linear address of an operand, or -1 where the core has to look. */
function linearOf(cpu, segment, offset, bytes, write) {
    const cache = cpu.segmentCaches[segment];
    if (cache.null || !cache.present || cache.expandDown || offset + bytes - 1 > cache.limit ||
        (write ? !cache.writable : cache.code && !cache.readable)) return -1;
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

function push(cpu, memory, value, bytes) {
    if (!cpu.segmentCaches[SS].default32) return false;
    const next = (cpu.esp - bytes) >>> 0, linear = linearOf(cpu, SS, next, bytes, true);
    if (linear < 0 || !memory.reserveFlat(linear, bytes)) return false;
    memory.writeFlat(value);
    cpu.esp = next;
    return true;
}

/** The value at `offset` on a 32-bit stack, or -1. */
function stacked(cpu, memory, offset, bytes) {
    const linear = cpu.segmentCaches[SS].default32 ? linearOf(cpu, SS, offset >>> 0, bytes, false) : -1;
    return linear < 0 ? -1 : memory.readFlat(linear, bytes);
}

const enters = (cpu, target) => target <= cpu.segmentCaches[CS].limit;

/** One transfer. The core starts and ends each repetition, which keeps its record of the flags. */
function runString(plan, cpu, memory) {
    const {width, repeat} = plan, bytes = width >>> 3, moves = plan.operation === 0xa4;
    if (repeat) {
        const context = cpu._repeatContext;
        if (!context || context.cs !== cpu.cs || context.eip !== cpu.eip || cpu.ecx <= 1) return false;
    }
    const target = linearOf(cpu, ES, cpu.edi, bytes, true);
    if (target < 0 || !memory.reserveFlat(target, bytes)) return false;
    let value = 0;
    if (moves) {
        const source = linearOf(cpu, plan.segment, cpu.esi, bytes, false);
        if (source < 0) return false;
        value = memory.readFlat(source, bytes);
        if (value < 0) return false;
    } else value = register(cpu, 0, width);
    memory.writeFlat(value);
    const delta = cpu.eflags & DIRECTION ? -bytes : bytes;
    if (moves) cpu.esi = (cpu.esi + delta) >>> 0;
    cpu.edi = (cpu.edi + delta) >>> 0;
    if (repeat) cpu.ecx--;
    else cpu.eip = (cpu.eip + plan.length) >>> 0;
    return true;
}

/**
 * Execute a plan at CS:EIP. `memory` reads linear addresses, answering -1 where
 * it cannot, and reserves the place of a write before `writeFlat` fills it.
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
        next = (next + plan.immediate) >>> 0;
        if (!enters(cpu, next)) return false;
        break;
    case CALL: {
        const target = (next + plan.immediate) >>> 0;
        if (!enters(cpu, target) || !push(cpu, memory, next, 4)) return false;
        next = target;
        break;
    }
    case JUMP_TO: case CALL_TO: {
        const target = operandOf(plan, cpu, memory, 32);
        if (target < 0 || !enters(cpu, target) || (kind === CALL_TO && !push(cpu, memory, next, 4))) return false;
        next = target;
        break;
    }
    case RETURN: {
        const target = stacked(cpu, memory, cpu.esp, 4);
        if (target < 0 || !enters(cpu, target)) return false;
        cpu.esp = (cpu.esp + 4 + plan.immediate) >>> 0;
        next = target;
        break;
    }
    case PUSH: case PUSH_IMMEDIATE: {
        const value = kind === PUSH ? operandOf(plan, cpu, memory, width) : plan.immediate >>> 0;
        if (value < 0 || !push(cpu, memory, value, width >>> 3)) return false;
        break;
    }
    case POP: {
        const value = stacked(cpu, memory, cpu.esp, width >>> 3);
        if (value < 0) return false;
        cpu.esp = (cpu.esp + (width >>> 3)) >>> 0;
        cpu._setReg(plan.operand, width, value);
        break;
    }
    case LEAVE: {
        const value = stacked(cpu, memory, cpu.ebp, 4);
        if (value < 0) return false;
        cpu.esp = (cpu.ebp + 4) >>> 0;
        cpu.ebp = value;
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
        const value = cpu._reg(plan.operand, width);
        cpu._setReg(plan.operand, width, cpu._reg(0, width));
        cpu._setReg(0, width, value);
        break;
    }
    case WIDEN:
        cpu._setReg(0, width, width === 32 ? signed16(cpu.eax) : signed8(cpu.eax));
        break;
    case SIGN:
        cpu._setReg(2, width, (width === 32 ? cpu.eax | 0 : signed16(cpu.eax)) < 0 ? -1 : 0);
        break;
    default:
        return runString(plan, cpu, memory);
    }
    cpu.eip = next;
    return true;
}
