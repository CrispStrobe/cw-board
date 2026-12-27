import {SEG_CS, SEG_DS, SEG_ES, SEG_SS} from './i80386.js';

// Whole-instruction execution for the simple real-mode forms which the boot
// CPU admits. It applies only while a directly mapped store answers every
// cycle. All reads come first and have no side effects, so an instruction that
// needs anything else is left untouched for the cycle-by-cycle path.

const CF = 1, ZF = 0x40, TF = 0x100, IF = 0x200, DF = 0x400, OF = 0x800;
const TRACE_RESUME_VIRTUAL = 0x30100;
// Seven code bytes, a split operand read and a split operand write. INT needs
// two code bytes, its vector and at most six stack cycles.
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
// Those from CALL_FAR load CS, and those from INTERRUPT have a routine of their own.
const ALU_TO_RM = operation++, ALU_TO_REG = operation++, ALU_IMMEDIATE = operation++, TEST = operation++,
    TEST_IMMEDIATE = operation++, NOT = operation++, NEGATE = operation++,
    MULTIPLY = operation++, DIVIDE = operation++, STEP = operation++, SHIFT = operation++,
    MOVE_TO_REG = operation++, MOVE_TO_SEGMENT = operation++, MOVE_TO_RM = operation++, MOVE_IMMEDIATE = operation++, MOVE_FROM_SEGMENT = operation++,
    LOAD_POINTER = operation++, LOAD_ADDRESS = operation++, EXCHANGE = operation++,
    SIGN_BYTE = operation++, SIGN_WORD = operation++, FLAG = operation++, COMPLEMENT_CARRY = operation++,
    LOAD_FLAGS = operation++, STORE_FLAGS = operation++, ALLOW_INTERRUPTS = operation++, NONE = operation++,
    BRANCH = operation++, JUMP = operation++, JUMP_CX_ZERO = operation++, LOOP = operation++,
    PUSH_RM = operation++, PUSH_IMMEDIATE = operation++, PUSH_SEGMENT = operation++, PUSH_FLAGS = operation++, CALL = operation++, CALL_RM = operation++,
    JUMP_RM = operation++, POP_RM = operation++, POP_SEGMENT = operation++, RETURN = operation++,
    CALL_FAR = operation++, JUMP_FAR = operation++, RETURN_FAR = operation++, RETURN_INTERRUPT = operation++,
    INTERRUPT = operation++, INPUT = operation++, OUTPUT = operation++, STRING = operation++;

// String details.
const MOVE = 1, STORE = 2, LOAD = 3, SCAN = 4, COMPARE = 5;

/**
 * Describe one admitted form for direct execution, or return null. The plan
 * comes from the opcode alone, and must agree with the bus accesses of `form`.
 */
