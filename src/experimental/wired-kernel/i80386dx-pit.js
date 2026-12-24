import {I8254} from '../../i8254.js';

const NO_LATCH = 0xffffffff;
const FIELDS = ['mode', 'rw', 'reload', 'ce', 'out', 'armed', 'rwPhase', 'latched', 'nullCount', 'gate'];

export class NativeI80386DXPIT {
    constructor(module, onOutput) {
        const {exports} = new WebAssembly.Instance(module);
        if (exports.dx_pit_version?.() !== 1) throw new RangeError('wired PIT kernel version');
        this.kernel = exports;
        this.state = new Uint32Array(exports.memory.buffer, exports.dx_pit_state_ptr(), FIELDS.length);
        this.onOutput = onOutput;
        // Ports cannot program counters 1 and 2 on this board.
        this.inactive = new I8254().getState().counters.slice(1);
        this.reset();
    }

    reset() { this.kernel.dx_pit_reset(); }
    get output() { return this.state[4]; }

    setGate(value) {
        const old = this.output;
        this.kernel.dx_pit_gate(value);
        if (old !== this.output) this.onOutput(0, this.output);
    }

    tick() {
        const old = this.output;
        this.kernel.dx_pit_tick();
        if (old !== this.output) this.onOutput(0, this.output);
    }

    peek() { return this.kernel.dx_pit_read(0); }
    read() { return this.kernel.dx_pit_read(1); }

    write(register, value) {
        const old = this.output;
        this.kernel.dx_pit_write(register, value);
        if (old !== this.output) this.onOutput(0, this.output);
    }

    getState() {
        const first = Object.fromEntries(FIELDS.map((field, index) => [field, this.state[index]]));
        first.latched = first.latched === NO_LATCH ? null : first.latched;
        first.nullCount = Boolean(first.nullCount);
        first.armed = Boolean(first.armed);
        return {counters: [{...first, bcd: 0, phase: 'hi', statusLatched: null}, ...structuredClone(this.inactive)]};
    }

    setState({counters: [first]}) {
        if (![0, 2, 3].includes(first.mode) || first.bcd !== 0 || first.phase !== 'hi' ||
            first.statusLatched !== null || !Number.isInteger(first.ce) || first.ce < 0 || first.ce > 65536) {
            throw new RangeError('wired PIT checkpoint mode or counter');
        }
        for (const [index, field] of FIELDS.entries()) {
            this.state[index] = Number(first[field] ?? NO_LATCH);
        }
    }
}
