import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const PHASES_PER_TICK = 8;
const HALF_PERIOD = 20;
const out = (port, byte) => [0xb0, byte, 0xe6, port];
const tone = [...out(0x43, 0xb6), ...out(0x42, 2 * HALF_PERIOD), ...out(0x42, 0)];
const enable = [0xe4, 0x61, 0x0c, 0x03, 0xe6, 0x61];  // IN AL,61h; OR AL,3; OUT 61h,AL
const disable = [0xe4, 0x61, 0x24, 0xfc, 0xe6, 0x61]; // IN AL,61h; AND AL,FCh; OUT 61h,AL
const pause = [0xb9, 0x00, 0x01, 0xe2, 0xfe];         // MOV CX,256; LOOP $
const beep = [...tone, ...enable, ...pause, ...disable, 0xe4, 0x61, 0xe6, 0x80];

const speakerROM = program => {
    const rom = createI80386DXBootROM();
    rom.set([...program, 0xf4], 0x100);
    return rom;
};

function createBoard(netBackend, program, options) {
    const edges = [];
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, pit: true, speaker: true, rom: speakerROM(program),
        onSpeaker: (level, phase) => edges.push([level, phase]), ...options
    });
    if (!options?.checkpoint) board.stepPhase({reset: true});
    return {board, edges};
}

function run(board, budget = 37) {
    let state = board.snapshot();
    while (state.cpu.status !== 'halted') {
        assert.ok(state.phases < 20000, 'the program did not end');
        state = board.runPhases(budget);
    }
    return state;
}