export function directPlan(opcode, modRM, form) {
    const plan = {
        operation: NONE, width: opcode & 1 ? 2 : 1, detail: 0, reg: 0, rm: 0,
        // A register operand has no address. Base -1 is an absolute address.
        memory: false, base: -1, index: -1, segment: SEG_DS, displacementBytes: 0,
        load: 0, store: false, stack: 0, prefixBytes: 1, immediateBytes: 0, length: 0,
        shiftByCL: false, repeat: 0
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
    const string = (code, repeat) => {
        const detail = {0xa4: MOVE, 0xa6: COMPARE, 0xaa: STORE, 0xac: LOAD, 0xae: SCAN}[code & 0xfe];
        if (detail) set({operation: STRING, detail, width: code & 1 ? 2 : 1, repeat, prefixBytes: repeat ? 2 : 1});
    };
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
        case 0x68: push({operation: PUSH_IMMEDIATE, immediateBytes: 2}); break;
        case 0x6a: push({operation: PUSH_IMMEDIATE, immediateBytes: 1}); break;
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
            // CS is not a valid target.
            if (extension === 1 || extension > 3) return null;
            operand({operation: MOVE_TO_SEGMENT, width: 2, detail: SEGMENTS[extension], load: 2});
            break;
        case 0x8f:
            if (extension !== 0) return null;
            operand({operation: POP_RM, width: 2, stack: 2, store: true});
            break;
        case 0x90: break;
        case 0x98: set({operation: SIGN_BYTE}); break;
        case 0x99: set({operation: SIGN_WORD}); break;
        case 0x9a: set({operation: CALL_FAR, stack: -4, width: 4, immediateBytes: 4}); break;
        case 0x9c: push({operation: PUSH_FLAGS}); break;
        case 0x9e: set({operation: LOAD_FLAGS}); break;
        case 0x9f: set({operation: STORE_FLAGS}); break;
        case 0xa0: case 0xa1: direct({operation: MOVE_TO_REG, load: plan.width}); break;
        case 0xa2: case 0xa3: direct({operation: MOVE_TO_RM, store: true}); break;
        case 0xa4: case 0xa5: case 0xa6: case 0xa7: case 0xaa: case 0xab: case 0xac: case 0xad: case 0xae: case 0xaf:
            string(opcode, 0);
            break;
        case 0xf2: case 0xf3: string(modRM, opcode); break;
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
        case 0xc0: case 0xc1: case 0xd0: case 0xd1: case 0xd2: case 0xd3:
            operand({operation: SHIFT, detail: extension, load: plan.width, store: true,
                immediateBytes: opcode < 0xd0 ? 1 : 0});
            plan.shiftByCL = opcode >= 0xd2;
            break;
        case 0xca: pop({operation: RETURN_FAR, immediateBytes: 2}); break;
        case 0xcb: pop({operation: RETURN_FAR}); break;
        case 0xcd: set({operation: INTERRUPT, immediateBytes: 1}); break;
        case 0xcf: pop({operation: RETURN_INTERRUPT}); break;
        case 0xe0: case 0xe1: case 0xe2: set({operation: LOOP, detail: opcode & 3, immediateBytes: 1}); break;
        case 0xe3: set({operation: JUMP_CX_ZERO, immediateBytes: 1}); break;
        case 0xe8: push({operation: CALL, immediateBytes: 2}); break;
        case 0xe9: set({operation: JUMP, immediateBytes: 2}); break;
        case 0xea: set({operation: JUMP_FAR, immediateBytes: 4}); break;
        case 0xeb: set({operation: JUMP, immediateBytes: 1}); break;
        case 0xec: set({operation: INPUT}); break;
        case 0xee: set({operation: OUTPUT}); break;
        case 0xf6: case 0xf7:
            if (extension === 0) operand({operation: TEST_IMMEDIATE, load: plan.width, immediateBytes: plan.width});
            else if (extension === 2) operand({operation: NOT, load: plan.width, store: true});
            else if (extension === 3) operand({operation: NEGATE, load: plan.width, store: true});
            else if (extension > 3) {
                operand({operation: extension < 6 ? MULTIPLY : DIVIDE, detail: extension & 1, load: plan.width});
            } else return null;
            break;
        case 0xf5: set({operation: COMPLEMENT_CARRY}); break;
        case 0xf8: set({operation: FLAG, detail: CF}); break;
        case 0xf9: set({operation: FLAG, detail: CF, reg: 1}); break;
        case 0xfa: set({operation: FLAG, detail: IF}); break;
        case 0xfb: set({operation: ALLOW_INTERRUPTS}); break;
        case 0xfc: set({operation: FLAG, detail: DF}); break;
        case 0xfd: set({operation: FLAG, detail: DF, reg: 1}); break;
        case 0xfe: case 0xff:
            if (extension < 2) operand({operation: STEP, detail: extension, load: plan.width, store: true});
            else if (opcode === 0xff && extension === 2) operand({operation: CALL_RM, load: 2, stack: -2});
            else if (opcode === 0xff && extension === 3) operand({operation: CALL_FAR, width: 4, load: 4, stack: -4});
            else if (opcode === 0xff && extension === 4) operand({operation: JUMP_RM, load: 2});
            else if (opcode === 0xff && extension === 5) operand({operation: JUMP_FAR, width: 4, load: 4});
            else if (opcode === 0xff && extension === 6) operand({operation: PUSH_RM, load: 2, stack: -2});
            else return null;
            if (extension === 5 && !plan.memory) return null;
            break;
        default: return null;
    }
    plan.length = plan.prefixBytes + plan.displacementBytes + plan.immediateBytes;
    if (!plan.memory) plan.load = 0;
    return agrees(plan, form) ? Object.freeze(plan) : null;
}

