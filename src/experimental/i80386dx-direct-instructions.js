import {SEG_CS, SEG_DS, SEG_ES, SEG_SS} from './i80386.js';

// Whole-instruction execution for the simple real-mode forms which the boot
// CPU admits. It applies only while a directly mapped store answers every
// cycle. All reads come first and have no side effects, so an instruction that
// needs anything else is left untouched for the cycle-by-cycle path.

const CF = 1, IF = 0x200, DF = 0x400;
const TRACE_RESUME_VIRTUAL = 0x30100;
// Seven code bytes, a split operand read and a split operand write.
const MAX_CYCLES = 11, MAX_BYTES = 7;

const SEGMENTS = [SEG_ES, SEG_CS, SEG_SS, SEG_DS];
const [BX, SP, BP, SI, DI] = [3, 4, 5, 6, 7];
// [base, index, segment] for each 16-bit r/m address form.
const ADDRESS_FORMS = [
    [BX, SI, SEG_DS], [BX, DI, SEG_DS], [BP, SI, SEG_SS], [BP, DI, SEG_SS],
    [SI, -1, SEG_DS], [DI, -1, SEG_DS], [BP, -1, SEG_SS], [BX, -1, SEG_DS]
];

let operation = 0;
// Operations up to MOVE_TO_SEGMENT and from PUSH_RM on read their r/m operand.
const ALU_TO_RM = operation++, ALU_TO_REG = operation++, ALU_IMMEDIATE = operation++, TEST = operation++,
    TEST_IMMEDIATE = operation++, NOT = operation++, NEGATE = operation++, STEP = operation++, SHIFT = operation++,
    MOVE_TO_REG = operation++, MOVE_TO_SEGMENT = operation++, MOVE_TO_RM = operation++, MOVE_IMMEDIATE = operation++, MOVE_FROM_SEGMENT = operation++,
    LOAD_POINTER = operation++, LOAD_ADDRESS = operation++, EXCHANGE = operation++,
    SIGN_BYTE = operation++, SIGN_WORD = operation++, FLAG = operation++, NONE = operation++,
    BRANCH = operation++, JUMP = operation++, JUMP_CX_ZERO = operation++, LOOP = operation++,
    PUSH_RM = operation++, PUSH_SEGMENT = operation++, PUSH_FLAGS = operation++, CALL = operation++, CALL_RM = operation++,
    JUMP_RM = operation++, POP_RM = operation++, POP_SEGMENT = operation++, RETURN = operation++;

/**
 * Describe one admitted form for direct execution, or return null. The plan
 * comes from the opcode alone, and must agree with the bus accesses of `form`.
 */