const rewire = (part, pin, source) => wires => wires.map(link => link.to !== part || link.toTerminal !== pin ? link :
    {...link, from: 'inputs', fromTerminal: source});

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: counter 2 sounds the speaker while port B enables it`, () => {
        const {board, edges} = createBoard(backend, beep);
        const state = run(board);
        assert.ok(edges.length > 6);
        assert.deepEqual(edges.map(([level]) => level), edges.map((_, index) => Number(index % 2 === 0)));
        // The first pulse starts with the enable and the last may be cut short by it.
        for (let i = 2; i < edges.length - 1; i++) {
            assert.equal(edges[i][1] - edges[i - 1][1], HALF_PERIOD * PHASES_PER_TICK);
        }
        assert.deepEqual(state.speaker, {gate: 0, data: 0, level: 0, edges: edges.length});
        // The falling gate leaves OUT2 high, and port B reads it back.
        assert.equal(state.postByte, 0x20);
        board.stepPhase({reset: true});
        assert.deepEqual(board.snapshot().speaker, {gate: 0, data: 0, level: 0, edges: edges.length});
    });

    test(`${backend}: a program waits for counter 2 by polling OUT2`, () => {
        const {board, edges} = createBoard(backend, [
            0xb0, 0x01, 0xe6, 0x61,                        // Gate on, speaker off
            ...out(0x43, 0x90), ...out(0x42, 100),         // Mode 0, 100 clocks
            0xe4, 0x61, 0xa8, 0x20, 0x74, 0xfa,            // Until bit 5 rises
            0xe6, 0x80
        ]);
        const state = run(board);
        assert.equal(state.postByte, 0x21);
        assert.ok(state.pit.ticks > 100);
        assert.deepEqual(edges, []);
    });

    test(`${backend}: the speaker follows its wires`, () => {
        const silent = createBoard(backend, beep, {editWires: rewire('pit', 'gate2', 'gnd')});
        run(silent.board);
        // OUT2 stays high, so only the enable moves the cone.
        assert.deepEqual(silent.edges.map(([level]) => level), [1, 0]);

        const stopped = createBoard(backend, beep, {editWires: rewire('pit', 'clk2', 'gnd')});
        run(stopped.board);
        assert.deepEqual(stopped.edges.map(([level]) => level), [1, 0]);

        const loud = createBoard(backend, [...tone, ...out(0x61, 1), ...pause],
            {editWires: rewire('speaker', 'speaker_data', 'vcc')});
        run(loud.board);
        assert.ok(loud.edges.length > 6);

        const open = createBoard(backend, beep, {
            editWires: wires => wires.filter(link => link.to !== 'pit' || link.toTerminal !== 'gate2')
        });
        assert.throws(() => run(open.board), /FLOATING: pit\.gate2/);
    });

    test(`${backend}: counter 1 and a board without the speaker still refuse`, () => {
        for (const control of [0x54, 0xc4]) {
            assert.throws(() => run(createBoard(backend, out(0x43, control)).board), /UNSUPPORTED_PIT_PORT/);
        }
        const plain = {speaker: false, onSpeaker: undefined};
        assert.throws(() => run(createBoard(backend, tone, plain).board), /UNSUPPORTED_PIT_PORT/);
        assert.throws(() => run(createBoard(backend, out(0x61, 3), plain).board), /UNMAPPED_CYCLE/);
    });
}

test('port B triggers counter 2 in modes 1 and 5', () => {
    for (const backend of ['reference', 'compiled']) {
        const arm = mode => [...out(0x43, mode), ...out(0x42, 60), ...out(0x61, 2)];
        const waiting = createBoard(backend, [...arm(0x92), ...pause]);
        run(waiting.board);
        // The one-shot does not start without an edge on GATE2.
        assert.deepEqual(waiting.edges.map(([level]) => level), [1]);

        const shot = createBoard(backend, [...arm(0x92), ...out(0x61, 3), ...pause, ...out(0x61, 2), ...pause]);
        run(shot.board);
        assert.deepEqual(shot.edges.map(([level]) => level), [1, 0, 1]);
        // The trigger lands between two clocks, so the first one is cut short.
        assert.equal(Math.ceil((shot.edges[2][1] - shot.edges[1][1]) / PHASES_PER_TICK), 60);

        const strobe = createBoard(backend, [...arm(0x9a), ...out(0x61, 3), ...pause, ...out(0x61, 2), ...out(0x61, 3), ...pause]);
        run(strobe.board);
        assert.deepEqual(strobe.edges.map(([level]) => level), [1, 0, 1, 0, 1]);
        for (const i of [2, 4]) assert.equal(strobe.edges[i][1] - strobe.edges[i - 1][1], PHASES_PER_TICK);
    }
});

test('the read-back command returns the status and count of counter 2', () => {
    for (const backend of ['reference', 'compiled']) {
        const {board} = createBoard(backend, [
            ...out(0x43, 0x90), ...out(0x42, 100),         // Mode 0, 100 clocks, gate off
            ...out(0x43, 0xc8), 0xe4, 0x42, 0x88, 0xc4,    // Latch both; MOV AH,status
            0xe4, 0x42, 0x04, 0x05, 0xe6, 0x80,            // Count + 5 to POST
            0x88, 0xe0, 0xe6, 0x80
        ]);
        const posts = [];
        while (board.snapshot().cpu.status !== 'halted') {
            const transfer = board.stepPhase();
            if (transfer?.kind === 'io-write' && transfer.address === 0x80) posts.push(board.snapshot().postByte);
        }
        assert.deepEqual(posts, [105, 0x10]);
    }
});

test('batches of every length give the clock-stepped waveform', () => {
    for (const hardware of [{}, {pic: true}, {pic: true, com1: true, dma: true}]) {
        const stepped = createBoard('reference', beep, hardware);
        const expected = run(stepped.board, 1);
        for (const budget of [1, 7, 64, 5000]) {
            const {board, edges} = createBoard('compiled', beep, hardware);
            const state = run(board, budget);
            // The last batch may stay in HLT for its remaining clocks.
            assert.deepEqual(edges, stepped.edges);
            assert.deepEqual(state, expected);
        }
    }
});

test('batches run across the edges of counter 2 in every mode', () => {
    const latch = [...out(0x43, 0x80), 0xe4, 0x42, 0xe6, 0x80];
    const portB = [0xe4, 0x61, 0xe6, 0x80];
    for (const [control, count] of [
        [0xb6, 2], [0xb6, 3], [0xb6, 9], [0xb6, 40], [0xb6, 0x1234], [0xb7, 0x15], [0xb7, 0x20],
        [0xb4, 2], [0xb4, 5], [0xb5, 0x12], [0xb0, 30], [0xb2, 30], [0xb8, 30], [0xba, 30]
    ]) {
        const program = [
            ...out(0x43, control), ...out(0x42, count & 0xff), ...out(0x42, count >> 8),
            ...out(0x61, 1), ...pause, ...latch, ...portB,  // Counting without a sound
            ...out(0x61, 3), ...pause, ...latch, ...portB,
            ...out(0x42, 11), ...out(0x42, 0), ...pause,    // A new count while it sounds
            ...out(0x61, 2), ...pause, ...portB,            // The gate stops it, or not
            ...out(0x61, 3), ...pause, ...latch, ...portB
        ];
        for (const hardware of [{}, {pic: true, com1: true, dma: true, refreshTimer: true}]) {
            const name = `${control.toString(16)} ${count}`;
            const stepped = createBoard('reference', program, hardware);
            const expected = run(stepped.board, 1);
            for (const budget of [7, 5000]) {
                const {board, edges} = createBoard('compiled', program, hardware);
                assert.deepEqual(run(board, budget), expected, name);
                assert.deepEqual(edges, stepped.edges, name);
            }
        }
    }
});

test('a checkpoint between deferred edges holds their levels', () => {
    const program = [...out(0x43, 0xb6), ...out(0x42, 6), ...out(0x42, 0), ...enable, ...pause, ...pause, ...pause, ...pause, ...disable];
    const whole = createBoard('compiled', program), expected = run(whole.board);
    const {board, edges} = createBoard('compiled', program);
    let checks = 0;
    while (board.snapshot().phases < expected.phases - 1000) {
        board.runPhases(701);
        while (!board.canCheckpoint()) board.stepPhase();
        const single = createBoard('compiled', program).board;
        while (single.snapshot().phases < board.snapshot().phases) single.stepPhase();
        const checkpoint = board.saveCheckpoint(), before = edges.length;
        assert.deepEqual(new Map(checkpoint.drives), new Map(single.saveCheckpoint().drives));
        const rest = createBoard('compiled', program, {checkpoint});
        assert.deepEqual(run(rest.board), expected);
        assert.deepEqual([...edges.slice(0, before), ...rest.edges], whole.edges);
        checks++;
    }
    assert.ok(checks > 5);
});

test('a checkpoint during the beep continues it', () => {
    const whole = createBoard('compiled', beep);
    const expected = run(whole.board);
    const first = createBoard('compiled', beep);
    while (first.edges.length < 5 || !first.board.canCheckpoint()) {
        assert.notEqual(first.board.snapshot().cpu.status, 'halted');
        first.board.stepPhase();
    }
    const rest = createBoard('compiled', beep, {checkpoint: first.board.saveCheckpoint()});
    assert.deepEqual(run(rest.board), expected);
    assert.deepEqual([...first.edges, ...rest.edges], whole.edges);
});

test('a drawn speaker sounds like the stock one', () => {
    const {board: stock, edges} = createBoard('compiled', beep);
    const expected = run(stock), drawnEdges = [];
    const {board, options} = createI80386DXCircuitBoard(draw386Board({pit: true, speaker: true}).document,
        {rom: speakerROM(beep), onSpeaker: (level, phase) => drawnEdges.push([level, phase])});
    assert.equal(options.speaker, true);
    board.stepPhase({reset: true});
    assert.deepEqual(run(board), expected);
    assert.deepEqual(drawnEdges, edges);
});

const refreshing = {refreshTimer: true};
const REFRESH_COUNT = 18;
const refreshClock = [...out(0x43, 0x54), ...out(0x41, REFRESH_COUNT)];
// The delay loop of an AT BIOS: CX changes of port B bit 4, with one POST at each end.
const waitForRefresh = count => [
    0xb9, count, 0x00, 0xb0, 0x01, 0xe6, 0x80,
    0xe4, 0x61, 0x24, 0x10, 0x38, 0xe0, 0x74, 0xf8,    // IN AL,61h; AND AL,10h; CMP AL,AH; JE
    0x88, 0xc4, 0xe2, 0xf4,                            // MOV AH,AL; LOOP
    0xb0, 0x02, 0xe6, 0x80
];
const postPhases = board => {
    const posts = [];
    while (board.snapshot().cpu.status !== 'halted') {
        const transfer = board.stepPhase();
        if (transfer?.kind === 'io-write' && transfer.address === 0x80) posts.push(board.snapshot().phases);
    }
    return posts;
};

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: port B shows every pulse of counter 1`, () => {
        const spans = [10, 30].map(count => {
            const [start, end] = postPhases(createBoard(backend, [...refreshClock, ...waitForRefresh(count)], refreshing).board);
            return end - start;
        });
        assert.ok(Math.abs(spans[1] - spans[0] - 20 * REFRESH_COUNT * PHASES_PER_TICK) <= 40, `${spans}`);
    });

    test(`${backend}: the refresh toggle follows its wires`, () => {
        const program = [...refreshClock, ...pause, ...pause, 0xe4, 0x61, 0xe6, 0x80];
        const levels = options => {
            const {board} = createBoard(backend, program, {...refreshing, ...options}), seen = [];
            while (board.snapshot().cpu.status !== 'halted') {
                board.stepPhase();
                const {refresh} = board.snapshot().speaker;
                if (refresh !== seen.at(-1)) seen.push(refresh);
            }
            return {seen, state: board.snapshot()};
        };
        const {seen, state} = levels();
        assert.ok(seen.length > 20);
        assert.equal(state.postByte & 0x10, state.speaker.refresh << 4);
        // OUT1 rises once with the control word, then stays high.
        for (const pin of ['clk1', 'gate1']) assert.deepEqual(levels({editWires: rewire('pit', pin, 'gnd')}).seen, [0, 1], pin);
        assert.deepEqual(levels({editWires: rewire('refresh_toggle', 'clk', 'gnd')}).seen, [0]);
        assert.equal(levels({editWires: rewire('port_b', 'refresh', 'vcc')}).state.postByte & 0x10, 0x10);
        const open = {editWires: wires => wires.filter(link => link.to !== 'port_b' || link.toTerminal !== 'refresh')};
        assert.throws(() => levels(open), /FLOATING: port_b\.refresh/);
    });
}

