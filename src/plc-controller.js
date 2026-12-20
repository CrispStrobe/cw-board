/**
 * plc-controller — LAB-30: programmable logic controller scan cycle.
 *
 * A PLC does not evaluate logic continuously: every scan copies the raw
 * inputs into a stable input image, executes the whole program against that
 * image and the previous output image, and only then commits the new output
 * image. A change made to a raw input after sampling is therefore invisible
 * until the next scan.
 *
 * The teaching instruction set has two rung forms:
 *   { op: 'latch', coil, on: [inputs...], off: [inputs...] }
 *       set-reset latch with stop priority: any active `off` input forces the
 *       coil off; otherwise any active `on` input turns it on; with neither
 *       active the previous output is sealed in.
 *   { op: 'coil', coil, on: [inputs...], off?: [inputs...] }
 *       ordinary coil: active if any `on` input is active and no `off` input
 *       is active.
 *
 * The three scan phases are exposed separately (`sampleInputs`,
 * `executeProgram`, `updateOutputs`) as well as through `scan()` so a test
 * can observe exactly when inputs and outputs change.
 *
 * @module
 */

function need(condition, message) {
    if (!condition) throw new RangeError(message);
}

function inputNames(value, label) {
    if (value === undefined) return [];
    need(Array.isArray(value) && value.every(name => typeof name === 'string' && name.length > 0),
        `${label} must be an array of non-empty input names`);
    return value.slice();
}

function validateProgram(program) {
    need(Array.isArray(program) && program.length > 0, 'program must be a non-empty array');
    const coils = new Set();
    return program.map((rung, index) => {
        need(rung && typeof rung === 'object', `program[${index}] must be an object`);
        need(rung.op === 'latch' || rung.op === 'coil', `program[${index}].op must be 'latch' or 'coil'`);
        need(typeof rung.coil === 'string' && rung.coil.length > 0, `program[${index}].coil must be a non-empty name`);
        need(!coils.has(rung.coil), `duplicate coil "${rung.coil}"`);
        need(Array.isArray(rung.on) && rung.on.length > 0, `program[${index}].on must name at least one input`);
        coils.add(rung.coil);
        return Object.freeze({
            op: rung.op,
            coil: rung.coil,
            on: Object.freeze(inputNames(rung.on, `program[${index}].on`)),
            off: Object.freeze(inputNames(rung.off, `program[${index}].off`)),
        });
    });
}

export class PlcController {
    constructor({ program, inputs = {}, scanMs = 10, outputs = {} } = {}) {
        this.program = validateProgram(program);
        need(typeof scanMs === 'number' && Number.isFinite(scanMs) && scanMs > 0, 'scanMs must be positive');
        this.scanMs = scanMs;
        for (const [name, value] of Object.entries(inputs)) this._checkValue(name, value);
        this.rawInputs = Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, Boolean(v)]));
        this.coilNames = this.program.map(rung => rung.coil);
        const initial = {};
        for (const name of this.coilNames) {
            const value = outputs[name] ?? false;
            need(typeof value === 'boolean', `output "${name}" must be boolean`);
            initial[name] = value;
        }
        this.outputs = Object.freeze(initial);
        this.inputImage = null;
        this.pendingOutputs = null;
        this.phase = 'idle';
        this.scanCount = 0;
        this.timeMs = 0;
        this.trace = [];
    }

    _checkValue(name, value) {
        need(typeof name === 'string' && name.length > 0, 'input names must be non-empty strings');
        need(typeof value === 'boolean', `input "${name}" must be boolean`);
    }

    setInput(name, value) {
        this._checkValue(name, value);
        this.rawInputs[name] = value;
        return this;
    }

    setInputs(values) {
        for (const [name, value] of Object.entries(values)) this.setInput(name, value);
        return this;
    }

    input(name) { return Boolean(this.rawInputs[name]); }
    output(name) {
        need(Object.hasOwn(this.outputs, name), `unknown output "${name}"`);
        return this.outputs[name];
    }

    /** Phase 1: copy raw inputs into the immutable scan input image. */
    sampleInputs() {
        need(this.phase === 'idle', `cannot sample inputs during phase "${this.phase}"`);
        this.inputImage = Object.freeze({ ...this.rawInputs });
        this.phase = 'sampled';
        return this.inputImage;
    }

    /** Phase 2: evaluate the program against the sampled inputs and old outputs. */
    executeProgram() {
        need(this.phase === 'sampled', `cannot execute program during phase "${this.phase}"`);
        const image = this.inputImage;
        const working = { ...this.outputs };
        // Inputs are read from the frozen input image; coil names read the
        // working output image, so later rungs see earlier rungs of this scan.
        const active = name => Object.hasOwn(working, name) ? working[name] : image[name] === true;
        for (const rung of this.program) {
            const on = rung.on.some(active);
            const off = rung.off.some(active);
            working[rung.coil] = rung.op === 'latch'
                ? (off ? false : on ? true : working[rung.coil])
                : (!off && on);
        }
        this.pendingOutputs = Object.freeze(working);
        this.phase = 'executed';
        return this.pendingOutputs;
    }

    /** Phase 3: atomically publish the pending output image and record the scan. */
    updateOutputs() {
        need(this.phase === 'executed', `cannot update outputs during phase "${this.phase}"`);
        const previous = this.outputs;
        const next = this.pendingOutputs;
        const changes = {};
        for (const name of this.coilNames) {
            if (previous[name] !== next[name]) changes[name] = { from: previous[name], to: next[name] };
        }
        this.outputs = next;
        this.pendingOutputs = null;
        this.phase = 'idle';
        this.scanCount++;
        this.timeMs += this.scanMs;
        const entry = {
            scan: this.scanCount,
            timeMs: this.timeMs,
            inputImage: { ...this.inputImage },
            outputs: { ...this.outputs },
            changes,
        };
        this.trace.push(entry);
        return entry;
    }

    /** Run one complete scan: sample inputs, execute, then update outputs. */
    scan() {
        this.sampleInputs();
        this.executeProgram();
        return this.updateOutputs();
    }

    run(scans = 1) {
        need(Number.isInteger(scans) && scans >= 0, 'scans must be a non-negative integer');
        const entries = [];
        for (let i = 0; i < scans; i++) entries.push(this.scan());
        return entries;
    }

    reset() {
        this.rawInputs = {};
        this.outputs = Object.freeze(Object.fromEntries(this.coilNames.map(name => [name, false])));
        this.inputImage = null;
        this.pendingOutputs = null;
        this.phase = 'idle';
        this.scanCount = 0;
        this.timeMs = 0;
        this.trace = [];
        return this;
    }
}

export default PlcController;
