import {test} from 'node:test';
import assert from 'node:assert/strict';
import {I80386DXBootCPU} from '../src/experimental/i80386dx-boot-cpu.js';
import {createDecodedInstructions, STAMP_LINES} from '../src/experimental/i80386dx-direct-instructions.js';
import {createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const RAM_BYTES = 0x20000, ROM_BASE = 0xf0000;
const CF = 1, TF = 0x100, IF = 0x200, RF = 0x10000;
const PREFIXES = [[], [], [0x26], [0x2e], [0x36]];

// Repeatable 32-bit values (xorshift), so that a failure can be run again.
function generator(seed) {
    let state = seed;
    return bound => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        return (state >>> 0) % bound;
    };
}

const template = (() => {
    const board = createI80386DXMemoryBoard({enabled: true, netBackend: 'compiled', cpuPackage: 'pga132', interrupts: true, pic: true});
    board.stepPhase({reset: true});
    while (!board.canCheckpoint() || board.snapshot().cpu.retired < 1) board.runPhases(1);
    return board.saveCheckpoint().cpu;
})();

// All stores share the entries. New stamps retire those of the one before.
const decoded = createDecodedInstructions();
const stamps = new Int32Array(STAMP_LINES), unstamped = new Int32Array(STAMP_LINES).fill(-2);
let stamp = 0;

/** `whole` offers complete instructions; without it every cycle is separate. */
function store(bytes, whole) {
    const readable = address => address < RAM_BYTES || (address >= ROM_BASE && address < bytes.length);
    if (whole) stamps.fill(++stamp);
    return {
        decoded, stamps: whole ? stamps : unstamped,
        ramBytes: RAM_BYTES, completed: 0, wrote: false, writes: [], fetches: new Set(),
        last: {kind: null, address: 0, width: 0, value: 0},
        read(address, width) {
            if (!readable(address)) return -1;
            this.fetches.add(address);
            let value = 0;
            for (let i = width; i--;) value = value * 256 + bytes[address + i];
            return value;
        },
        readCode(address) { return this.read(address, 1); },
        readBack(kind, address, width) { return this.read(address, width); },
        answersFromPicture: () => false,
        peekCode(address) { return whole && readable(address) && readable(address + 3) ? this.word(address) : -1; },
        word: address => new DataView(bytes.buffer).getUint32(address, true),
        pollPort: port => port & 1 ? port >>> 8 : -1,
        sendPort: port => (port & 1) === 0,
        write(address, width, value) {
            assert.ok((address & 3) + width <= 4);
            if (address >= RAM_BYTES) return false;
            for (let i = 0; i < width; i++) bytes[address + i] = value >>> (8 * i);
            this.writes.push([address, width, value]);
            this.wrote = true;
            if (whole) stamps.fill(++stamp);
            return true;
        }
    };
}

function start(state, bytes, whole) {
    const cpu = new I80386DXBootCPU({enabled: true, interrupts: true, serialTeletype: true, floppyBIOS: true});
    cpu.restoreState(structuredClone(state));
    return {cpu, store: store(bytes, whole)};
}

function run({cpu, store}, limit, interruptLevel) {
    store.completed = 0;
    let error = null;
    try { cpu.runMemoryCycles(limit, interruptLevel, store); }
    catch ({code, message}) { error = {code, message}; }
    return {
        error, completed: store.completed, last: store.completed ? {...store.last} : null, writes: store.writes,
        state: cpu.snapshot(), saved: error === null && cpu.canCheckpoint ? cpu.saveState() : null
    };
}

function machine(random, {limit = 0xffff, eflags} = {}) {
    const state = structuredClone(template), {instruction} = state;
    for (const name of ['eax', 'ecx', 'edx', 'ebx', 'esp', 'ebp', 'esi', 'edi']) {
        // Small values reach zero counts, wrapped stacks and segment ends.
        const value = random(4) ? random(0x10000) : [0, 1, 2, 0xffff, 0xfffe, 0xfffd][random(6)];
        instruction[name] = ((random(0x10000) << 16) | value) >>> 0;
    }
    instruction.eflags = eflags ?? (random(0x10000) & 0x0ed5) | 2;
    instruction.eip = random(0x7000);
    for (const [index, name] of ['es', 'cs', 'ss', 'ds'].entries()) {
        // RAM ends inside some of these segments.
        const selector = name === 'cs' ? random(0x800) : random(0x1800);
        instruction[name] = selector;
        instruction.segmentCaches[index] = {
            ...instruction.segmentCaches[index], base: selector << 4, limit: name === 'cs' ? 0xffff : limit
        };
    }
    return {state, entry: instruction.segmentCaches[1].base + instruction.eip};
}

