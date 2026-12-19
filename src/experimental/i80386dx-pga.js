import {CircuitFault} from './digital-circuit.js';
import {I80386DXBootCPU} from './i80386dx-boot-cpu.js';

// Intel document 231630-011, Table 1-1. Coordinates identify pin positions
// in the component-side view. Null records an occupied no-connect pin.
const ADDRESS = 'C4 A3 B3 B2 C3 C2 C1 D3 D2 D1 E3 E2 E1 F1 G1 H1 H2 H3 J1 K1 K2 L1 L2 K3 M1 N1 L3 M2 P1 N2'.split(' ');
const DATA = 'H12 H13 H14 J14 K14 K13 L14 K12 L13 N14 M12 N13 N12 P13 P12 M11 N11 N10 P11 P10 M9 N9 P9 N8 P7 N6 P5 N5 M6 P4 P3 M5'.split(' ');
const VCC = 'A1 A5 A7 A10 A14 C5 C12 D12 G2 G3 G12 G14 L12 M3 M7 M13 N4 N7 P2 P8'.split(' ');
const VSS = 'A2 A6 A9 B1 B5 B11 B14 C11 F2 F3 F14 J2 J3 J12 J13 M4 M8 M10 N3 P6 P14'.split(' ');
const NC = 'A4 B4 B6 B12 C6 C7 E13 F13'.split(' ');

export const I80386DX_PGA132 = Object.freeze({
    ...Object.fromEntries(ADDRESS.map((pin, index) => [pin, `a${index + 2}`])),
    ...Object.fromEntries(DATA.map((pin, index) => [pin, `d${index}`])),
    E14: 'ads_n', E12: 'be0_n', C13: 'be1_n', B13: 'be2_n', A13: 'be3_n',
    C14: 'bs16_n', B9: 'busy_n', F12: 'clk2', A11: 'd_c', A8: 'error_n',
    M14: 'hlda', D14: 'hold', B7: 'intr', C10: 'lock_n', A12: 'm_io',
    D13: 'na_n', B8: 'nmi', C8: 'pereq', G13: 'ready_n', C9: 'reset', B10: 'w_r',
    ...Object.fromEntries(VCC.map(pin => [pin, 'vcc'])),
    ...Object.fromEntries(VSS.map(pin => [pin, 'vss'])),
    ...Object.fromEntries(NC.map(pin => [pin, null]))
});

const SIGNAL_PIN = new Map(Object.entries(I80386DX_PGA132)
    .filter(([, signal]) => signal !== null && signal !== 'vcc' && signal !== 'vss')
    .map(([pin, signal]) => [signal, pin]));

export function i80386DXPackagePin(signal) {
    const pin = SIGNAL_PIN.get(signal);
    if (!pin) throw new RangeError(`no single 386DX PGA pin for ${signal}`);
    return pin;
}

export const I80386DX_PGA_IDLE_INPUTS = Object.freeze({
    hold: 0, intr: 0, nmi: 0, pereq: 0, na_n: 1, busy_n: 1, error_n: 1
});

function level(read, pin) {
    const value = read(pin);
    if (value !== 0 && value !== 1) {
        throw new CircuitFault(value === 'Z' ? 'FLOATING' : 'UNKNOWN', `386DX PGA ${pin}`);
    }
    return value;
}

/** Physical terminal adapter for the explicitly phase-stepped boot CPU. */
export class I80386DXPGA {
    #cpu;
    #interrupts;

    constructor(options) {
        this.#interrupts = options?.interrupts === true;
        this.#cpu = new I80386DXBootCPU(options);
    }

    part(id = 'cpu') {
        return {
            id,
            pins: Object.keys(I80386DX_PGA132),
            outputs: [...this.#cpu.part().outputs, 'hlda'].map(i80386DXPackagePin)
        };
    }

    snapshot() {
        return this.#cpu.snapshot();
    }

    beginPhase(read) {
        this.#checkPins(read);
        const drive = this.#cpu.beginPhase(signal => level(read, i80386DXPackagePin(signal)));
        return Object.fromEntries(Object.entries({...drive, hlda: 0})
            .map(([signal, value]) => [i80386DXPackagePin(signal), value]));
    }

    endPhase(read) {
        this.#checkPins(read);
        return this.#cpu.endPhase(signal => level(read, i80386DXPackagePin(signal)));
    }

    #checkPins(read) {
        for (const [pins, expected] of [[VCC, 1], [VSS, 0]]) {
            for (const pin of pins) {
                if (level(read, pin) !== expected) {
                    throw new CircuitFault('PGA_POWER', `${pin} requires ${expected ? 'VCC' : 'VSS'}`);
                }
            }
        }
        // The caller supplies the phase boundary. CLK2 must be connected,
        // but this adapter does not infer a phase from its waveform.
        level(read, i80386DXPackagePin('clk2'));
        for (const [signal, idle] of Object.entries(I80386DX_PGA_IDLE_INPUTS)) {
            if (signal === 'intr' && this.#interrupts) continue;
            const pin = i80386DXPackagePin(signal);
            if (level(read, pin) !== idle) throw new CircuitFault('UNSUPPORTED_INPUT', `${signal} at PGA ${pin}`);
        }
    }
}
