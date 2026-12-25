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
// runs on the general path.
const FORMS = new Map([
    [0x0306, {length: 4, kind: 'memory-read', width: 2}], // ADD AX, [disp16]
    [0x01c9, {length: 2}], // ADD CX, CX
    [0x01f9, {length: 2}], // ADD CX, DI
    [0x01f0, {length: 2}], // ADD AX, SI
    [0x01f8, {length: 2}], // ADD AX, DI
    [0x01ff, {length: 2}], // ADD DI, DI
    [ZERO_OPCODE_TAG | 0x00ff, {length: 2}], // ADD BH, BH
    [0x10ff, {length: 2}], // ADC BH, BH
    [0x11c9, {length: 2}], // ADC CX, CX
    [0x28fc, {length: 2}], // SUB AH, BH
    [0x29e8, {length: 2}], // SUB AX, BP
    [0x806c, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'si', indexDisplacement: 1, writeBack: true}], // SUB byte [SI+disp8], imm8
    [0x83d9, {length: 3}], // SBB CX, imm8
    [0x83d1, {length: 3}], // ADC CX, imm8
    [0x05, {length: 3}], // ADD AX, imm16
    [0x15, {length: 3}], // ADC AX, imm16
    [0x0376, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // ADD SI, [BP+disp8]
    [0x0346, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // ADD AX, [BP+disp8]
    [0x1356, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // ADC DX, [BP+disp8]
    [0x01c6, {length: 2}], // ADD SI, AX
    [0x01c7, {length: 2}], // ADD DI, AX
    [0x8d5e, {length: 3}], // LEA BX, [BP+disp8]
    [0x29fa, {length: 2}], // SUB DX, DI
    [0x29f2, {length: 2}], // SUB DX, SI
    [0x01fe, {length: 2}], // ADD SI, DI
    [0x01f6, {length: 2}], // ADD SI, SI
    [0x0186, {length: 4, kind: 'memory-read', width: 2, bpDisplacement: 2, writeBack: true}], // ADD [BP+disp16], AX
    [0x8346, {length: 4, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // ADD [BP+disp8], imm8
    [0x8356, {length: 4, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // ADC [BP+disp8], imm8
    [0x11d7, {length: 2}], // ADC DI, DX
    [0x14, {length: 2}], // ADC AL, imm8
    [0x83d7, {length: 3}], // ADC DI, imm8
    [0x83c7, {length: 3}], // ADD DI, imm8
    [0x31d2, {length: 2}], // XOR DX, DX
    [0x98, {length: 1}], // CBW
    [0xf76e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // IMUL word [BP+disp8]
    [0xf766, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // MUL word [BP+disp8]
    [0xf7a6, {length: 4, kind: 'memory-read', width: 2, bpDisplacement: 2}], // MUL word [BP+disp16]
    [0xf666, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1}], // MUL byte [BP+disp8]
    [0xf676, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1}], // DIV byte [BP+disp8]
    [0xf737, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx'}], // DIV word [BX]
    [0xf7f1, {length: 2}], // DIV CX
    [0xf7f3, {length: 2}], // DIV BX
    [0xf7e7, {length: 2}], // MUL DI
    [0xd3e2, {length: 2}], // SHL DX, CL
    [0xd3e0, {length: 2}], // SHL AX, CL
    [0xd3ea, {length: 2}], // SHR DX, CL
    [0xd3ee, {length: 2}], // SHR SI, CL
    [0xd3eb, {length: 2}], // SHR BX, CL
    [0xd3e8, {length: 2}], // SHR AX, CL
    [0x3a06, {length: 4, kind: 'memory-read', width: 1}], // CMP AL, [disp16]
    [0xfec0, {length: 2}], // INC AL
    [0xfec2, {length: 2}], // INC DL
    [0xfec9, {length: 2}], // DEC CL
    [0xfec8, {length: 2}], // DEC AL
    [ZERO_OPCODE_TAG | 0x00c8, {length: 2}], // ADD AL, CL
    [0x01dd, {length: 2}], // ADD BP, BX
    [0x01d0, {length: 2}], // ADD AX, DX
    [0x29d0, {length: 2}], // SUB AX, DX
    [0x2c, {length: 2}], // SUB AL, imm8
    [0x2d, {length: 3}], // SUB AX, imm16
    [0x01d8, {length: 2}], // ADD AX, BX
    [0x30c9, {length: 2}], // XOR CL, CL
    [0x30e4, {length: 2}], // XOR AH, AH
    [0x30f4, {length: 2}], // XOR AH, DH
    [0x30fd, {length: 2}], // XOR CH, BH
    [0x31db, {length: 2}], // XOR BX, BX
    [0x31f6, {length: 2}], // XOR SI, SI
    [0x31c0, {length: 2}], // XOR AX, AX
    [0x31c8, {length: 2}], // XOR AX, CX
    [0x31d8, {length: 2}], // XOR AX, BX
    [0x31c9, {length: 2}], // XOR CX, CX
    [0x31ff, {length: 2}], // XOR DI, DI
    [0x3c, {length: 2}], // CMP AL, imm8
    [0x80fe, {length: 3}], // CMP DH, imm8
    [0x80fa, {length: 3}], // CMP DL, imm8
    [0x80fc, {length: 3}], // CMP AH, imm8
    [0x80f9, {length: 3}], // CMP CL, imm8
    [0x803d, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'di'}], // CMP byte [DI], imm8
    [0x46, {length: 1}], // INC SI
    [0x49, {length: 1}], // DEC CX
    [0x48, {length: 1}], // DEC AX
    [0x4f, {length: 1}], // DEC DI
    [0xd0e0, {length: 2}], // SHL AL, 1
    [0xd1e0, {length: 2}], // SHL AX, 1
    [0xd1e6, {length: 2}], // SHL SI, 1
    [0xd1e9, {length: 2}], // SHR CX, 1
    [0xd1f8, {length: 2}], // SAR AX, 1
    [0xd1e8, {length: 2}], // SHR AX, 1
    [0xd1ef, {length: 2}], // SHR DI, 1
    [0xd1ee, {length: 2}], // SHR SI, 1
    [0x72, {length: 2}], // JB rel8
    [0x73, {length: 2}], // JAE rel8
    [0x76, {length: 2}], // JBE rel8
    [0x77, {length: 2}], // JA rel8
    [0x0c, {length: 2}], // OR AL, imm8
    [0x25, {length: 3}], // AND AX, imm16
    [0x24, {length: 2}], // AND AL, imm8
    [0x80e4, {length: 3}], // AND AH, imm8
    [0x81e7, {length: 4}], // AND DI, imm16
    [0x09c0, {length: 2}], // OR AX, AX
    [0x0bc0, {length: 2}], // OR AX, AX
    [0xcd, {length: 2, softwareInt: true}],
    [0xe3, {length: 2}], // JCXZ rel8
    [0xe9, {length: 3}], // JMP rel16
    [0x74, {length: 2}], // JZ rel8
    [0x75, {length: 2}], // JNZ rel8
    [0x3d, {length: 3}], // CMP AX, imm16
    [0x81fd, {length: 4}], // CMP BP, imm16
    [0xa9, {length: 3}], // TEST AX, imm16
    [0xf6d3, {length: 2}], // NOT BL
    [0xa8, {length: 2}], // TEST AL, imm8
    [0xea, {length: 5}], // JMP FAR ptr16:16
    [0xeb, {length: 2}], // JMP rel8
    [0xf9, {length: 1}], // STC
    [0xfa, {length: 1}], // CLI
    [0xfc, {length: 1}], // CLD
    [0xfd, {length: 1}], // STD
    [0xb0, {length: 2}], // MOV AL, imm8
    [0xb1, {length: 2}], // MOV CL, imm8
    [0xb6, {length: 2}], // MOV DH, imm8
    [0xb2, {length: 2}], // MOV DL, imm8
    [0xb3, {length: 2}], // MOV BL, imm8
    [0xb7, {length: 2}], // MOV BH, imm8
    [0xb4, {length: 2}], // MOV AH, imm8
    [0xb8, {length: 3}], // MOV AX, imm16
    [0xb9, {length: 3}], // MOV CX, imm16
    [0xbb, {length: 3}], // MOV BX, imm16
    [0xbd, {length: 3}], // MOV BP, imm16
    [0xbe, {length: 3}], // MOV SI, imm16
    [0xbf, {length: 3}], // MOV DI, imm16
    [0x80c4, {length: 3}], // ADD AH, imm8
    [0x96, {length: 1}], // XCHG AX, SI
    [0x86e9, {length: 2}], // XCHG CH, CL
    [0x91, {length: 1}], // XCHG AX, CX
    [0x92, {length: 1}], // XCHG AX, DX
    [0x93, {length: 1}], // XCHG AX, BX
    [0xd0c9, {length: 2}], // ROR CL, 1
    [0x08e1, {length: 2}], // OR CL, AH
    [0x41, {length: 1}], // INC CX
    [0x84d2, {length: 2}], // TEST DL, DL
    [0x09c8, {length: 2}], // OR AX, CX
    [0x85c0, {length: 2, allowSegmentOverride: true}], // TEST AX, AX
    [0x85c1, {length: 2}], // TEST CX, AX
    [0x8d4c, {length: 3}], // LEA CX, [SI+disp8]
    [0x8d66, {length: 3}], // LEA SP, [BP+disp8]
    [0x8cc1, {length: 2}], // MOV CX, ES
    [0x8cc0, {length: 2}], // MOV AX, ES
    [0x8cd0, {length: 2}], // MOV AX, SS
    [0x8cc8, {length: 2}], // MOV AX, CS
    [0x8d01, {length: 2}], // LEA AX, [BX+DI]
    [0x8a1c, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'si'}], // MOV BL, [SI]
    [0x8a3c, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'si'}], // MOV BH, [SI]
    [0x8a46, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1}], // MOV AL, [BP+disp8]
    [0x8a43, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1, indexRegister: 'di'}], // MOV AL, [BP+DI+disp8]
    [0x8a66, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1}], // MOV AH, [BP+disp8]
    [0x8a17, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'bx'}], // MOV DL, [BX]
    [0x8a57, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 1}], // MOV DL, [BX+disp8]
    [0x8a56, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1}], // MOV DL, [BP+disp8]
    [0x8b4e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // MOV CX, [BP+disp8]
    [0x8b46, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}],
    [0x8b56, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}],
    [0x8b5e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}],
    [0x8b76, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}],
    [0x8b7e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}],
    [0x8b45, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 1}], // MOV AX, [DI+disp8]
    [0x8b16, {length: 4, kind: 'memory-read', width: 2}], // MOV DX, [disp16]
    [0x8b0e, {length: 4, kind: 'memory-read', width: 2}], // MOV CX, [disp16]
    [0x880f, {length: 2, kind: 'memory-write', width: 1, indexRegister: 'bx'}], // MOV [BX], CL
    [0x8807, {length: 2, kind: 'memory-write', width: 1, indexRegister: 'bx'}], // MOV [BX], AL
    [0x8847, {length: 3, kind: 'memory-write', width: 1, indexRegister: 'bx', indexDisplacement: 1}], // MOV [BX+disp8], AL
    [0x8857, {length: 3, kind: 'memory-write', width: 1, indexRegister: 'bx', indexDisplacement: 1}], // MOV [BX+disp8], DL
    [0x881e, {length: 4, kind: 'memory-write', width: 1}], // MOV [disp16], BL
    [0x8916, {length: 4, kind: 'memory-write', width: 2}], // MOV [disp16], DX
    [0x8b2e, {length: 4, kind: 'memory-read', width: 2}], // MOV BP, [disp16]
    [0x892e, {length: 4, kind: 'memory-write', width: 2}], // MOV [disp16], BP
    [0x8946, {length: 3, kind: 'memory-write', width: 2, bpDisplacement: 1}],
    [0x891c, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'si'}], // MOV [SI], BX
    [0x894c, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV [SI+disp8], CX
    [0x8954, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV [SI+disp8], DX
    [0x8944, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV [SI+disp8], AX
    [0x895e, {length: 3, kind: 'memory-write', width: 2, bpDisplacement: 1}], // MOV [BP+disp8], BX
    [0x8956, {length: 3, kind: 'memory-write', width: 2, bpDisplacement: 1}],
    [0x8976, {length: 3, kind: 'memory-write', width: 2, bpDisplacement: 1}],
    [0x897e, {length: 3, kind: 'memory-write', width: 2, bpDisplacement: 1}],
    [0x899e, {length: 4, kind: 'memory-write', width: 2, bpDisplacement: 2}],
    [0x8c44, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV [SI+disp8], ES
    [0x8c47, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV [BX+disp8], ES
    [0x8c5e, {length: 3, kind: 'memory-write', width: 2, bpDisplacement: 1}], // MOV [BP+disp8], DS
    [0x8c86, {length: 4, kind: 'memory-write', width: 2, bpDisplacement: 2}], // MOV [BP+disp16], ES
    [0xc746, {length: 5, kind: 'memory-write', width: 2, bpDisplacement: 1}], // MOV word [BP+disp8], imm16
    [0xc41e, {length: 4, kind: 'memory-read', width: 4}], // LES BX, [disp16]
    [0xc57e, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // LDS DI, [BP+disp8]
    [0xc576, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // LDS SI, [BP+disp8]
    [0xc45e, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // LES BX, [BP+disp8]
    [0xc475, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'di', indexDisplacement: 1}], // LES SI, [DI+disp8]
    [0xc4be, {length: 4, kind: 'memory-read', width: 4, bpDisplacement: 2}], // LES DI, [BP+disp16]
    [0xc49e, {length: 4, kind: 'memory-read', width: 4, bpDisplacement: 2}], // LES BX, [BP+disp16]
    [0xc47e, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // LES DI, [BP+disp8]
    [0x06, {length: 1, stack: 'push'}], // PUSH ES
    [0x07, {length: 1, stack: 'pop'}], // POP ES
    [0x0e, {length: 1, stack: 'push'}], // PUSH CS
    [0x16, {length: 1, stack: 'push'}], // PUSH SS
    [0x1e, {length: 1, stack: 'push'}], // PUSH DS
    [0x1f, {length: 1, stack: 'pop'}], // POP DS
    [0x50, {length: 1, stack: 'push'}], // PUSH AX
    [0x51, {length: 1, stack: 'push'}], // PUSH CX
    [0x52, {length: 1, stack: 'push'}], // PUSH DX
    [0x53, {length: 1, stack: 'push'}], // PUSH BX
    [0x55, {length: 1, stack: 'push'}], // PUSH BP
    [0x56, {length: 1, stack: 'push'}], // PUSH SI
    [0x57, {length: 1, stack: 'push'}], // PUSH DI
    [0x58, {length: 1, stack: 'pop'}], // POP AX
    [0x59, {length: 1, stack: 'pop'}], // POP CX
    [0x5a, {length: 1, stack: 'pop'}], // POP DX
    [0x5b, {length: 1, stack: 'pop'}], // POP BX
    [0x5d, {length: 1, stack: 'pop'}], // POP BP
    [0x5e, {length: 1, stack: 'pop'}], // POP SI
    [0x5f, {length: 1, stack: 'pop'}], // POP DI
    [0x9c, {length: 1, stack: 'push'}], // PUSHF
    [0x9d, {length: 1, stack: 'pop'}], // POPF
    [0x669c, {length: 2, stack: 'push', stackWidth: 4}], // PUSHFD
    [0x669d, {length: 2, stack: 'pop', stackWidth: 4}], // POPFD
    [0x660d, {length: 6}], // OR EAX, imm32
    [0x66a9, {length: 6}], // TEST EAX, imm32
    [0xe8, {length: 3, stack: 'push'}], // CALL rel16
    [0xc2, {length: 3, stack: 'pop'}], // RET imm16
    [0xc3, {length: 1, stack: 'pop'}], // RET
    [0xbc, {length: 3}], // MOV SP, imm16
    [0xba, {length: 3}], // MOV DX, imm16
    [0x8ec0, {length: 2}], // MOV ES, AX
    [0x8ed0, {length: 2}], // MOV SS, AX
    [0x8eda, {length: 2}], // MOV DS, DX
    [0x8ed8, {length: 2}], // MOV DS, AX
    [0x8e1e, {length: 4, kind: 'memory-read', width: 2}], // MOV DS, [disp16]
    [0x8e5e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // MOV DS, [BP+disp8]
    [0x9a, {length: 5, farCall: true}], // CALL FAR ptr16:16
    [0xff1e, {length: 4, kind: 'memory-read', width: 4, farCall: true}], // CALL FAR [disp16]
    [0xff1f, {length: 2, kind: 'memory-read', width: 4, indexRegister: 'bx', farCall: true}], // CALL FAR [BX]
    [0xff5e, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1, farCall: true}], // CALL FAR [BP+disp8]
    [0xff5f, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'bx', indexDisplacement: 1, farCall: true}], // CALL FAR [BX+disp8]
    [0xff57, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1, stack: 'push'}], // CALL [BX+disp8]
    [0xff95, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 2, stack: 'push'}], // CALL [DI+disp16]
    [0xff36, {length: 4, kind: 'memory-read', width: 2, stack: 'push'}], // PUSH word [disp16]
    [0xff6e, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // JMP FAR [BP+disp8]
    [0xffe0, {length: 2}], // JMP AX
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

    // FreeDOS vector setup and startup output.
    [0x81fb, {length: 4}], // CMP BX, imm16
    [0x81fe, {length: 4}], // CMP SI, imm16
    [0x83fa, {length: 3}], // CMP DX, imm8
    [0x83fb, {length: 3}], // CMP BX, imm8
    [0x30ff, {length: 2}], // XOR BH, BH
    [0xd1e3, {length: 2}], // SHL BX, 1
    [0xd1e1, {length: 2}], // SHL CX, 1
    [0x83c3, {length: 3}], // ADD BX, imm8
    [0x83c6, {length: 3}], // ADD SI, imm8
    [0x83c4, {length: 3}], // ADD SP, imm8
    [0x81e9, {length: 4}], // SUB CX, imm16
    [0x81ec, {length: 4}], // SUB SP, imm16
    [0x83ec, {length: 3}], // SUB SP, imm8
    [0x42, {length: 1}], // INC DX
    [0x43, {length: 1}], // INC BX
    [0x7e, {length: 2}], // JLE rel8
    [0x84c0, {length: 2, allowSegmentOverride: true}], // TEST AL, AL
    [0x8d56, {length: 3}], // LEA DX, [BP+disp8]
    [0x8d46, {length: 3}], // LEA AX, [BP+disp8]
    [0x8d86, {length: 4}], // LEA AX, [BP+disp16]
    [0x8d8e, {length: 4}], // LEA CX, [BP+disp16]
    [0x8d77, {length: 3}], // LEA SI, [BX+disp8]
    [0x8d47, {length: 3}], // LEA AX, [BX+disp8]
    [0x8d57, {length: 3}], // LEA DX, [BX+disp8]
    [0x8d9c, {length: 4}], // LEA BX, [SI+disp16]
    [0x8d45, {length: 3}], // LEA AX, [DI+disp8]
    [0x8d75, {length: 3}], // LEA SI, [DI+disp8]
    [0x8d5c, {length: 3}], // LEA BX, [SI+disp8]
    [0x8d84, {length: 4}], // LEA AX, [SI+disp16]
    [0x8d44, {length: 3}], // LEA AX, [SI+disp8]
    [0x8d55, {length: 3}], // LEA DX, [DI+disp8]
    [0x8d54, {length: 3}], // LEA DX, [SI+disp8]
    [0x8d7c, {length: 3}], // LEA DI, [SI+disp8]
    [0x8a07, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'bx'}], // MOV AL, [BX]
    [0x8a04, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'si'}], // MOV AL, [SI]
    [0x8b07, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx'}], // MOV AX, [BX]
    [0x8b37, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx'}], // MOV SI, [BX]
    [0x8b17, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx'}], // MOV DX, [BX]
    [0x8b57, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV DX, [BX+disp8]
    [0x8b4f, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV CX, [BX+disp8]
    [0x8b77, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV SI, [BX+disp8]
    [0x8b7f, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV DI, [BX+disp8]
    [0x8b6f, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV BP, [BX+disp8]
    [0x8e47, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV ES, [BX+disp8]
    [0xff77, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1, stack: 'push'}], // PUSH word [BX+disp8]
    [0x8b5c, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV BX, [SI+disp8]
    [0x8b9f, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 2}], // MOV BX, [BX+disp16]
    [0x8b1e, {length: 4, kind: 'memory-read', width: 2}], // MOV BX, [disp16]
    [0x8b36, {length: 4, kind: 'memory-read', width: 2}], // MOV SI, [disp16]
    [0x8e5f, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV DS, [BX+disp8]
    [0x8f06, {length: 4, kind: 'memory-write', width: 2, stack: 'pop'}], // POP word [disp16]
    [0x8f47, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 1, stack: 'pop'}], // POP word [BX+disp8]
    [0x8907, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'bx'}], // MOV [BX], AX
    [0x8977, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV [BX+disp8], SI
    [0x897f, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV [BX+disp8], DI
    [0x896f, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV [BX+disp8], BP
    [0x8947, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV [BX+disp8], AX
    [0x8957, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV [BX+disp8], DX
    [0x899f, {length: 4, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 2}], // MOV [BX+disp16], BX
    [0x8997, {length: 4, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 2}], // MOV [BX+disp16], DX
    [0x89b7, {length: 4, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 2}], // MOV [BX+disp16], SI
    [0x895f, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV [BX+disp8], BX
    [0x8904, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'si'}], // MOV [SI], AX
    [0x8905, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'di'}], // MOV [DI], AX
    [0x8917, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'bx'}], // MOV [BX], DX
    [0x894f, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV [BX+disp8], CX
    [0xc606, {length: 5, kind: 'memory-write', width: 1, immediateBytes: 1}], // MOV byte [disp16], imm8
    [0xc607, {length: 3, kind: 'memory-write', width: 1, indexRegister: 'bx'}], // MOV byte [BX], imm8
    [0xc647, {length: 4, kind: 'memory-write', width: 1, indexRegister: 'bx', indexDisplacement: 1}], // MOV byte [BX+disp8], imm8
    [0xc687, {length: 5, kind: 'memory-write', width: 1, indexRegister: 'bx', indexDisplacement: 2}], // MOV byte [BX+disp16], imm8
    [0x8887, {length: 4, kind: 'memory-write', width: 1, indexRegister: 'bx', indexDisplacement: 2}], // MOV [BX+disp16], AL
    [0x8885, {length: 4, kind: 'memory-write', width: 1, indexRegister: 'di', indexDisplacement: 2}], // MOV [DI+disp16], AL
    [0xc707, {length: 4, kind: 'memory-write', width: 2, indexRegister: 'bx'}], // MOV word [BX], imm16
    [0xc706, {length: 6, kind: 'memory-write', width: 2, immediateBytes: 2}], // MOV word [disp16], imm16
    [0xc747, {length: 5, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV word [BX+disp8], imm16
    [0x807c, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'si', indexDisplacement: 1}], // CMP byte [SI+disp8], imm8
    [0x803e, {length: 5, kind: 'memory-read', width: 1, immediateBytes: 1}], // CMP byte [disp16], imm8
    [0x833e, {length: 5, kind: 'memory-read', width: 2, immediateBytes: 1}], // CMP word [disp16], imm8
    [0x40, {length: 1}], // INC AX
    [0x7c, {length: 2}], // JL rel8
    [0x99, {length: 1}], // CWD
    [0x85db, {length: 2}], // TEST BX, BX
    [0x85f6, {length: 2}], // TEST SI, SI
    [0x8cda, {length: 2}], // MOV DX, DS
    [0x8cd8, {length: 2}], // MOV AX, DS
    [0x8cd9, {length: 2}], // MOV CX, DS
    [0x8cca, {length: 2}], // MOV DX, CS
    [0xd1f2, {length: 2}], // SAL DX, 1
    [0x8ec1, {length: 2}], // MOV ES, CX
    [0x8ec7, {length: 2}], // MOV ES, DI
    [0xc646, {length: 4, kind: 'memory-write', width: 1, bpDisplacement: 1}], // MOV byte [BP+disp8], imm8
    [0x883e, {length: 4, kind: 'memory-write', width: 1}], // MOV [disp16], BH
    [0x803c, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'si'}], // CMP byte [SI], imm8
    [0x80eb, {length: 3}], // SUB BL, imm8
    [0x804f, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 1, writeBack: true}], // OR byte [BX+disp8], imm8
    [0x804e, {length: 4, kind: 'memory-read', width: 1, bpDisplacement: 1, writeBack: true}], // OR byte [BP+disp8], imm8
    [0x8b85, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 2}], // MOV AX, [DI+disp16]
    [0x8b5f, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV BX, [BX+disp8]
    [0x8b4d, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 1}], // MOV CX, [DI+disp8]
    [0x833c, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si'}], // CMP word [SI], imm8
    [0x837f, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // CMP word [BX+disp8], imm8
    [0x837e, {length: 4, kind: 'memory-read', width: 2, bpDisplacement: 1}], // CMP word [BP+disp8], imm8
    [0x894e, {length: 3, kind: 'memory-write', width: 2, bpDisplacement: 1}], // MOV [BP+disp8], CX
    [0x80cb, {length: 3}], // OR BL, imm8
    [0x29c3, {length: 2}], // SUB BX, AX
    [0x29c6, {length: 2}], // SUB SI, AX
    [0x3b0e, {length: 4, kind: 'memory-read', width: 2}], // CMP CX, [disp16]
    [0x3b77, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // CMP SI, [BX+disp8]
    [0x01da, {length: 2}], // ADD DX, BX
    [0x83c2, {length: 3}], // ADD DX, imm8
    [0x80e2, {length: 3}], // AND DL, imm8
    [0x803f, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'bx'}], // CMP byte [BX], imm8
    [0x807f, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 1}], // CMP byte [BX+disp8], imm8
    [0x890e, {length: 4, kind: 'memory-write', width: 2}], // MOV [disp16], CX
    [0xc436, {length: 4, kind: 'memory-read', width: 4}], // LES SI, [disp16]
    [0x8cc2, {length: 2}], // MOV DX, ES
    [0x30c0, {length: 2}], // XOR AL, AL
    [0x8846, {length: 3, kind: 'memory-write', width: 1, bpDisplacement: 1}], // MOV [BP+disp8], AL
    [0x8843, {length: 3, kind: 'memory-write', width: 1, bpDisplacement: 1, indexRegister: 'di'}], // MOV [BP+DI+disp8], AL
    [0x8a47, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 1}], // MOV AL, [BX+disp8]
    [0x8ab4, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'si', indexDisplacement: 2}], // MOV DH, [SI+disp16]
    [0x8a94, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'si', indexDisplacement: 2}], // MOV DL, [SI+disp16]
    [0xff76, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, stack: 'push'}], // PUSH word [BP+disp8]
    [0x2946, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // SUB [BP+disp8], AX
    [0xf646, {length: 4, kind: 'memory-read', width: 1, bpDisplacement: 1}], // TEST byte [BP+disp8], imm8
    [0xf606, {length: 5, kind: 'memory-read', width: 1, immediateBytes: 1}], // TEST byte [disp16], imm8
    [0x83f9, {length: 3}], // CMP CX, imm8
    [0x85d2, {length: 2}], // TEST DX, DX
    [0x85c9, {length: 2}], // TEST CX, CX
    [0x7f, {length: 2}], // JG rel8
    [0x7d, {length: 2}], // JGE rel8
    [0x09c2, {length: 2}], // OR DX, AX
    [0x09d0, {length: 2}], // OR AX, DX
    [0x4e, {length: 1}], // DEC SI
    [0x8cd1, {length: 2}], // MOV CX, SS
    [0x8a87, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 2}], // MOV AL, [BX+disp16]
    [0x8814, {length: 2, kind: 'memory-write', width: 1, indexRegister: 'si'}], // MOV [SI], DL
    [0x8804, {length: 2, kind: 'memory-write', width: 1, indexRegister: 'si'}], // MOV [SI], AL
    [0xc704, {length: 4, kind: 'memory-write', width: 2, indexRegister: 'si'}], // MOV word [SI], imm16
    [0xc705, {length: 4, kind: 'memory-write', width: 2, indexRegister: 'di'}], // MOV word [DI], imm16
    [0xc784, {length: 6, kind: 'memory-write', width: 2, indexRegister: 'si', indexDisplacement: 2}], // MOV word [SI+disp16], imm16
    [0xc744, {length: 5, kind: 'memory-write', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV word [SI+disp8], imm16
    [0xc604, {length: 3, kind: 'memory-write', width: 1, indexRegister: 'si'}], // MOV byte [SI], imm8
    [0x8a05, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'di'}], // MOV AL, [DI]
    [0x8a24, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'si'}], // MOV AH, [SI]
    [0x47, {length: 1}], // INC DI
    [0x8825, {length: 2, kind: 'memory-write', width: 1, indexRegister: 'di'}], // MOV [DI], AH
    [0x8b47, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV AX, [BX+disp8]

    // FreeDOS BIOS equipment, device initialization and DOS interrupt dispatch.
    [0x8edb, {length: 2}], // MOV DS, BX
    [0xff64, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // JMP [SI+disp8]
    [0xffa7, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 2}], // JMP [BX+disp16]
    [0x83e3, {length: 3}], // AND BX, imm8
    [0x8b44, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // mov ax,[si+0x6]
    [0x891e, {length: 4, kind: 'memory-write', width: 2}], // mov [0x209],bx
    [0x8c06, {length: 4, kind: 'memory-write', width: 2}], // mov word [0x20b],es
    [0x8ec3, {length: 2}], // mov es,bx
    [0x814f, {length: 5, kind: 'memory-read', width: 2, writeBack: true, indexRegister: 'bx', indexDisplacement: 1}], // or word [bx+0x3],0x100
    [0x8e46, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // mov es,word [bp-0x2]
    [0xf644, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'si', indexDisplacement: 1}], // test byte [si+0x5],0x80
    [0x2a44, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'si', indexDisplacement: 1}], // SUB AL, [SI+disp8]
    [0x8a44, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'si', indexDisplacement: 1}], // mov al,[si+0x4]
    [0xc404, {length: 2, kind: 'memory-read', width: 4, indexRegister: 'si'}], // les ax,word [si]
    [0xc51e, {length: 4, kind: 'memory-read', width: 4}], // lds bx,word [0x209]
    [0xf604, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'si'}], // test byte [si],0x80
    [0x8a67, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 1}], // mov ah,[bx+0xd]
    [0x97, {length: 1}], // xchg ax,di
    [0x3a04, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'si'}], // cmp al,[si]
    [0xc447, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'bx', indexDisplacement: 1}], // LES AX, [BX+disp8]
    [0xc47f, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'bx', indexDisplacement: 1}], // les di,word [bx+0xe]
    [0x8826, {length: 4, kind: 'memory-write', width: 1}], // mov [0x409],ah
    [0x8cd2, {length: 2}], // mov dx,ss
    [0x8e16, {length: 4, kind: 'memory-read', width: 2}], // mov ss,word [0x127]
    [0x8b27, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx'}], // mov sp,[bx]
    [0xc476, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // les si,word [bp+0xa]
    [0x8854, {length: 3, kind: 'memory-write', width: 1, indexRegister: 'si', indexDisplacement: 1}], // MOV [SI+disp8], DL
    [0x885c, {length: 3, kind: 'memory-write', width: 1, indexRegister: 'si', indexDisplacement: 1}], // MOV [SI+disp8], BL
    [0x8844, {length: 3, kind: 'memory-write', width: 1, indexRegister: 'si', indexDisplacement: 1}], // mov [si+0xd],al
    [0x8ed2, {length: 2}], // mov ss,dx
    [0x8ed6, {length: 2}], // MOV SS, SI
    [0x8ec2, {length: 2}], // mov es,dx
    [0xd1e7, {length: 2}], // shl di,1
    [0xf7ef, {length: 2}], // IMUL DI
    [0xf7ea, {length: 2}], // imul dx
    [0xd2e0, {length: 2}], // SHL AL, CL
    [0xd2e8, {length: 2}], // SHR AL, CL
    [0x8b87, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 2}], // MOV AX, [BX+disp16]
    [0x8cd6, {length: 2}], // MOV SI, SS
    [0x8c16, {length: 4, kind: 'memory-write', width: 2}], // MOV [disp16], SS
    [0xfe06, {length: 4, kind: 'memory-read', width: 1, writeBack: true}], // INC byte [disp16]
    [0xfe0e, {length: 4, kind: 'memory-read', width: 1, writeBack: true}], // DEC byte [disp16]
    [0x08e4, {length: 2}], // OR AH, AH
    [0x8e06, {length: 4, kind: 'memory-read', width: 2}], // MOV ES, [disp16]
    [0x807e, {length: 4, kind: 'memory-read', width: 1, bpDisplacement: 1}], // CMP byte [BP+disp8], imm8
    [0x8b3f, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx'}], // MOV DI, [BX]
    [0x8816, {length: 4, kind: 'memory-write', width: 1}], // MOV [disp16], DL
    [0x08c0, {length: 2}], // OR AL, AL
    [0x0226, {length: 4, kind: 'memory-read', width: 1}], // ADD AH, [disp16]
    [0x30f6, {length: 2}], // XOR DH, DH
    [0x8b0f, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx'}], // MOV CX, [BX]
    [0x8876, {length: 3, kind: 'memory-write', width: 1, bpDisplacement: 1}], // MOV [BP+disp8], DH
    [0x81f9, {length: 4}], // CMP CX, imm16
    [0x81fa, {length: 4}], // CMP DX, imm16
    [0x01c2, {length: 2}], // ADD DX, AX
    [0xd3f8, {length: 2}], // SAR AX, CL
    [0x893e, {length: 4, kind: 'memory-write', width: 2}], // MOV [disp16], DI
    [0x837c, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // CMP word [SI+disp8], imm8
    [0x837d, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 1}], // CMP word [DI+disp8], imm8
    [0x011e, {length: 4, kind: 'memory-read', width: 2, writeBack: true}], // ADD [disp16], BX
    [0x017c, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1, writeBack: true}], // ADD [SI+disp8], DI
    [0x0107, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx', writeBack: true}], // ADD [BX], AX
    [0x0106, {length: 4, kind: 'memory-read', width: 2, writeBack: true}], // ADD [disp16], AX
    [0x8316, {length: 5, kind: 'memory-read', width: 2, immediateBytes: 1, writeBack: true}], // ADC word [disp16], imm8
    [0xf7e2, {length: 2}], // MUL DX
    [0xf7e6, {length: 2}], // MUL SI
    [0xf7e3, {length: 2}], // MUL BX
    [0xf7fb, {length: 2}], // IDIV BX
    [0x01c1, {length: 2}], // ADD CX, AX
    [0x01ca, {length: 2}], // ADD DX, CX
    [0x030e, {length: 4, kind: 'memory-read', width: 2}], // ADD CX, [disp16]
    [0x0356, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // ADD DX, [BP+disp8]
    [0x11f0, {length: 2}], // ADC AX, SI
    [0x11c7, {length: 2}], // ADC DI, AX
    [0x8856, {length: 3, kind: 'memory-write', width: 1, bpDisplacement: 1}], // MOV [BP+disp8], DL
    [0xff34, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'si', stack: 'push'}], // PUSH word [SI]
    [0xff74, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1, stack: 'push'}], // PUSH word [SI+disp8]
    [0x01d9, {length: 2}], // ADD CX, BX
    [0x01c3, {length: 2}], // ADD BX, AX
    [0x4a, {length: 1}], // DEC DX
    [0x01d3, {length: 2}], // ADD BX, DX
    [0x81c1, {length: 4}], // ADD CX, imm16
    [0x01c8, {length: 2}], // ADD AX, CX
    [0x11d6, {length: 2}], // ADC SI, DX
    [0x29c2, {length: 2}], // SUB DX, AX
    [0x01cb, {length: 2}], // ADD BX, CX
    [0x3b17, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx'}], // CMP DX, [BX]
    [0x2b57, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // SUB DX, [BX+disp8]
    [0x8a6e, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1}], // MOV CH, [BP+disp8]
    [0x8a4e, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1}], // MOV CL, [BP+disp8]
    [0x8a16, {length: 4, kind: 'memory-read', width: 1}], // MOV DL, [disp16]
    [0x8a0e, {length: 4, kind: 'memory-read', width: 1}], // MOV CL, [disp16]
    [0x8a76, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1}], // MOV DH, [BP+disp8]
    [0x83ff, {length: 3}], // CMP DI, imm8
    [0x8a45, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'di', indexDisplacement: 1}], // MOV AL, [DI+disp8]
    [0x3b56, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // CMP DX, [BP+disp8]
    [0x3b46, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // CMP AX, [BP+disp8]
    [0x3b07, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx'}], // CMP AX, [BX]
    [0x3b0c, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'si'}], // CMP CX, [SI]
    [0x3b4e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // CMP CX, [BP+disp8]
    [0x884c, {length: 3, kind: 'memory-write', width: 1, indexRegister: 'si', indexDisplacement: 1}], // MOV [SI+disp8], CL
    [0x897c, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV [SI+disp8], DI
    [0xc644, {length: 4, kind: 'memory-write', width: 1, indexRegister: 'si', indexDisplacement: 1}], // MOV byte [SI+disp8], imm8
    [0x3a05, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'di'}], // CMP AL, [DI]
    [0x3a45, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'di', indexDisplacement: 1}], // CMP AL, [DI+disp8]
    [0x3a47, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 1}], // CMP AL, [BX+disp8]
    [0xff06, {length: 4, kind: 'memory-read', width: 2, writeBack: true}], // INC word [disp16]
    [0xff04, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'si', writeBack: true}], // INC word [SI]
    [0xff46, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // INC word [BP+disp8]
    [0xfe47, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 1, writeBack: true}], // INC byte [BX+disp8]
    [0x01f3, {length: 2}], // ADD BX, SI
    [0x01fb, {length: 2}], // ADD BX, DI
    [ZERO_OPCODE_TAG | 0x000f, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'bx', writeBack: true}], // ADD [BX], CL
    [0xc43e, {length: 4, kind: 'memory-read', width: 4}], // LES DI, [disp16]
    [0x8b54, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV DX, [SI+disp8]
    [0x8a5f, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 1}], // MOV BL, [BX+disp8]
    [0x4b, {length: 1}], // DEC BX
    [0xf6c4, {length: 3}], // TEST AH, imm8
    [0x8066, {length: 4, kind: 'memory-read', width: 1, bpDisplacement: 1, writeBack: true}], // AND byte [BP+disp8], imm8
    [0x8064, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'si', indexDisplacement: 1, writeBack: true}], // AND byte [SI+disp8], imm8
    [0x80cc, {length: 3}], // OR AH, imm8
    [0xf6c3, {length: 3}], // TEST BL, imm8
    [0x29d8, {length: 2}], // SUB AX, BX
    [0x29c8, {length: 2}], // SUB AX, CX
    [0xf7d0, {length: 2}], // NOT AX
    [0xf647, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 1}], // TEST byte [BX+disp8], imm8
    [0x01d6, {length: 2}], // ADD SI, DX
    [0x83fe, {length: 3}], // CMP SI, imm8
    [0xc537, {length: 2, kind: 'memory-read', width: 4, indexRegister: 'bx'}], // LDS SI, [BX]
    [0xf8, {length: 1}], // CLC
    [0x19c0, {length: 2}], // SBB AX, AX
    [0x04, {length: 2}], // ADD AL, imm8
    [0x3b7e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // CMP DI, [BP+disp8]
    [0x29c1, {length: 2}], // SUB CX, AX
    [0x8c46, {length: 3, kind: 'memory-write', width: 2, bpDisplacement: 1}], // MOV [BP+disp8], ES
    [0x3b47, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // CMP AX, [BX+disp8]
    [0xc457, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'bx', indexDisplacement: 1}], // LES DX, [BX+disp8]
    [0x8ec6, {length: 2}], // MOV ES, SI
    [0x8936, {length: 4, kind: 'memory-write', width: 2}], // MOV [disp16], SI
    [0x833f, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx'}], // CMP word [BX], imm8
    [0x8b1c, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'si'}], // MOV BX, [SI]
    [0x8b15, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'di'}], // MOV DX, [DI]
    [0x8b55, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 1}], // MOV DX, [DI+disp8]
    [0x01cf, {length: 2}], // ADD DI, CX
    [0x8805, {length: 2, kind: 'memory-write', width: 1, indexRegister: 'di'}], // MOV [DI], AL
    [0xf645, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'di', indexDisplacement: 1}], // TEST byte [DI+disp8], imm8
    [0xff0c, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'si', writeBack: true}], // DEC word [SI]
    [0x802f, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'bx', writeBack: true}], // SUB byte [BX], imm8
    [0x2b44, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // SUB AX, [SI+disp8]
    [0x1b44, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // SBB AX, [SI+disp8]
    [0x804c, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'si', indexDisplacement: 1, writeBack: true}], // OR byte [SI+disp8], imm8
    [0xffb4, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 2, stack: 'push'}], // PUSH word [SI+disp16]
    [0x890f, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'bx'}], // MOV [BX], CX
    [0xf75e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // NEG word [BP+disp8]
    [0xf7d8, {length: 2}], // NEG AX
    [0xf736, {length: 4, kind: 'memory-read', width: 2}], // DIV word [disp16]
    [0x81ff, {length: 4}], // CMP DI, imm16
    [0xf764, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MUL word [SI+disp8]
    [0x8945, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'di', indexDisplacement: 1}], // MOV [DI+disp8], AX
    [0xf774, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // DIV word [SI+disp8]
    [0x8955, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'di', indexDisplacement: 1}], // MOV [DI+disp8], DX
    [0x8937, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'bx'}], // MOV [BX], SI
    [0x015e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // ADD [BP+disp8], BX
    [0x1146, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // ADC [BP+disp8], AX
    [0x295e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // SUB [BP+disp8], BX
    [0x034e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // ADD CX, [BP+disp8]
    [0x8a5e, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1}], // MOV BL, [BP+disp8]
    [0x885e, {length: 3, kind: 'memory-write', width: 1, bpDisplacement: 1}], // MOV [BP+disp8], BL
    [0xffd0, {length: 2, stack: 'push'}], // CALL AX
    [0xffd1, {length: 2, stack: 'push'}], // CALL CX
    [0x80fd, {length: 3}], // CMP CH, imm8
    [0x0a46, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1}], // OR AL, [BP+disp8]
    [0x0a4e, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1}], // OR CL, [BP+disp8]
    [0x18c0, {length: 2}], // ADC AL, AL
    [0x20e0, {length: 2}], // AND AL, AH
    [0xc1e9, {length: 3}], // SHR CX, imm8
    [0x8a1e, {length: 4, kind: 'memory-read', width: 1}], // MOV BL, [disp16]
    [0x3b06, {length: 4, kind: 'memory-read', width: 2}], // CMP AX, [disp16]
    [0xf767, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MUL word [BX+disp8]
    [0x11ca, {length: 2}], // ADC DX, CX
    [0x3b4f, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // CMP CX, [BX+disp8]
    [0x8c1e, {length: 4, kind: 'memory-write', width: 2}], // MOV [disp16], DS
    [0x8c5c, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV [SI+disp8], DS
    [0x895c, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV [SI+disp8], BX
    [0x19d7, {length: 2}], // SBB DI, DX
    [0xd1eb, {length: 2}], // SHR BX, 1
    [0x817c, {length: 5, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // CMP word [SI+disp8], imm16
    [0x3b54, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // CMP DX, [SI+disp8]
    [0x09c3, {length: 2}], // OR BX, AX
    [0xc45c, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'si', indexDisplacement: 1}], // LES BX, [SI+disp8]
    [0xf746, {length: 5, kind: 'memory-read', width: 2, bpDisplacement: 1}], // TEST word [BP+disp8], imm16
    [0x80ca, {length: 3}], // OR DL, imm8
    [0x8b7c, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV DI, [SI+disp8]
    [0x0b45, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 1}], // OR AX, [DI+disp8]
    [0x0b56, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // OR DX, [BP+disp8]
    [0x0b44, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // OR AX, [SI+disp8]
    [0xd3ef, {length: 2}], // SHR DI, CL
    [0xf7f7, {length: 2}], // DIV DI
    [0x0347, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // ADD AX, [BX+disp8]
    [0x8b3c, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'si'}], // MOV DI, [SI]
    [0x8b04, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'si'}], // MOV AX, [SI]
    [0x85ff, {length: 2}], // TEST DI, DI
    [0x817e, {length: 5, kind: 'memory-read', width: 2, bpDisplacement: 1}], // CMP word [BP+disp8], imm16
    [0x8d5d, {length: 3}], // LEA BX, [DI+disp8]
    [0x8b4c, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV CX, [SI+disp8]
    [0x01d1, {length: 2}], // ADD CX, DX
    [0x11c1, {length: 2}], // ADC CX, AX
    [0x3b5e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // CMP BX, [BP+disp8]
    [0x0395, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 2}], // ADD DX, [DI+disp16]
    [0x1385, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 2}], // ADC AX, [DI+disp16]
    [0x8067, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 1, writeBack: true}], // AND byte [BX+disp8], imm8
    [0x87f7, {length: 2}], // XCHG DI, SI
    [0x9f, {length: 1}], // LAHF
    [0xd0cc, {length: 2}], // ROR AH, 1
    [0xff44, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1, writeBack: true}], // INC word [SI+disp8]
    [0xf7d2, {length: 2}], // NOT DX
    [0x85d0, {length: 2}], // TEST AX, DX
    [0x8124, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'si', writeBack: true}], // AND word [SI], imm16
    [0x800c, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'si', writeBack: true}], // OR byte [SI], imm8
    [0x8845, {length: 3, kind: 'memory-write', width: 1, indexRegister: 'di', indexDisplacement: 1}], // MOV [DI+disp8], AL
    [0x3b44, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // CMP AX, [SI+disp8]
    [0xc47c, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'si', indexDisplacement: 1}], // LES DI, [SI+disp8]
    [0x8b5d, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 1}], // MOV BX, [DI+disp8]
    [0x8a4d, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'di', indexDisplacement: 1}], // MOV CL, [DI+disp8]
    [0x30ed, {length: 2}], // XOR CH, CH
    [0x20c2, {length: 2}], // AND DL, AL
    [0x83d2, {length: 3}], // ADC DX, imm8
    [0x8a4f, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 1}], // MOV CL, [BX+disp8]
    [0x11fa, {length: 2}], // ADC DX, DI
    [0x11da, {length: 2}], // ADC DX, BX
    [0x2b54, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // SUB DX, [SI+disp8]
    [0xf776, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // DIV word [BP+disp8]
    [0x2b56, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // SUB DX, [BP+disp8]
    [0x2b7c, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // SUB DI, [SI+disp8]
    [0x1344, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // ADC AX, [SI+disp8]
    [0x0154, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1, writeBack: true}], // ADD [SI+disp8], DX
    [0x1144, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1, writeBack: true}], // ADC [SI+disp8], AX
    [0x0146, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // ADD [BP+disp8], AX
    [0x014e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // ADD [BP+disp8], CX
    [0xff0e, {length: 4, kind: 'memory-read', width: 2, writeBack: true}], // DEC word [disp16]
    [0x09c7, {length: 2}], // OR DI, AX
    [0x093e, {length: 4, kind: 'memory-read', width: 2, writeBack: true}], // OR [disp16], DI
    [0xf607, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'bx'}], // TEST byte [BX], imm8
    [0x8306, {length: 5, kind: 'memory-read', width: 2, immediateBytes: 1, writeBack: true}], // ADD word [disp16], imm8
    [0xf7eb, {length: 2}], // IMUL BX
    [0x851e, {length: 4, kind: 'memory-read', width: 2}], // TEST [disp16], BX
    [0x83e9, {length: 3}], // SUB CX, imm8
    [0x8506, {length: 4, kind: 'memory-read', width: 2}], // TEST [disp16], AX
    [0x8545, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 1}], // TEST [DI+disp8], AX
    [0x80ea, {length: 3}], // SUB DL, imm8
    [0x80ee, {length: 3}], // SUB DH, imm8
    [0x8b0c, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'si'}], // MOV CX, [SI]
    [0x29f9, {length: 2}], // SUB CX, DI
    [0x28c8, {length: 2}], // SUB AL, CL
    [0xfec5, {length: 2}], // INC CH
    [0xd4, {length: 2}], // AAM imm8
    [0xff47, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1, writeBack: true}], // INC word [BX+disp8]
    [0xd1d2, {length: 2}], // RCL DX, 1
    [0xe2, {length: 2}], // LOOP rel8
    [0x21c7, {length: 2}], // AND DI, AX
    [0xd166, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // SHL word [BP+disp8], 1
    [0x1156, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // ADC [BP+disp8], DX
    [0x1176, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // ADC [BP+disp8], SI
    [0xd16e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // SHR word [BP+disp8], 1
    [0x8a27, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'bx'}], // MOV AH, [BX]
    [0x8344, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1, writeBack: true}], // ADD word [SI+disp8], imm8
    [0x8354, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1, writeBack: true}], // ADC word [SI+disp8], imm8
    [0x2b06, {length: 4, kind: 'memory-read', width: 2}], // SUB AX, [disp16]
    [0x033e, {length: 4, kind: 'memory-read', width: 2}], // ADD DI, [disp16]
    [0x0344, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // ADD AX, [SI+disp8]
    [0x2b46, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // SUB AX, [BP+disp8]
    [0x2b86, {length: 4, kind: 'memory-read', width: 2, bpDisplacement: 2}], // SUB AX, [BP+disp16]
    [0x2b5e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // SUB BX, [BP+disp8]
    [0x8c07, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'bx'}], // MOV [BX], ES
    [0x8b3d, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'di'}], // MOV DI, [DI]
    [0x0b06, {length: 4, kind: 'memory-read', width: 2}], // OR AX, [disp16]
    [0x0b5c, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // OR BX, [SI+disp8]
    [0x8914, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'si'}], // MOV [SI], DX
    [0x8b14, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'si'}], // MOV DX, [SI]
    [0xd1d7, {length: 2}], // RCL DI, 1
    [0x83ef, {length: 3}], // SUB DI, imm8
    [0x0b16, {length: 4, kind: 'memory-read', width: 2}], // OR DX, [disp16]
    [0x2b7e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // SUB DI, [BP+disp8]
    [0x0144, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1, writeBack: true}], // ADD [SI+disp8], AX
    [0x1154, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1, writeBack: true}], // ADC [SI+disp8], DX
    [0x01fa, {length: 2}], // ADD DX, DI
    [0x11c2, {length: 2}], // ADC DX, AX
    [0x134e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // ADC CX, [BP+disp8]
    [0x31d0, {length: 2}], // XOR AX, DX
    [0x8146, {length: 5, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // ADD word [BP+disp8], imm16
    [0x81ef, {length: 4}], // SUB DI, imm16
    // DOS EXEC relocation and process setup.
    [0x0105, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'di', writeBack: true}], // ADD [DI], AX
    [0x011d, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'di', writeBack: true}], // ADD [DI], BX
    [0x035e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // ADD BX, [BP+disp8]
    [0x039e, {length: 4, kind: 'memory-read', width: 2, bpDisplacement: 2}], // ADD BX, [BP+disp16]
    [0x8a36, {length: 4, kind: 'memory-read', width: 1}], // MOV DH, [disp16]
    [0x30d2, {length: 2}], // XOR DL, DL
    [0xff07, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx', writeBack: true}], // INC word [BX]
    [0xc44d, {length: 3, kind: 'memory-read', width: 4, indexRegister: 'di', indexDisplacement: 1}], // LES CX, [DI+disp8]
    [0x01df, {length: 2}], // ADD DI, BX
    [0xc684, {length: 5, kind: 'memory-write', width: 1, indexRegister: 'si', indexDisplacement: 2}], // MOV byte [SI+disp16], imm8
    [0x8a1f, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'bx'}], // MOV BL, [BX]
    [0x80fb, {length: 3}], // CMP BL, imm8
    [0x84db, {length: 2}], // TEST BL, BL
    [0x037e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // ADD DI, [BP+disp8]
    [0xc645, {length: 4, kind: 'memory-write', width: 1, indexRegister: 'di', indexDisplacement: 1}], // MOV byte [DI+disp8], imm8
    [0x8b3e, {length: 4, kind: 'memory-read', width: 2}], // MOV DI, [disp16]
    [0x09d8, {length: 2}], // OR AX, BX
    [0x09f0, {length: 2}], // OR AX, SI
    [0x09f8, {length: 2}], // OR AX, DI
    [0x895d, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'di', indexDisplacement: 1}], // MOV [DI+disp8], BX
    [0x83eb, {length: 3}], // SUB BX, imm8
    [0x09c9, {length: 2}], // OR CX, CX
    [0x80e3, {length: 3}], // AND BL, imm8
    [0x03dc, {length: 2}], // ADD BX, SP
    [0x8ed1, {length: 2}], // MOV SS, CX
    [0xd1ea, {length: 2}], // SHR DX, 1
    [0x2bc8, {length: 2}], // SUB CX, AX
    [0x03d8, {length: 2}], // ADD BX, AX
    [0x03d1, {length: 2}], // ADD DX, CX
    [0x2bd8, {length: 2}], // SUB BX, AX
    [0x2bdb, {length: 2}], // SUB BX, BX
    // FreeCOM startup and its DOS memory and vector services.
    [0x3b57, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // CMP DX, [BX+disp8]
    [0x8cdf, {length: 2}], // MOV DI, DS
    [0x32c0, {length: 2}], // XOR AL, AL
    [0x32ed, {length: 2}], // XOR CH, CH
    [0x2ac0, {length: 2}], // SUB AL, AL
    [0x2bf6, {length: 2}], // SUB SI, SI
    [0x0d, {length: 3}], // OR AX, imm16
    [0x2026, {length: 4, kind: 'memory-read', width: 1, writeBack: true}], // AND [disp16], AH
    [0x2206, {length: 4, kind: 'memory-read', width: 1}], // AND AL, [disp16]
    [0x2bcf, {length: 2}], // SUB CX, DI
    [0x8c0e, {length: 4, kind: 'memory-write', width: 2}], // MOV [disp16], CS
    [0x33ed, {length: 2}], // XOR BP, BP
    [0x8d9e, {length: 4}], // LEA BX, [BP+disp16]
    [0x3b1e, {length: 4, kind: 'memory-read', width: 2}], // CMP BX, [disp16]
    [0x891f, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'bx'}], // MOV [BX], BX
    [0x896c, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV [SI+disp8], BP
    [0x8f44, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'si', indexDisplacement: 1, stack: 'pop'}], // POP word [SI+disp8]
    [0x8964, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV [SI+disp8], SP
    [0x8c4c, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV [SI+disp8], CS
    [0x8c54, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV [SI+disp8], SS
    [0x8b74, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1}], // MOV SI, [SI+disp8]
    [0x2bc0, {length: 2}], // SUB AX, AX
    [0x8987, {length: 4, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 2}], // MOV [BX+disp16], AX
    [0x8ed9, {length: 2}], // MOV DS, CX
    [0x8c5f, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // MOV [BX+disp8], DS
    [0x9e, {length: 1}], // SAHF
    [0xff56, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, stack: 'push'}], // CALL [BP+disp8]
    [0x8b1f, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx'}], // MOV BX, [BX]
    [0x83c9, {length: 3}], // OR CX, imm8
    [0xf7d1, {length: 2}], // NOT CX
    [0x8e04, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'si'}], // MOV ES, [SI]
    [0x031e, {length: 4, kind: 'memory-read', width: 2}], // ADD BX, [disp16]
    [0x0147, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1, writeBack: true}], // ADD [BX+disp8], AX
    [0x19db, {length: 2}], // SBB BX, BX
    // FreeCOM console initialization and heap bookkeeping.
    [0x33c0, {length: 2}], // XOR AX, AX
    [0x800d, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'di', writeBack: true}], // OR byte [DI], imm8
    [0x01f2, {length: 2}], // ADD DX, SI
    [0x83ee, {length: 3}], // SUB SI, imm8
    [0x0315, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'di'}], // ADD DX, [DI]
    [0xff45, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 1, writeBack: true}], // INC word [DI+disp8]
    [0x8975, {length: 3, kind: 'memory-write', width: 2, indexRegister: 'di', indexDisplacement: 1}], // MOV [DI+disp8], SI
    [0xff4f, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1, writeBack: true}], // DEC word [BX+disp8]
    [0x3b36, {length: 4, kind: 'memory-read', width: 2}], // CMP SI, [disp16]
    [0x83e7, {length: 3}], // AND DI, imm8
    [0x29f8, {length: 2}], // SUB AX, DI
    [0x893f, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'bx'}], // MOV [BX], DI
    [0x800f, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'bx', writeBack: true}], // OR byte [BX], imm8
    [0x13c9, {length: 2}], // ADC CX, CX
    [0x807d, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'di', indexDisplacement: 1}], // CMP byte [DI+disp8], imm8
    [0xf6c2, {length: 3}], // TEST DL, imm8
    [0xf6c1, {length: 3}], // TEST CL, imm8
    [0x34, {length: 2}], // XOR AL, imm8
    [0x8a14, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'si'}], // MOV DL, [SI]
    [0x8d7e, {length: 3}], // LEA DI, [BP+disp8]
    [0xd1ca, {length: 2}], // ROR DX, 1
    [0x83d6, {length: 3}], // ADC SI, imm8
    [0x8d76, {length: 3}], // LEA SI, [BP+disp8]
    [0x19c6, {length: 2}], // SBB SI, AX
    [0x3a07, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'bx'}], // CMP AL, [BX]
    [0x84e4, {length: 2}], // TEST AH, AH
    [0x8444, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'si', indexDisplacement: 1}], // TEST [SI+disp8], AL
    [0x30ec, {length: 2}], // XOR AH, CH
    [0x8a85, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'di', indexDisplacement: 2}], // MOV AL, [DI+disp16]
    [0x29f0, {length: 2}], // SUB AX, SI
    [0xd3fb, {length: 2}], // SAR BX, CL
    [0x0807, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'bx', writeBack: true}], // OR [BX], AL
    [0xd3fe, {length: 2}], // SAR SI, CL
    [0xd3ff, {length: 2}], // SAR DI, CL
    [0x8a52, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1, indexRegister: 'si'}], // MOV DL, [BP+SI+disp8]
    [0x85d1, {length: 2}], // TEST CX, DX
    [0x29f7, {length: 2}], // SUB DI, SI
    [0x0307, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx'}], // ADD AX, [BX]
    [0x3b5d, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 1}], // CMP BX, [DI+disp8]
    [0xff4d, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 1, writeBack: true}], // DEC word [DI+disp8]
    // FreeCOM localization and resource-file setup.
    [0x3a17, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'bx'}], // CMP DL, [BX]
    [0xc417, {length: 2, kind: 'memory-read', width: 4, indexRegister: 'bx'}], // LES DX, [BX]
    [0x81ea, {length: 4}], // SUB DX, imm16
    [0x8d4e, {length: 3}], // LEA CX, [BP+disp8]
    [0x29d1, {length: 2}], // SUB CX, DX
    [0x8815, {length: 2, kind: 'memory-write', width: 1, indexRegister: 'di'}], // MOV [DI], DL
    [0x3b0f, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx'}], // CMP CX, [BX]
    [0x32e4, {length: 2}], // XOR AH, AH
    [0x8817, {length: 2, kind: 'memory-write', width: 1, indexRegister: 'bx'}], // MOV [BX], DL
    [0xc605, {length: 3, kind: 'memory-write', width: 1, indexRegister: 'di'}], // MOV byte [DI], imm8
    [0x29f3, {length: 2}], // SUB BX, SI
    [0x29da, {length: 2}], // SUB DX, BX
    [0x8b0d, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'di'}], // MOV CX, [DI]
    [0x8b7d, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 1}], // MOV DI, [DI+disp8]
    [0x3b0d, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'di'}], // CMP CX, [DI]
    [0x2b15, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'di'}], // SUB DX, [DI]
    [0x0156, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // ADD [BP+disp8], DX
    [0x0104, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'si', writeBack: true}], // ADD [SI], AX
    [0x010c, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'si', writeBack: true}], // ADD [SI], CX
    [0xf7c5, {length: 4}], // TEST BP, imm16
    [0xf7c6, {length: 4}], // TEST SI, imm16
    // FreeCOM resource header, stream offsets and table lookup.
    [0xf685, {length: 5, kind: 'memory-read', width: 1, indexRegister: 'di', indexDisplacement: 2}], // TEST byte [DI+disp16], imm8
    [0x8d4f, {length: 3}], // LEA CX, [BX+disp8]
    [0x800e, {length: 5, kind: 'memory-read', width: 1, immediateBytes: 1, writeBack: true}], // OR byte [disp16], imm8
    [0x8b34, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'si'}], // MOV SI, [SI]
    [0x2947, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1, writeBack: true}], // SUB [BX+disp8], AX
    [0x0357, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // ADD DX, [BX+disp8]
    [0x0314, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'si'}], // ADD DX, [SI]
    [0x8915, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'di'}], // MOV [DI], DX
    [0xd3e3, {length: 2}], // SHL BX, CL
    [0xd3e6, {length: 2}], // SHL SI, CL
    [0x0184, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 2, writeBack: true}], // ADD [SI+disp16], AX
    [0xd3e7, {length: 2}], // SHL DI, CL
    [0x3bb5, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 2}], // CMP SI, [DI+disp16]
    [0x3bb7, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 2}], // CMP SI, [BX+disp16]
    [0x0bc9, {length: 2}], // OR CX, CX
    [0x19c9, {length: 2}], // SBB CX, CX
    [0x0946, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // OR [BP+disp8], AX
    [0xff4c, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', indexDisplacement: 1, writeBack: true}], // DEC word [SI+disp8]
    // DOS buffered console output and column tracking.
    [ZERO_OPCODE_TAG | 0x00d0, {length: 2}], // ADD AL, DL
    [0xc41c, {length: 2, kind: 'memory-read', width: 4, indexRegister: 'si'}], // LES BX, [SI]
    [0x8866, {length: 3, kind: 'memory-write', width: 1, bpDisplacement: 1}], // MOV [BP+disp8], AH
    [0xfe46, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1, writeBack: true}], // INC byte [BP+disp8]
    [0xfe4e, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1, writeBack: true}], // DEC byte [BP+disp8]
    [0x2b1e, {length: 4, kind: 'memory-read', width: 2}], // SUB BX, [disp16]
    [0x8b1d, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'di'}], // MOV BX, [DI]
    [0x8b05, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'di'}], // MOV AX, [DI]
    [0x2907, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx', writeBack: true}], // SUB [BX], AX
    [0x290f, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx', writeBack: true}], // SUB [BX], CX
    // FreeCOM batch file input, path parsing and command lookup.
    [0x8347, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1, writeBack: true}], // ADD word [BX+disp8], imm8
    [0x8357, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1, writeBack: true}], // ADC word [BX+disp8], imm8
    [0x0336, {length: 4, kind: 'memory-read', width: 2}], // ADD SI, [disp16]
    [0x1157, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1, writeBack: true}], // ADC [BX+disp8], DX
    [0x1177, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1, writeBack: true}], // ADC [BX+disp8], SI
    [0x1147, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1, writeBack: true}], // ADC [BX+disp8], AX
    [0x8b35, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'di'}], // MOV SI, [DI]
    [0x8a25, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'di'}], // MOV AH, [DI]
    [0x8d96, {length: 4}], // LEA DX, [BP+disp16]
    [0x8db6, {length: 4}], // LEA SI, [BP+disp16]
    [0x80be, {length: 5, kind: 'memory-read', width: 1, bpDisplacement: 2}], // CMP byte [BP+disp16], imm8
    [0x8d9d, {length: 4}], // LEA BX, [DI+disp16]
    [0x80bf, {length: 5, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 2}], // CMP byte [BX+disp16], imm8
    [0x29d3, {length: 2}], // SUB BX, DX
    [0x80bc, {length: 5, kind: 'memory-read', width: 1, indexRegister: 'si', indexDisplacement: 2}], // CMP byte [SI+disp16], imm8
    [0xf687, {length: 5, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 2}], // TEST byte [BX+disp16], imm8
    [0x8a84, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'si', indexDisplacement: 2}], // MOV AL, [SI+disp16]
    [0x8a86, {length: 4, kind: 'memory-read', width: 1, bpDisplacement: 2}], // MOV AL, [BP+disp16]
    [0x83d8, {length: 3}], // SBB AX, imm8
    [0x2bf9, {length: 2}], // SUB DI, CX
    [0x833d, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'di'}], // CMP word [DI], imm8
    [0xff55, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 1, stack: 'push'}], // CALL [DI+disp8]
    [0xf684, {length: 5, kind: 'memory-read', width: 1, indexRegister: 'si', indexDisplacement: 2}], // TEST byte [SI+disp16], imm8
    [0x01ce, {length: 2}], // ADD SI, CX
    [0x8935, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'di'}], // MOV [DI], SI
    [0x3b1f, {length: 2, kind: 'memory-read', width: 2, indexRegister: 'bx'}], // CMP BX, [BX]
    [0x2906, {length: 4, kind: 'memory-read', width: 2, writeBack: true}], // SUB [disp16], AX
    [0x2bc9, {length: 2}], // SUB CX, CX
    [0x2bd2, {length: 2}], // SUB DX, DX
    [0x291e, {length: 4, kind: 'memory-read', width: 2, writeBack: true}], // SUB [disp16], BX
    [0xc786, {length: 6, kind: 'memory-write', width: 2, bpDisplacement: 2}], // MOV word [BP+disp16], imm16
    [0x8dbe, {length: 4}], // LEA DI, [BP+disp16]
    [0x8886, {length: 4, kind: 'memory-write', width: 1, bpDisplacement: 2}], // MOV [BP+disp16], AL
    [0xe0, {length: 2}], // LOOPNE rel8
    [0x83cf, {length: 3}], // OR DI, imm8
    [0x893c, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'si'}], // MOV [SI], DI
    [0x80c9, {length: 3}], // OR CL, imm8
    [0x01d7, {length: 2}], // ADD DI, DX
    [0x890d, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'di'}], // MOV [DI], CX
    [0x81c2, {length: 4}], // ADD DX, imm16
    [0x8b96, {length: 4, kind: 'memory-read', width: 2, bpDisplacement: 2}], // MOV DX, [BP+disp16]
    [0x891d, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'di'}], // MOV [DI], BX
    [0x31ce, {length: 2}], // XOR SI, CX
    [0xd1e2, {length: 2}], // SHL DX, 1
    [0x29f1, {length: 2}], // SUB CX, SI
    [0x8b86, {length: 4, kind: 'memory-read', width: 2, bpDisplacement: 2}], // MOV AX, [BP+disp16]
    [0x8a0c, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'si'}], // MOV CL, [SI]
    [0x337e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // XOR DI, [BP+disp8]
    [0x2b16, {length: 4, kind: 'memory-read', width: 2}], // SUB DX, [disp16]
    [0xd1fa, {length: 2}], // SAR DX, 1
    // FreeCOM batch expansion and late DOS file lookups.
    [0x83ea, {length: 3}], // SUB DX, imm8
    [0x81c3, {length: 4}], // ADD BX, imm16
    [0x8b9e, {length: 4, kind: 'memory-read', width: 2, bpDisplacement: 2}], // MOV BX, [BP+disp16]
    [0xc41f, {length: 2, kind: 'memory-read', width: 4, indexRegister: 'bx'}], // LES BX, [BX]
    [0x0145, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 1, writeBack: true}], // ADD [DI+disp8], AX
    [0x890c, {length: 2, kind: 'memory-write', width: 2, indexRegister: 'si'}], // MOV [SI], CX
    [0x31d3, {length: 2}], // XOR BX, DX
    [0x31c3, {length: 2}], // XOR BX, AX
    [0x31c7, {length: 2}], // XOR DI, AX
    [0x31d6, {length: 2}], // XOR SI, DX
    [0x8827, {length: 2, kind: 'memory-write', width: 1, indexRegister: 'bx'}], // MOV [BX], AH
    [0x83e2, {length: 3}], // AND DX, imm8
    [0x85c2, {length: 2}], // TEST DX, AX
    // FreeDOS COM loading and text banner output.
    [0x3b7f, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'bx', indexDisplacement: 1}], // CMP DI, [BX+disp8]
    [0x836e, {length: 4, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // SUB word [BP+disp8], imm8
    [0x2b4e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // SUB CX, [BP+disp8]
    [0xd366, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // SHL word [BP+disp8], CL
    [0x8a3e, {length: 4, kind: 'memory-read', width: 1}], // MOV BH, [disp16]
    [0x86c4, {length: 2}], // XCHG AH, AL
    [0x30e6, {length: 2}], // XOR DH, AH
    [0x884e, {length: 3, kind: 'memory-write', width: 1, bpDisplacement: 1}], // MOV [BP+disp8], CL
    [0xfecc, {length: 2}], // DEC AH
    [0x8a9f, {length: 4, kind: 'memory-read', width: 1, indexRegister: 'bx', indexDisplacement: 2}], // MOV BL, [BX+disp16]
    [0xfec6, {length: 2}], // INC DH
    [0xfeca, {length: 2}], // DEC DL
    [0xf6e6, {length: 2}], // MUL DH
    [0xf6c5, {length: 3}], // TEST CH, imm8
    // VFONT's cursor offsets and default-font command dispatch.
    [0x28ca, {length: 2}], // SUB DL, CL
    [0x28ee, {length: 2}], // SUB DH, CH
    [0x86df, {length: 2}], // XCHG BH, BL
    [0xffd3, {length: 2, stack: 'push'}], // CALL BX
    [0x8a26, {length: 4, kind: 'memory-read', width: 1}], // MOV AH, [disp16]
    [0x83f8, {length: 3}], // CMP AX, imm8
    [0x80e1, {length: 3}], // AND CL, imm8
    [0x8b75, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'di', indexDisplacement: 1}], // MOV SI, [DI+disp8]
    [0x8b26, {length: 4, kind: 'memory-read', width: 2}], // MOV SP, [disp16]
    // FreeDOS VINFO.COM startup and setup batch processing.
    [0x81fc, {length: 4}], // CMP SP, imm16
    [0x19ed, {length: 2}], // SBB BP, BP
    [0x01db, {length: 2}], // ADD BX, BX
    [0x11c0, {length: 2}], // ADC AX, AX
    [0x8d03, {length: 2}], // LEA AX, [BP+DI]
    [0x95, {length: 1}], // XCHG AX, BP
    [0x83e8, {length: 3}], // SUB AX, imm8
    [0xfec7, {length: 2}], // INC BH
    [0xf605, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'di'}], // TEST byte [DI], imm8
    [0x0b46, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // OR AX, [BP+disp8]
    [0xc556, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // LDS DX, [BP+disp8]
    [0x8926, {length: 4, kind: 'memory-write', width: 2}], // MOV [disp16], SP
    [0x8a10, {length: 2, kind: 'memory-read', width: 1, baseRegister: 'bx', indexRegister: 'si'}], // MOV DL, [BX+SI]
    [0x8a31, {length: 2, kind: 'memory-read', width: 1, baseRegister: 'bx', indexRegister: 'di'}], // MOV DH, [BX+DI]
    [0x54, {length: 1, stack: 'push'}], // PUSH SP
    [0x83e4, {length: 3}], // AND SP, imm8
    [0x8cc6, {length: 2}], // MOV SI, ES
    [0xff4e, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1, writeBack: true}], // DEC word [BP+disp8]
    [0xc456, {length: 3, kind: 'memory-read', width: 4, bpDisplacement: 1}], // LES DX, [BP+disp8]
    // VECHO parses localized SETUP text and computes its screen positions.
    [0x8836, {length: 4, kind: 'memory-write', width: 1}], // MOV [disp16], DH
    [0x3a36, {length: 4, kind: 'memory-read', width: 1}], // CMP DH, [disp16]
    [0x3a16, {length: 4, kind: 'memory-read', width: 1}], // CMP DL, [disp16]
    [0xfec4, {length: 2}], // INC AH
    [0x80ec, {length: 3}], // SUB AH, imm8
    [0x08c4, {length: 2}], // OR AH, AL
    [0x08c8, {length: 2}], // OR AL, CL
    [0x08e0, {length: 2}], // OR AL, AH
    [0x08c2, {length: 2}], // OR DL, AL
    [0x8a1d, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'di'}], // MOV BL, [DI]
    [0xf7e1, {length: 2}], // MUL CX
    [0x2a0e, {length: 4, kind: 'memory-read', width: 1}], // SUB CL, [disp16]
    [0x2a1e, {length: 4, kind: 'memory-read', width: 1}], // SUB BL, [disp16]
    [0xfec1, {length: 2}], // INC CL
    [0x28d1, {length: 2}], // SUB CL, DL
    [0x28df, {length: 2}], // SUB BH, BL
    [ZERO_OPCODE_TAG | 0x00ee, {length: 2}], // ADD DH, CH
    [ZERO_OPCODE_TAG | 0x00ca, {length: 2}], // ADD DL, CL
    // VASK's translated yes/no prompt, and VECHO at the bottom of the screen.
    [ZERO_OPCODE_TAG | 0x00f7, {length: 2}], // ADD BH, DH
    [ZERO_OPCODE_TAG | 0x00d3, {length: 2}], // ADD BL, DL
    [0x28d8, {length: 2}], // SUB AL, BL
    [0x28e8, {length: 2}], // SUB AL, CH
    [ZERO_OPCODE_TAG | 0x00d8, {length: 2}], // ADD AL, BL
    [ZERO_OPCODE_TAG | 0x00de, {length: 2}], // ADD DH, BL
    [0xfecd, {length: 2}], // DEC CH
    [0x8a15, {length: 2, kind: 'memory-read', width: 1, indexRegister: 'di'}], // MOV DL, [DI]
    [0xfece, {length: 2}], // DEC DH
    // FreeDOS language menu, command environment and FreeCOM startup.
    [ZERO_OPCODE_TAG | 0x0046, {length: 3, kind: 'memory-read', width: 1, bpDisplacement: 1, writeBack: true}], // ADD [BP+disp8], AL
    [0x3a44, {length: 3, kind: 'memory-read', width: 1, indexRegister: 'si', indexDisplacement: 1}], // CMP AL, [SI+disp8]
    [0xf726, {length: 4, kind: 'memory-read', width: 2}], // MUL word [disp16]
    [0x01ea, {length: 2}], // ADD DX, BP
    [0x8d7b, {length: 3}], // LEA DI, [BP+DI+disp8]
    [0x81ed, {length: 4}], // SUB BP, imm16
    [0x807a, {length: 4, kind: 'memory-read', width: 1, bpDisplacement: 1, indexRegister: 'si'}], // CMP byte [BP+SI+disp8], imm8
    [0x8304, {length: 3, kind: 'memory-read', width: 2, indexRegister: 'si', writeBack: true}], // ADD word [SI], imm8
    [0x8127, {length: 4, kind: 'memory-read', width: 2, indexRegister: 'bx', writeBack: true}], // AND word [BX], imm16
    [0x3b76, {length: 3, kind: 'memory-read', width: 2, bpDisplacement: 1}], // CMP SI, [BP+disp8]
    [0x80ce, {length: 3}], // OR DH, imm8
    [0xf4, {length: 1}]  // HLT
]);

