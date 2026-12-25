/** Ideal digital bridge components. NOT complete 82C288/74xx electrical models. */
import {CircuitFault, bitPins} from './digital-circuit.js';
import {decode286Status} from './harris-80c286-contract.js';

// Address pins and select of each registered model, and of the larger SRAMs.
const MEMORY_KINDS = new Map([
    ['62256', {addressPins: Object.freeze(bitPins('a', 15)), select: 'csb'}],
    ['28c256', {addressPins: Object.freeze(bitPins('a', 15)), select: 'ceb'}],
    ['as6c4008', {addressPins: Object.freeze(bitPins('a', 19)), select: 'csb'}],
    ['as6c8008', {addressPins: Object.freeze(bitPins('a', 20)), select: 'csb'}]
]);
const MEMORY_DATA_PINS = Object.freeze(bitPins('d', 8));
const MEMORY_CONTROL_PINS = Object.freeze(['vcc', 'gnd', 'oeb', 'web']);
const IDLE_MEMORY_PREVIEW = Object.freeze({changed:false,drives:null,commit:()=>{}});

const requireLevel = (read, pin) => {
    const value = read(pin);
    if (value !== 0 && value !== 1) throw new CircuitFault(value === 'Z' ? 'FLOATING' : 'UNKNOWN', pin);
    return value;
};
const gate = enabled => {
    if (enabled !== true) throw new CircuitFault('EXPERIMENT_DISABLED', 'enabled:true required');
};

/** Transparent while ALE is high, retained while low; no hidden address path. */
export class IdealAddressLatch {
    constructor({enabled = false, id = 'latch'} = {}) {
        gate(enabled);
        this.id = id;
        this.signals = [...bitPins('a', 24), 'bhe_n', 'm_io'];
        this.values = Object.fromEntries(this.signals.map(p => [`q_${p}`, 'X']));
    }
    part() {
        return {id: this.id, pins: ['ale', ...this.signals, ...Object.keys(this.values)], outputs: Object.keys(this.values)};
    }
    update(read) {
        if (requireLevel(read, 'ale')) {
            // Validate the complete input word before modifying the latch.
            this.values = Object.fromEntries(this.signals.map(p => [`q_${p}`, requireLevel(read, p)]));
        }
        return {...this.values};
    }
}

/**
 * Status-driven phase controller. Learns phase from the two status periods;
 * never reads CPU.state, pending, transfers, or acceptance callbacks. ALE is
 * high in TS2; command low in TC; READY low at TC2 releases the command.
 * This deliberately omits 82C288 edge timing, CMDLY and bus arbitration.
 * I/O strobes and INTA are separate, explicit opt-ins.
 */
