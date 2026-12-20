// SPDX-License-Identifier: MIT
//
// Shared, config-addressable bus peripherals.
//
// A machine config names chips as { kind, name, at, span? } and the machine
// decodes them through one register window. The chip models themselves are
// bus-agnostic: ACIA (W65C51 or MC6850), PIA (M6821) and VIA (W65C22) expose
// read(reg)/write(reg,value), and this module is the single factory that turns
// a chip declaration into an instance with the declared register count. Both
// the 6502 machine and the 6809 trainer use it, so adding an ACIA or PIA to a
// board is a config entry rather than a machine-specific hardcoding.
//
// @module

import { W65C22 } from './w65c22.js';
import { W65C51 } from './w65c51.js';
import { MC6850 } from './mc6850.js';
import { M6821 } from './m6821.js';

/** Register count for each shared bus chip kind. */
export const BUS_CHIP_REGISTERS = Object.freeze({
    via: 16,
    acia: 4,
    acia6850: 2,
    pia: 4,
});

/**
 * Create a shared bus peripheral from a machine-config chip entry.
 *
 * `hooks` are named per chip interface: onTx(byte), onPortChange(port,value,ddr),
 * onPortRead(port,ddr) and onCa2Pulse(). Callers that need the chip name in their
 * hook wrap these locally.
 *
 * @param {{kind:string, inputs?: {a?:number, b?:number}}} spec
 * @param {object} [hooks]
 * @returns {{chip: object, regs: number}|null} null for a kind this module does not own
 */
export function createBusChip(spec, hooks = {}) {
    const regs = BUS_CHIP_REGISTERS[spec.kind];
    if (!regs) return null;
    let chip;
    if (spec.kind === 'via') {
        chip = new W65C22({
            onPortChange: hooks.onPortChange,
            onPortRead: hooks.onPortRead,
            onCa2Pulse: hooks.onCa2Pulse,
        });
        if (spec.inputs) {
            if (spec.inputs.a != null) chip.inA = spec.inputs.a & 0xff;
            if (spec.inputs.b != null) chip.inB = spec.inputs.b & 0xff;
        }
    } else if (spec.kind === 'acia') {
        chip = new W65C51({ onTx: hooks.onTx });
    } else if (spec.kind === 'acia6850') {
        chip = new MC6850({ onTx: hooks.onTx });
    } else {
        chip = new M6821({
            onPortChange: hooks.onPortChange,
            onPortRead: hooks.onPortRead,
        });
        if (spec.inputs) {
            if (spec.inputs.a != null) chip.inA = spec.inputs.a & 0xff;
            if (spec.inputs.b != null) chip.inB = spec.inputs.b & 0xff;
        }
    }
    return { chip, regs };
}

export default createBusChip;
