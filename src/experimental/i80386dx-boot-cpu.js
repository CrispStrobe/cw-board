import {CircuitFault} from './digital-circuit.js';
import {TEXT_COLUMNS, TEXT_ROWS} from './i80386dx-video-rom.js';
import {ExperimentalI80386, I80386Fault, SEG_CS, SEG_DS, SEG_ES, SEG_SS} from './i80386.js';
import {I80386DXBus} from './i80386dx-bus.js';
import {I80386DXGeneralPath} from './i80386dx-general-path.js';
import {I80386DXCoprocessorInterface} from './i80386dx-npx-cpu.js';
import {directPlan, runDirectInstructions} from './i80386dx-direct-instructions.js';
import {NativeI80386DXBus} from './wired-kernel/i80386dx-bus.js';

// Keep leading-zero opcode pairs distinct from one-byte opcodes.
const ZERO_OPCODE_TAG = 0x10000;
// Two acknowledge cycles and the idle clocks between them, in memory cycles.
const INTERRUPT_ACKNOWLEDGE_CYCLES = 4;

const REHEARSAL_CODE = 0x1000;
// Between them: each arithmetic flag both ways, both string directions, counts
// which end or repeat, aligned and split operands, and values past 31 bits.
const REHEARSALS = [
    {high: 0, odd: 0, count: 2, flags: 0x002, value: 0x11001100},
    {high: 0x80010000, odd: 3, count: 1, flags: 0x8d7, value: 0x11001100},
    {high: 0, odd: 3, count: 0, flags: 0x402, value: 0x80008001},
    {high: 0x90000000, odd: 3, count: 3, flags: 0x083, value: 0x80008001}
];

const SEGMENT_OVERRIDES = new Int8Array(256).fill(-1);
SEGMENT_OVERRIDES[0x26] = SEG_ES;
SEGMENT_OVERRIDES[0x2e] = SEG_CS;
SEGMENT_OVERRIDES[0x36] = SEG_SS;
const isDOSInterrupt = vector => vector >= 0x20 && vector <= 0x3f;

// Thrown where the planned forms end; the general path takes the instruction.
const HALT_REQUESTS = Object.freeze({
    halted: Object.freeze({kind: 'halt', address: 2, width: 1, value: 0}),
    shutdown: Object.freeze({kind: 'shutdown', address: 0, width: 1, value: 0})
});
const NEEDS_GENERAL_PATH = Object.freeze({name: 'needs-general-path'});
const PAGING_OR_PROTECTED = 0x80000001;
const CR0_EXTENSION_TYPE = 0x10;
const TRAP_RESUME_OR_VIRTUAL = 0x30100;
const BREAKPOINT_ENABLES = 0xff;

// The instruction forms whose external accesses are planned in advance. The
// core decodes and executes them once from the fetched bytes. Everything else
// runs on the general path. These are the irregular ones; the regular opcode
// families follow.
const FORMS = new Map([
    [0x98, {length: 1}], // CBW
    [0xcd, {length: 2, softwareInt: true}],
    [0xe3, {length: 2}], // JCXZ rel8
    [0xe9, {length: 3}], // JMP rel16
    [0xa9, {length: 3}], // TEST AX, imm16
    [0xa8, {length: 2}], // TEST AL, imm8
    [0xea, {length: 5}], // JMP FAR ptr16:16
    [0xeb, {length: 2}], // JMP rel8
    [0xf9, {length: 1}], // STC
    [0xfa, {length: 1}], // CLI
    [0xfc, {length: 1}], // CLD
    [0xfd, {length: 1}], // STD
    [0x85c0, {length: 2, allowSegmentOverride: true}], // TEST AX, AX
    [0x06, {length: 1, stack: 'push'}], // PUSH ES
    [0x07, {length: 1, stack: 'pop'}], // POP ES
    [0x0e, {length: 1, stack: 'push'}], // PUSH CS
    [0x16, {length: 1, stack: 'push'}], // PUSH SS
    [0x1e, {length: 1, stack: 'push'}], // PUSH DS
    [0x1f, {length: 1, stack: 'pop'}], // POP DS
    [0x9c, {length: 1, stack: 'push'}], // PUSHF
    [0x9d, {length: 1, stack: 'pop'}], // POPF
    [0x669c, {length: 2, stack: 'push', stackWidth: 4}], // PUSHFD
    [0x669d, {length: 2, stack: 'pop', stackWidth: 4}], // POPFD
    [0x660d, {length: 6}], // OR EAX, imm32
    [0x66a9, {length: 6}], // TEST EAX, imm32
    [0xe8, {length: 3, stack: 'push'}], // CALL rel16
    [0xc2, {length: 3, stack: 'pop'}], // RET imm16
    [0xc3, {length: 1, stack: 'pop'}], // RET
    [0x9a, {length: 5, farCall: true}], // CALL FAR ptr16:16
    [0x66b8, {length: 6}], // MOV EAX, imm32
    [0xa0, {length: 3, kind: 'memory-read', width: 1}],
    [0xa1, {length: 3, kind: 'memory-read', width: 2}],
    [0xa2, {length: 3, kind: 'memory-write', width: 1}],
    [0xa3, {length: 3, kind: 'memory-write', width: 2}],
    [0xa4, {length: 1, moveString: 1}], // MOVSB
    [0xa5, {length: 1, moveString: 2}], // MOVSW
    [0xa6, {length: 1, compareString: 1}], // CMPSB
    [0xa7, {length: 1, compareString: 2}], // CMPSW
    [0xaa, {length: 1, storeString: 1}], // STOSB
    [0xab, {length: 1, storeString: 2}], // STOSW
    [0xac, {length: 1, loadString: 1}], // LODSB
    [0xad, {length: 1, loadString: 2}], // LODSW
    [0xae, {length: 1, scanString: 1}], // SCASB
    [0xaf, {length: 1, scanString: 2}], // SCASW
    [0xf3a4, {length: 2, moveString: 1, repeat: true}], // REP MOVSB
    [0xf3a5, {length: 2, moveString: 2, repeat: true}], // REP MOVSW
    [0xf3a6, {length: 2, compareString: 1, repeat: true}], // REPE CMPSB
    [0xf3a7, {length: 2, compareString: 2, repeat: true}], // REPE CMPSW
    [0xf2a6, {length: 2, compareString: 1, repeat: true}], // REPNE CMPSB
    [0xf2a7, {length: 2, compareString: 2, repeat: true}], // REPNE CMPSW
    [0xf3aa, {length: 2, storeString: 1, repeat: true}], // REP STOSB
    [0xf3ab, {length: 2, storeString: 2, repeat: true}], // REP STOSW
    [0xf3ac, {length: 2, loadString: 1, repeat: true}], // REP LODSB
    [0xf3ad, {length: 2, loadString: 2, repeat: true}], // REP LODSW
    [0xf3ae, {length: 2, scanString: 1, repeat: true}], // REPE SCASB
    [0xf3af, {length: 2, scanString: 2, repeat: true}], // REPE SCASW
    [0xf2ae, {length: 2, scanString: 1, repeat: true}], // REPNE SCASB
    [0xf2af, {length: 2, scanString: 2, repeat: true}], // REPNE SCASW
    [0x66a1, {length: 4, kind: 'memory-read', width: 4}],
    [0x66a3, {length: 4, kind: 'memory-write', width: 4}],
    [0xe4, {length: 2, inputPort: 'immediate'}], // IN AL, imm8
    [0xe6, {length: 2}], // OUT imm8, AL
    [0xec, {length: 1, inputPort: 'dx'}], // IN AL, DX
    [0xee, {length: 1}], // OUT DX, AL
    [0x90, {length: 1}], // NOP
    [0xfb, {length: 1}], // STI
    [0xca, {length: 3, returnWords: 2}], // RETF imm16
    [0xcb, {length: 1, returnWords: 2}], // RETF
    [0xcf, {length: 1, returnWords: 3}], // IRET
    [0x84c0, {length: 2, allowSegmentOverride: true}], // TEST AL, AL
    [0x99, {length: 1}], // CWD
    [0xf8, {length: 1}], // CLC
    [0x9f, {length: 1}], // LAHF
    [0xd4, {length: 2}], // AAM imm8
    [0xe2, {length: 2}], // LOOP rel8
    [0x9e, {length: 1}], // SAHF
    [0xe0, {length: 2}], // LOOPNE rel8
    [0xe1, {length: 2}], // LOOPE rel8
    [0xf5, {length: 1}], // CMC
    [0x68, {length: 3, stack: 'push'}], // PUSH imm16
    [0x6a, {length: 2, stack: 'push'}], // PUSH imm8
    [0xf4, {length: 1}], // HLT
    // Far pointers in memory. These read theirs as one dword; the general path,
    // which takes the other encodings, reads offset and selector separately.
    [0xc41e, {length: 4, kind: 'memory-read', width: 4}], // LES BX, [disp16]
    [0xc57e, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // LDS DI, [BP+disp8]
    [0xc576, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // LDS SI, [BP+disp8]
    [0xc45e, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // LES BX, [BP+disp8]
    [0xc475, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'di', indexDisplacement: 1}], // LES SI, [DI+disp8]
    [0xc4be, {length: 4, kind: 'memory-read', width: 4, bpDisplacement: 2}], // LES DI, [BP+disp16]
    [0xc49e, {length: 4, kind: 'memory-read', width: 4, bpDisplacement: 2}], // LES BX, [BP+disp16]
    [0xc47e, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // LES DI, [BP+disp8]
    [0xff1e, {length: 4, kind: 'memory-read', width: 4, farCall: true}], // CALL FAR [disp16]
    [0xff1f, {length: 2, kind: 'memory-read', width: 4, indexRegister: 'bx', farCall: true}], // CALL FAR [BX]
    [0xff5e, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1, farCall: true}], // CALL FAR [BP+disp8]
    [0xff5f, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'bx', indexDisplacement: 1, farCall: true}], // CALL FAR [BX+disp8]
    [0xff6e, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // JMP FAR [BP+disp8]
    [0xc436, {length: 4, kind: 'memory-read', width: 4}], // LES SI, [disp16]
    [0xc404, {length: 2, kind: 'memory-read', width: 4, indexRegister: 'si'}], // les ax,word [si]
    [0xc51e, {length: 4, kind: 'memory-read', width: 4}], // lds bx,word [0x209]
    [0xc447, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'bx', indexDisplacement: 1}], // LES AX, [BX+disp8]
    [0xc47f, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'bx', indexDisplacement: 1}], // les di,word [bx+0xe]
    [0xc476, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // les si,word [bp+0xa]
    [0xc43e, {length: 4, kind: 'memory-read', width: 4}], // LES DI, [disp16]
    [0xc537, {length: 2, kind: 'memory-read', width: 4, indexRegister: 'bx'}], // LDS SI, [BX]
    [0xc457, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'bx', indexDisplacement: 1}], // LES DX, [BX+disp8]
    [0xc45c, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'si', indexDisplacement: 1}], // LES BX, [SI+disp8]
    [0xc47c, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'si', indexDisplacement: 1}], // LES DI, [SI+disp8]
    [0xc44d, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'di', indexDisplacement: 1}], // LES CX, [DI+disp8]
    [0xc417, {length: 2, kind: 'memory-read', width: 4, indexRegister: 'bx'}], // LES DX, [BX]
    [0xc41c, {length: 2, kind: 'memory-read', width: 4, indexRegister: 'si'}], // LES BX, [SI]
    [0xc41f, {length: 2, kind: 'memory-read', width: 4, indexRegister: 'bx'}], // LES BX, [BX]
    [0xc556, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // LDS DX, [BP+disp8]
    [0xc456, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // LES DX, [BP+disp8]
]);