test('every admitted form retires as it does cycle by cycle', () => {
    const random = generator(0x386), bytes = new Uint8Array(0x100000), whole = new Set();
    for (let i = 0; i < bytes.length; i++) bytes[i] = random(256);
    // Both runs start from equal memory and must leave it equal.
    const copy = bytes.slice();
    let compared = 0;
    const cases = Array.from({length: 0x10000}, (_, pair) => [pair >>> 8, pair & 0xff, PREFIXES[random(PREFIXES.length)]]);
    // Few second bytes name a repeated string or a far call, so give each more states.
    for (let i = 0; i < 40; i++) {
        for (const repeat of [0xf2, 0xf3]) for (let code = 0xa4; code < 0xb0; code++) cases.push([repeat, code, []]);
        for (const modRM of [0x1e, 0x1f, 0x5e, 0x5f]) cases.push([0xff, modRM, []]);
    }
    for (const [opcode, second, prefix] of cases) {
        const {state, entry} = machine(random, {limit: random(8) ? 0xffff : random(0x10000)});
        for (const memory of [bytes, copy]) memory.set([...prefix, opcode, second], entry);
        const direct = start(state, bytes, true), separate = start(state, copy, false);
        // The first limit admits one whole instruction and little more.
        for (const limit of [11 + random(4), 1 + random(30)]) {
            direct.store.fetches.clear();
            const expected = run(separate, limit, 0);
            assert.deepEqual(run(direct, limit, 0), expected,
                `${[...prefix, opcode, second].map(byte => byte.toString(16))} at ${entry.toString(16)}, limit ${limit}`);
            if (limit > 10 && expected.completed && !direct.store.fetches.has(entry)) {
                whole.add(opcode);
                if (opcode === 0xff && (second & 0x38) === 0x18) whole.add('far call');
            }
            if (expected.error || !expected.completed) break;
        }
        compared++;
    }
    assert.equal(compared, cases.length);
    assert.deepEqual(bytes, copy);
    // Parity must not come from falling back for every form.
    assert.ok(whole.size > 120, `${whole.size} opcodes ran whole`);
    for (const opcode of [0x01, 0x03, 0x74, 0x83, 0x89, 0x8b, 0x8e, 0xa5, 0xa6, 0xab, 0xac, 0xae, 0xb8,
        0xc3, 0xc4, 0xca, 0xcb, 0xcd, 0xcf, 0xd1, 0xe2, 0xe8, 0xea, 0xec, 0xee, 0xf2, 0xf3, 0xf7, 0xfb, 0xff, 'far call']) {
        assert.ok(whole.has(opcode), opcode.toString(16));
    }
});