export class MemoryPhaseController {
    constructor({enabled = false, id = 'controller', intrEnabled = false, ioEnabled = false} = {}) {
        gate(enabled); this.id = id; this.state = 'TI'; this.phase = 1; this.open = false;
        if (typeof intrEnabled !== 'boolean') throw new TypeError('intrEnabled');
        if (typeof ioEnabled !== 'boolean') throw new TypeError('ioEnabled');
        this.ioEnabled = ioEnabled;
        this.intrEnabled = intrEnabled; this.tcCount = 0;
        this.kind = null;
    }
    part() {
        const extra = [...(this.intrEnabled ? ['inta_n','inta_wait'] : []), ...(this.ioEnabled ? ['ior_n','iow_n'] : [])];
        return {id: this.id, pins: ['reset', 'ready_n', 's1_n', 's0_n', 'cod_inta_n', 'm_io', 'ale', 'mrd_n', 'mwr_n',...extra],
            outputs: ['ale', 'mrd_n', 'mwr_n',...extra]};
    }
    commands() {
        const ack = this.kind === 'interrupt-acknowledge';
        return {ale: Number(this.state === 'TS' && this.phase === 2 && !ack),
            mrd_n: Number(!(this.state === 'TC' && ['memory-read','code-read'].includes(this.kind))),
            mwr_n: Number(!(this.state === 'TC' && this.kind === 'memory-write')),
            ...(this.ioEnabled ? {ior_n:Number(!(this.state === 'TC' && this.kind === 'io-read')),
                iow_n:Number(!(this.state === 'TC' && this.kind === 'io-write'))} : {}),
            ...(this.intrEnabled ? {inta_n:Number(!(ack && this.state === 'TC')),
                inta_wait:Number(ack && this.state === 'TC' && this.tcCount === 0)} : {})};
    }
    beginClock(read) {
        if (this.open) throw new CircuitFault('CLOCK_ORDER', 'controller clock still open');
        if (requireLevel(read, 'reset')) { this.state = 'TI'; this.phase = 1; this.kind = null; this.tcCount = 0; }
        else {
            const signals = Object.fromEntries(['s1_n', 's0_n', 'cod_inta_n', 'm_io'].map(p => [p, requireLevel(read, p)]));
            const kind = decode286Status(signals);
            if (this.state === 'TI' && kind !== 'passive') {
                if (!['code-read', 'memory-read', 'memory-write',...(this.intrEnabled ? ['interrupt-acknowledge'] : []),
                    ...(this.ioEnabled ? ['io-read','io-write'] : [])].includes(kind)) throw new CircuitFault('UNSUPPORTED_COMMAND', kind);
                this.state = 'TS'; this.phase = 1; this.kind = kind;
                this.tcCount = 0;
            } else if (this.state === 'TS' && kind !== this.kind || this.state === 'TC' && kind !== 'passive') {
                throw new CircuitFault('STATUS_SEQUENCE', `${this.state}/${this.phase}: ${kind}`);
            }
        }
        this.open = true;
        return this.commands();
    }
    previewEnd(read) {
        if (!this.open) throw new CircuitFault('CLOCK_ORDER', 'controller clock not open');
        const ready = this.state === 'TC' && this.phase === 2 ? requireLevel(read, 'ready_n') : null;
        return {ready, finish: () => {
            this.open = false;
            if (this.state === 'TS') {
                if (this.phase === 1) this.phase = 2;
                else { this.state = 'TC'; this.phase = 1; }
            } else if (this.state === 'TC') {
                if (this.phase === 2) this.tcCount++;
                if (this.phase === 1) this.phase = 2;
                else if (ready === 0) { this.state = 'TI'; this.phase = 1; }
                else this.phase = 1;
            }
            // Outputs only change at the command's trailing edge here. A new
            // TS/ALE/TC phase is driven by beginClock on the next period.
            return this.state === 'TI' ? this.commands() : null;
        }};
    }
}

/**
 * Adapter for the EXISTING registered bus-memory update model, using 0/5V.
 * No analog stamp/voltage/current simulation. Call preview for every bank,
 * then commit all previews. Writes remain the model's edge-triggered writes.
 */