// SP remains 16-bit when an operand-size override transfers four bytes.
for (let reg = 0; reg < 8; reg++) {
    FORMS.set(0x6650 + reg, {length: 2, stack: 'push', stackWidth: 4});
    FORMS.set(0x6658 + reg, {length: 2, stack: 'pop', stackWidth: 4});
}

// Register CMP, MOV and XCHG forms fetch two bytes and use no operand bus cycle.
const registerOnly = {length: 2};
for (const opcode of [0x38, 0x39, 0x3a, 0x3b, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x8b]) {
    for (let modRM = 0xc0; modRM <= 0xff; modRM++) {
        FORMS.set((opcode << 8) | modRM, registerOnly);
    }
}

// Memory XCHG implicitly locks both accesses, including split word transfers.
const exchangeAddresses = [
    ['bx', 'si'], ['bx', 'di'], ['bp', 'si'], ['bp', 'di'],
    ['si'], ['di'], ['bp'], ['bx']
];
for (const [opcode, width] of [[0x86, 1], [0x87, 2]]) {
    for (let mode = 0; mode < 3; mode++) {
        for (const [rm, [baseRegister, indexRegister]] of exchangeAddresses.entries()) {
            const direct = mode === 0 && rm === 6;
            const address = direct ? {length: 4} : {
                length: 2 + mode, baseRegister, indexRegister,
                ...(baseRegister === 'bp' ? {bpDisplacement: mode} : {indexDisplacement: mode})
            };
            const form = {...address, kind: 'memory-read', width, writeBack: true, locked: true};
            for (let reg = 0; reg < 8; reg++) {
                FORMS.set((opcode << 8) | (mode << 6) | (reg << 3) | rm, form);
            }
        }
    }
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
        writeBack: form.writeBack === true, shiftByCL: (opcode & 0xfe) === 0xd2, locked: form.locked === true,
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
                    // The nets carry the cascade lines between two PICs.
                    if (store.interruptCascaded) return;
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
                            const byte = store.read(next, 1);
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
        return form.writeBack && !(form.shiftByCL && (this.#cpu.ecx & 31) === 0);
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