test('every planned form takes the cycles of the general path', () => {
    const random = generator(0x8086), bytes = new Uint8Array(0x100000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = random(256);
    const copy = bytes.slice();
    // RF sends one instruction to the general path, which clears it.
    const cycles = machine => {
        const list = [], {retired} = machine.cpu.snapshot();
        do {
            const {error, last, state, saved} = run(machine, 1, 0);
            if (error || !last) return {list, error, state: null};
            list.push(last);
            if (state.retired !== retired && saved) {
                saved.instruction.eflags &= ~RF;
                // A repeated string keeps the flags it started with.
                if (saved.instruction.repeatContext) saved.instruction.repeatContext.flags &= ~RF;
                return {list, error, state: saved.instruction};
            }
        } while (list.length < 40);
        return {list, error: null, state: null};
    };
    for (let pair = 0; pair < 0x10000; pair++) {
        const opcode = pair >>> 8, second = pair & 0xff, extension = (second >>> 3) & 7;
        // The planned INT asks the BIOS first, and planned far pointers are read
        // as one dword instead of two words.
        if (opcode === 0xcd || opcode === 0xc4 || opcode === 0xc5 || (opcode === 0xff && (extension === 3 || extension === 5))) continue;
        const program = [...PREFIXES[random(PREFIXES.length)], opcode, second];
        const {state, entry} = machine(random, {limit: random(8) ? 0xffff : random(0x10000)});
        for (const memory of [bytes, copy]) memory.set(program, entry);
        const planned = start(state, bytes, false);
        state.instruction.eflags |= RF;
        const general = start(state, copy, false);
        assert.deepEqual(cycles(planned), cycles(general),
            `${program.map(byte => byte.toString(16))} at ${entry.toString(16)}`);
    }
    assert.deepEqual(bytes, copy);
});

test('trace, resume, interrupts and short limits keep the cycle-by-cycle path', () => {
    const random = generator(0x132), bytes = new Uint8Array(0x100000).fill(0x40); // INC AX
    const attempt = (eflags, limit, interruptLevel, change = () => {}) => {
        const {state, entry} = machine(random, {eflags});
        change(state.instruction);
        const direct = start(state, bytes.slice(), true), separate = start(state, bytes.slice(), false);
        const result = run(direct, limit, interruptLevel);
        assert.deepEqual(result, run(separate, limit, interruptLevel));
        return {result, whole: result.completed > 0 && !direct.store.fetches.has(entry)};
    };
    assert.equal(attempt(2, 40, 0).whole, true);
    assert.equal(attempt(2, 40, 1).whole, true);
    assert.equal(attempt(IF | 2, 40, 0).whole, true);
    assert.equal(attempt(IF | 2, 40, 1).result.completed, 0);
    assert.equal(attempt(TF | 2, 40, 0).whole, false);
    assert.equal(attempt(2, 10, 0).whole, false);
    for (let limit = 1; limit < 40; limit++) attempt(2, limit, 0);
    // The generic path clears RF after one instruction.
    assert.equal(attempt(RF | CF | 2, 40, 0).whole, false);
    // A shadow covers one instruction, or the first step of a longer batch.
    const shadowed = state => { state.interruptShadow = state.nmiShadow = 1; };
    assert.equal(attempt(2, 40, 0, shadowed).whole, true);
    assert.equal(attempt(IF | 2, 40, 1, shadowed).result.completed, 1);
    assert.equal(attempt(2, 40, 0, state => { state.debugShadow = 1; }).whole, false);
    // The segment ends inside the bytes that are looked at.
    for (const limit of [0x100, 0x103, 0x106, 0x107]) {
        attempt(2, 40, 0, state => {
            state.eip = 0x100;
            state.segmentCaches[1] = {...state.segmentCaches[1], limit};
        });
    }
});

test('STI and a stack segment load hold interrupts off for one instruction', () => {
    const random = generator(0xfb), bytes = new Uint8Array(0x100000).fill(0x40); // INC AX
    // Each program, the interrupt flag before it, and its cycles before a pending interrupt.
    for (const [program, eflags, cycles] of [
        [[0xfb], 2, 2], [[0xfb, 0xfb], 2, 3], [[0xfb, 0xfa], 2, 40],
        [[0x8e, 0xd2], IF | 2, 0], [[0xfb, 0x8e, 0xd2], 2, 4], [[0x8e, 0xd2, 0xfb], 2, 4]
    ]) {
        const {state, entry} = machine(random, {eflags});
        bytes.set([...program, 0x40, 0x40, 0x40], entry);
        for (const level of [0, 1]) for (let limit = 1; limit <= 40; limit++) {
            const direct = start(state, bytes.slice(), true), separate = start(state, bytes.slice(), false);
            const result = run(direct, limit, level);
            assert.deepEqual(result, run(separate, limit, level), `${program} level ${level} limit ${limit}`);
            if (limit === 40) assert.equal(result.completed, level ? cycles : 40);
        }
        bytes.fill(0x40, entry, entry + 8);
    }
});

test('stores into the following instructions take effect at once', () => {
    const random = generator(0x5e1f), bytes = new Uint8Array(0x100000).fill(0x90);
    const {state} = machine(random, {eflags: 2});
    const {instruction} = state;
    Object.assign(instruction, {eip: 0x100, cs: 0x100, eax: 0});
    instruction.segmentCaches[1] = {...instruction.segmentCaches[1], base: 0x1000};
    // MOV BYTE CS:[0106h],40h turns the NOP that follows into INC AX.
    bytes.set([0x2e, 0xc6, 0x06, 0x06, 0x01, 0x40], 0x1100);
    const direct = start(state, bytes, true), separate = start(state, bytes.slice(), false);
    const result = run(direct, 40, 0);
    assert.deepEqual(result, run(separate, 40, 0));
    assert.equal(result.state.eax & 0xffff, 1);
});