// SP remains 16-bit when an operand-size override transfers four bytes.
for (let reg = 0; reg < 8; reg++) {
    FORMS.set(0x6650 + reg, {length: 2, stack: 'push', stackWidth: 4});
    FORMS.set(0x6658 + reg, {length: 2, stack: 'pop', stackWidth: 4});
}

// The registers of each 16-bit r/m address form.
const FORM_ADDRESSES = [
    ['bx', 'si'], ['bx', 'di'], ['bp', 'si'], ['bp', 'di'],
    ['si'], ['di'], ['bp'], ['bx']
];
const formKey = (opcode, modRM) => (opcode === 0 ? ZERO_OPCODE_TAG : 0) | (opcode << 8) | modRM;

/** Set the forms of `opcode` with these ModRM extensions; `memory` describes the access of a memory operand. */
function setOperandForms(opcode, {extensions = [0, 1, 2, 3, 4, 5, 6, 7], immediateBytes = 0, memory = null, register = {}}) {
    for (const extension of extensions) {
        for (let rm = 0; rm < 8; rm++) {
            for (let mode = 0; mode < 4; mode++) {
                const key = formKey(opcode, (mode << 6) | (extension << 3) | rm);
                if (mode === 3) {
                    if (register) FORMS.set(key, {length: 2 + immediateBytes, ...register});
                    continue;
                }
                if (!memory) continue;
                const direct = mode === 0 && rm === 6;
                const [baseRegister, indexRegister] = direct ? [] : FORM_ADDRESSES[rm];
                FORMS.set(key, {
                    length: 2 + (direct ? 2 : mode) + immediateBytes, immediateBytes, baseRegister, indexRegister,
                    ...(baseRegister === 'bp' ? {bpDisplacement: mode} : {indexDisplacement: direct ? 0 : mode}), ...memory
                });
            }
        }
    }
}

for (let opcode = 0; opcode < 0x40; opcode += 8) {
    const compare = opcode === 0x38;
    for (const width of [1, 2]) {
        const read = {kind: 'memory-read', width};
        setOperandForms(opcode + width - 1, {memory: {...read, writeBack: !compare}});
        setOperandForms(opcode + width + 1, {memory: read});
        FORMS.set(opcode + width + 3, {length: 1 + width}); // AL or AX, immediate
    }
}
for (let reg = 0; reg < 8; reg++) {
    FORMS.set(0x40 + reg, {length: 1}); // INC
    FORMS.set(0x48 + reg, {length: 1}); // DEC
    FORMS.set(0x50 + reg, {length: 1, stack: 'push'});
    FORMS.set(0x58 + reg, {length: 1, stack: 'pop'});
    if (reg) FORMS.set(0x90 + reg, {length: 1}); // XCHG AX, reg
    FORMS.set(0xb0 + reg, {length: 2}); // MOV reg, imm8
    FORMS.set(0xb8 + reg, {length: 3}); // MOV reg, imm16
}
for (let condition = 0; condition < 16; condition++) FORMS.set(0x70 + condition, {length: 2}); // Jcc rel8

for (const width of [1, 2]) {
    const wide = width - 1, read = {kind: 'memory-read', width}, write = {kind: 'memory-write', width};
    const change = {...read, writeBack: true};
    for (const [opcode, immediateBytes] of width === 1 ? [[0x80, 1]] : [[0x81, 2], [0x83, 1]]) {
        setOperandForms(opcode, {extensions: [0, 1, 2, 3, 4, 5, 6], immediateBytes, memory: change});
        setOperandForms(opcode, {extensions: [7], immediateBytes, memory: read}); // CMP
    }
    setOperandForms(0x84 + wide, {memory: read}); // TEST
    // Memory XCHG implicitly locks both accesses, including split word transfers.
    setOperandForms(0x86 + wide, {memory: {...change, locked: true}});
    setOperandForms(0x88 + wide, {memory: write}); // MOV
    setOperandForms(0x8a + wide, {memory: read});
    setOperandForms(0xc6 + wide, {extensions: [0], immediateBytes: width, memory: write});
    for (const opcode of [0xd0 + wide, 0xd2 + wide]) setOperandForms(opcode, {memory: change});
    setOperandForms(0xc0 + wide, {immediateBytes: 1, memory: change}); // Shifts by an immediate count
    setOperandForms(0xf6 + wide, {extensions: [0], immediateBytes: width, memory: read}); // TEST
    setOperandForms(0xf6 + wide, {extensions: [2, 3], memory: change}); // NOT, NEG
    setOperandForms(0xf6 + wide, {extensions: [4, 5, 6, 7], memory: read}); // MUL, IMUL, DIV, IDIV
    setOperandForms(0xfe + wide, {extensions: [0, 1], memory: change}); // INC, DEC
}
{
    const read = {kind: 'memory-read', width: 2}, write = {kind: 'memory-write', width: 2};
    const push = {stack: 'push'}, pop = {stack: 'pop'};
    setOperandForms(0x8c, {extensions: [0, 1, 2, 3], memory: write}); // MOV r/m, segment
    setOperandForms(0x8d, {memory: {}, register: null}); // LEA
    setOperandForms(0x8e, {extensions: [0, 2, 3], memory: read}); // MOV segment, r/m
    setOperandForms(0x8f, {extensions: [0], memory: {...write, ...pop}, register: pop});
    setOperandForms(0xff, {extensions: [2, 6], memory: {...read, ...push}, register: push}); // CALL, PUSH
    setOperandForms(0xff, {extensions: [4], memory: read}); // JMP
}

const formsByOpcode = new Array(ZERO_OPCODE_TAG + 256);
const opcodeNeedsSecondByte = new Uint8Array(256);
const REGISTER_INDEX = {ax: 0, cx: 1, dx: 2, bx: 3, sp: 4, bp: 5, si: 6, di: 7};

