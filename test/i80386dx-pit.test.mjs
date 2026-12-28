import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const control = 0x43;
const counter = 0x40;
const write = (port, byte) => [0xb0, byte, 0xe6, port];
const programCounter = (mode, count) => [...write(control, mode), ...write(counter, count)];
const timerROM = program => {
    const rom = createI80386DXBootROM();
    rom.set([...program, 0xf4], 0x100);
    return rom;
};
const createBoard = (netBackend, program, options) => createI80386DXMemoryBoard({
    enabled: true, cpuPackage: 'pga132', netBackend, pit: true, rom: timerROM(program), ...options
});

function clockToTransfer(board, kind, address, options) {
    for (let phase = 0; phase < 400; phase++) {
        const transfer = board.stepPhase(options);
        if (transfer?.kind === kind && transfer.address === address) return transfer;
    }
    assert.fail('386DX ROM did not reach the expected bus transfer');
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: 386DX programs mode 2 through the byte lanes and the OUT probe sees pulses`, () => {
        const board = createBoard(backend, programCounter(0x14, 4), {com1: true});
        board.stepPhase({reset: true});
        clockToTransfer(board, 'io-write', counter);
        const waveform = [];
        for (let phase = 0; phase < 72; phase++) {
            const previousTicks = board.snapshot().pit.ticks;
            board.stepPhase();
            const {ticks, out} = board.snapshot().pit;
            if (previousTicks !== ticks) waveform.push(out);
        }
        assert.equal(board.snapshot().cpu.status, 'halted');
        const firstLow = waveform.indexOf(0);
        assert.ok(firstLow >= 0);
        assert.deepEqual(waveform.slice(firstLow, firstLow + 5), [0, 1, 1, 1, 0]);
        board.stepPhase({reset: true});
        assert.deepEqual(board.snapshot().pit, {clock: 0, ticks: 0, out: 0});
    });

    test(`${backend}: mode 4 holds its strobe low for one clock and fires once`, () => {
        const board = createBoard(backend, programCounter(0x18, 40));
        board.stepPhase({reset: true});
        clockToTransfer(board, 'io-write', counter);
        const waveform = [];
        for (let phase = 0; phase < 800; phase++) {
            const {ticks} = board.snapshot().pit;
            board.stepPhase();
            if (board.snapshot().pit.ticks !== ticks) waveform.push(board.snapshot().pit.out);
        }
        assert.equal(waveform.indexOf(0), 39);
        assert.equal(waveform.filter(level => level === 0).length, 1);
    });

    test(`${backend}: a BCD count runs in decades`, () => {
        const board = createBoard(backend, programCounter(0x15, 0x12));
        board.stepPhase({reset: true});
        clockToTransfer(board, 'io-write', counter);
        const lows = [];
        for (let phase = 0; phase < 400; phase++) {
            const {ticks} = board.snapshot().pit;
            board.stepPhase();
            if (board.snapshot().pit.ticks !== ticks && !board.snapshot().pit.out) lows.push(ticks);
        }
        assert.ok(lows.length > 2);
        for (let i = 1; i < lows.length; i++) assert.equal(lows[i] - lows[i - 1], 12);
    });

    test(`${backend}: modes 6 and 7 are modes 2 and 3`, () => {
        const waveform = mode => {
            const board = createBoard(backend, programCounter(mode, 6)), levels = [];
            board.stepPhase({reset: true});
            clockToTransfer(board, 'io-write', counter);
            for (let phase = 0; phase < 200; phase++) {
                board.stepPhase();
                levels.push(board.snapshot().pit.out);
            }
            return levels.join('');
        };
        const [pulses, square] = [waveform(0x14), waveform(0x16)];
        assert.notEqual(pulses, square);
        assert.match(square, /0(1{24}0{24})+/);
        assert.deepEqual([waveform(0x1c), waveform(0x1e)], [pulses, square]);
    });

    test(`${backend}: nothing answers a read of the control register`, () => {
        // in al,43h; out 80h,al
        const read = [0xb0, 0, 0xe4, control, 0xe6, 0x80];
        const strict = createBoard(backend, read);
        strict.stepPhase({reset: true});
        assert.throws(() => strict.runPhases(240), /UNSUPPORTED_PIT_PORT/);
        for (const budget of [1, 240]) {
            const board = createBoard(backend, read, {openBus: true});
            board.stepPhase({reset: true});
            while (board.snapshot().cpu.status !== 'halted') board.runPhases(budget);
            assert.equal(board.snapshot().postByte, 0xff);
        }
    });

    test(`${backend}: the read-back of another counter are refused`, () => {
        for (const mode of [0xc4, 0xc8, 0xc3]) {
            const board = createBoard(backend, write(control, mode));
            board.stepPhase({reset: true});
            assert.throws(() => board.runPhases(240), /UNSUPPORTED_PIT_PORT/);
        }
    });

    test(`${backend}: a latched count reaches POST through ordinary IN and OUT instructions`, () => {
        const board = createBoard(backend, [
            ...programCounter(0x10, 0xff), ...write(control, 0),
            0xe4, counter, 0xe6, 0x80 // IN AL,40h; OUT 80h,AL
        ]);
        board.stepPhase({reset: true});
        clockToTransfer(board, 'io-write', counter);
        const startedAt = board.snapshot().pit.ticks;
        clockToTransfer(board, 'io-write', control);
        const elapsed = board.snapshot().pit.ticks - startedAt;
        const input = clockToTransfer(board, 'io-read', counter);
        assert.ok(elapsed > 0);
        assert.equal(input.value, 255 - elapsed);
        clockToTransfer(board, 'io-write', 0x80);
        assert.equal(board.snapshot().postByte, input.value);
    });

    test(`${backend}: a held OUT cannot change the PIT until READY# acknowledges it`, () => {
        const board = createBoard(backend, programCounter(0x14, 4));
        board.stepPhase({reset: true});
        clockToTransfer(board, 'code-read', 0xf0103);
        for (let phase = 0; phase < 24; phase++) {
            assert.equal(board.stepPhase({holdReady: true}), null);
            assert.equal(board.snapshot().pit.out, 0);
        }
        assert.ok(board.snapshot().pit.ticks > 0);
        const output = clockToTransfer(board, 'io-write', control);
        assert.ok(output.waits > 0);
        assert.equal(board.snapshot().pit.out, 1);
    });

    test(`${backend}: moving CLK0 to ground prevents countdown while the CPU executes`, () => {
        const board = createBoard(backend, [...programCounter(0x10, 4), 0xe4, counter, 0xe6, 0x80], {
            editWires: wires => wires.map(link => link.to !== 'pit' || link.toTerminal !== 'clk0' ? link : {
                ...link, from: 'inputs', fromTerminal: 'gnd'
            })
        });
        board.stepPhase({reset: true});
        assert.equal(board.runPhases(240).cpu.status, 'halted');
        assert.equal(board.snapshot().postByte, 4);
        assert.deepEqual(board.snapshot().pit, {clock: 0, ticks: 0, out: 0});
    });

    test(`${backend}: grounding GATE0 pauses the count while the clock keeps running`, () => {
        const board = createBoard(backend, [...programCounter(0x10, 4), 0xe4, counter, 0xe6, 0x80], {
            editWires: wires => wires.map(link => link.to !== 'pit' || link.toTerminal !== 'gate0' ? link : {
                ...link, fromTerminal: 'gnd'
            })
        });
        board.stepPhase({reset: true});
        assert.equal(board.runPhases(240).cpu.status, 'halted');
        assert.equal(board.snapshot().postByte, 4);
        assert.ok(board.snapshot().pit.ticks > 4);
        assert.equal(board.snapshot().pit.out, 0);
    });

    test(`${backend}: removing CLK0 faults at the timer input`, () => {
        const board = createBoard(backend, [], {
            editWires: wires => wires.filter(link => link.to !== 'pit' || link.toTerminal !== 'clk0')
        });
        assert.throws(() => board.stepPhase({reset: true}), /FLOATING: pit\.clk0/);
    });

    test(`${backend}: a second CLK0 driver still faults when the divider goes high`, () => {
        const board = createBoard(backend, [], {
            editWires: wires => [...wires, {
                from: 'inputs', fromTerminal: 'gnd', to: 'pit', toTerminal: 'clk0'
            }]
        });
        board.stepPhase({reset: true});
        assert.throws(() => board.runPhases(240), /CONTENTION: pit\.clk0/);
    });

    test(`${backend}: an independent PIC reset is checked even when the PIT reset is wired`, () => {
        const board = createBoard(backend, [], {
            pic: true,
            editWires: wires => wires.filter(link => link.to !== 'pic' || link.toTerminal !== 'reset')
        });
        assert.throws(() => board.stepPhase({reset: true}), /FLOATING: pic\.reset/);
    });

    test(`${backend}: contention appears when the held PIT output first changes`, () => {
        const board = createBoard(backend, programCounter(0x14, 4), {
            pic: true,
            editWires: wires => [...wires, {
                from: 'inputs', fromTerminal: 'gnd', to: 'pic', toTerminal: 'ir0'
            }]
        });
        board.stepPhase({reset: true});
        clockToTransfer(board, 'code-read', 0xf0103);
        assert.equal(board.snapshot().pit.out, 0);
        assert.throws(() => board.runPhases(240), /CONTENTION: pic\.ir0/);
    });

    test(`${backend}: rewired PIT select still detects overlap with SRAM`, () => {
        const board = createBoard(backend, [0xb0, 0x3c, 0xa2, 0x40, 0x00], {
            com1: true,
            editWires: wires => wires.map(link => link.to !== 'pit' || link.toTerminal !== 'm_io' ? link : {
                ...link, from: 'inputs', fromTerminal: 'gnd'
            })
        });
        board.stepPhase({reset: true});
        assert.throws(() => board.runPhases(240), /IO_SELECT_OVERLAP: pit/);
        assert.equal(board.inspectMemory('ram0').bytes[0x40 >>> 2], 0);
    });

    test(`${backend}: selecting another counter faults before it changes the wired output`, () => {
        const board = createBoard(backend, write(control, 0x54));
        board.stepPhase({reset: true});
        assert.throws(() => board.runPhases(240), /UNSUPPORTED_PIT_PORT/);
        assert.equal(board.snapshot().pit.out, 0);
    });

    test(`${backend}: removing control-port lane D24 faults before the PIT changes output`, () => {
        const board = createBoard(backend, programCounter(0x14, 4), {
            editWires: wires => wires.filter(link => link.to !== 'pit' || link.toTerminal !== 'd24')
        });
        board.stepPhase({reset: true});
        assert.throws(() => board.runPhases(240), /FLOATING: pit\.d24/);
        assert.equal(board.snapshot().pit.out, 0);
    });

    test(`${backend}: rewiring the probe reports the solved level instead of the PIT's internal OUT`, () => {
        const board = createBoard(backend, programCounter(0x14, 4), {
            editWires: wires => wires.map(link => link.to !== 'pit_probe' ? link : {
                ...link, from: 'inputs', fromTerminal: 'gnd'
            })
        });
        board.stepPhase({reset: true});
        clockToTransfer(board, 'io-write', control);
        assert.equal(board.snapshot().pit.out, 0);
    });
}
