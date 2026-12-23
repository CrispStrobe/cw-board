import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bitPins, readBits} from '../src/experimental/digital-circuit.js';
import {I80386DXBus} from '../src/experimental/i80386dx-bus.js';
import {createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const ADDRESS = bitPins('a', 32).slice(2);
const IDLE = {reset: 0, ready_n: 1, bs16_n: 1, na_n: 1, hold: 0};

/** Step whole bus states and note what each one puts on the pins. */
function fixture(...requests) {
    const queue = [...requests];
    // The rest of the queue is pending inside the processor.
    let pending = () => queue[0] ?? null;
    const bus = new I80386DXBus({enabled: true, hold: true, nextCycle: () => pending()});
    let inputs = {...IDLE}, started = false;
    const read = pin => inputs[pin] ?? 0;
    const phase = values => {
        inputs = {...IDLE, ...values};
        if (bus.pipelinedCycle) queue.shift();
        else if (started && bus.canSubmit && !inputs.reset && !inputs.hold && queue.length) {
            if (bus.locked && !queue[0].locked) bus.releaseLock();
            bus.submit(queue.shift());
        }
        const drive = bus.beginPhase(read);
        return {drive, receipt: bus.endPhase(read)};
    };
    phase({reset: 1});
    phase();
    phase();
    started = true;
    const state = (values = {}) => {
        const first = phase(values), second = phase(values);
        assert.equal(first.receipt, null);
        const {drive, receipt} = second;
        assert.equal(first.drive.ads_n, drive.ads_n);
        return {
            ads: drive.ads_n === 0, lock: drive.lock_n === 0, hlda: drive.hlda,
            address: drive.hlda || drive.a2 === 'Z' ? null : readBits(ADDRESS, pin => drive[pin]) * 4,
            write: drive.w_r, data: drive.d0 === 'Z' ? null : readBits(bitPins('d', 32), pin => drive[pin]),
            receipt
        };
    };
    return {bus, state, phase, hide: () => { pending = () => null; }, show: () => { pending = () => queue[0] ?? null; }};
}

const read = (address, extra) => ({kind: 'memory-read', address, width: 4, ...extra});
const NA = {na_n: 0}, READY = {ready_n: 0}, BOTH = {na_n: 0, ready_n: 0};

test('T1 T2 T2P starts pipelining and T1P T2P keeps it at two states per cycle', () => {
    const {state} = fixture(read(0x1000), read(0x2000), read(0x3000));
    const trace = [state(NA), state(NA), state(BOTH), state(NA), state(BOTH), state(NA), state(BOTH), state()];
    assert.deepEqual(trace.map(({ads, address}) => [ads, address]), [
        [true, 0x1000], [false, 0x1000], [true, 0x2000],
        [false, 0x2000], [true, 0x3000],
        [false, 0x3000], [false, 0x3000], // T2i: nothing is pending
        [false, null]
    ]);
    assert.deepEqual(trace.map(({receipt}) => receipt && [receipt.address, receipt.waits, receipt.pipelined]), [
        null, null, [0x1000, 1, false], null, [0x2000, 0, true], null, [0x3000, 0, true], null
    ]);
});

test('READY# in the first T2 ends the cycle before the next address is out', () => {
    const {state} = fixture(read(0x1000), read(0x2000));
    state(NA);
    assert.equal(state(BOTH).receipt.address, 0x1000);
    const next = state();
    assert.deepEqual([next.ads, next.address], [true, 0x2000]);
    assert.equal(state(READY).receipt.pipelined, false);
});

test('one NA# sample lasts for the cycle and a late request leaves T2i for T2P', () => {
    const f = fixture(read(0x1000), read(0x2000));
    f.hide();
    f.state();
    f.state(NA);
    assert.deepEqual([f.state(), f.state()].map(({ads}) => ads), [false, false]);
    f.show();
    f.state();
    const early = f.state();
    assert.deepEqual([early.ads, early.address], [true, 0x2000]);
    assert.equal(f.state(READY).receipt.waits, 5);
    assert.equal(f.state().address, 0x2000);
    assert.equal(f.state(READY).receipt.pipelined, true);
});

test('NA# does nothing in T1 of a non-pipelined cycle', () => {
    const {state} = fixture(read(0x1000), read(0x2000));
    state(NA);
    state();
    assert.equal(state(READY).address, 0x1000);
});

test('write data stays with its cycle while the next address is out', () => {
    const {state, phase} = fixture({kind: 'memory-write', address: 0x1000, width: 4, value: 0x12345678},
        {kind: 'memory-write', address: 0x2000, width: 4, value: 0x89abcdef});
    state();
    state(NA);
    const early = state(READY);
    assert.deepEqual([early.address, early.data], [0x2000, 0x12345678]);
    const word = drive => readBits(bitPins('d', 32), pin => drive[pin]);
    assert.equal(word(phase().drive), 0x12345678); // Held through phase one.
    assert.equal(word(phase().drive), 0x89abcdef);
});

test('BS16# has priority over NA#, and may not follow it', () => {
    const {state} = fixture(read(0x1000), read(0x2000));
    const narrow = {bs16_n: 0, na_n: 0};
    state(narrow);
    state(narrow);
    assert.equal(state({...narrow, ready_n: 0}).receipt, null);
    const upper = state(narrow);
    assert.deepEqual([upper.ads, upper.address], [true, 0x1000]);
    assert.equal(state({...narrow, ready_n: 0}).receipt.address, 0x1000);

    const late = fixture(read(0x1000), read(0x2000));
    late.state();
    late.state(NA);
    assert.throws(() => late.state({bs16_n: 0, ready_n: 0}), /BUS_SIZE_MISMATCH/);
});

test('LOCK# begins with the pipelined cycle and is never dropped early', () => {
    const locked = {locked: true};
    const {state} = fixture(read(0x1000), read(0x2000, locked), read(0x3000, locked), read(0x4000));
    state();
    state(NA);
    const first = state(READY);
    assert.deepEqual([first.address, first.lock], [0x2000, false]);
    assert.equal(state(NA).lock, true);
    const second = state(READY);
    assert.deepEqual([second.address, second.lock], [0x3000, true]);
    state(NA);
    const last = state(BOTH);
    assert.deepEqual([last.ads, last.address, last.lock], [false, 0x3000, true]);
    const after = state();
    assert.deepEqual([after.ads, after.address, after.lock], [true, 0x4000, false]);
});

test('HOLD waits for the cycle whose address is already out', () => {
    const {state} = fixture(read(0x1000), read(0x2000), read(0x3000));
    state();
    state(NA);
    const hold = {hold: 1};
    state({...hold, ready_n: 0});
    assert.equal(state(hold).hlda, 0);
    assert.equal(state({...hold, ready_n: 0}).receipt.address, 0x2000);
    assert.equal(state(hold).hlda, 1);
    state();
    assert.equal(state().address, 0x3000);
});

test('RESET drops an address which is already out', () => {
    const {state, phase, bus} = fixture(read(0x1000), read(0x2000));
    state();
    state(NA);
    assert.equal(phase().drive.ads_n, 0);
    phase({reset: 1});
    assert.equal(bus.pipelinedCycle, null);
    phase();
    phase();
    assert.deepEqual([state().ads, state(READY).receipt.pipelined], [true, false]);
});

function run(options, held = () => false) {
    const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', ...options});
    board.stepPhase({reset: true});
    const receipts = [];
    for (let phase = 0; phase < 1500 && board.snapshot().cpu.status !== 'halted'; phase++) {
        const receipt = board.stepPhase({holdReady: held(phase)});
        if (receipt) receipts.push(receipt);
    }
    return {board, receipts, state: board.snapshot()};
}

test('the board keeps its transfers, and early addresses save the wait state', () => {
    const plain = run({netBackend: 'reference'});
    const reference = run({netBackend: 'reference', pipelining: true});
    const compiled = run({netBackend: 'compiled', pipelining: true});
    assert.deepEqual(compiled.receipts, reference.receipts);
    assert.deepEqual(compiled.state, reference.state);
    const transfers = ({receipts}) => receipts.map(({kind, address, width, value}) => ({kind, address, width, value}));
    assert.deepEqual(transfers(reference), transfers(plain));
    assert.equal(reference.state.cpu.eax, plain.state.cpu.eax);
    const early = reference.receipts.filter(({pipelined}) => pipelined);
    assert.ok(early.length > 10, String(early.length));
    for (const {pipelined, waits} of reference.receipts) assert.equal(waits, pipelined ? 0 : 1);
});

test('added wait states change neither the pipelined transfers nor their order', () => {
    const free = run({netBackend: 'compiled', pipelining: true});
    const held = phase => phase % 11 < 6;
    const slow = run({netBackend: 'compiled', pipelining: true}, held);
    assert.deepEqual(slow.receipts.map(({waits, ...rest}) => rest), free.receipts.map(({waits, ...rest}) => rest));
    assert.ok(slow.state.phases > free.state.phases);
    assert.deepEqual(slow, {...slow, state: run({netBackend: 'reference', pipelining: true}, held).state});
});

test('without its latch wire the decoder loses the address', () => {
    const editWires = wires => wires.filter(({from, fromTerminal}) => from !== 'latch' || fromTerminal !== 'a16_q');
    assert.throws(() => run({netBackend: 'compiled', pipelining: true, editWires}), /FLOATING|UNKNOWN/);
});

test('a cut NA# wire faults, and NA# tied high gives the same transfers with every wait state', () => {
    const isNA = ({from, fromTerminal}) => from === 'control' && fromTerminal === 'na_n';
    const cut = wires => wires.filter(link => !isNA(link));
    assert.throws(() => run({netBackend: 'compiled', pipelining: true, editWires: cut}), /FLOATING/);
    const high = wires => wires.map(link => isNA(link) ? {...link, from: 'inputs', fromTerminal: 'vcc'} : link);
    const {receipts} = run({netBackend: 'compiled', pipelining: true, editWires: high});
    assert.ok(receipts.every(({pipelined, waits}) => !pipelined && waits === 1));
});