export class DigitalBusMemoryAdapter {
    constructor({enabled = false, id, kind, model, contents = new Uint8Array(), readOnly = false, writeJournal = false}) {
        gate(enabled);
        const {addressPins, select} = MEMORY_KINDS.get(kind) ?? {};
        if (!addressPins || !model?.init || !model?.update) throw new TypeError('registered bus-memory model required');
        if (!(contents instanceof Uint8Array) || contents.length > 2 ** addressPins.length) throw new RangeError('contents');
        if(typeof writeJournal!=='boolean')throw new TypeError('writeJournal');
        this.writeJournal=writeJournal;
        this.id = id; this.kind = kind; this.model = model;
        this.select = select;
        this.addressPins = addressPins;
        this.device = {id, kind, params: {contents: contents.slice(), readOnly}};
        this.state = model.init(this.device); this.writes = 0;
    }
    part() { return {id: this.id, pins: [...this.model.terminals], outputs: bitPins('d', 8)}; }
    scheduledBinding(binding, watchBanks = true, exclusiveDataDrivers = false) {
        if(!binding.watch)throw new TypeError('compiled pin watchers required');
        const controlPins = [...MEMORY_CONTROL_PINS, this.select];
        const controls = watchBanks ? binding.watch(controlPins) : null;
        // Banks with different select lines often sit on the same address
        // and data nets. Monitor that shared bus separately from controls.
        const bus = watchBanks ? binding.watch(this.model.terminals.filter(pin => !controlPins.includes(pin))) : null;
        const controlReaders = binding.pinReader ?
            Object.fromEntries(controlPins.map(pin => [pin, binding.pinReader(pin)])) : null;
        const readControl = controlReaders ? pin => controlReaders[pin]() : undefined;
        // VCC, GND, OE#, WE#, then the chip select, least significant bit first.
        const readControlWord = binding.tryVectorReader?.(controlPins);
        const packed = this.writeJournal && this.model.transactionalUpdate === this.model.update &&
            typeof this.model.previewDigital === 'function';
        const readAddress = packed ? binding.vectorReader?.(this.addressPins) : undefined;
        const readData = packed ? binding.vectorReader?.(MEMORY_DATA_PINS) : undefined;
        const drivePins = packed ? binding.vectorDriver?.(MEMORY_DATA_PINS) : undefined;
        let drivenByte;
        const driveData = drivePins && (byte => {
            if (!watchBanks && byte === drivenByte) return false;
            if (byte < 0) drivePins(0, 0xff);
            else if (exclusiveDataDrivers && drivenByte >= 0) drivePins(byte, 0, 0, byte ^ drivenByte);
            else drivePins(byte);
            drivenByte = byte;
            return true;
        });
        let again=true;
        const pins = {...binding,readControl,readControlWord,readAddress,readData,driveData};
        if (!watchBanks) return pins;
        return {...pins,needsUpdate:()=>{
            const controlChange=controls();
            if(this.model.eventDrivenUpdate!==this.model.update || again || controlChange) {
                // Consume prior bus changes before previewing a waking bank.
                bus();
                return true;
            }
            return this.state._cycle!=='idle' && bus();
        },didUpdate:changed=>{again=changed;}};
    }
    // OE#, WE#, then the effective chip select, least significant bit first.
    #sampleControls(read, binding) {
        const word = binding?.readControlWord?.();
        if (word != null && (word & 3) === 1) return (word >>> 2) | ((word & (word >>> 1) & 4));
        // Ordered pin checks preserve the first fault and ignore select
        // when both bus commands are inactive.
        const readControl = binding?.readControl ?? read;
        if (requireLevel(readControl, 'vcc') !== 1 || requireLevel(readControl, 'gnd') !== 0) throw new CircuitFault('MEMORY_POWER', this.id);
        const oe = requireLevel(readControl, 'oeb');
        const we = requireLevel(readControl, 'web');
        const sel = oe === 1 && we === 1 ? 1 : requireLevel(readControl, this.select);
        return oe | (we << 1) | (sel << 2);
    }
    // Only the registered model's own packed transition may skip the copied
    // preview state. A replaced preview or update keeps the staged path.
    canAdvance(binding) {
        return this.usesRegisteredModel && Boolean(binding.readAddress && binding.readData && binding.driveData);
    }
    get usesRegisteredModel() {
        const {model} = this;
        return this.preview === DigitalBusMemoryAdapter.prototype.preview && this.writeJournal &&
            model.transactionalUpdate === model.update && model.inPlaceDigitalPreview === model.previewDigital &&
            typeof model.advanceDigital === 'function';
    }
    sampleCycle(binding) {
        const controls = this.#sampleControls(binding.require, binding);
        return controls & 4 ? 'idle' : (controls & 2) === 0 ? 'write' : 'read';
    }
    /** Commit sampled inputs. Returns whether the bank needs another sample. */
    advance(cycle, address, byte) {
        const {state} = this;
        const turnaround = state._cycle !== cycle;
        if (turnaround && state._cycle === 'write' && state._armed && state._pending &&
            !(this.kind === '28c256' && this.device.params.readOnly)) this.writes++;
        this.model.advanceDigital(this.device, state, cycle, address, byte);
        return turnaround && cycle !== 'idle';
    }
    preview(read, binding) {
        const controls = this.#sampleControls(read, binding);
        const oe = controls & 1, we = (controls >>> 1) & 1, sel = controls >>> 2;
        const active = sel === 0;
        if(!active&&this.state._cycle==='idle')return IDLE_MEMORY_PREVIEW;
        const cycle = !active ? 'idle' : we === 0 ? 'write' : oe === 0 ? 'read' : 'idle';
        const journal = this.writeJournal && this.model.transactionalUpdate === this.model.update;
        const packed = journal && binding?.readAddress && binding.readData && typeof this.model.previewDigital === 'function';
        let values, address, byte;
        if (packed) {
            address = active ? binding.readAddress() : 0;
            byte = active && we === 0 ? binding.readData() : 0;
        } else {
            values = {vcc: 5, gnd: 0, oeb: oe * 5, web: we * 5, [this.select]: sel * 5};
            for (const p of this.addressPins) values[p] = active ? requireLevel(read, p) * 5 : 0;
            for (const p of MEMORY_DATA_PINS) values[p] = active && we === 0 ? requireLevel(read, p) * 5 : 0;
        }
        const leavingWrite = this.state._cycle === 'write' && cycle !== 'write';
        const protectedROM = this.kind === '28c256' && this.device.params.readOnly;
        const willWrite = leavingWrite && this.state._armed && this.state._pending && !protectedROM;
        const transactional = packed || (journal && leavingWrite && typeof this.model.previewUpdate === 'function');
        const shareable = packed && this.model.shareableDigitalPreview === this.model.previewDigital;
        const next = shareable ? {...this.state} : {...this.state, drives: {...this.state.drives},
            _pending: this.state._pending ? {...this.state._pending} : null,
            // The reused model can modify storage ONLY on this transition.
            // Known registered models journal the byte; custom models retain
            // the defensive copy so a failed peer-bank preflight cannot write.
            mem: leavingWrite && !transactional ? this.state.mem.slice() : this.state.mem};
        const staged = packed ? this.model.previewDigital(this.device, next, cycle, address, byte) :
            transactional ? this.model.previewUpdate(this.device, next, pin => values[pin]) : null;
        const changed = staged ? staged.changed : this.model.update(this.device, next, p => values[p]);
        const commit = () => {
            staged?.commit();
            this.state = next;
            if (willWrite) this.writes++;
        };
        if (packed && binding.driveData && staged.output !== undefined) {
            return {changed, output: staged.output, needsSample: shareable ? staged.needsSample : changed, commit};
        }
        const drives = Object.fromEntries(MEMORY_DATA_PINS.map(p => [p,
            next.drives[p] ? Number(next.drives[p].vTh > 2.5) : 'Z']));
        return {changed, drives, commit};
    }
    inspect() { return {bytes: this.state.mem.slice(), writes: this.writes, cycle: this.state._cycle,
        pending: this.state._pending ? {...this.state._pending} : null}; }
}