// Every decoded form has the same fields, so the fetch path reads one shape.
function decodedForm(form, opcode, modRM) {
    const {bpDisplacement, baseRegister = bpDisplacement ? 'bp' : null, indexRegister} = form;
    const decoded = {
        length: form.length, kind: form.kind ?? null, width: form.width ?? 0,
        base: baseRegister ? REGISTER_INDEX[baseRegister] : -1,
        index: indexRegister ? REGISTER_INDEX[indexRegister] : -1,
        displacementBytes: bpDisplacement ?? form.indexDisplacement ?? 0,
        immediateBytes: form.immediateBytes ?? 0,
        segment: bpDisplacement !== undefined ? SEG_SS : SEG_DS,
        writeBack: form.writeBack === true, shiftByCL: (opcode & 0xfe) === 0xd2, shiftByImmediate: (opcode & 0xfe) === 0xc0,
        locked: form.locked === true,
        allowsOverride: Boolean(form.kind || form.allowSegmentOverride),
        // Forms with only a register or an ordinary memory operand.
        ordinary: !['softwareInt', 'returnWords', 'inputPort', 'moveString', 'compareString', 'loadString',
            'scanString', 'storeString', 'stack', 'farCall'].some(field => form[field]),
        softwareInt: form.softwareInt ?? false, returnWords: form.returnWords ?? 0, inputPort: form.inputPort ?? null,
        repeat: form.repeat ?? false, moveString: form.moveString ?? 0, compareString: form.compareString ?? 0,
        loadString: form.loadString ?? 0, scanString: form.scanString ?? 0, storeString: form.storeString ?? 0,
        stack: form.stack ?? null, stackWidth: form.stackWidth ?? 2, farCall: form.farCall ?? false,
        plan: null
    };
    decoded.plan = directPlan(opcode, modRM, decoded);
    return decoded;
}

for (const [opcode, form] of FORMS) {
    const twoBytes = opcode >= 0x100;
    formsByOpcode[opcode] = decodedForm(form, twoBytes ? (opcode >>> 8) & 0xff : opcode, twoBytes ? opcode & 0xff : null);
    if (twoBytes) opcodeNeedsSecondByte[(opcode >>> 8) & 0xff] = 1;
}
opcodeNeedsSecondByte[0x66] = opcodeNeedsSecondByte[0xf2] = opcodeNeedsSecondByte[0xf3] = 1;

function formFor(opcode, second) {
    const key = opcodeNeedsSecondByte[opcode] ? (opcode << 8) | second : opcode;
    return formsByOpcode[opcode === 0 ? ZERO_OPCODE_TAG | key : key];
}

function stackWordTransfers(kind, address, value = 0) {
    if ((address & 3) !== 3) return [{kind, address, width: 2, value}];
    return [
        {kind, address, width: 1, value: value & 0xff},
        {kind, address: address + 1, width: 1, value: value >>> 8}
    ];
}

const createOperand = () => ({
    kind: null, width: 0, address: 0, completed: 0, accessed: 0, bytes: [0, 0, 0, 0], locked: false, farCallFrame: false
});

const holdsWord = (operand, kind, address) => operand !== null && operand.kind === kind &&
    operand.accessed + 2 <= operand.width && address === operand.address + operand.accessed;

const createFrame = (stage, transfers = null) => ({
    stage, vector: 0, nmi: false, software: false, stackAddress: 0, size: 0,
    transfers, readAddresses: [], reads: [], accessed: 0, writes: []
});

export class I80386DXBootCPU {
    #bus;
    #cpu;
    #status = 'reset-required';
    // Reused for every retired instruction; snapshot() copies it.
    #visibleState = {cs: 0, eip: 0, csBase: 0, eax: 0, edx: 0, eflags: 0, retired: 0, sp: 0};
    // One instruction's fetched bytes, and its form once the length is known.
    #bytes = new Uint8Array(16);
    #staged = {bytes: this.#bytes, count: 0};
    #byteCount = 0;
    #form = null;
    #override = -1;
    // An instruction has at most two operands in flight.
    #operands = [createOperand(), createOperand(), createOperand(), createOperand()];
    #nextOperand = 0;
    #visibleSoftwareInterrupts = 0;
    #visibleInterrupts = 0;
    #visibleVector = null;
    #nextDecodeLength = 0;
    #pendingOutput = null;
    #pendingInput = null;
    #memory = null;
    #comparison = null;
    #writeOperand = null;
    // Its services are a subset, so a call outside them is reported.
    get #projectBIOS() { return this.#serialTeletype || this.#floppyBIOS; }
    #interrupts;
    #serialTeletype;
    #floppyBIOS;
    #atPIC;
    #npxPort;
    #systemServices;
    #holdEnabled;
    #hasNMI;
    #nmiLevel = 0;
    #nmiPending = false;
    #frame = null;
    #general = new I80386DXGeneralPath();
    // Real mode with ordinary segments, which the planned forms assume.
    #planned = true;
    // Whether HLT or a shutdown still has to announce itself on the bus.
    #haltCycle;
    #haltOwed = false;
    #interruptCount = 0;
    #softwareInterruptCount = 0;
    #lastVector = null;

    #directHost = {
        admits: vector => this.#admitsSoftwareInterrupt(vector),
        entered: () => { this.#softwareInterruptCount++; }
    };

