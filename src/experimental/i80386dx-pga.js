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

const NPX_INPUTS = ['busy_n', 'error_n', 'pereq'];

function level(read, pin) {
    const value = read(pin);
    if (value !== 0 && value !== 1) {
        throw new CircuitFault(value === 'Z' ? 'FLOATING' : 'UNKNOWN', `386DX PGA ${pin}`);
    }
    return value;
}

// The CPU samples these signals every phase or bus cycle. Name them here
// so that only the remaining pins need a lookup in the reader table.
function phaseSignalReader(readers) {
    const {reset, ready_n: ready, hold, intr, nmi, bs16_n: busSize, na_n: nextAddress} = readers;
    return signal => {
        switch (signal) {
            case 'reset': return reset();
            case 'ready_n': return ready();
            case 'hold': return hold();
            case 'intr': return intr();
            case 'nmi': return nmi();
            case 'bs16_n': return busSize();
            case 'na_n': return nextAddress();
            default: return readers[signal]();
        }
    };
}

/** Physical terminal adapter for the explicitly phase-stepped boot CPU. */
export class I80386DXPGA {
    #cpu;
    #idleInputs;
    #boundRead;
    #boundSignalRead;
    #watchPackageInputs;
    #packageInputsValid = false;

    constructor(options) {
        this.#idleInputs = Object.entries(I80386DX_PGA_IDLE_INPUTS)
            .filter(([signal]) => !(signal === 'intr' && options?.interrupts === true) &&
                !(signal === 'nmi' && options?.nmi === true) && !(signal === 'hold' && options?.hold === true) &&
                !(signal === 'na_n' && options?.pipelining === true) &&
                !(NPX_INPUTS.includes(signal) && options?.npx === true))
            .map(([signal, idle]) => ({signal, idle, pin: i80386DXPackagePin(signal)}));
        this.#cpu = new I80386DXBootCPU(options);
    }

    // The compiled solver invalidates this check when any watched net changes.
    bindPackageInputs(binding, bindPin) {
        const idlePins = this.#idleInputs.map(({pin}) => pin);
        this.#watchPackageInputs = binding.watch([...VCC, ...VSS, i80386DXPackagePin('clk2'), ...idlePins]);
        this.#boundRead = binding.require;
        const readers = bindPin && Object.fromEntries([...SIGNAL_PIN].map(([signal, pin]) => [signal, bindPin(pin)]));
        this.#boundSignalRead = readers && phaseSignalReader(readers);
        this.#packageInputsValid = false;
    }

    #signalReader(read) {
        if (read === this.#boundRead && this.#boundSignalRead) return this.#boundSignalRead;
        return signal => level(read, i80386DXPackagePin(signal));
    }

    part(id = 'cpu') {
        return {
            id,
            pins: Object.keys(I80386DX_PGA132),
            outputs: this.#cpu.part().outputs.map(i80386DXPackagePin)
        };
    }

    get canCheckpoint() { return this.#cpu.canCheckpoint; }

    saveState() { return this.#cpu.saveState(); }

    restoreState(state) {
        this.#cpu.restoreState(state);
        this.#packageInputsValid = false;
    }

    get nmiPending() { return this.#cpu.nmiPending; }
    get nmiQuiet() { return this.#cpu.nmiQuiet; }

    get haltedWithoutWake() { return this.#cpu.haltedWithoutWake; }

    atExecutionAddress(cs, eip) { return this.#cpu.atExecutionAddress(cs, eip); }

    snapshot() {
        return this.#cpu.snapshot();
    }

    runMemoryCycles(limit, interruptLevel, store) {
        return this.#cpu.runMemoryCycles(limit, interruptLevel, store);
    }

    haltedAt(interruptLevel) { return this.#cpu.haltedAt(interruptLevel); }

    get grantsHold() { return this.#cpu.grantsHold; }

    awaitsCoprocessor(interruptLevel, levels) { return this.#cpu.awaitsCoprocessor(interruptLevel, levels); }

    closeCompletedCycle(request, vector, locked) { return this.#cpu.closeCompletedCycle(request, vector, locked); }

    closeIdlePhases(vector) { return this.#cpu.closeIdlePhases(vector); }

    beginPhase(read, packed = false, vector) {
        this.#checkPins(read);
        const drive = this.#cpu.beginPhase(this.#signalReader(read), packed, vector);
        if (packed === 'vector') return drive;
        const pins = Object.fromEntries(Object.entries(packed ? drive.controls : drive)
            .map(([signal, value]) => [i80386DXPackagePin(signal), value]));
        return packed ? {...drive, controls: pins} : pins;
    }

    endPhase(read, readDataWord) {
        this.#checkPins(read);
        return this.#cpu.endPhase(this.#signalReader(read), readDataWord);
    }

    #checkPins(read) {
        const watched = read === this.#boundRead && this.#watchPackageInputs;
        if (watched) {
            const changed = watched();
            if (this.#packageInputsValid && !changed) return;
            this.#packageInputsValid = false;
        }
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
        for (const {signal, idle, pin} of this.#idleInputs) {
            if (level(read, pin) !== idle) throw new CircuitFault('UNSUPPORTED_INPUT', `${signal} at PGA ${pin}`);
        }
        if (watched) this.#packageInputsValid = true;
    }
}
