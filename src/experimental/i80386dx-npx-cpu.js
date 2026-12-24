import {I80386Fault, UnsupportedI80386} from './i80386.js';
import {i80387SkipsWait} from './i80387.js';
import {NPX_DATA_PORT, NPX_ENVIRONMENT_BYTES, NPX_OPCODE_PORT, npxTransfer} from './i80386dx-npx.js';

/*
 * What the 80386 does for its coprocessor: it waits for BUSY# and ERROR#,
 * moves the operands between memory and the 387, and keeps the instruction and
 * data pointers, which the 387 never sees.
 */

const SEG_CS = 1;
const EXTENSION_TYPE = 0x10;
const COPROCESSOR_ERROR = 16;
export const NPX_BUSY_N = 1, NPX_ERROR_N = 2, NPX_PEREQ = 4;

const NO_POINTERS = Object.freeze({opcode: 0, ip: 0, cs: 0, codeBase: 0, dp: 0, ds: 0, dataBase: 0});

/** The control instructions leave the pointers alone. */
function isControl(opcode) {
    if (opcode === 0x7e0 || (opcode >= 0x3e0 && opcode <= 0x3e4)) return true;
    // FLDENV, FLDCW, FNSTENV and FNSTCW; FRSTOR, FNSAVE and FNSTSW.
    return (opcode & 0xc0) !== 0xc0 && ((opcode & 0x720) === 0x120 || [0x520, 0x530, 0x538].includes(opcode & 0x738));
}

export class I80386DXCoprocessorInterface {
    #cpu;
    #levels;
    #pointers = NO_POINTERS;

    /** `levels` samples the status pins: 'npx-ready' waits for BUSY#, 'npx-transfer' for a request or the end. */
    constructor(cpu, levels) {
        this.#cpu = cpu;
        this.#levels = levels;
    }

    reset() { this.#pointers = NO_POINTERS; }
    saveState() { return this.#pointers; }
    restoreState(pointers) { this.#pointers = pointers; }

    /** WAIT, and the start of every instruction which waits. */
    wait() {
        if (!(this.#levels('npx-ready') & NPX_ERROR_N)) {
            throw new I80386Fault(COPROCESSOR_ERROR, null, 'coprocessor error');
        }
    }

    execute(opcode, operand, operand32, instructionStart) {
        const cpu = this.#cpu, transfer = npxTransfer(opcode);
        if (!(cpu.cr0 & EXTENSION_TYPE)) throw new UnsupportedI80386('CR0.ET selects the protocol of an 80287');
        if (!transfer) throw new UnsupportedI80386(`undefined 80387 opcode ${opcode.toString(16)}h`);
        if (!i80387SkipsWait(opcode)) this.wait();
        const {load, store} = transfer;
        const environment = load === NPX_ENVIRONMENT_BYTES || store === NPX_ENVIRONMENT_BYTES || load > 10 || store > 10;
        const image = operand32 ? 28 : 14;
        let input = null, pointers = null;
        // Every fault comes before the 387 learns about the instruction.
        if (load) {
            input = this.#readMemory(operand, environment ? load - NPX_ENVIRONMENT_BYTES + image : load);
            if (environment) ({input, pointers} = this.#unpackEnvironment(input, operand32));
        } else if (store && !operand.isReg) {
            this.#checkStore(operand, environment ? store - NPX_ENVIRONMENT_BYTES + image : store);
        }
        cpu.outPort(NPX_OPCODE_PORT, opcode, 32);
        if (input) this.#send(input);
        // An unmasked exception ends a store without a result.
        let output = store ? this.#receive(store) : null;
        if (output && operand.isReg) cpu.ax = output[0] | (output[1] << 8);
        else if (output) {
            if (environment) output = this.#packEnvironment(output, operand32);
            this.#writeMemory(operand, output);
        }
        if (pointers) this.#pointers = pointers;
        else if (!isControl(opcode)) this.#remember(opcode, operand, instructionStart);
    }

    #remember(opcode, operand, ip) {
        const cpu = this.#cpu, {dp, ds, dataBase} = this.#pointers;
        this.#pointers = {
            opcode, ip, cs: cpu.cs, codeBase: cpu.segmentCaches[SEG_CS].base,
            ...(operand.isReg ? {dp, ds, dataBase} :
                {dp: operand.off, ds: cpu._segValue(operand.seg), dataBase: cpu.segmentCaches[operand.seg].base})
        };
    }

    #requested() { return (this.#levels('npx-transfer') & NPX_PEREQ) !== 0; }

    #send(bytes) {
        if (!this.#requested()) return;
        for (let i = 0; i < bytes.length; i += 4) {
            let value = 0;
            for (let j = Math.min(4, bytes.length - i) - 1; j >= 0; j--) value = value * 256 + bytes[i + j];
            this.#cpu.outPort(NPX_DATA_PORT, value, 32);
        }
    }

    #receive(count) {
        if (!this.#requested()) return null;
        const bytes = new Uint8Array(count);
        for (let i = 0; i < count; i += 4) {
            const value = this.#cpu.inPort(NPX_DATA_PORT, 32);
            for (let j = 0; j < 4 && i + j < count; j++) bytes[i + j] = value >>> (8 * j);
        }
        return bytes;
    }

    #readMemory({seg, off}, count) {
        const cpu = this.#cpu, bytes = new Uint8Array(count);
        cpu._linear(seg, off, count);
        for (let i = 0; i < count;) {
            const width = count - i >= 4 ? 4 : 2;
            const value = cpu._read(seg, off + i, 8 * width);
            for (let j = 0; j < width; j++) bytes[i++] = value >>> (8 * j);
        }
        return bytes;
    }

    #checkStore(operand, count) {
        this.#cpu._operandPreflightWrite(operand, 8 * count);
    }

    #writeMemory({seg, off}, bytes) {
        for (let i = 0; i < bytes.length;) {
            const width = bytes.length - i >= 4 ? 4 : 2;
            let value = 0;
            for (let j = width - 1; j >= 0; j--) value = value * 256 + bytes[i + j];
            this.#cpu._write(seg, off + i, 8 * width, value);
            i += width;
        }
    }