function agrees(plan, form) {
    if (form.length !== plan.length || form.locked) return false;
    const {operation, detail, width} = plan;
    if (form.moveString || form.storeString || form.loadString || form.scanString || form.compareString ||
        operation === STRING) {
        return operation === STRING && form.repeat === (plan.repeat !== 0) &&
            form[[null, 'moveString', 'storeString', 'loadString', 'scanString', 'compareString'][detail]] === width;
    }
    if (form.softwareInt || operation === INTERRUPT) return operation === INTERRUPT && form.softwareInt;
    if (form.returnWords || operation === RETURN_FAR || operation === RETURN_INTERRUPT) {
        return form.returnWords === (operation === RETURN_FAR ? 2 : operation === RETURN_INTERRUPT ? 3 : 0);
    }
    if (form.farCall || operation === CALL_FAR) {
        return operation === CALL_FAR && form.farCall &&
            (plan.memory ? form.kind === 'memory-read' && form.width === 4 : form.kind === null);
    }
    if (form.inputPort || operation === INPUT) return operation === INPUT && form.inputPort === 'dx';
    const data = plan.memory && plan.operation !== LOAD_ADDRESS;
    const kind = !data ? null : plan.load ? 'memory-read' : 'memory-write';
    const stack = plan.stack === 0 ? null : plan.stack < 0 ? 'push' : 'pop';
    return form.kind === kind && (!data || form.width === width) &&
        form.writeBack === (data && plan.load !== 0 && plan.store) && form.stack === stack &&
        (stack === null || form.stackWidth === 2);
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

// Real-mode segment load. The core puts a new cache object in place each time.
// One made in this batch, by the bits of `fresh`, is not known elsewhere yet
// and can change instead. Returns the new `fresh`.
const loadSegment = (cpu, id, selector, fresh) => {
    if (fresh & (1 << id)) {
        const cache = cpu.segmentCaches[id];
        cpu._setSegValue(id, selector);
        cache.base = selector << 4;
        cache.present = true;
        cache.null = false;
        return fresh;
    }
    cpu._loadSeg(id, selector);
    return fresh | (1 << id);
};

const multiply = (cpu, signed, width, operand) => {
    const unused = 32 - 8 * width;
    const accumulator = register(cpu, 0, width);
    const product = signed ? (accumulator << unused >> unused) * (operand << unused >> unused) : accumulator * operand;
    cpu._setReg(0, 16, product);
    if (width === 2) cpu._setReg(2, 16, product >>> 16);
    const fits = signed ? product === product << unused >> unused : product < 2 ** (8 * width);
    cpu.eflags = fits ? cpu.eflags & ~(CF | OF) : cpu.eflags | CF | OF;
};

// False, with nothing changed, when the division faults.
const divide = (cpu, signed, width, operand) => {
    const unused = 32 - 8 * width;
    const divisor = signed ? operand << unused >> unused : operand;
    if (divisor === 0) return false;
    let dividend = width === 1 ? word(cpu, 0) : word(cpu, 2) * 0x10000 + word(cpu, 0);
    if (signed) dividend = width === 1 ? dividend << 16 >> 16 : dividend | 0;
    const quotient = Math.trunc(dividend / divisor);
    if (signed ? quotient !== quotient << unused >> unused : quotient >= 2 ** (8 * width)) return false;
    const remainder = dividend % divisor;
    if (width === 1) cpu._setReg(0, 16, (remainder & 0xff) << 8 | quotient & 0xff);
    else {
        cpu._setReg(0, 16, quotient);
        cpu._setReg(2, 16, remainder);
    }
    return true;
};

const describe = (last, kind, address, width) => {
    last.kind = kind;
    last.address = address;
    last.width = width;
};

// One string element, or one step of a repeated string: returns its data
// cycles and describes the last of them, or returns -1 with nothing changed.
function stepString(cpu, store, plan, start, next) {
    const {width, detail, repeat} = plan;
    const count = cpu.ecx & 0xffff;
    if (repeat && count === 0) {
        cpu._repeatContext = null;
        cpu.eip = next;
        return 0;
    }
    const {last} = store;
    const source = cpu.esi & 0xffff, destination = cpu.edi & 0xffff;
    let from = -1, to = -1, value = 0, cycles = 0;
    if (detail !== STORE) {
        from = detail === SCAN ? locate(cpu.segmentCaches[SEG_ES], destination, width)
            : locate(cpu.segmentCaches[SEG_DS], source, width);
        if (from < 0) return -1;
        value = load(store, from, width);
        if (value < 0) return -1;
        cycles = cyclesFor(from, width);
    } else value = register(cpu, 0, width);
    if (detail === MOVE || detail === STORE) {
        to = locate(cpu.segmentCaches[SEG_ES], destination, width);
        if (to < 0 || to + width > store.ramBytes) return -1;
        cycles += cyclesFor(to, width);
    }
    let left = 0;
    if (detail === COMPARE) {
        left = value;
        from = locate(cpu.segmentCaches[SEG_ES], destination, width);
        if (from < 0) return -1;
        value = load(store, from, width);
        if (value < 0) return -1;
        cycles += cyclesFor(from, width);
    } else if (detail === SCAN) left = register(cpu, 0, width);

    if (repeat) {
        const context = cpu._repeatContext;
        if (!context || context.cs !== cpu.cs || context.eip !== start) {
            cpu._repeatContext = {cs: cpu.cs, eip: start, flags: cpu.eflags >>> 0};
        }
    }
    if (to >= 0) save(store, to, width, value);
    else if (detail === LOAD) setRegister(cpu, 0, width, value);
    else cpu._add(left, value, 8 * width, true);
    describe(last, to < 0 ? 'memory-read' : 'memory-write', to < 0 ? from : to, width);
    const step = cpu.eflags & DF ? -width : width;
    if (detail === MOVE || detail === LOAD || detail === COMPARE) cpu._setReg(6, 16, source + step);
    if (detail !== LOAD) cpu._setReg(7, 16, destination + step);
    let target = next;
    if (repeat) {
        cpu._setReg(1, 16, count - 1);
        if (count !== 1 && (detail < SCAN || (repeat === 0xf3) === ((cpu.eflags & ZF) !== 0))) target = start;
        else cpu._repeatContext = null;
    }
    cpu.eip = target;
    return cycles;
}

// Real-mode INT: returns its data cycles, or -1 with nothing changed.
function enterInterrupt(cpu, store, vector, next) {
    const {base, limit} = cpu.idtr;
    const entry = (base + 4 * vector) >>> 0;
    if (4 * vector + 3 > limit || (entry & 3)) return -1;
    const stackOffset = (cpu.esp - 6) & 0xffff;
    const frame = locate(cpu.segmentCaches[SEG_SS], stackOffset, 6);
    if (frame < 0 || frame + 6 > store.ramBytes) return -1;
    // An empty vector is the full path's to judge.
    const handler = store.read(entry, 4);
    if (handler <= 0) return -1;
    save(store, frame + 4, 2, cpu.eflags & 0xffff);
    save(store, frame + 2, 2, cpu.cs & 0xffff);
    save(store, frame, 2, next & 0xffff);
    cpu.sp = stackOffset;
    cpu.eflags &= ~(IF | TF);
    cpu._loadSeg(SEG_CS, handler >>> 16);
    cpu.eip = handler & 0xffff;
    describe(store.last, 'memory-write', frame, 2);
    return 1 + cyclesFor(frame, 2) + cyclesFor(frame + 2, 2) + cyclesFor(frame + 4, 2);
}

const DECODED_ENTRIES = 65536;

// A decoded instruction holds while the stamp of the 16-byte line it starts in stays the same.
export const STAMP_LINES = 8192;
export const stampOf = address => (address >>> 4) & (STAMP_LINES - 1);

const emptyEntry = () => ({linear: -1, stamp: -1, plan: null, length: 0, segment: -1, displacement: 0, immediate: 0});
// Holds the place of an entry until its first instruction.
const UNUSED = emptyEntry();

/** Decoded instructions by address. */
export const createDecodedInstructions = () => new Array(DECODED_ENTRIES).fill(UNUSED);

// Fill `entry` from the bytes at `linear`, or return false for any
// instruction that has no plan. Bytes past it are only looked at, never counted.
function decode(entry, store, key, planFor) {
    const linear = key >>> 0;
    entry.linear = -1;
    const head = store.peekCode(linear);
    if (head < 0) return false;
    let position = 0, segment = -1;
    switch (head & 0xff) {
        case 0x26: segment = SEG_ES; position = 1; break;
        case 0x2e: segment = SEG_CS; position = 1; break;
        case 0x36: segment = SEG_SS; position = 1; break;
    }
    const form = planFor((head >>> (8 * position)) & 0xff, (head >>> (8 * position + 8)) & 0xff);
    const plan = form ? form.plan : null;
    if (plan === null || (position && !form.allowsOverride)) return false;
    const length = position + plan.length;
    position += plan.prefixBytes;
    let displacement = 0, immediate = 0;
    if (length > position) {
        // At most four bytes follow the opcode and ModRM.
        const tail = store.peekCode(linear + position);
        if (tail < 0) return false;
        const {displacementBytes, immediateBytes} = plan;
        if (displacementBytes === 1) displacement = tail << 24 >> 24;
        else if (displacementBytes === 2) displacement = tail & 0xffff;
        if (immediateBytes === 1) immediate = tail >>> (8 * displacementBytes) << 24 >> 24;
        else if (immediateBytes === 2) immediate = tail >>> (8 * displacementBytes) & 0xffff;
        else if (immediateBytes === 4) immediate = tail | 0;
    }
    entry.plan = plan;
    entry.length = length;
    entry.segment = segment;
    entry.displacement = displacement;
    entry.immediate = immediate;
    entry.stamp = store.stamps[stampOf(linear)];
    entry.linear = key;
    return true;
}

/**
 * Execute instructions from an instruction boundary until one needs the
 * cycle-by-cycle path or might not fit in `limit` cycles. `planFor` maps the
 * first two opcode bytes to a form's plan. `host` admits software interrupts
 * and counts them. Returns whether any instruction retired.
 */
export function runDirectInstructions(cpu, store, limit, interruptPending, planFor, host) {
    if ((cpu.cr0 & 1) || (cpu.eflags & TRACE_RESUME_VIRTUAL) || (cpu._debugRegisters[7] & 0xff) || cpu.halted || cpu.shutdown ||
        cpu._interruptShadow > 1 || cpu._nmiShadow > 1 || cpu._debugShadow || cpu.eip > 0xffff) return false;
    const caches = cpu.segmentCaches;
    let code = caches[SEG_CS], codeBase = code.base;
    // A real-mode CS load keeps the limit.
    const codeLimit = code.limit;
    if (code.default32 || caches[SEG_SS].default32 || !code.present || code.null || code.expandDown) return false;
    const {last, ramBytes, decoded, stamps} = store;
    // Kept here between instructions: storing it in the CPU allocates a number.
    let eip = cpu.eip | 0;
    let completed = store.completed, retired = 0, fresh = 0;
    // The instruction count at which the next instruction is in a shadow.
    let interruptShadowAt = cpu._interruptShadow ? 0 : -1, nmiShadowAt = cpu._nmiShadow ? 0 : -1;
    // The closing transfer of the last instruction. Width 0 is a code byte.
    let lastKind = 'code-read', lastAddress = 0, lastWidth = 0, lastLength = 0;

    run: while (completed + MAX_CYCLES <= limit && !(interruptPending && (cpu.eflags & IF) && retired !== interruptShadowAt)) {
        const start = eip;
        if (start + MAX_BYTES - 1 > codeLimit) break;
        const linear = (codeBase + start) | 0;
        let entry = decoded[linear & (DECODED_ENTRIES - 1)];
        if (entry.linear !== linear || entry.stamp !== stamps[stampOf(linear)]) {
            if (entry === UNUSED) entry = decoded[linear & (DECODED_ENTRIES - 1)] = emptyEntry();
            if (!decode(entry, store, linear, planFor)) break;
        }
        const {plan, length, segment, displacement, immediate} = entry;

        const {width, stack, operation} = plan;
        if (operation >= INTERRUPT) {
            const next = start + length;
            let cycles = 0;
            if (operation === STRING) {
                cycles = stepString(cpu, store, plan, start, next);
                if (cycles < 0) break;
                eip = cpu.eip | 0;
            } else if (operation === INPUT) {
                const port = cpu.edx & 0xffff, value = store.pollPort(port, 1, completed + length - store.completed);
                if (value < 0) break;
                if (store.paused) limit = 0;
                cpu._setReg8(0, value);
                eip = next;
                describe(last, 'io-read', port, 1);
                last.value = value;
                cycles = 1;
            } else if (operation === OUTPUT) {
                const port = cpu.edx & 0xffff, value = cpu.eax & 0xff;
                if (!store.sendPort(port, value, 1, completed + length - store.completed)) break;
                if (store.paused) limit = 0;
                eip = next;
                describe(last, 'io-write', port, 1);
                last.value = value;
                cycles = 1;
            } else {
                const vector = immediate & 0xff;
                if (!host.admits(vector)) break;
                cycles = enterInterrupt(cpu, store, vector, next);
                if (cycles < 0) break;
                eip = cpu.eip | 0;
                host.entered();
                code = caches[SEG_CS];
                codeBase = code.base;
            }
            if (cycles) {
                lastKind = last.kind;
                lastAddress = last.address;
                lastWidth = last.width;
            } else {
                lastKind = 'code-read';
                lastAddress = (linear + length - 1) >>> 0;
                lastWidth = 0;
            }
            lastLength = length;
            completed += length + cycles;
            retired++;
            continue;
        }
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
            stackOffset = (stack < 0 ? cpu.esp + stack : cpu.esp) & 0xffff;
            stackAddress = locate(caches[SEG_SS], stackOffset, stack < 0 ? -stack : 2);
            if (stackAddress < 0) break;
            if (stack < 0) {
                if (stackAddress - stack > ramBytes) break;
                if (stack === -4) cycles += cyclesFor(stackAddress + 2, 2);
            } else {
                value = load(store, stackAddress, 2);
                if (value < 0) break;
            }
            cycles += cyclesFor(stackAddress, 2);
        }

        // Nothing has changed yet. From here only a branch target outside the
        // code segment still stops, and every branch tests it before it acts.
        const next = start + length;
        let target = next, result = 0, selector = 0;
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
            case MULTIPLY: multiply(cpu, plan.detail === 1, width, value); break;
            case DIVIDE: if (!divide(cpu, plan.detail === 1, width, value)) break run; break;
            case STEP: {
                const carry = cpu.eflags & CF;
                result = cpu._add(value, 1, 8 * width, plan.detail === 1);
                cpu.eflags = (cpu.eflags & ~CF) | carry;
                break;
            }
            case SHIFT: {
                const count = plan.shiftByCL ? cpu.ecx & 31 : plan.immediateBytes ? immediate & 31 : 1;
                // Memory gets no write then.
                if (count === 0 && plan.memory) break run;
                result = cpu._shift(value, 8 * width, plan.detail, count);
                break;
            }
            case MOVE_TO_RM: result = register(cpu, plan.reg, width); break;
            case MOVE_TO_REG: setRegister(cpu, plan.reg, width, value); break;
            case MOVE_IMMEDIATE: result = immediate; break;
            case MOVE_FROM_SEGMENT: result = cpu._segValue(plan.detail); break;
            case MOVE_TO_SEGMENT:
                fresh = loadSegment(cpu, plan.detail, value, fresh);
                if (plan.detail === SEG_SS) interruptShadowAt = nmiShadowAt = retired + 1;
                break;
            case LOAD_POINTER:
                fresh = loadSegment(cpu, plan.detail, value >>> 16, fresh);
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
            case COMPLEMENT_CARRY: cpu.eflags ^= CF; break;
            case LOAD_FLAGS: cpu.eflags = (cpu.eflags & ~0xd5) | (cpu.eax >>> 8 & 0xd5) | 2; break;
            case STORE_FLAGS: cpu._setReg8(4, (cpu.eflags | 2) & 0xff); break;
            case ALLOW_INTERRUPTS:
                cpu.eflags |= IF;
                interruptShadowAt = retired + 1;
                break;
            case NONE: break;
            case BRANCH: if (cpu._condition(plan.detail)) target = (next + immediate) & 0xffff; break;
            case JUMP: case CALL: target = (next + immediate) & 0xffff; result = next; break;
            case JUMP_CX_ZERO: if ((cpu.ecx & 0xffff) === 0) target = (next + immediate) & 0xffff; break;
            case LOOP:
                // LOOPNE, LOOPE and LOOP.
                if ((cpu.ecx & 0xffff) !== 1 &&
                    (plan.detail === 2 || (plan.detail === 1) === ((cpu.eflags & ZF) !== 0))) {
                    target = (next + immediate) & 0xffff;
                }
                break;
            case PUSH_RM: result = value; break;
            case PUSH_IMMEDIATE: result = immediate; break;
            case PUSH_SEGMENT: result = cpu._segValue(plan.detail); break;
            case PUSH_FLAGS: result = (cpu.eflags & 0x7fd5) | 2; break;
            case CALL_RM: target = value; result = next; break;
            case CALL_FAR:
            case JUMP_FAR: {
                const pointer = plan.memory ? value : immediate;
                target = pointer & 0xffff;
                selector = pointer >>> 16;
                result = next;
                break;
            }
            case JUMP_RM: target = value; break;
            case POP_RM: result = value; break;
            case POP_SEGMENT: fresh = loadSegment(cpu, plan.detail, value, fresh); break;
            case RETURN: target = value; break;
            case RETURN_FAR: case RETURN_INTERRUPT: {
                const stackCache = caches[SEG_SS];
                const second = locate(stackCache, (stackOffset + 2) & 0xffff, 2);
                if (second < 0) break run;
                selector = load(store, second, 2);
                if (selector < 0) break run;
                cycles += cyclesFor(second, 2);
                stackAddress = second;
                target = value;
                if (operation === RETURN_FAR) break;
                const third = locate(stackCache, (stackOffset + 4) & 0xffff, 2);
                if (third < 0) break run;
                result = load(store, third, 2);
                if (result < 0) break run;
                cycles += cyclesFor(third, 2);
                stackAddress = third;
                break;
            }
        }
        if (target > codeLimit) break;
        if (operation === LOOP) cpu._setReg(1, 16, cpu.ecx - 1);

        if (stack < 0) {
            if (stack === -4) save(store, stackAddress + 2, 2, cpu.cs & 0xffff);
            save(store, stackAddress, 2, result & 0xffff);
            cpu.sp = stackOffset;
            lastKind = 'memory-write';
            lastAddress = stackAddress;
            lastWidth = 2;
        } else {
            if (stack) {
                let taken = 2;
                if (operation === RETURN) taken += immediate;
                else if (operation === RETURN_FAR) taken = 4 + immediate;
                else if (operation === RETURN_INTERRUPT) taken = 6;
                cpu.sp = stackOffset + taken;
            }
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
        eip = target;
        lastLength = length;
        completed += cycles;
        retired++;
        if (operation >= CALL_FAR) {
            fresh = loadSegment(cpu, SEG_CS, selector, fresh);
            code = caches[SEG_CS];
            codeBase = code.base;
            if (operation === RETURN_INTERRUPT) {
                cpu.eflags = (((cpu.eflags & 0xffff0000) | result) & 0x37fd7) | 2;
                cpu._nmiActive = false;
                if (cpu.eflags & TF) break;
            }
        }
    }
    cpu.eip = eip;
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
    if (lastKind !== 'io-read' && lastKind !== 'io-write') last.value = store.readBack(lastKind, lastAddress, last.width);
    store.completed = completed;
    cpu._interruptShadow = retired === interruptShadowAt ? 1 : 0;
    cpu._nmiShadow = retired === nmiShadowAt ? 1 : 0;
    cpu.cycles += retired;
    cpu._instructionBytes = lastLength;
    return true;
}