export function directPlan(opcode, modRM, form) {
    const plan = {
        operation: NONE, width: opcode & 1 ? 2 : 1, detail: 0, reg: 0, rm: 0,
        // A register operand has no address. Base -1 is an absolute address.
        memory: false, base: -1, index: -1, segment: SEG_DS, displacementBytes: 0,
        load: 0, store: false, stack: 0, prefixBytes: 1, immediateBytes: 0, length: 0
    };
    const set = fields => Object.assign(plan, fields);
    const operand = fields => {
        if (modRM === null) return;
        const mode = modRM >>> 6;
        set({reg: (modRM >>> 3) & 7, rm: modRM & 7, prefixBytes: 2, memory: mode !== 3, ...fields});
        if (mode === 3) return;
        if (mode === 0 && plan.rm === 6) plan.displacementBytes = 2;
        else {
            [plan.base, plan.index, plan.segment] = ADDRESS_FORMS[plan.rm];
            plan.displacementBytes = mode;
        }
    };
    const direct = fields => set({memory: true, displacementBytes: 2, ...fields});
    const push = fields => set({stack: -2, width: 2, ...fields});
    const pop = fields => set({stack: 2, width: 2, ...fields});
    const extension = modRM === null ? -1 : (modRM >>> 3) & 7;

    if (opcode < 0x40 && (opcode & 7) < 4) {
        operand({operation: opcode & 2 ? ALU_TO_REG : ALU_TO_RM, detail: opcode & 0x38, load: plan.width,
            store: !(opcode & 2) && (opcode & 0x38) !== 0x38});
    } else if (opcode < 0x40 && (opcode & 7) < 6) {
        set({operation: ALU_IMMEDIATE, detail: opcode & 0x38, immediateBytes: plan.width, store: (opcode & 0x38) !== 0x38});
    } else if (opcode >= 0x40 && opcode < 0x50) {
        set({operation: STEP, width: 2, rm: opcode & 7, detail: opcode >>> 3 & 1, store: true});
    } else if (opcode >= 0x50 && opcode < 0x58) push({operation: PUSH_RM, rm: opcode & 7});
    else if (opcode >= 0x58 && opcode < 0x60) pop({operation: POP_RM, rm: opcode & 7, store: true});
    else if (opcode >= 0x70 && opcode < 0x80) set({operation: BRANCH, detail: opcode & 15, immediateBytes: 1});
    else if (opcode > 0x90 && opcode < 0x98) set({operation: EXCHANGE, width: 2, reg: 0, rm: opcode & 7, store: true});
    else if (opcode >= 0xb0 && opcode < 0xc0) {
        set({operation: MOVE_IMMEDIATE, width: opcode < 0xb8 ? 1 : 2, rm: opcode & 7,
            immediateBytes: opcode < 0xb8 ? 1 : 2, store: true});
    } else switch (opcode) {
        case 0x06: case 0x0e: case 0x16: case 0x1e:
            push({operation: PUSH_SEGMENT, detail: SEGMENTS[opcode >>> 3]});
            break;
        case 0x07: case 0x1f:
            pop({operation: POP_SEGMENT, detail: SEGMENTS[opcode >>> 3]});
            break;
        case 0x80: case 0x81: case 0x83:
            operand({operation: ALU_IMMEDIATE, detail: extension << 3, load: plan.width,
                immediateBytes: opcode === 0x81 ? 2 : 1, store: extension !== 7});
            break;
        case 0x84: case 0x85: operand({operation: TEST, load: plan.width}); break;
        // Memory XCHG locks the bus and stays on the full path.
        case 0x86: case 0x87: operand({operation: EXCHANGE, store: true}); if (plan.memory) return null; break;
        case 0x88: case 0x89: operand({operation: MOVE_TO_RM, store: true}); break;
        case 0x8a: case 0x8b: operand({operation: MOVE_TO_REG, load: plan.width}); break;
        case 0x8c:
            if (extension > 3) return null;
            operand({operation: MOVE_FROM_SEGMENT, width: 2, detail: SEGMENTS[extension], store: true});
            break;
        case 0x8d:
            operand({operation: LOAD_ADDRESS});
            if (!plan.memory) return null;
            break;
        case 0x8e:
            // SS also starts an interrupt shadow; CS is not a valid target.
            if (extension !== 0 && extension !== 3) return null;
            operand({operation: MOVE_TO_SEGMENT, width: 2, detail: SEGMENTS[extension], load: 2});
            break;
        case 0x8f:
            if (extension !== 0) return null;
            operand({operation: POP_RM, width: 2, stack: 2, store: true});
            break;
        case 0x90: break;
        case 0x98: set({operation: SIGN_BYTE}); break;
        case 0x99: set({operation: SIGN_WORD}); break;
        case 0x9c: push({operation: PUSH_FLAGS}); break;
        case 0xa0: case 0xa1: direct({operation: MOVE_TO_REG, load: plan.width}); break;
        case 0xa2: case 0xa3: direct({operation: MOVE_TO_RM, store: true}); break;
        case 0xa8: case 0xa9: set({operation: TEST_IMMEDIATE, immediateBytes: plan.width}); break;
        case 0xc2: pop({operation: RETURN, immediateBytes: 2}); break;
        case 0xc3: pop({operation: RETURN}); break;
        case 0xc4: case 0xc5:
            operand({operation: LOAD_POINTER, detail: opcode === 0xc4 ? SEG_ES : SEG_DS, load: 4, width: 4});
            if (!plan.memory) return null;
            break;
        case 0xc6: case 0xc7:
            if (extension !== 0) return null;
            operand({operation: MOVE_IMMEDIATE, immediateBytes: plan.width, store: true});
            break;
        case 0xd0: case 0xd1: case 0xd2: case 0xd3:
            // A zero CL count writes nothing back, so memory shifts by CL differ.
            operand({operation: SHIFT, detail: extension, load: plan.width, store: true,
                immediateBytes: 0});
            plan.shiftByCL = opcode >= 0xd2;
            if (plan.shiftByCL && plan.memory) return null;
            break;
        case 0xe2: set({operation: LOOP, immediateBytes: 1}); break;
        case 0xe3: set({operation: JUMP_CX_ZERO, immediateBytes: 1}); break;
        case 0xe8: push({operation: CALL, immediateBytes: 2}); break;
        case 0xe9: set({operation: JUMP, immediateBytes: 2}); break;
        case 0xeb: set({operation: JUMP, immediateBytes: 1}); break;
        case 0xf6: case 0xf7:
            if (extension === 0) operand({operation: TEST_IMMEDIATE, load: plan.width, immediateBytes: plan.width});
            else if (extension === 2) operand({operation: NOT, load: plan.width, store: true});
            else if (extension === 3) operand({operation: NEGATE, load: plan.width, store: true});
            else return null;
            break;
        case 0xf8: set({operation: FLAG, detail: CF}); break;
        case 0xf9: set({operation: FLAG, detail: CF, reg: 1}); break;
        case 0xfa: set({operation: FLAG, detail: IF}); break;
        case 0xfc: set({operation: FLAG, detail: DF}); break;
        case 0xfd: set({operation: FLAG, detail: DF, reg: 1}); break;
        case 0xfe: case 0xff:
            if (extension < 2) operand({operation: STEP, detail: extension, load: plan.width, store: true});
            else if (opcode === 0xff && extension === 2) operand({operation: CALL_RM, load: 2, stack: -2});
            else if (opcode === 0xff && extension === 4) operand({operation: JUMP_RM, load: 2});
            else if (opcode === 0xff && extension === 6) operand({operation: PUSH_RM, load: 2, stack: -2});
            else return null;
            break;
        default: return null;
    }
    plan.shiftByCL ??= false;
    plan.length = plan.prefixBytes + plan.displacementBytes + plan.immediateBytes;
    if (!plan.memory) plan.load = 0;
    return agrees(plan, form) ? Object.freeze(plan) : null;
}