    get #usesSelectors() { return this.#cpu.protectedMode && !this.#cpu.virtual8086; }

    /** The memory image of the 387's words, our pointers and the registers behind them. */
    #packEnvironment(output, operand32) {
        const {opcode, ip, cs, codeBase, dp, ds, dataBase} = this.#pointers;
        const word = i => output[4 * i] | (output[4 * i + 1] << 8);
        const code = (codeBase + ip) >>> 0, data = (dataBase + dp) >>> 0;
        const fields = [word(0), word(1), word(2)];
        if (operand32) {
            // Unused upper halves are stored as ones.
            for (let i = 0; i < 3; i++) fields[i] = (fields[i] | 0xffff0000) >>> 0;
            if (this.#usesSelectors) fields.push(ip, ((opcode << 16) | cs) >>> 0, dp, (0xffff0000 | ds) >>> 0);
            else {
                fields.push((0xffff0000 | (code & 0xffff)) >>> 0, ((code >>> 16) << 12) | opcode,
                    (0xffff0000 | (data & 0xffff)) >>> 0, (data >>> 16) << 12);
            }
        } else if (this.#usesSelectors) fields.push(ip & 0xffff, cs, dp & 0xffff, ds);
        else {
            fields.push(code & 0xffff, ((code >>> 4) & 0xf000) | opcode, data & 0xffff, (data >>> 4) & 0xf000);
        }
        const width = operand32 ? 4 : 2;
        const image = new Uint8Array(7 * width + output.length - NPX_ENVIRONMENT_BYTES);
        for (const [i, field] of fields.entries()) {
            for (let j = 0; j < width; j++) image[i * width + j] = field >>> (8 * j);
        }
        image.set(output.subarray(NPX_ENVIRONMENT_BYTES), 7 * width);
        return image;
    }

    #unpackEnvironment(image, operand32) {
        const width = operand32 ? 4 : 2;
        const field = i => {
            let value = 0;
            for (let j = width - 1; j >= 0; j--) value = value * 256 + image[i * width + j];
            return value;
        };
        const input = new Uint8Array(NPX_ENVIRONMENT_BYTES + image.length - 7 * width);
        for (let i = 0; i < 3; i++) input.set(image.subarray(i * width, i * width + 2), 4 * i);
        input.set(image.subarray(7 * width), NPX_ENVIRONMENT_BYTES);
        const [ip, code, dp, data] = [field(3), field(4), field(5), field(6)];
        if (this.#usesSelectors) {
            return {input, pointers: {
                opcode: operand32 ? (code >>> 16) & 0x7ff : 0, ip, cs: code & 0xffff, codeBase: 0,
                dp, ds: data & 0xffff, dataBase: 0
            }};
        }
        // This format only has linear addresses.
        const linear = (low, high) => operand32 ? ((low & 0xffff) | ((high >>> 12) << 16)) >>> 0 : low + ((high & 0xf000) << 4);
        return {input, pointers: {
            opcode: code & 0x7ff, ip: linear(ip, code), cs: 0, codeBase: 0, dp: linear(dp, data), ds: 0, dataBase: 0
        }};
    }
}
