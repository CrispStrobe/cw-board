import {CircuitFault} from './digital-circuit.js';
import {ExperimentalI80386, SEG_CS, SEG_DS, SEG_SS} from './i80386.js';
import {I80386DXBus} from './i80386dx-bus.js';

// Admit only the instruction forms whose external accesses this adapter can
// schedule. The core decodes and executes them once from the fetched bytes.
const FORMS = new Map([
    [0x74, {length: 2}], // JZ rel8
    [0xa8, {length: 2}], // TEST AL, imm8
    [0xea, {length: 5}], // JMP FAR ptr16:16
    [0xeb, {length: 2}], // JMP rel8
    [0xfa, {length: 1}], // CLI
    [0xb0, {length: 2}], // MOV AL, imm8
    [0xb8, {length: 3}], // MOV AX, imm16
    [0xbc, {length: 3}], // MOV SP, imm16
    [0xba, {length: 3}], // MOV DX, imm16
    [0x66b8, {length: 6}], // MOV EAX, imm32
    [0xa0, {length: 3, kind: 'memory-read', width: 1}],
    [0xa1, {length: 3, kind: 'memory-read', width: 2}],
    [0xa2, {length: 3, kind: 'memory-write', width: 1}],
    [0xa3, {length: 3, kind: 'memory-write', width: 2}],
    [0x66a1, {length: 4, kind: 'memory-read', width: 4}],
    [0x66a3, {length: 4, kind: 'memory-write', width: 4}],
    [0xe4, {length: 2, inputPort: 'immediate'}], // IN AL, imm8
    [0xe6, {length: 2}], // OUT imm8, AL
    [0xec, {length: 1, inputPort: 'dx'}], // IN AL, DX
    [0xee, {length: 1}], // OUT DX, AL
    [0x90, {length: 1}], // NOP
    [0xfb, {length: 1}], // STI
    [0xcf, {length: 1, returnFrame: true}], // IRET
    [0xf4, {length: 1}]  // HLT
]);

export class I80386DXBootCPU {
    #bus;
    #cpu;
    #status = 'reset-required';
    #visibleState;
    #bytes = [];
    #instructionAddress = 0;
    #fetchIndex = 0;
    #pendingOutput = null;
    #pendingInput = null;
    #memory = null;
    #interrupts;
    #frame = null;
    #interruptCount = 0;
    #lastVector = null;

    constructor({enabled = false, interrupts = false} = {}) {
        this.#interrupts = interrupts;
        this.#bus = new I80386DXBus({enabled});
        const reject = () => {
            throw new CircuitFault('UNSUPPORTED_CPU_ACCESS', 'boot subset does not support this I/O operation');
        };
        this.#cpu = new ExperimentalI80386({
            fetch: address => this.#takeByte(address),
            read: address => {
                if (this.#frame) return this.#readFrameByte(address);
                const index = this.#operandByte('memory-read', address);
                return this.#memory.bytes[index];
            },
            write: (address, value) => {
                if (this.#frame) {
                    const frame = this.#frame;
                    if (frame.stage !== 'entry' || frame.writes.length >= 6 ||
                        address !== frame.stackAddress + frame.writes.length) {
                        throw new CircuitFault('BOOT_FRAME_MISMATCH', 'unexpected interrupt frame write');
                    }
                    frame.writes.push(value);
                    return;
                }
                const index = this.#operandByte('memory-write', address);
                this.#memory.bytes[index] = value;
            },
            inPort: (address, width) => {
                const input = this.#pendingInput;
                if (width !== 8 || input?.address !== address || input.value === undefined) reject();
                this.#pendingInput = null;
                return input.value;
            },
            outPort: (address, value, width) => {
                if (width !== 8 || this.#pendingOutput) reject();
                this.#pendingOutput = {kind: 'io-write', address, width: 1, value};
            }
        }, {hardwareReset: true, cpuProfile: 'strict386'});
        this.#publish();
    }