    /**
     * Run each kind of admitted instruction on this spare CPU, both whole and
     * cycle by cycle. An engine which optimizes these paths before it has seen
     * them all has to discard that code at the first use of each. The caller
     * restores the RAM this writes.
     */
    rehearse(store) {
        const cpu = this.#cpu, forms = new Map();
        for (let opcode = 0; opcode < 256; opcode++) {
            // The devices behind the ports are real.
            if ((opcode & 0xf4) === 0xe4) continue;
            for (let second = 0; second < (opcodeNeedsSecondByte[opcode] ? 256 : 1); second++) {
                const form = formFor(opcode, second);
                if (!form) continue;
                const {operation, detail, width, memory, base, repeat, shiftByCL} = form.plan ?? {};
                const key = form.plan ? [operation, detail, width, memory, base < 0, repeat, shiftByCL].join() :
                    [opcode, second >>> 3].join();
                if (!forms.has(key)) forms.set(key, [opcode, second]);
            }
        }
        for (let reset = 1; !this.#bus.canSubmit; reset = 0) {
            const read = pin => pin === 'reset' ? reset : 1;
            this.#bus.beginPhase(read);
            this.#bus.endPhase(read);
        }
        const host = {admits: () => true, entered() {}};
        for (const values of REHEARSALS) {
            this.#reset();
            for (const [opcode, second] of forms.values()) {
                this.#prepareRehearsal(store, opcode, second, values);
                // Only one instruction can start within 11 cycles.
                runDirectInstructions(cpu, store, 11, false, formFor, host);
                this.#prepareRehearsal(store, opcode, second, values);
                this.#status = 'running';
                try {
                    do {
                        store.begin();
                        this.runMemoryCycles(1, 0, store);
                    } while (store.completed && !this.#atInstructionBoundary());
                } catch {
                    // Some forms fault with these operands, such as a division by zero.
                }
                if (this.#status !== 'running' || !this.#atInstructionBoundary()) this.#reset();
            }
        }
    }

    #prepareRehearsal(store, opcode, second, {high, odd, count, flags, value}) {
        const cpu = this.#cpu;
        store.begin();
        cpu.eax = high + 0x1234;
        cpu.ecx = high + count;
        cpu.edx = high + 1;
        cpu.ebx = high + 0x600 + odd;
        cpu.esp = high + 0x800 + odd;
        cpu.ebp = high + 0x700 + odd;
        cpu.esi = high + 0x600 + odd;
        cpu.edi = high + 0x620 + odd;
        cpu.eflags = flags;
        cpu._interruptShadow = cpu._nmiShadow = 0;
        cpu._repeatContext = null;
        for (const id of [SEG_ES, SEG_CS, SEG_SS, SEG_DS]) cpu._loadSeg(id, 0);
        for (const address of [0x600, 0x604, 0x700, 0x704, 0x800, 0x804]) store.write(address, 4, value);
        // The handler of INT 3.
        store.write(0x0c, 4, 0x1100);
        store.write(REHEARSAL_CODE, 1, opcode);
        const more = opcodeNeedsSecondByte[opcode];
        store.write(REHEARSAL_CODE + 1, 1, more ? second : 3);
        store.write(REHEARSAL_CODE + 2, 2, more ? 0x600 + odd : 0);
        store.write(REHEARSAL_CODE + 4, 4, 3);
        cpu.eip = REHEARSAL_CODE;
    }

    #npx = null;
    #nativeRegion = null;
    #nativePending = false;
    #nativePhases = 0;

    constructor({enabled = false, interrupts = false, nmi = false, hold = false, serialTeletype = false, floppyBIOS = false, atPIC = false, pipelining = false, haltCycle = false, npx = false, npxPort = false, systemServices = false, wordPort = null, nativeBusModule} = {}) {
        this.#haltCycle = haltCycle;
        this.#interrupts = interrupts;
        this.#serialTeletype = serialTeletype;
        this.#floppyBIOS = floppyBIOS;
        this.#atPIC = atPIC;
        this.#npxPort = npxPort;
        this.#systemServices = systemServices;
        this.#hasNMI = nmi;
        this.#holdEnabled = hold;
        this.#bus = nativeBusModule === undefined ? new I80386DXBus({
            enabled, hold, nextCycle: pipelining ? () => this.#followingRequest() : null}) :
            new NativeI80386DXBus({enabled, hold, module: nativeBusModule});
        const reject = () => {
            throw new CircuitFault('UNSUPPORTED_CPU_ACCESS', 'boot subset does not support this I/O operation');
        };
        const general = this.#general;
        general.wordPort = wordPort;
        const read = address => {
            if (general.active) return general.read(address, 1);
            if (this.#frame) return this.#readFrameByte(address);
            const memory = this.#sourceOperand();
            const index = this.#operandByte('memory-read', address, memory);
            return memory.bytes[index];
        };
        const write = (address, value) => {
            if (general.active) return general.write(address, 1, value);
            if (this.#frame) {
                const frame = this.#frame;
                if (frame.stage !== 'entry' || frame.writes.length >= 6 ||
                    address !== frame.stackAddress + frame.writes.length) {
                    throw new CircuitFault('BOOT_FRAME_MISMATCH', 'unexpected interrupt frame write');
                }
                frame.writes.push(value);
                return;
            }
            const memory = this.#writeOperand ?? this.#memory;
            const index = this.#operandByte('memory-write', address, memory);
            memory.bytes[index] = value;
        };
        this.#cpu = new ExperimentalI80386({
            stagedInstruction: this.#staged,
            fetch: address => {
                if (general.active) return general.fetch(address);
                throw new CircuitFault('BOOT_FETCH_MISMATCH', 'core requested a byte outside the wired instruction');
            },
            read,
            write,
            read32: address => {
                if (general.active) return general.read(address, 4);
                return (read(address) | (read(address + 1) << 8) | (read(address + 2) << 16) | (read(address + 3) << 24)) >>> 0;
            },
            write32: (address, value) => {
                if (general.active) return general.write(address, 4, value);
                for (let i = 0; i < 4; i++) write(address + i, (value >>> (8 * i)) & 255);
            },
            writeFrame: (physical, bytes, values) => general.active && general.writeFrame(physical, bytes, values),
            readWord: address => {
                if (general.active) return general.read(address, 2);
                const memory = this.#frame ? null : this.#sourceOperand();
                if (!holdsWord(memory, 'memory-read', address)) return read(address) | (read(address + 1) << 8);
                const index = memory.accessed;
                memory.accessed = index + 2;
                return memory.bytes[index] | (memory.bytes[index + 1] << 8);
            },
            writeWord: (address, value) => {
                if (general.active) return general.write(address, 2, value);
                const memory = this.#frame ? null : this.#writeOperand ?? this.#memory;
                if (!holdsWord(memory, 'memory-write', address)) {
                    write(address, value & 0xff);
                    write(address + 1, value >>> 8);
                    return;
                }
                const index = memory.accessed;
                memory.accessed = index + 2;
                memory.bytes[index] = value & 0xff;
                memory.bytes[index + 1] = value >>> 8;
            },
            inPort: (address, width) => {
                if (general.active) return general.inPort(address, width);
                const input = this.#pendingInput;
                if (width !== 8 || input?.address !== address || input.value === undefined) reject();
                this.#pendingInput = null;
                return input.value;
            },
            outPort: (address, value, width) => {
                if (general.active) return general.outPort(address, value, width);
                if (width !== 8 || this.#pendingOutput) reject();
                this.#pendingOutput = {kind: 'io-write', address, width: 1, value};
            }
        }, {hardwareReset: true, cpuProfile: 'strict386'});
        general.attach(this.#cpu, this.#staged);
        if (npx) this.#npx = this.#cpu._npx = new I80386DXCoprocessorInterface(this.#cpu, kind => general.levels(kind));
        this.#publish();
    }

    part(id = 'cpu') {
        const part = this.#bus.part(id);
        if (this.#interrupts) part.pins.push('intr');
        if (this.#hasNMI) part.pins.push('nmi');
        if (this.#npx) part.pins.push('busy_n', 'error_n', 'pereq');
        return part;
    }

    get canCheckpoint() {
        return this.#bus.canSubmit && this.#atInstructionBoundary();
    }

    saveState() {
        if (!this.canCheckpoint) throw new CircuitFault('CHECKPOINT_BUSY', 'finish the CPU instruction');
        const cpu = this.#cpu;
        return structuredClone({
            instruction: cpu._snapshotInstruction(), cycles: cpu.cycles,
            cr0: cpu.cr0, cr2: cpu.cr2, cr3: cpu.cr3, cr4: cpu.cr4,
            gdtr: cpu.gdtr, idtr: cpu.idtr, shutdown: cpu.shutdown,
            bus: this.#bus.saveState(), status: this.#status,
            nmiLevel: this.#nmiLevel, nmiPending: this.#nmiPending,
            interruptCount: this.#interruptCount, softwareInterruptCount: this.#softwareInterruptCount,
            lastVector: this.#lastVector, tlb: this.#general.saveState(),
            ...(this.#npx ? {npx: this.#npx.saveState()} : {})
        });
    }

    restoreState(state) {
        const {instruction, cycles, cr0, cr2, cr3, cr4, gdtr, idtr, shutdown} = state;
        this.#cpu._restoreInstruction(instruction);
        Object.assign(this.#cpu, {cycles, cr0, cr2, cr3, cr4, gdtr, idtr, shutdown});
        this.#general.restoreState(state.tlb);
        this.#npx?.restoreState(state.npx);
        this.#planned = this.#allowsPlannedForms();
        this.#bus.restoreState(state.bus);
        this.#status = state.status;
        this.#nmiLevel = state.nmiLevel;
        this.#nmiPending = state.nmiPending;
        this.#interruptCount = state.interruptCount;
        this.#softwareInterruptCount = state.softwareInterruptCount;
        this.#lastVector = state.lastVector;
        this.#publish();
    }

    get nmiPending() {
        return this.#nmiPending || this.#frame?.nmi === true || (this.#general.busy && this.#general.operation.nmi === true);
    }

    /** Whether NMI was last sampled low, with no edge waiting. */
    get nmiQuiet() {
        return !this.#hasNMI || (this.#nmiLevel === 0 && !this.#nmiPending);
    }

    get haltedWithoutWake() {
        // Only RESET ends a shutdown.
        return !this.#haltOwed && (this.#status === 'shutdown' || this.#status === 'halted' && !this.nmiPending &&
            !(this.#interrupts && (this.#visibleState.eflags & 0x200)));
    }

    atExecutionAddress(cs, eip) {
        return this.#status === 'running' && this.#bus.canSubmit &&
            this.#atInstructionBoundary() && this.#visibleState.cs === cs && this.#visibleState.eip === eip;
    }

    snapshot() {
        const {sp, ...state} = this.#visibleState;
        return {...state,
            ...(this.#visibleSoftwareInterrupts ? {softwareInterruptCount: this.#visibleSoftwareInterrupts} : {}),
            ...(this.#interrupts || this.#hasNMI ? {sp, interruptCount: this.#visibleInterrupts, lastVector: this.#visibleVector} : {}),
            status: this.#status,
            ...(this.#hasNMI ? {nmiPending: this.nmiPending} : {})};
    }

    beginPhase(read, packed = false, vector) {
        try {
            const reset = read('reset') === 1;
            if (reset) this.#reset();
            else if (this.#status === 'reset') {
                this.#status = 'running';
                // An 80387 pulls ERROR# low from reset until it is initialised.
                if (this.#npx && read('error_n') === 0) this.#cpu.cr0 |= CR0_EXTENSION_TYPE;
            }
            else if (this.#status === 'faulted') {
                throw new CircuitFault('RESET_REQUIRED', 'assert RESET to recover boot CPU');
            }
            if (this.#hasNMI && !reset) {
                const level = read('nmi');
                if (this.#nmiLevel === 0 && level === 1) this.#nmiPending = true;
                this.#nmiLevel = level;
            }
            if (!reset && this.#bus.canSubmit && (this.#bus.locked || !(this.#holdEnabled && read('hold') === 1))) {
                if (this.#npx && this.#general.busy && this.#general.sampling) {
                    if (this.#general.sample(read)) this.#retireGeneral();
                    else if (this.#general.waiting && this.#interruptAccepted(read)) this.#general.abandon();
                }
                if (this.#atInstructionBoundary()) this.#acceptInterrupt(read);
                const request = this.#nextRequest();
                if (request) {
                    if (this.#bus.locked && !request.locked) this.#bus.releaseLock();
                    this.#bus.submit(request);
                }
            }
            const issued = reset ? null : this.#bus.pipelinedCycle;
            if (issued) {
                const request = this.#nextRequest();
                if (request?.kind !== issued.kind || request.address !== issued.address || request.width !== issued.width) {
                    throw new CircuitFault('BOOT_OPERAND_MISMATCH', 'the instruction does not need the pipelined cycle');
                }
            }
            return this.#bus.beginPhase(read, packed, vector);
        } catch (error) {
            this.#status = 'faulted';
            throw error;
        }
    }

    endPhase(read, readDataWord) {
        try {
            const result = this.#bus.endPhase(read, readDataWord);
            if (read('reset') === 1) this.#reset();
            if (result) this.#acceptReceipt(result);
            return result;
        } catch (error) {
            this.#status = 'faulted';
            throw error;
        }
    }

    /**
     * Retire up to `limit` ordinary memory cycles against a directly mapped
     * store. The store counts each cycle before its receipt is accepted, so
     * a fault leaves the failing cycle as its last one. This returns before
     * any request that needs the board's phase scheduler: LOCK#, an unmapped
     * address, a failing code fetch, an interrupt whose frame may not fit or
     * any I/O which the store cannot answer. A port access can lower the
     * store's limit.
     */
    runMemoryCycles(limit, interruptLevel, store) {
        if (!this.#bus.canSubmit || this.#bus.locked || this.#nmiPending) return;
        const cpu = this.#cpu;
        const last = store.last;
        try {
            store.limit = limit;
            this.#general.runOn(store);
            while (store.completed < limit && !store.paused) {
                if (this.#general.busy) {
                    const {completed} = store;
                    if (this.#general.advance()) this.#retireGeneral();
                    else if (store.completed === completed) return;
                    limit = store.limit;
                    continue;
                }
                const frame = this.#frame;
                const memory = this.#memory;
                if (interruptLevel === 1 && this.#interrupts && (cpu.eflags & 0x200) && !cpu._interruptShadow &&
                    this.#atInstructionBoundary()) {
                    if (store.interruptUnanswered) return;
                    // The vector read closes the batch at the earliest.
                    if (limit - store.completed <= INTERRUPT_ACKNOWLEDGE_CYCLES || (this.#planned && !this.#interruptFrameFits())) return;
                    const vector = store.acknowledgeInterrupt();
                    store.completed += INTERRUPT_ACKNOWLEDGE_CYCLES;
                    interruptLevel = store.interruptLevel;
                    this.#startInterruptEntry(vector);
                    continue;
                }
                // An interrupt frame also wakes a halted CPU.
                if (this.#status !== 'running' && !(frame && this.#status === 'halted')) return;
                if (!frame && !memory) {
                    const output = this.#pendingOutput;
                    if (output) {
                        if (!store.sendPort(output.address, output.value)) return;
                        last.kind = 'io-write';
                        last.address = output.address;
                        last.width = 1;
                        last.value = output.value;
                        store.completed++;
                        this.#pendingOutput = null;
                        this.#publish();
                        continue;
                    }
                    const input = this.#pendingInput;
                    if (input) {
                        const value = store.pollPort(input.address);
                        if (value < 0) return;
                        last.kind = 'io-read';
                        last.address = input.address;
                        last.width = 1;
                        last.value = value;
                        store.completed++;
                        input.value = value;
                        this.#execute();
                        continue;
                    }
                    if (this.#fetchesOnGeneralPath()) {
                        const {completed} = store;
                        if (this.#byteCount === 0) {
                            const blocked = this.#general.runWhole(store, limit, interruptLevel === 1 && this.#interrupts);
                            if (store.completed !== completed) this.#retireGeneral();
                            if (!blocked) continue;
                        }
                        this.#startGeneral({type: 'step'});
                        if (store.completed === completed) return;
                        limit = store.limit;
                        continue;
                    }
                    let index = this.#byteCount;
                    if (index === 0 && runDirectInstructions(cpu, store, limit,
                        interruptLevel === 1 && this.#interrupts, formFor, this.#directHost)) {
                        this.#publish();
                        continue;
                    }
                    const cache = cpu.segmentCaches[SEG_CS];
                    const offset = cpu.eip;
                    // Only a complete instruction changes the state tested above.
                    let decoded = false;
                    do {
                        // Fetch up to the next byte that the decoder has to see.
                        const stop = Math.min(Math.max(this.#nextDecodeLength, index + 1),
                            index + limit - store.completed);
                        const first = index;
                        let address = 0, value = 0;
                        while (index < stop && offset + index <= cache.limit) {
                            const next = (cache.base + offset + index) >>> 0;
                            const byte = store.readCode(next);
                            if (byte < 0) break;
                            address = next;
                            value = byte;
                            this.#bytes[index++] = byte;
                        }
                        if (index === first) return;
                        this.#byteCount = index;
                        store.completed += index - first;
                        last.kind = 'code-read';
                        last.address = address;
                        last.width = 1;
                        last.value = value;
                        if (index >= this.#nextDecodeLength) decoded = this.#decode();
                    } while (!decoded && store.completed < limit);
                    // The decoded instruction may already have waited for the 387.
                    limit = store.limit;
                    continue;
                }
                let kind, address, width, value = 0;
                if (frame) {
                    if (!frame.transfers?.length) return;
                    ({kind, address, width, value} = frame.transfers[0]);
                } else {
                    if (memory.locked) return;
                    kind = memory.kind;
                    const offset = this.#operandOffset(memory);
                    address = memory.address + offset;
                    width = this.#operandWidth(memory, offset);
                    if (kind === 'memory-write') value = this.#operandValue(memory, offset, width);
                }
                if (kind === 'memory-read') {
                    last.value = store.read(address, width);
                    if (last.value < 0) return;
                } else {
                    if (!store.write(address, width, value)) return;
                    last.value = value;
                }
                last.kind = kind;
                last.address = address;
                last.width = width;
                store.completed++;
                if (frame) this.#acceptFrameTransfer(last);
                else this.#acceptMemory(last);
            }
        } catch (error) {
            this.#status = 'faulted';
            throw error;
        } finally {
            this.#general.runOn(null);
        }
    }

    /** Whether HLT or a shutdown keeps an already released bus idle at this INTR level. */
    haltedAt(interruptLevel) {
        if (this.#haltOwed) return false;
        if (this.#status === 'shutdown') return this.#bus.quiescent;
        return this.#status === 'halted' && this.#bus.quiescent && !this.#frame && !this.#general.busy && !this.nmiPending &&
            !(this.#interrupts && interruptLevel === 1 && (this.#cpu.eflags & 0x200));
    }

    /** Whether a HOLD which is up at this clock boundary gets the bus at once. */
    get grantsHold() { return this.#bus.canSubmit && !this.#bus.locked; }

    /** Whether the CPU keeps an already released bus idle until these levels of the coprocessor change. */
    awaitsCoprocessor(interruptLevel, levels) {
        return this.#status === 'running' && this.#general.busy && this.#bus.quiescent && !this.nmiPending &&
            !(this.#interrupts && interruptLevel === 1 && (this.#cpu.eflags & 0x200)) && this.#general.waitsAt(levels);
    }

    closeCompletedCycle(request, vector, locked) { return this.#bus.closeCompletedCycle(request, vector, locked); }

    closeIdlePhases(vector) { return this.#bus.closeIdlePhases(vector); }

    /** The next cycle of the instruction or interrupt; null leaves the bus idle. */
    #nextRequest() {
        if (this.#haltOwed) return HALT_REQUESTS[this.#status];
        if (this.#frame) return this.#frame.transfers?.[0] ?? null;
        if (!this.#general.busy) {
            if (this.#status !== 'running') return null;
            if (this.#fetchesOnGeneralPath()) this.#startGeneral({type: 'step'});
            else return this.#nextTransfer();
        }
        // An instruction can end without a cycle, for example in a shutdown.
        return this.#general.busy ? this.#general.request : null;
    }

    /**
     * The request after the open one, for address pipelining. It has to be
     * certain: it never depends on data still to be read, and never crosses
     * an instruction boundary, where an interrupt may come first.
     */
    #followingRequest() {
        if (this.#general.busy) return this.#general.followingRequest;
        if (this.#frame) return this.#frame.transfers?.[1] ?? null;
        if (this.#pendingOutput || this.#pendingInput) return null;
        const memory = this.#memory;
        if (memory) {
            const {completed} = memory;
            const following = completed + this.#operandWidth(memory, this.#operandOffset(memory));
            if (following >= memory.width) return null;
            memory.completed = following;
            try {
                return this.#nextTransfer();
            } finally {
                memory.completed = completed;
            }
        }
        const index = this.#byteCount + 1;
        if (index >= this.#nextDecodeLength || this.#cpu.eip + index > this.#cpu.segmentCaches[SEG_CS].limit) return null;
        return {kind: 'code-read', address: this.#codeAddress(index), width: 1};
    }

    #allowsPlannedForms() {
        const {cr0, segmentCaches} = this.#cpu;
        if ((cr0 & PAGING_OR_PROTECTED) || segmentCaches[SEG_CS].default32 || segmentCaches[SEG_SS].default32) {
            return false;
        }
        for (let id = 0; id < 6; id++) {
            const cache = segmentCaches[id];
            if (!cache.present || cache.null || cache.expandDown) return false;
        }
        return true;
    }

    /** At a code fetch: whether the planned forms cannot continue. */
    #fetchesOnGeneralPath() {
        if (this.#memory || this.#pendingOutput || this.#pendingInput) return false;
        const cpu = this.#cpu;
        return (this.#byteCount === 0 && (!this.#planned || (cpu.eflags & TRAP_RESUME_OR_VIRTUAL) !== 0 ||
            (cpu._debugRegisters[7] & BREAKPOINT_ENABLES) !== 0)) ||
            cpu.eip + this.#byteCount > cpu.segmentCaches[SEG_CS].limit;
    }

    /** Hand over at an instruction boundary, or with only code bytes fetched. */
    #startGeneral(operation) {
        const count = operation.type === 'step' ? this.#byteCount : 0;
        this.#memory = this.#writeOperand = this.#comparison = this.#frame = null;
        this.#pendingInput = this.#pendingOutput = this.#form = null;
        this.#byteCount = this.#nextDecodeLength = 0;
        if (this.#general.start(operation, count)) this.#retireGeneral();
    }

    #retireGeneral() {
        const cpu = this.#cpu, {operation, softwareInterrupts} = this.#general;
        if (this.#bus.locked) this.#bus.releaseLock();
        if (this.#projectBIOS && cpu.cs === 0 && cpu.eip === 0 && !cpu.protectedMode) {
            throw new CircuitFault('UNINITIALIZED_BOOT_VECTOR', 'interrupt or exception without a handler');
        }
        if (operation.type === 'interrupt') {
            this.#lastVector = operation.vector;
            this.#interruptCount++;
        } else this.#softwareInterruptCount += softwareInterrupts;
        this.#planned = this.#allowsPlannedForms();
        this.#status = 'running';
        this.#publish();
    }

    #acceptReceipt(result) {
        if (this.#haltOwed) this.#haltOwed = false;
        else if (this.#general.busy) {
            if (this.#general.accept(result)) this.#retireGeneral();
        } else if (result.kind === 'interrupt-acknowledge') {
            if (result.beat === 2) this.#startInterruptEntry(result.value);
        } else if (this.#frame) this.#acceptFrameTransfer(result);
        else if (result.kind === 'code-read') this.#acceptByte(result.value);
        else if (result.kind === 'io-read') {
            this.#pendingInput.value = result.value;
            this.#execute();
        } else if (result.kind === 'io-write') {
            this.#pendingOutput = null;
            this.#publish();
        } else this.#acceptMemory(result);
    }

    initializeNativeRegion(region) {
        if (this.#nativeRegion || this.#interrupts || this.#hasNMI || this.#holdEnabled ||
            this.#serialTeletype || this.#floppyBIOS || !region?.capabilities?.native386MemoryBus) {
            throw new CircuitFault('UNSUPPORTED_NATIVE_REGION', '386DX CPU requires a fresh admitted memory region');
        }
        this.#reset();
        this.#nativePhases = region.resetMemoryBus();
        this.#nativeRegion = region;
        this.#status = 'running';
    }

    #nativeCodeTailCount(remaining) {
        if (this.#nativePending || !this.#nativeRegion.fetchCodeTail) return 0;
        // A transfer can need an alignment phase before its four bus phases.
        const count = Math.min(this.#nextDecodeLength - this.#byteCount, Math.floor(remaining / 5));
        if (count < 2) return 0;
        const offset = this.#cpu.eip + this.#byteCount;
        const {base, limit} = this.#cpu.segmentCaches[SEG_CS];
        if (offset + count - 1 > limit || ((base + offset) >>> 0) > 0xffffffff - count + 1) return 0;
        return count;
    }

    runNativePhases(budget, {holdReady = false, trace = false} = {}) {
        if (!this.#nativeRegion || this.#status === 'faulted')
            throw new CircuitFault('BUS_UNAVAILABLE', 'initialize a fresh native 386DX execution region');
        if (!Number.isSafeInteger(budget) || budget < 1 || budget > Number.MAX_SAFE_INTEGER - this.#nativePhases ||
            typeof holdReady !== 'boolean') throw new RangeError('native 386DX phase budget and READY input');
        const transfers = trace ? [] : null;
        const initial = this.#nativePhases;
        let event = {};
        try {
            while (this.#status === 'running' && this.#nativePhases - initial < budget) {
                const remaining = Math.min(budget - (this.#nativePhases - initial), 8192);
                const tail = holdReady ? 0 : this.#nativeCodeTailCount(remaining);
                if (tail) {
                    let batch;
                    try {
                        batch = this.#nativeRegion.fetchCodeTail(this.#codeAddress(this.#byteCount), tail, trace);
                    } catch (error) {
                        this.#nativePhases += error.phases ?? 0;
                        for (const transfer of error.completedTransfers ?? []) this.#acceptReceipt(transfer);
                        throw error;
                    }
                    const {phases, transfers: fetched, bytes, pendingTransfer, ...events} = batch;
                    this.#nativePhases += phases;
                    this.#nativePending = Boolean(pendingTransfer);
                    if (fetched) {
                        for (const transfer of fetched) {
                            this.#acceptReceipt(transfer);
                            transfers.push(transfer);
                        }
                    } else {
                        for (const byte of bytes) this.#acceptByte(byte);
                    }
                    if (events.timerEdges || events.serialByte !== undefined) {
                        event = events;
                        break;
                    }
                    continue;
                }
                let result;
                if (!this.#nativePending) {
                    const request = this.#nextRequest();
                    if (!request) break;
                    if (request.locked) throw new CircuitFault('UNSUPPORTED_NATIVE_REGION', 'LOCK# requires the complete board scheduler');
                    if (this.#nativeRegion.submitAndRun) result = this.#nativeRegion.submitAndRun(request, remaining, holdReady);
                    else this.#nativeRegion.submitMemory(request);
                    this.#nativePending = true;
                }
                const {phases, transfer, ...events} = result ??
                    this.#nativeRegion.runMemory(remaining, {holdReady});
                this.#nativePhases += phases;
                if (transfer) {
                    this.#nativePending = false;
                    this.#acceptReceipt(transfer);
                    transfers?.push(transfer);
                }
                if (events.timerEdges || events.serialByte !== undefined) {
                    event = events;
                    break;
                }
            }
        } catch (error) {
            this.#status = 'faulted';
            throw error;
        }
        return {phases: this.#nativePhases - initial, totalPhases: this.#nativePhases, cpu: this.snapshot(),
            ...(trace ? {transfers} : {}), ...event};
    }

    #atInstructionBoundary() {
        return (this.#status === 'running' || this.#status === 'halted' || this.#status === 'shutdown') &&
            !this.#haltOwed && !this.#frame && !this.#general.busy && !this.#byteCount && !this.#memory && !this.#pendingOutput && !this.#pendingInput;
    }

    /** Whether a wait for BUSY# ends in an interrupt. The wait is past the shadow of STI. */
    #interruptAccepted(read) {
        const cpu = this.#cpu;
        if (this.#nmiPending && !cpu._nmiActive && !cpu._nmiShadow) return true;
        if (!this.#interrupts || !(cpu.eflags & 0x200) || read('intr') !== 1) return false;
        cpu._interruptShadow = 0;
        return true;
    }

    #acceptInterrupt(read) {
        const cpu = this.#cpu;
        if (cpu.shutdown) return;
        if (this.#nmiPending && !cpu._nmiActive && !cpu._nmiShadow) {
            this.#nmiPending = false;
            this.#startInterruptEntry(2, true);
        } else if (this.#interrupts && (cpu.eflags & 0x200) && !cpu._interruptShadow && read('intr') === 1) {
            this.#frame = createFrame('inta');
            this.#bus.submitInterruptAcknowledge();
        }
    }

    /** Whether an interrupt can enter through the usual vector table without a fault. */
    #interruptFrameFits() {
        const cpu = this.#cpu;
        const stack = cpu.segmentCaches[SEG_SS];
        return !cpu.protectedMode && !stack.default32 && cpu.idtr.base === 0 && cpu.idtr.limit >= 0x3ff &&
            ((cpu.sp - 6) & 0xffff) + 5 <= stack.limit;
    }

    #startInterruptEntry(vector, nmi = false, software = false) {
        const table = this.#cpu.idtr;
        const address = (table.base + 4 * vector) >>> 0;
        const stack = this.#cpu.segmentCaches[SEG_SS];
        const offset = (this.#cpu.sp - 6) & 0xffff;
        if (!this.#planned || 4 * vector + 3 > table.limit || (address & 3) || offset + 5 > stack.limit) {
            if (software) throw NEEDS_GENERAL_PATH;
            this.#startGeneral({type: 'interrupt', vector, nmi});
            return;
        }
        const frame = createFrame('entry', [{kind: 'memory-read', address, width: 4, value: 0}]);
        frame.vector = vector;
        frame.nmi = nmi;
        frame.software = software;
        frame.stackAddress = (stack.base + offset) >>> 0;
        this.#frame = frame;
    }

    #startStackReturn(words) {
        const stack = this.#cpu.segmentCaches[SEG_SS];
        const transfers = [];
        for (let word = 0; word < words; word++) {
            const offset = (this.#cpu.sp + word * 2) & 0xffff;
            if (offset + 1 > stack.limit) throw NEEDS_GENERAL_PATH;
            transfers.push(...stackWordTransfers('memory-read', (stack.base + offset) >>> 0));
        }
        this.#frame = createFrame('return', transfers);
        this.#frame.size = words * 2;
    }

    #readFrameByte(address) {
        const frame = this.#frame;
        const index = frame.accessed++;
        if (index >= frame.reads.length || frame.readAddresses[index] !== address) {
            throw new CircuitFault('BOOT_FRAME_MISMATCH', 'unexpected IVT or stack read');
        }
        return frame.reads[index];
    }

    #acceptFrameTransfer(result) {
        const frame = this.#frame;
        const {kind, address, width} = frame.transfers.shift();
        if (result.kind !== kind || result.address !== address || result.width !== width) {
            throw new CircuitFault('BOOT_FRAME_MISMATCH', 'unexpected frame bus transfer');
        }
        if (kind === 'memory-read') {
            for (let i = 0; i < width; i++) {
                frame.readAddresses.push(address + i);
                frame.reads.push((result.value >>> (8 * i)) & 255);
            }
        }
        if (frame.transfers.length) return;
        if (frame.stage === 'entry') {
            if (frame.software && this.#needsGuestHandler(frame.vector) && frame.reads.every(value => value === 0)) {
                throw new CircuitFault('UNINITIALIZED_BOOT_VECTOR',
                    `INT ${frame.vector.toString(16)}h requires a guest-installed handler`);
            }
            const delivered = frame.software ? this.#execute() : this.#cpu.interrupt(frame.vector, {nmi: frame.nmi});
            if (!delivered || frame.accessed !== 4 || frame.writes.length !== 6) {
                throw new CircuitFault('BOOT_FRAME_MISMATCH', 'core did not deliver the real-mode interrupt frame');
            }
            frame.stage = 'push';
            // The core stages IP, CS and FLAGS in final memory order.
            // Issue the external transfers in architectural push order.
            frame.transfers = [4, 2, 0].flatMap(offset => stackWordTransfers(
                'memory-write', frame.stackAddress + offset, frame.writes[offset] | (frame.writes[offset + 1] << 8)
            ));
        } else if (frame.stage === 'return') {
            this.#execute();
        } else {
            if (frame.software) this.#softwareInterruptCount++;
            else {
                this.#lastVector = frame.vector;
                this.#interruptCount++;
            }
            this.#frame = null;
            this.#status = 'running';
            this.#publish();
        }
    }

    #codeAddress(index) {
        const cache = this.#cpu.segmentCaches[SEG_CS];
        const offset = this.#cpu.eip + index;
        if (offset > cache.limit) {
            throw new CircuitFault('CODE_LIMIT', 'instruction fetch exceeds the real-mode CS limit');
        }
        return (cache.base + offset) >>> 0;
    }

    #nextTransfer() {
        if (this.#pendingOutput) return this.#pendingOutput;
        if (this.#pendingInput) return {kind: 'io-read', address: this.#pendingInput.address, width: 1};
        const memory = this.#memory;
        if (!memory) return {kind: 'code-read', address: this.#codeAddress(this.#byteCount), width: 1};

        const offset = this.#operandOffset(memory);
        const address = memory.address + offset;
        const width = this.#operandWidth(memory, offset);
        if (memory.kind === 'memory-read') return {kind: memory.kind, address, width, locked: memory.locked};
        return {kind: memory.kind, address, width, value: this.#operandValue(memory, offset, width), locked: memory.locked};
    }

    // A far call places the saved CS on the bus before the saved IP.
    #operandOffset(memory) {
        return memory.farCallFrame ? (memory.completed + 2) % 4 : memory.completed;
    }

    #operandWidth(memory, offset) {
        const bytesLeft = memory.farCallFrame ? 2 - (offset & 1) : memory.width - offset;
        return Math.min(bytesLeft, 4 - ((memory.address + offset) & 3));
    }

    #operandValue(memory, offset, width) {
        let value = 0;
        for (let i = 0; i < width; i++) value |= memory.bytes[offset + i] << (8 * i);
        return value >>> 0;
    }

    #acceptByte(value) {
        this.#bytes[this.#byteCount++] = value;
        if (this.#byteCount >= this.#nextDecodeLength) this.#decode();
    }

    /** Start the instruction once all its bytes are present; false asks for more. */
    #decode() {
        const bytes = this.#bytes;
        if (this.#nextDecodeLength === 0) {
            const override = SEGMENT_OVERRIDES[bytes[0]];
            const opcodeIndex = override < 0 ? 0 : 1;
            if (this.#byteCount <= opcodeIndex) return false;
            let opcode = bytes[opcodeIndex];
            if (opcodeNeedsSecondByte[opcode]) {
                if (this.#byteCount === opcodeIndex + 1) return false;
                opcode = (opcode << 8) | bytes[opcodeIndex + 1];
            }
            const form = formsByOpcode[bytes[opcodeIndex] === 0 ? ZERO_OPCODE_TAG | opcode : opcode];
            if (!form || (override >= 0 && !form.allowsOverride)) {
                this.#startGeneral({type: 'step'});
                return true;
            }
            this.#form = form;
            this.#override = override;
            // The known length is independent of the operand bytes. Fetch each
            // byte through the bus, then continue only when all have arrived.
            if (this.#byteCount < opcodeIndex + form.length) {
                this.#nextDecodeLength = opcodeIndex + form.length;
                return false;
            }
        }
        this.#nextDecodeLength = 0;
        try {
            this.#begin(this.#form);
        } catch (error) {
            if (error !== NEEDS_GENERAL_PATH) throw error;
            this.#startGeneral({type: 'step'});
        }
        return true;
    }

    #begin(form) {
        if (form.ordinary) {
            if (form.kind !== null) {
                this.#memory = this.#resolveOperand(form, form.kind);
                if (this.#writesBack(form)) this.#writeOperand = this.#resolveOperand(form, 'memory-write');
                if (form.kind === 'memory-read') return;
            }
            this.#execute();
            return;
        }

        if (form.softwareInt) {
            const vector = this.#bytes[1];
            if (this.#lacksBIOSFunction(vector)) {
                throw new CircuitFault('UNSUPPORTED_BOOT_OPCODE',
                    `INT ${vector.toString(16).padStart(2, '0')}h is outside the wired boot subset`);
            }
            this.#startInterruptEntry(vector, false, true);
            return;
        }

        if (form.returnWords) {
            this.#startStackReturn(form.returnWords);
            return;
        }

        if (form.inputPort) {
            const address = form.inputPort === 'dx' ? this.#cpu.dx : this.#bytes[1];
            this.#pendingInput = {address};
            return;
        }

        if (form.moveString && (!form.repeat || this.#cpu.cx !== 0)) {
            this.#memory = this.#memoryOperand('memory-read', SEG_DS, this.#cpu.si, form.moveString);
            this.#writeOperand = this.#memoryOperand('memory-write', SEG_ES, this.#cpu.di, form.moveString);
            return;
        }

        if (form.compareString && (!form.repeat || this.#cpu.cx !== 0)) {
            const source = this.#memoryOperand('memory-read', SEG_DS, this.#cpu.si, form.compareString);
            const destination = this.#memoryOperand('memory-read', SEG_ES, this.#cpu.di, form.compareString);
            this.#comparison = {source, destination};
            this.#memory = source;
            return;
        }

        if (form.loadString && (!form.repeat || this.#cpu.cx !== 0)) {
            this.#memory = this.#memoryOperand('memory-read', SEG_DS, this.#cpu.si, form.loadString);
            return;
        }

        if (form.scanString && (!form.repeat || this.#cpu.cx !== 0)) {
            this.#memory = this.#memoryOperand('memory-read', SEG_ES, this.#cpu.di, form.scanString);
            return;
        }

        if (form.storeString && (!form.repeat || this.#cpu.cx !== 0)) {
            this.#memory = this.#memoryOperand('memory-write', SEG_ES, this.#cpu.di, form.storeString);
        }

        if (form.stack) {
            const push = form.stack === 'push';
            const width = form.stackWidth;
            const offset = push ? (this.#cpu.sp - width) & 0xffff : this.#cpu.sp;
            this.#memory = this.#memoryOperand(push ? 'memory-write' : 'memory-read', SEG_SS, offset, width);
            if (push && form.kind === 'memory-read') {
                this.#writeOperand = this.#memory;
                this.#memory = this.#resolveOperand(form, 'memory-read');
                return;
            }
            if (!push) {
                if (form.kind === 'memory-write') {
                    this.#writeOperand = this.#resolveOperand(form, 'memory-write');
                }
                return;
            }
        }

        if (form.farCall) {
            const offset = (this.#cpu.sp - 4) & 0xffff;
            this.#writeOperand = this.#memoryOperand('memory-write', SEG_SS, offset, 4);
            this.#writeOperand.farCallFrame = true;
        }

        if (form.kind) {
            this.#memory = this.#resolveOperand(form, form.kind);
            if (this.#writesBack(form)) this.#writeOperand = this.#resolveOperand(form, 'memory-write');
            if (form.kind === 'memory-read') return;
        }
        this.#execute();
    }

    /**
     * Whether the ROM owns this service but not the function in AH. Its
     * handlers do not check for that, so a guest hook which passed the call
     * on would get another function. The system services do check.
     */
    #lacksBIOSFunction(vector) {
        const service = vector === 0x1a ? this.#floppyBIOS :
            this.#serialTeletype && (vector === 0x10 || vector === 0x14 || vector === 0x16);
        return service && !this.#systemServices && !this.#admitsSoftwareInterrupt(vector);
    }

    #needsGuestHandler(vector) {
        return this.#projectBIOS && (isDOSInterrupt(vector) || !this.#admitsSoftwareInterrupt(vector));
    }

    #admitsSoftwareInterrupt(vector) {
        const functionNumber = (this.#cpu.eax >>> 8) & 0xff;
        const {ax, bx, cx, dx} = this.#cpu;
        const bottom = dx >>> 8;
        const right = dx & 0xff;
        const withinText = bottom < TEXT_ROWS && right < TEXT_COLUMNS;
        const cursor = functionNumber === 0x02 && (bx >>> 8) === 0 && withinText;
        const top = cx >>> 8;
        const left = cx & 0xff;
        const scrollWindow = (functionNumber === 0x06 || functionNumber === 0x07) &&
            top < TEXT_ROWS && left < TEXT_COLUMNS && top <= bottom && left <= right;
        const readCursor = functionNumber === 0x03 && (bx >>> 8) === 0;
        const readCell = functionNumber === 0x08 && (bx >>> 8) === 0;
        const writeCell = (functionNumber === 0x09 || functionNumber === 0x0a) && (bx >>> 8) === 0;
        const defaultFont = ax === 0x1104 && (bx & 0xff) === 0;
        const writeString = functionNumber === 0x13 && (ax & 0xff) <= 3 && (bx >>> 8) === 0 && withinText;
        const textModeSetup = ax === 0x0003 || ax === 0x0083 || ax === 0x0500;
        const video = vector === 0x10 && (functionNumber === 0x0e || functionNumber === 0x0f || functionNumber === 0x01 ||
            cursor || readCursor || scrollWindow || readCell || writeCell || writeString || defaultFont || textModeSetup);
        const keyboard = vector === 0x16 &&
            (functionNumber <= 0x02 || functionNumber === 0x05 || (functionNumber >= 0x10 && functionNumber <= 0x12));
        const serial = vector === 0x14 && functionNumber <= 0x03;
        const guestInterrupt = isDOSInterrupt(vector);
        const clockService = this.#floppyBIOS &&
            (vector === 0x1c || (vector === 0x1a && functionNumber <= (this.#atPIC ? 0x07 : 0x05)) ||
                // The alarm and IRQ9 handlers of the ROM pass these on.
                (this.#atPIC && (vector === 0x4a || vector === 0x0a)) ||
                // The IRQ13 handler passes a numeric error on.
                (this.#npxPort && vector === 0x02));
        return !this.#projectBIOS || vector === 0x11 || vector === 0x12 || vector === 0x13 || guestInterrupt || clockService ||
            (this.#serialTeletype && (video || keyboard || serial));
    }

    // The core leaves its operand alone when the shift count is zero modulo 32.
    #writesBack(form) {
        return form.writeBack && !(form.shiftByCL && (this.#cpu.ecx & 31) === 0) &&
            !(form.shiftByImmediate && (this.#bytes[this.#byteCount - 1] & 31) === 0);
    }

    #resolveOperand(form, kind) {
        const bytes = this.#bytes;
        let offset;
        if (form.base >= 0 || form.index >= 0) {
            const displacementIndex = this.#override < 0 ? 2 : 3;
            let displacement = 0;
            if (form.displacementBytes === 1) displacement = bytes[displacementIndex] << 24 >> 24;
            else if (form.displacementBytes === 2) {
                displacement = bytes[displacementIndex] | (bytes[displacementIndex + 1] << 8);
            }
            offset = (this.#registerWord(form.base) + this.#registerWord(form.index) + displacement) & 0xffff;
        } else {
            const addressEnd = this.#byteCount - form.immediateBytes;
            offset = bytes[addressEnd - 2] | (bytes[addressEnd - 1] << 8);
        }
        return this.#memoryOperand(kind, this.#override < 0 ? form.segment : this.#override, offset, form.width, form.locked);
    }

    #registerWord(index) {
        const cpu = this.#cpu;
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
    }

    #memoryOperand(kind, segment, offset, width, locked = false) {
        const cache = this.#cpu.segmentCaches[segment];
        if (offset + width - 1 > cache.limit) throw NEEDS_GENERAL_PATH;
        const operand = this.#operands[this.#nextOperand];
        this.#nextOperand = (this.#nextOperand + 1) & 3;
        operand.kind = kind;
        operand.width = width;
        operand.address = (cache.base + offset) >>> 0;
        operand.completed = operand.accessed = 0;
        operand.locked = locked;
        operand.farCallFrame = false;
        return operand;
    }

    #acceptMemory({kind, width, value}) {
        const memory = this.#memory;
        if (kind === 'memory-read') {
            for (let i = 0; i < width; i++) memory.bytes[memory.completed + i] = (value >>> (i * 8)) & 255;
        }
        memory.completed += width;
        if (memory.completed !== memory.width) return;
        if (memory === this.#comparison?.source) {
            this.#memory = this.#comparison.destination;
            return;
        }
        if (kind === 'memory-read') this.#execute();
        else {
            if (memory.locked) this.#bus.releaseLock();
            this.#memory = null;
            this.#publish();
        }
    }

    // CMPS consumes its source before its destination.
    #sourceOperand() {
        const source = this.#comparison?.source;
        return source && source.accessed < source.width ? source : this.#memory;
    }

    #operandByte(kind, address, memory = this.#memory) {
        if (memory?.kind !== kind || memory.accessed >= memory.width ||
            address !== memory.address + memory.accessed) {
            throw new CircuitFault('BOOT_OPERAND_MISMATCH', 'core accessed an unplanned data byte');
        }
        return memory.accessed++;
    }

    #execute() {
        this.#codeAddress(0);
        this.#staged.count = this.#byteCount;
        try {
            this.#cpu.step();
        } catch (error) {
            if (!(error instanceof I80386Fault)) throw error;
            // The core is back at the start of the instruction.
            this.#startGeneral({type: 'fault', fault: error, eip: this.#cpu.eip});
            return false;
        }
        if (this.#cpu._instructionBytes !== this.#byteCount) {
            throw new CircuitFault('BOOT_FETCH_MISMATCH', 'core did not consume the wired instruction');
        }
        if (this.#memory && this.#memory.accessed !== this.#memory.width) {
            throw new CircuitFault('BOOT_OPERAND_MISMATCH', 'core did not consume the wired operand');
        }
        if (this.#comparison) {
            if (this.#comparison.source.accessed !== this.#comparison.source.width) {
                throw new CircuitFault('BOOT_OPERAND_MISMATCH', 'core did not consume the wired compare source');
            }
            this.#comparison = null;
        }
        if (this.#writeOperand) {
            if (this.#writeOperand.accessed !== this.#writeOperand.width) {
                throw new CircuitFault('BOOT_OPERAND_MISMATCH', 'core did not produce the wired write operand');
            }
            this.#memory = this.#writeOperand;
            this.#writeOperand = null;
        }
        if (this.#pendingInput) {
            throw new CircuitFault('BOOT_OPERAND_MISMATCH', 'core did not consume the wired I/O byte');
        }
        if (this.#frame?.stage === 'return') {
            if (this.#frame.accessed !== this.#frame.size) {
                throw new CircuitFault('BOOT_FRAME_MISMATCH', 'core did not consume the saved return frame');
            }
            this.#frame = null;
        }
        this.#byteCount = 0;
        if (this.#frame?.stage === 'entry') return true;
        if (this.#pendingOutput || this.#memory?.kind === 'memory-write') return;
        this.#memory = null;
        this.#publish();
    }

    #publish() {
        const cpu = this.#cpu;
        const state = this.#visibleState;
        state.cs = cpu.cs;
        state.eip = cpu.eip;
        state.csBase = cpu.segmentCaches[SEG_CS].base;
        state.eax = cpu.eax;
        state.edx = cpu.edx;
        state.eflags = cpu.eflags;
        state.retired = cpu.cycles;
        state.sp = cpu.sp;
        this.#visibleSoftwareInterrupts = this.#softwareInterruptCount;
        this.#visibleInterrupts = this.#interruptCount;
        this.#visibleVector = this.#lastVector;
        const stopped = cpu.halted ? 'halted' : cpu.shutdown ? 'shutdown' : null;
        if (stopped && this.#status !== stopped) {
            this.#status = stopped;
            this.#haltOwed = this.#haltCycle;
        }
    }

    #reset() {
        if (this.#status === 'reset') return;
        this.#general.reset();
        this.#haltOwed = false;
        this.#planned = true;
        this.#cpu.hardwareReset();
        this.#npx?.reset();
        this.#status = 'reset';
        this.#byteCount = 0;
        this.#nextDecodeLength = 0;
        this.#pendingOutput = null;
        this.#pendingInput = null;
        this.#memory = null;
        this.#comparison = null;
        this.#writeOperand = null;
        this.#frame = null;
        this.#interruptCount = 0;
        this.#softwareInterruptCount = 0;
        this.#lastVector = null;
        this.#nmiLevel = 0;
        this.#nmiPending = false;
        this.#publish();
    }
}