export function createScheduledBusMemorySettlement(circuit, memories) {
    const bindings = memories.map(memory => memory.scheduledBinding(circuit.bind(memory.id)));
    const controls = [], bus = [];
    for (const memory of memories) {
        const controlPins = [...MEMORY_CONTROL_PINS, memory.select];
        for (const pin of memory.model.terminals) {
            (controlPins.includes(pin) ? controls : bus).push([memory.id, pin]);
        }
    }
    const controlsChanged = circuit.watchPins(controls);
    const busChanged = circuit.watchPins(bus);
    const models = [...new Set(memories.map(memory => memory.model))];
    let stable = false, active = true;
    return () => {
        circuit.settle();
        const changedControl = controlsChanged();
        const changedBus = busChanged();
        // Idle banks still depend on power and select signals, but have no
        // address or data to sample until a read or a write begins.
        if (stable && !changedControl && (!active || !changedBus) &&
            models.every(model => model.eventDrivenUpdate === model.update)) return;
        stable = false;
        settleResolvedBusMemories(circuit, memories, 8, bindings);
        active = memories.some(memory => memory.state._cycle !== 'idle');
        stable = true;
    };
}

// Clocked board memories share address and control nets. A changed-net mask
// preflights just the affected banks while keeping all writes transactional.
export function createMaskedBusMemorySettlement(circuit, memories, {exclusiveDataDrivers = false} = {}) {
    if (memories.length > 32) return createScheduledBusMemorySettlement(circuit, memories);
    const bindings = memories.map(bank => bank.scheduledBinding(circuit.bind(bank.id), false, exclusiveDataDrivers));
    // Banks can share an address sample only if their ordered physical
    // address nets match. Keep each bank's checked reader for diagnostics.
    const addressGroups = new Map();
    for (const [i, bank] of memories.entries()) {
        const binding = bindings[i], checkedRead = binding.readAddress;
        if (!checkedRead) continue;
        const key = JSON.stringify(bank.addressPins.map(pin => circuit.root(`${bank.id}.${pin}`)));
        let group = addressGroups.get(key);
        if (!group) {
            group = {
                read: binding.tryVectorReader(bank.addressPins),
                changed: binding.watch(bank.addressPins),
                value: null
            };
            addressGroups.set(key, group);
        }
        binding.readAddress = () => {
            if (group.changed()) group.value = group.read();
            return group.value ?? checkedRead();
        };
    }
    // A group of banks often shares power and command signals. Validate
    // those pins once and narrow the idle-bank checks using the current
    // resolved physical selects. A bad or unresolved input still goes through
    // the bank's ordered checks, preserving pin-specific diagnostics.
    const controlGroups = new Map();
    for (const [i, bank] of memories.entries()) {
        if (bank.preview !== DigitalBusMemoryAdapter.prototype.preview) continue;
        const key = JSON.stringify(MEMORY_CONTROL_PINS.map(pin => circuit.root(`${bank.id}.${pin}`)));
        let group = controlGroups.get(key);
        if (!group) {
            group = {mask: 0, read: bindings[i].tryVectorReader(MEMORY_CONTROL_PINS)};
            controlGroups.set(key, group);
        }
        group.mask |= 1 << i;
    }
    const sharedControls = [...controlGroups.values()].filter(({mask}) => (mask & (mask - 1)) !== 0);
    let sharedControlMask = 0;
    for (const {mask} of sharedControls) sharedControlMask |= mask;
    const bankControls = memories.map(bank => [...MEMORY_CONTROL_PINS, bank.select].map(pin => [bank.id, pin]));
    const sharedSelects = sharedControlMask ?
        circuit.watchPinGroups(bankControls, {highPins: memories.map(({id, select}) => [id, select])}) : null;
    const controlChanges = sharedSelects?.changed ?? circuit.watchPinGroups(bankControls);
    const addressChanges = circuit.watchPinGroups(
        memories.map(({id, addressPins}) => addressPins.map(pin => [id, pin])));
    const dataChanges = circuit.watchPinGroups(memories.map(({id}) => MEMORY_DATA_PINS.map(pin => [id, pin])));
    const models = new Map();
    for (const [i, bank] of memories.entries()) {
        models.set(bank.model, (models.get(bank.model) ?? 0) | (1 << i));
    }
    const modelMasks = [...models];
    const previews = new Array(memories.length).fill(null);
    // Inputs sampled for banks which can commit without a copied state.
    const cycles = new Array(memories.length).fill('idle');
    const addresses = new Uint32Array(memories.length);
    const bytes = new Uint8Array(memories.length);
    const all = (2 ** memories.length - 1) | 0;
    let active = 0, idle = 0, writing = 0, again = all;
    return () => {
        circuit.settle();
        let eager = 0;
        for (const [model, mask] of modelMasks) {
            if (model.eventDrivenUpdate !== model.update) eager |= mask;
        }
        // A read output never samples its own data pins. Follow up only
        // for turnaround or a changed input on the actual wired nets.
        for (let pass = 0; ; pass++) {
            const dirty = again | controlChanges() | (addressChanges() & active) |
                (writing ? dataChanges() & writing : 0);
            if (!dirty && pass) return;
            let pending = dirty | eager;
            const idleChecks = dirty & idle & sharedControlMask & ~(again | eager);
            if (idleChecks) {
                const deselected = sharedSelects.high();
                for (const {mask, read} of sharedControls) {
                    const candidates = idleChecks & mask;
                    if (!candidates) continue;
                    const word = read();
                    if (word === null || (word & 3) !== 1) continue;
                    // VCC is high, GND is low, and both commands are inactive.
                    if (word === 0b1101) pending &= ~candidates;
                    else pending &= ~(candidates & deselected);
                }
            }
            if (!pending) return;
            if (pass === 8) throw new CircuitFault('MEMORY_NON_CONVERGENT', 'no fixpoint after 8 passes');
            // Keep a retry valid if any preview throws before the commit loop.
            again = pending;
            for (let bits = pending; bits; bits &= bits - 1) {
                const i = 31 - Math.clz32(bits & -bits);
                const binding = bindings[i], bank = memories[i];
                if (!bank.canAdvance(binding)) {
                    previews[i] = bank.preview(binding.require, binding);
                    continue;
                }
                previews[i] = null;
                const cycle = cycles[i] = bank.sampleCycle(binding);
                addresses[i] = cycle === 'idle' ? 0 : binding.readAddress();
                bytes[i] = cycle === 'write' ? binding.readData() : 0;
            }
            again = 0;
            const wasWriting = writing;
            let needsSettle = !exclusiveDataDrivers;
            for (let bits = pending; bits; bits &= bits - 1) {
                const bit = bits & -bits, i = 31 - Math.clz32(bit);
                const preview = previews[i];
                previews[i] = null;
                const binding = bindings[i], bank = memories[i];
                if (preview) {
                    preview.commit();
                    if (preview.needsSample ?? preview.changed) again |= bit;
                } else if (cycles[i] !== 'idle' || bank.state._cycle !== 'idle') {
                    if (bank.advance(cycles[i], addresses[i], bytes[i])) again |= bit;
                    needsSettle = binding.driveData(bank.state._out) || needsSettle;
                }
                const cycle = bank.state._cycle;
                if (cycle === 'idle') {
                    active &= ~bit;
                    idle |= bit;
                } else {
                    active |= bit;
                    idle &= ~bit;
                }
                if (cycle === 'write') writing |= bit;
                else writing &= ~bit;
                if (!preview) continue;
                if (preview.output !== undefined) {
                    needsSettle = binding.driveData(preview.output) || needsSettle;
                } else if (preview.drives) {
                    binding.drive(preview.drives);
                    needsSettle = true;
                }
            }
            // Drop old notifications before the first active writer's
            // turnaround. Its next preview samples the settled data pins.
            if (writing && !wasWriting) dataChanges();
            if (needsSettle) circuit.settle();
            else if (!again) return;
        }
    };
}