    part(id = 'cpu') {
        const part = this.#bus.part(id);
        if (this.#interrupts) part.pins.push('intr');
        return part;
    }

    snapshot() {
        return {...this.#visibleState, status: this.#status};
    }

    beginPhase(read) {
        try {
            if (read('reset') === 1) this.#reset();
            else if (this.#status === 'reset') this.#status = 'running';
            else if (this.#status === 'faulted') {
                throw new CircuitFault('RESET_REQUIRED', 'assert RESET to recover boot CPU');
            }
            if (this.#bus.canSubmit) {
                if (this.#interrupts && this.#canTakeInterrupt() && read('intr') === 1) {
                    this.#frame = {stage: 'inta'};
                    this.#bus.submitInterruptAcknowledge();
                } else if (this.#frame?.transfers?.length) this.#bus.submit(this.#frame.transfers[0]);
                else if (this.#status === 'running') this.#bus.submit(this.#nextTransfer());
            }
            return this.#bus.beginPhase(read);
        } catch (error) {
            this.#status = 'faulted';
            throw error;
        }
    }

    endPhase(read) {
        try {
            const result = this.#bus.endPhase(read);
            if (read('reset') === 1) this.#reset();
            if (result?.kind === 'interrupt-acknowledge') {
                if (result.beat === 2) this.#startInterruptEntry(result.value);
            } else if (result && this.#frame) this.#acceptFrameTransfer(result);
            else if (result?.kind === 'code-read') this.#acceptByte(result.value);
            else if (result?.kind === 'io-read') {
                this.#pendingInput.value = result.value;
                this.#execute();
            } else if (result?.kind === 'io-write') {
                this.#pendingOutput = null;
                this.#publish();
            } else if (result) this.#acceptMemory(result);
            return result;
        } catch (error) {
            this.#status = 'faulted';
            throw error;
        }
    }

    #canTakeInterrupt() {
        return (this.#status === 'running' || this.#status === 'halted') &&
            (this.#cpu.eflags & 0x200) && !this.#cpu._interruptShadow &&
            !this.#frame && !this.#bytes.length && !this.#memory && !this.#pendingOutput && !this.#pendingInput;
    }

    #stackAddress(popping) {
        const {sp, segmentCaches} = this.#cpu;
        const stack = segmentCaches[SEG_SS];
        const offset = popping ? sp : (sp - 6) & 0xffff;
        if (this.#cpu.protectedMode || stack.default32 || (offset & 1) || offset + 5 > stack.limit) {
            throw new CircuitFault('UNSUPPORTED_BOOT_STACK', 'requires an aligned real-mode frame within SS');
        }
        return (stack.base + offset) >>> 0;
    }

    #startInterruptEntry(vector) {
        const table = this.#cpu.idtr;
        const address = (table.base + 4 * vector) >>> 0;
        if (4 * vector + 3 > table.limit || (address & 3)) {
            throw new CircuitFault('UNSUPPORTED_BOOT_IVT', 'requires an aligned real-mode IVT entry');
        }
        this.#frame = {stage: 'entry', vector, stackAddress: this.#stackAddress(false),
            transfers: [{kind: 'memory-read', address, width: 4}], reads: [], accessed: 0, writes: []};
    }

    #startInterruptReturn() {
        const address = this.#stackAddress(true);
        this.#frame = {stage: 'return', reads: [], accessed: 0,
            transfers: [0, 2, 4].map(offset => ({kind: 'memory-read', address: address + offset, width: 2}))};
    }

    #readFrameByte(address) {
        const frame = this.#frame;
        const byte = frame.reads[frame.accessed++];
        if (!byte || byte.address !== address) {
            throw new CircuitFault('BOOT_FRAME_MISMATCH', 'unexpected IVT or stack read');
        }
        return byte.value;
    }

    #acceptFrameTransfer(result) {
        const frame = this.#frame;
        const {kind, address, width} = frame.transfers.shift();
        if (result.kind !== kind || result.address !== address || result.width !== width) {
            throw new CircuitFault('BOOT_FRAME_MISMATCH', 'unexpected interrupt bus transfer');
        }
        if (kind === 'memory-read') {
            for (let i = 0; i < width; i++) {
                frame.reads.push({address: address + i, value: (result.value >>> (8 * i)) & 255});
            }
        }
        if (frame.transfers.length) return;
        if (frame.stage === 'entry') {
            if (!this.#cpu.interrupt(frame.vector) || frame.accessed !== 4 || frame.writes.length !== 6) {
                throw new CircuitFault('BOOT_FRAME_MISMATCH', 'core did not deliver the real-mode interrupt frame');
            }
            frame.stage = 'push';
            // The core stages IP, CS and FLAGS in final memory order.
            // Issue the external transfers in architectural push order.
            frame.transfers = [4, 2, 0].map(offset => ({
                kind: 'memory-write', address: frame.stackAddress + offset, width: 2,
                value: frame.writes[offset] | (frame.writes[offset + 1] << 8)
            }));
        } else if (frame.stage === 'return') {
            this.#execute();
        } else {
            this.#lastVector = frame.vector;
            this.#interruptCount++;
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
        if (!memory) return {kind: 'code-read', address: this.#codeAddress(this.#bytes.length), width: 1};

        const address = memory.address + memory.completed;
        const width = Math.min(memory.width - memory.completed, 4 - (address & 3));
        if (memory.kind === 'memory-read') return {kind: memory.kind, address, width};
        let value = 0;
        for (let i = 0; i < width; i++) value += memory.bytes[memory.completed + i] * 256 ** i;
        return {kind: memory.kind, address, width, value};
    }

    #acceptByte(value) {
        this.#bytes.push(value);
        let opcode = this.#bytes[0];
        if (opcode === 0x66) {
            if (this.#bytes.length === 1) return;
            opcode = (opcode << 8) | this.#bytes[1];
        }
        const form = FORMS.get(opcode);
        if (!form) {
            throw new CircuitFault('UNSUPPORTED_BOOT_OPCODE',
                `opcode 0x${opcode.toString(16).padStart(2, '0')}`);
        }
        if (this.#bytes.length < form.length) return;

        if (form.returnFrame) {
            this.#startInterruptReturn();
            return;
        }

        if (form.inputPort) {
            const address = form.inputPort === 'dx' ? this.#cpu.dx : this.#bytes[1];
            this.#pendingInput = {address};
            return;
        }

        if (form.kind) {
            const offset = this.#bytes[form.length - 2] | (this.#bytes[form.length - 1] << 8);
            const cache = this.#cpu.segmentCaches[SEG_DS];
            if (offset + form.width - 1 > cache.limit) {
                throw new CircuitFault('DATA_LIMIT', 'operand exceeds the real-mode DS limit');
            }
            this.#memory = {
                kind: form.kind, width: form.width, address: (cache.base + offset) >>> 0,
                completed: 0, accessed: 0, bytes: []
            };
            if (form.kind === 'memory-read') return;
        }
        this.#execute();
    }

    #acceptMemory({kind, width, value}) {
        const memory = this.#memory;
        if (kind === 'memory-read') {
            for (let i = 0; i < width; i++) memory.bytes.push((value >>> (i * 8)) & 255);
        }
        memory.completed += width;
        if (memory.completed !== memory.width) return;
        if (kind === 'memory-read') this.#execute();
        else {
            this.#memory = null;
            this.#publish();
        }
    }

    #operandByte(kind, address) {
        const memory = this.#memory;
        if (memory?.kind !== kind || memory.accessed >= memory.width ||
            address !== memory.address + memory.accessed) {
            throw new CircuitFault('BOOT_OPERAND_MISMATCH', 'core accessed an unplanned data byte');
        }
        return memory.accessed++;
    }