function agrees(plan, form) {
    const data = plan.memory && plan.operation !== LOAD_ADDRESS;
    const kind = !data ? null : plan.load ? 'memory-read' : 'memory-write';
    const stack = plan.stack === 0 ? null : plan.stack < 0 ? 'push' : 'pop';
    return form.length === plan.length && form.kind === kind && (!data || form.width === plan.width) &&
        form.writeBack === (data && plan.load !== 0 && plan.store) && !form.locked && form.stack === stack &&
        (stack === null || form.stackWidth === 2) && (form.ordinary || stack !== null) && !form.farCall;
}

const word = (cpu, index) => {
    switch (index) {
        case 0: return cpu.eax & 0xffff;
        case 1: return cpu.ecx & 0xffff;
        case 2: return cpu.edx & 0xffff;
        case 3: return cpu.ebx & 0xffff;
        case 4: return cpu.esp & 0xffff;
        case 5: return cpu.ebp & 0xffff;
        case 6: return cpu.esi & 0xffff;
        case 7: return cpu.edi & 0xffff;
        default: return 0;
    }
};

const register = (cpu, index, width) => width === 1 ? cpu._reg8(index) : word(cpu, index);

const setRegister = (cpu, index, width, value) => {
    if (width === 1) cpu._setReg8(index, value);
    else cpu._setReg(index, 16, value);
};

// Physical address of an operand inside its segment, or -1.
const locate = (cache, offset, width) =>
    offset + width - 1 > cache.limit || !cache.present || cache.null || cache.expandDown ? -1
        : (cache.base + offset) >>> 0;

// One access is one bus cycle, or two when it crosses a doubleword.
const cyclesFor = (address, width) => (address & 3) + width > 4 ? 2 : 1;

const load = (store, address, width) => {
    const first = 4 - (address & 3);
    if (width <= first) return store.read(address, width);
    const low = store.read(address, first), high = store.read(address + first, width - first);
    return low < 0 || high < 0 ? -1 : low + high * 2 ** (8 * first);
};

const save = (store, address, width, value) => {
    const first = 4 - (address & 3);
    if (width <= first) store.write(address, width, value);
    else {
        store.write(address, first, value & ((1 << (8 * first)) - 1));
        store.write(address + first, width - first, value >>> (8 * first));
    }
};

/**
 * Execute instructions from an instruction boundary until one needs the
 * cycle-by-cycle path or might not fit in `limit` cycles. `planFor` maps the
 * first two opcode bytes to a form's plan. Returns whether any retired.
 */