test('batches and checkpoints keep the refresh toggle', () => {
    // Odd counts, mode 3 and a new count in between, with pauses for long batches.
    const program = [...refreshClock, ...tone, ...enable, ...pause, 0xe4, 0x61, 0xe6, 0x80, ...pause, ...out(0x41, 7), ...pause,
        ...waitForRefresh(5), ...out(0x43, 0x56), ...out(0x41, 9), ...pause, ...pause, ...waitForRefresh(4), ...pause];
    for (const hardware of [{}, {pic: true, com1: true, dma: true}]) {
        const options = {...refreshing, ...hardware};
        const stepped = createBoard('reference', program, options);
        const expected = run(stepped.board, 1);
        for (const budget of [1, 7, 333, 5000]) {
            const {board, edges} = createBoard('compiled', program, options);
            assert.deepEqual(run(board, budget), expected);
            assert.deepEqual(edges, stepped.edges);
        }
        const board = createBoard('compiled', program, options).board;
        let checks = 0;
        while (board.snapshot().phases < expected.phases - 1000) {
            board.runPhases(701);
            while (!board.canCheckpoint()) board.stepPhase();
            const single = createBoard('compiled', program, options).board;
            while (single.snapshot().phases < board.snapshot().phases) single.stepPhase();
            const checkpoint = board.saveCheckpoint();
            assert.deepEqual(new Map(checkpoint.drives), new Map(single.saveCheckpoint().drives));
            assert.deepEqual(run(createBoard('compiled', program, {...options, checkpoint}).board), expected);
            checks++;
        }
        assert.ok(checks > 5);
    }
});

test('a drawn refresh toggle works like the stock one', () => {
    const program = [...refreshClock, ...waitForRefresh(9)];
    const expected = run(createBoard('compiled', program, refreshing).board);
    const {board, options} = createI80386DXCircuitBoard(draw386Board({pit: true, speaker: true, ...refreshing}).document, {rom: speakerROM(program)});
    assert.equal(options.refreshTimer, true);
    board.stepPhase({reset: true});
    assert.deepEqual(run(board), expected);
});

test('the refresh toggle needs port B', () => {
    const create = options => () => createI80386DXMemoryBoard({enabled: true, pit: true, ...options});
    assert.throws(create({refreshTimer: true}), /refreshTimer requires the speaker/);
    assert.throws(create({speaker: true, refreshTimer: 1}), /refreshTimer/);
});

test('the speaker needs the JavaScript timer', () => {
    const create = options => () => createI80386DXMemoryBoard({enabled: true, ...options});
    assert.throws(create({speaker: true}), /timer/);
    assert.throws(create({speaker: 1, pit: true}), /speaker/);
    assert.throws(create({pit: true, onSpeaker() {}}), /speaker/);
});
