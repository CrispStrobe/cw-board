import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
    createI80386DXBootROM,
    createI80386DXMemoryBoard,
    createI80386DXNMIROM,
    createI80386DXTimerInterruptROM
} from '../src/experimental/i80386dx-memory-board.js';

function boot(options) {
    const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', ...options});
    board.stepPhase({reset: true});
    return board;
}

test('packed batches match reference phases and transactions through DMA, PIC and HLT', () => {
    const options = {dma: true, pic: true, pit: true, interrupts: true, rom: createI80386DXTimerInterruptROM()};
    const makeBoard = netBackend => {
        const board = boot({...options, netBackend});
        assert.ok(board.requestDMA({kind: 'memory-write', address: 0x503, width: 4, value: 0x12345678}));
        return board;
    };
    const batched = makeBoard('compiled');
    const trace = [];
    const reasons = new Set();
    for (let i = 0; i < 512; i++) {
        const result = batched.runUntilEvent(64);
        reasons.add(result.reason);
        if (result.transfer) trace.push(result.transfer);
        if (result.reason === 'halted') break;
    }
    for (const reason of ['bus', 'dma', 'irq', 'halted']) assert.ok(reasons.has(reason), reason);
    assert.ok(trace.some(t => t.kind === 'interrupt-acknowledge'));
    assert.equal(batched.snapshot().postByte, 0x86);

    const reference = makeBoard('reference');
    const expected = [];
    while (reference.snapshot().phases < batched.snapshot().phases) {
        const transfer = reference.stepPhase();
        if (transfer) expected.push(transfer);
    }
    assert.deepEqual(trace, expected);
    assert.deepEqual(batched.snapshot(), reference.snapshot());
    for (let lane = 0; lane < 4; lane++) {
        assert.deepEqual(batched.inspectMemory('ram' + lane), reference.inspectMemory('ram' + lane));
    }
});

test('batch stops before executing a breakpoint and honors held READY across the phase budget', () => {
    const rom = createI80386DXBootROM();
    rom.set([0xb0, 0x55, 0xe6, 0x80, 0xf4], 0x100);
    const board = boot({netBackend: 'compiled', rom});
    const held = board.runUntilEvent(16, {inputs: {holdReady: true}});
    assert.equal(held.reason, 'budget');
    assert.equal(held.state.cpu.retired, 0);
    const breakpoint = {cs: 0xf000, eip: 0x102};
    const hit = board.runUntilEvent(80, {stopOnBus: false, breakpoint});
    assert.equal(hit.reason, 'breakpoint');
    assert.equal(hit.state.cpu.eip, breakpoint.eip);
    assert.equal(hit.state.postWrites, 0);
    assert.deepEqual(board.runUntilEvent(1, {breakpoint}).state, hit.state);
    assert.equal(board.runPhases(64).postByte, 0x55);
});

test('byte port dispatch honors individual wired selects and the POST lane', () => {
    const rom = createI80386DXBootROM();
    rom.set([0xba, 0xff, 0x03, 0xb0, 0xa5, 0xee, 0xec, 0xe6, 0x80, 0xf4], 0x100);
    for (const rewired of [false, true]) {
        const board = boot({
            netBackend: 'compiled', rom, com1: true, pit: true, atDMA: true,
            editWires: wires => rewired ? wires.map(link => link.to === 'com1' && link.toTerminal === 'a31' ?
                {...link, from: 'inputs', fromTerminal: 'gnd'} : link) : wires
        });
        const done = board.runPhases(240);
        assert.equal(done.cpu.status, 'halted');
        assert.equal(done.postByte, 0xa5);
        assert.equal(done.postWrites, 1);
    }
});

test('compiled board checks an open, rewired or contended READY# before an acknowledgement', () => {
    for (const [wiring, code] of [['open', 'FLOATING'], ['grounded', 'READY_MISMATCH'], ['contended', 'CONTENTION']]) {
        const board = createI80386DXMemoryBoard({
            enabled: true, cpuPackage: 'pga132', netBackend: 'compiled',
            editWires: wires => {
                const ready = wires.find(link => link.from === 'control' && link.fromTerminal === 'ready_n' &&
                    link.to === 'cpu');
                assert.ok(ready);
                const ground = {...ready, from: 'inputs', fromTerminal: 'gnd'};
                if (wiring === 'contended') return [...wires, ground];
                const disconnected = wires.filter(link => link !== ready);
                return wiring === 'grounded' ? [...disconnected, ground] : disconnected;
            }
        });
        assert.throws(() => board.stepPhase({reset: true}), {code});
    }
});

test('extra PIC consumers see READY# release and CLK0 at their original sample boundary', () => {
    for (const [part, pin] of [['control', 'ready_n'], ['pit_clock', 'clk']]) {
        const board = boot({
            netBackend: 'compiled', pit: true, pic: true,
            editWires: wires => wires.map(link => link.to === 'pic' && link.toTerminal === 'ir1' ?
                {...link, from: part, fromTerminal: pin} : link)
        });
        let acknowledgements = 0;
        for (let phase = 0; phase < 48; phase++) {
            if (board.stepPhase()) acknowledgements++;
            const {pic, pit} = board.snapshot();
            // The PIC runs before READY# is asserted for the closing edge.
            assert.equal((pic.inputs >>> 1) & 1, pin === 'ready_n' ? 1 : pit.clock);
        }
        assert.ok(acknowledgements > 0);
    }
});

test('a halted batch returns on a wired NMI even when ordinary bus stops are disabled', () => {
    const board = boot({netBackend: 'compiled', rom: createI80386DXNMIROM(), nmi: true});
    const halted = board.runPhases(240);
    assert.equal(halted.cpu.status, 'halted');
    const wake = board.runUntilEvent(32, {stopOnBus: false, inputs: {nmiLevel: true}});
    assert.equal(wake.reason, 'irq');
    assert.equal(wake.state.phases, halted.phases + 1);
    assert.equal(wake.state.cpu.nmiPending, true);
    assert.equal(board.runPhases(240).cpu.lastVector, 2);
});