export function runDirectInstructions(cpu, store, limit, interruptPending, planFor) {
    if ((cpu.cr0 & 1) || (cpu.eflags & TRACE_RESUME_VIRTUAL) || cpu.halted || cpu.shutdown ||
        cpu._interruptShadow || cpu._nmiShadow || cpu._debugShadow) return false;
    const caches = cpu.segmentCaches;
    const code = caches[SEG_CS], codeBase = code.base, codeLimit = code.limit;
    if (code.default32 || caches[SEG_SS].default32 || !code.present || code.null || code.expandDown) return false;
    const {last, ramBytes} = store;
    let completed = store.completed, retired = 0;
    // The closing transfer of the last instruction. Width 0 is a code byte.
    let lastKind = 'code-read', lastAddress = 0, lastWidth = 0, lastLength = 0;

    while (completed + MAX_CYCLES <= limit && !(interruptPending && (cpu.eflags & IF))) {
        const start = cpu.eip;
        if (start + MAX_BYTES - 1 > codeLimit) break;
        const linear = codeBase + start;
        // Bytes past the instruction are only looked at, never counted.
        const head = store.peekCode(linear);
        if (head < 0) break;
        let position = 0, segment = -1;
        switch (head & 0xff) {
            case 0x26: segment = SEG_ES; position = 1; break;
            case 0x2e: segment = SEG_CS; position = 1; break;
            case 0x36: segment = SEG_SS; position = 1; break;
        }
        const form = planFor((head >>> (8 * position)) & 0xff, (head >>> (8 * position + 8)) & 0xff);
        const plan = form ? form.plan : null;
        if (plan === null || (position && !form.allowsOverride)) break;
        const length = position + plan.length;
        position += plan.prefixBytes;
        let displacement = 0, immediate = 0;
        if (length > position) {
            // At most four bytes follow the opcode and ModRM.
            const tail = store.peekCode(linear + position);
            if (tail < 0) break;
            const {displacementBytes, immediateBytes} = plan;
            if (displacementBytes === 1) displacement = tail << 24 >> 24;
            else if (displacementBytes === 2) displacement = tail & 0xffff;
            if (immediateBytes === 1) immediate = tail >>> (8 * displacementBytes) << 24 >> 24;
            else if (immediateBytes === 2) immediate = tail >>> (8 * displacementBytes) & 0xffff;
        }

        const {width, stack, operation} = plan;
        let cycles = length, value = 0, offset = 0, address = -1, stackOffset = 0, stackAddress = -1;
        if (plan.memory) {
            offset = (word(cpu, plan.base) + word(cpu, plan.index) + displacement) & 0xffff;
            if (operation !== LOAD_ADDRESS) {
                address = locate(caches[segment < 0 ? plan.segment : segment], offset, width);
                if (address < 0) break;
                const accesses = cyclesFor(address, width);
                if (plan.load) {
                    value = load(store, address, width);
                    if (value < 0) break;
                    cycles += accesses;
                }
                if (plan.store) {
                    if (address + width > ramBytes) break;
                    cycles += accesses;
                }
            }
        } else if (operation <= MOVE_TO_SEGMENT || operation >= PUSH_RM) value = register(cpu, plan.rm, width);
        if (stack) {
            stackOffset = stack < 0 ? (cpu.esp - 2) & 0xffff : cpu.esp & 0xffff;
            stackAddress = locate(caches[SEG_SS], stackOffset, 2);
            if (stackAddress < 0) break;
            if (stack < 0) {
                if (stackAddress + 2 > ramBytes) break;
            } else {
                value = load(store, stackAddress, 2);
                if (value < 0) break;
            }
            cycles += cyclesFor(stackAddress, 2);
        }

        // Nothing has changed yet. From here only a branch target outside the
        // code segment still stops, and every branch tests it before it acts.
        const next = start + length;
        let target = next, result = 0;
        switch (operation) {
            case ALU_TO_RM: result = cpu._alu(plan.detail, value, register(cpu, plan.reg, width), 8 * width); break;
            case ALU_TO_REG:
                result = cpu._alu(plan.detail, register(cpu, plan.reg, width), value, 8 * width);
                if (result !== null) setRegister(cpu, plan.reg, width, result);
                break;
            case ALU_IMMEDIATE: result = cpu._alu(plan.detail, value, immediate, 8 * width); break;
            case TEST: cpu._setLogic(value & register(cpu, plan.reg, width), 8 * width); break;
            case TEST_IMMEDIATE: cpu._setLogic(value & immediate, 8 * width); break;
            case NOT: result = ~value; break;
            case NEGATE: result = cpu._add(0, value, 8 * width, true); break;
            case STEP: {
                const carry = cpu.eflags & CF;
                result = cpu._add(value, 1, 8 * width, plan.detail === 1);
                cpu.eflags = (cpu.eflags & ~CF) | carry;
                break;
            }
            case SHIFT: result = cpu._shift(value, 8 * width, plan.detail, plan.shiftByCL ? cpu.ecx & 0xff : 1); break;
            case MOVE_TO_RM: result = register(cpu, plan.reg, width); break;
            case MOVE_TO_REG: setRegister(cpu, plan.reg, width, value); break;
            case MOVE_IMMEDIATE: result = immediate; break;
            case MOVE_FROM_SEGMENT: result = cpu._segValue(plan.detail); break;
            case MOVE_TO_SEGMENT: cpu._loadSeg(plan.detail, value); break;
            case LOAD_POINTER:
                cpu._loadSeg(plan.detail, value >>> 16);
                cpu._setReg(plan.reg, 16, value);
                break;
            case LOAD_ADDRESS: cpu._setReg(plan.reg, 16, offset); break;
            case EXCHANGE:
                result = register(cpu, plan.reg, width);
                setRegister(cpu, plan.reg, width, register(cpu, plan.rm, width));
                break;
            case SIGN_BYTE: cpu._setReg(0, 16, cpu.eax << 24 >> 24); break;
            case SIGN_WORD: cpu._setReg(2, 16, cpu.eax & 0x8000 ? 0xffff : 0); break;
            case FLAG: cpu.eflags = plan.reg ? cpu.eflags | plan.detail : cpu.eflags & ~plan.detail; break;
            case NONE: break;
            case BRANCH: if (cpu._condition(plan.detail)) target = (next + immediate) & 0xffff; break;
            case JUMP: case CALL: target = (next + immediate) & 0xffff; result = next; break;
            case JUMP_CX_ZERO: if ((cpu.ecx & 0xffff) === 0) target = (next + immediate) & 0xffff; break;
            case LOOP: if ((cpu.ecx & 0xffff) !== 1) target = (next + immediate) & 0xffff; break;
            case PUSH_RM: result = value; break;
            case PUSH_SEGMENT: result = cpu._segValue(plan.detail); break;
            case PUSH_FLAGS: result = (cpu.eflags & 0x7fd5) | 2; break;
            case CALL_RM: target = value; result = next; break;
            case JUMP_RM: target = value; break;
            case POP_RM: result = value; break;
            case POP_SEGMENT: cpu._loadSeg(plan.detail, value); break;
            case RETURN: target = value; break;
        }
        if (target > codeLimit) break;
        if (operation === LOOP) cpu._setReg(1, 16, cpu.ecx - 1);

        if (stack < 0) {
            save(store, stackAddress, 2, result & 0xffff);
            cpu.sp = stackOffset;
            lastKind = 'memory-write';
            lastAddress = stackAddress;
            lastWidth = 2;
        } else {
            if (stack) cpu.sp = stackOffset + 2 + (operation === RETURN ? immediate : 0);
            if (plan.store) {
                if (address < 0) {
                    if (result !== null) setRegister(cpu, plan.rm, width, result);
                } else save(store, address, width, width === 1 ? result & 0xff : result & 0xffff);
            }
            if (address >= 0) {
                lastKind = plan.store ? 'memory-write' : 'memory-read';
                lastAddress = address;
                lastWidth = width;
            } else if (stack) {
                lastKind = 'memory-read';
                lastAddress = stackAddress;
                lastWidth = 2;
            } else {
                lastKind = 'code-read';
                lastAddress = (linear + length - 1) >>> 0;
                lastWidth = 0;
            }
        }
        cpu.eip = target;
        lastLength = length;
        completed += cycles;
        retired++;
    }
    if (!retired) return false;

    // Reading the closing transfer back gives the value it left on the bus.
    const first = 4 - (lastAddress & 3);
    if (lastWidth > first) {
        lastAddress += first;
        lastWidth -= first;
    }
    last.kind = lastKind;
    last.address = lastAddress;
    last.width = lastWidth || 1;
    last.value = store.read(lastAddress, last.width);
    store.completed = completed;
    cpu.cycles += retired;
    cpu._instructionBytes = lastLength;
    return true;
}