    #execute() {
        this.#instructionAddress = this.#codeAddress(0);
        this.#fetchIndex = 0;
        this.#cpu.step();
        if (this.#fetchIndex !== this.#bytes.length) {
            throw new CircuitFault('BOOT_FETCH_MISMATCH', 'core did not consume the wired instruction');
        }
        if (this.#memory && this.#memory.accessed !== this.#memory.width) {
            throw new CircuitFault('BOOT_OPERAND_MISMATCH', 'core did not consume the wired operand');
        }
        if (this.#pendingInput) {
            throw new CircuitFault('BOOT_OPERAND_MISMATCH', 'core did not consume the wired I/O byte');
        }
        if (this.#frame?.stage === 'return') {
            if (this.#frame.accessed !== 6) {
                throw new CircuitFault('BOOT_FRAME_MISMATCH', 'core did not consume the saved interrupt frame');
            }
            this.#frame = null;
        }
        this.#bytes = [];
        if (this.#pendingOutput || this.#memory?.kind === 'memory-write') return;
        this.#memory = null;
        this.#publish();
    }

    #takeByte(address) {
        const index = this.#fetchIndex;
        if (index >= this.#bytes.length || address !== ((this.#instructionAddress + index) >>> 0)) {
            throw new CircuitFault('BOOT_FETCH_MISMATCH', 'core requested a byte outside the wired instruction');
        }
        this.#fetchIndex++;
        return this.#bytes[index];
    }

    #publish() {
        const cpu = this.#cpu;
        this.#visibleState = {
            cs: cpu.cs, eip: cpu.eip, csBase: cpu.segmentCaches[SEG_CS].base,
            eax: cpu.eax, edx: cpu.edx, eflags: cpu.eflags, retired: cpu.cycles,
            ...(this.#interrupts ? {sp: cpu.sp, interruptCount: this.#interruptCount, lastVector: this.#lastVector} : {})
        };
        if (cpu.halted) this.#status = 'halted';
    }

    #reset() {
        if (this.#status === 'reset') return;
        this.#cpu.hardwareReset();
        this.#status = 'reset';
        this.#bytes = [];
        this.#pendingOutput = null;
        this.#pendingInput = null;
        this.#memory = null;
        this.#frame = null;
        this.#interruptCount = 0;
        this.#lastVector = null;
        this.#publish();
    }
}