export function settleBusMemories(circuit, memories, maxPasses = 8, bindings = null) {
    if (!Number.isSafeInteger(maxPasses) || maxPasses < 1) throw new RangeError('maxPasses');
    circuit.settle();
    settleResolvedBusMemories(circuit, memories, maxPasses, bindings);
}

function settleResolvedBusMemories(circuit, memories, maxPasses, bindings) {
    for (let pass = 0; pass < maxPasses; pass++) {
        const previews = new Array(memories.length);
        for (let i = 0; i < memories.length; i++) {
            const binding = bindings?.[i];
            if (binding?.needsUpdate && !binding.needsUpdate()) continue;
            const memory = memories[i];
            previews[i] = memory.preview(binding ? binding.require : pin => circuit.require(memory.id, pin), binding);
        }
        let changed = false;
        for (let i = 0; i < memories.length; i++) {
            const preview = previews[i];
            if (!preview) continue;
            const binding = bindings?.[i];
            preview.commit();
            changed ||= preview.changed;
            binding?.didUpdate?.(preview.changed);
            if (preview.output !== undefined) binding.driveData(preview.output);
            else if (preview.drives) {
                if (binding) binding.drive(preview.drives);
                else circuit.drive(memories[i].id, preview.drives);
            }
        }
        circuit.settle();
        if (!changed) return;
    }
    throw new CircuitFault('MEMORY_NON_CONVERGENT', `no fixpoint after ${maxPasses} passes`);
}
