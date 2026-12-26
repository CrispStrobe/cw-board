import {CircuitFault} from './digital-circuit.js';

export const I80386DX_EXTENDED_BASE = 0x100000;
// Sizes of the memory from there up, and the SRAM which holds each. 8 MiB takes two banks of four.
export const I80386DX_EXTENDED_CHIPS = new Map([[0x200000, 'as6c4008'], [0x400000, 'as6c8008'], [0x800000, 'as6c8008']]);
export const I80386DX_EXTENDED_BANK_BYTES = 0x400000;
const DEFAULT_BYTES = 0x200000;
export const A20_PORT_BASE = 0x90;
// Port 92h, the only one of the four which this part answers.
export const A20_PORT_REGISTER = 2;
const OPEN = 0x02;

/** The bytes which the `extendedMemory` option asks for. `true` is 2 MiB. */
export function extendedBytesOf(option) {
    if (option === false) return 0;
    if (option === true) return DEFAULT_BYTES;
    if (!I80386DX_EXTENDED_CHIPS.has(option)) throw new TypeError('extendedMemory must be a boolean, 0x200000, 0x400000 or 0x800000');
    return option;
}

/** The option for a size, with 2 MiB as `true`. */
export const extendedOptionOf = bytes => bytes === DEFAULT_BYTES ? true : bytes || false;

/**
 * Bit 1 of port 92h, which opens the A20 gate. The gate also opens whenever
 * the CPU is reset, because its first fetch from FFFFFFF0h needs A20 high.
 * The fast reset in bit 0 and the other bits are left out.
 */
export class Wired386DXA20Port {
    #latch = OPEN;

    reset() { this.#latch = OPEN; }

    validate(register, write, value) {
        if (write && value & ~OPEN) {
            throw new CircuitFault('UNSUPPORTED_A20_PORT_VALUE',
                `port 92h only has bit 1, not ${value.toString(16).toUpperCase().padStart(2, '0')}h`);
        }
    }

    peek() { return this.#latch; }
    read() {}
    write(register, value) { this.#latch = value; }

    get open() { return this.#latch === OPEN; }

    getState() { return {latch: this.#latch}; }
    setState({latch}) { this.#latch = latch; }
}

/**
 * The AND gate between A20 of the CPU and the memory. With a keyboard
 * controller, either of two lines opens it, and the controller's has a pull-down.
 */
export function createA20Gate({keyboard = false} = {}) {
    return {
        id: 'a20_gate', pins: ['a20', 'a20_open', ...(keyboard ? ['a20_keyboard'] : []), 'a20_gated'], outputs: ['a20_gated'],
        evaluate(read) {
            const open = keyboard && read('a20_keyboard') === 1 ? 1 : read('a20_open'), level = read('a20');
            if (open === 0 || level === 0) return {a20_gated: 0};
            return {a20_gated: open === 1 && level === 1 ? 1 : 'X'};
        }
    };
}

/**
 * Two banks of SRAM share the four selects of the decoder, which has no output
 * left. A22 passes each select on to the chip in one bank or the other.
 */
export function createExtendedBankSelect() {
    const lanes = [0, 1, 2, 3], outputs = Array.from({length: 8}, (_, chip) => `xram${chip}_cs_n`);
    return {
        id: 'xram_bank', pins: ['a22', ...lanes.map(lane => `lane${lane}_n`), ...outputs], outputs,
        evaluate(read) {
            const upper = read('a22');
            return Object.fromEntries(outputs.map((pin, chip) => {
                const lane = read(`lane${chip & 3}_n`);
                if (lane === 1 || upper === 1 - (chip >> 2)) return [pin, 1];
                return [pin, lane === 0 && upper === chip >> 2 ? 0 : 'X'];
            }));
        }
    };
}
