import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {RTC_FIRST_SECOND, RTC_PHASES_PER_SECOND, Wired386DXRTC} from '../src/experimental/i80386dx-rtc.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const START = Date.UTC(2026, 11, 24, 23, 59, 58) / 1000;
const post = [0xe6, 0x80];
const select = register => [0xb0, register, 0xe6, 0x70];
const read = register => [...select(register), 0xe4, 0x71];
const write = (register, value) => [...select(register), 0xb0, value, 0xe6, 0x71];

function createBoard(netBackend, program, options) {
    const rom = createI80386DXBootROM();
    rom.set([...program, 0xf4], 0x100);
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, rtc: true, rtcSeconds: START, rom, ...options
    });
    if (!options?.checkpoint) board.stepPhase({reset: true});
    return board;
}

function run(board, budget = 37, limit = 60000) {
    let state = board.snapshot();
    const end = state.phases + limit;
    while (state.cpu.status !== 'halted') {
        assert.ok(state.phases < end, 'the program did not end');
        state = board.runPhases(budget);
    }
    return state;
}

const finish = (netBackend, program, options) => run(createBoard(netBackend, program, options)).postByte;

function bootFloppy(netBackend, program, options) {
    const floppyImage = new Uint8Array(512);
    floppyImage.set(assembleRaw(program, 0x7c00));
    floppyImage.set([0x55, 0xaa], 0x1fe);
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, floppy: true, floppyBIOS: true, atDMA: true, pic: true,
        interrupts: true, floppyImage, floppyGeometry: {cylinders: 1, heads: 1, sectors: 1, bytesPerSector: 512},
        rtc: true, rtcSeconds: START, ...options
    });
    board.stepPhase({reset: true});
    return board;
}

/** Fail unless the register pair holds the value. */
const expect = (pair, value) => `
    cmp ${pair},${value}
    jne failed`;
const ending = `
    mov al,0a5h
    out 80h,al
    hlt
failed:
    mov al,0ffh
    out 80h,al
    hlt`;

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: ports 70h and 71h read the date, the time and the setup bytes`, () => {
        for (const [register, value] of [[0x00, 0x58], [0x02, 0x59], [0x04, 0x23], [0x06, 5], [0x07, 0x24], [0x08, 0x12],
            [0x09, 0x26], [0x32, 0x20], [0x0a, 0x26], [0x0b, 0x02], [0x0d, 0x80], [0x15, 64], [0x2f, 64]]) {
            assert.equal(finish(backend, [...read(register), ...post]), value, `register ${register.toString(16)}`);
        }
        assert.equal(finish(backend, [...write(0x40, 0x5a), 0xb0, 0, 0xe4, 0x71, ...post]), 0x5a);
    });

    test(`${backend}: the board refuses what its clock cannot do`, () => {
        assert.throws(() => finish(backend, write(0x0b, 0x42)), /UNSUPPORTED_RTC_MODE.*IRQ8/);
        assert.throws(() => finish(backend, write(0x07, 0x32)), /UNSUPPORTED_RTC_ACCESS/);
        assert.equal(finish(backend, [...select(0x8d), 0xe4, 0x71, ...post]), 0x80);
        assert.throws(() => finish(backend, read(0), {rtc: false, rtcSeconds: undefined}), /UNMAPPED_CYCLE|FLOATING/);
    });

    test(`${backend}: the clock follows its wires`, () => {
        const rewire = wires => wires.map(link => link.to !== 'rtc' || !['d8', 'd9'].includes(link.toTerminal) ? link :
            {...link, toTerminal: link.toTerminal === 'd8' ? 'd9' : 'd8'});
        // Port 71h uses the second byte lane. Its two low lines are swapped here.
        assert.equal(finish(backend, [...write(0x02, 0x25), 0xe4, 0x71, ...post], {editWires: rewire}), 0x25);
        assert.equal(finish(backend, [...read(0x32), ...post], {editWires: rewire}), 0x20);
        assert.equal(finish(backend, [...read(0x0b), ...post], {editWires: rewire}), 0x01);
    });

    test(`${backend}: INT 1Ah reads and sets the date and time`, () => {
        const board = bootFloppy(backend, `
            mov ax,0
            mov ss,ax
            mov sp,7000h
            mov ah,2
            stc
            int 1ah
            jc failed
            ${expect('cx', '2359h')}
            ${expect('dx', '5800h')}
            mov ah,4
            stc
            int 1ah
            jc failed
            ${expect('cx', '2026h')}
            ${expect('dx', '1224h')}
            mov ah,3
            mov cx,0830h
            mov dx,1500h
            int 1ah
            jc failed
            mov ah,5
            mov cx,2028h
            mov dx,0229h
            int 1ah
            jc failed
            mov ah,2
            int 1ah
            ${expect('cx', '0830h')}
            ${expect('dx', '1500h')}
            mov ah,4
            int 1ah
            ${expect('cx', '2028h')}
            ${expect('dx', '0229h')}
            ${expect('ah', '4')}
            mov ah,1
            mov cx,12h
            mov dx,3456h
            int 1ah
            mov ah,0
            int 1ah
            ${expect('cx', '12h')}
            ${expect('dx', '3456h')}
            ${ending}`);
        let state = board.snapshot();
        // The bootstrap also halts, while it waits for the diskette.
        while (state.postByte === null || state.cpu.status !== 'halted') {
            assert.ok(state.phases < 60000, 'the program did not end');
            state = board.runPhases(64);
        }
        assert.equal(state.postByte, 0xa5);
        assert.equal(state.rtc.seconds, Date.UTC(2028, 1, 29, 8, 30, 15) / 1000);
    });
}

test('the second changes on its phase, for every batch length', () => {
    // Wait for the update flag to rise and fall, then report the day.
    const wait = jump => [0xe4, 0x71, 0xa8, 0x80, jump, 0xfa];
    const program = [...select(0x0a), ...wait(0x74), ...wait(0x75), ...read(0x07), ...post];
    const states = [['reference', 1], ['compiled', 1], ['compiled', 7], ['compiled', 64], ['compiled', 5000]].map(([backend, budget]) => {
        const first = createBoard(backend, program);
        while (!first.canCheckpoint()) first.stepPhase();
        const checkpoint = first.saveCheckpoint();
        // Skip most of the last second of the day.
        checkpoint.rtc.clock.seconds++;
        checkpoint.rtc.clock.cyclePhase = RTC_PHASES_PER_SECOND - 3000;
        return run(createBoard(backend, program, {checkpoint}), budget);
    });
    for (const state of states) {
        assert.equal(state.postByte, 0x25);
        assert.equal(state.rtc.seconds, START + 2);
        assert.deepEqual(state, states[0]);
    }
});

test('a checkpoint carries the clock and its RAM', () => {
    const program = [...write(0x40, 0x77), ...write(0x02, 0x12), ...read(0x40), ...post, ...read(0x02), ...post];
    const expected = run(createBoard('compiled', program));
    const first = createBoard('compiled', program);
    while (first.snapshot().postByte !== 0x77 || !first.canCheckpoint()) first.stepPhase();
    // The saved time wins over the option.
    const rest = createBoard('compiled', program, {checkpoint: first.saveCheckpoint(), rtcSeconds: undefined});
    assert.deepEqual(run(rest), expected);
    assert.equal(expected.postByte, 0x12);
});

test('RESET# keeps the time and the RAM', () => {
    const board = createBoard('compiled', [...write(0x02, 0x12), 0xe4, 0x71, ...post]);
    run(board);
    board.stepPhase({reset: true});
    assert.equal(board.snapshot().rtc.seconds, Date.UTC(2026, 11, 24, 23, 12, 58) / 1000);
});

test('reading register C clears it, and catching up in steps changes nothing', () => {
    const create = () => new Wired386DXRTC({memoryKiB: 64, disketteType: 0, equipment: 0});
    const whole = create(), stepped = create();
    const end = 3 * RTC_PHASES_PER_SECOND + 17;
    whole.sync(end);
    for (let phases = 0; phases < end; phases += 9973) stepped.sync(phases);
    stepped.sync(end);
    assert.deepEqual(stepped.getState(), whole.getState());
    assert.equal(whole.secondsAt(end), RTC_FIRST_SECOND + 3);
    whole.write(0, 0x0c);
    assert.equal(whole.peek(1), 0x50);
    assert.equal(whole.peek(1), 0x50);
    assert.equal(whole.read(1), 0x50);
    assert.equal(whole.peek(1), 0);
});

test('a divider reset stops the clock, which goes on half a second after its release', () => {
    const create = () => new Wired386DXRTC({memoryKiB: 64, disketteType: 0, equipment: 0, interrupts: true});
    let clock = create();
    const writeRegister = (register, value) => {
        clock.write(0, register);
        clock.validate(1, true, value);
        clock.write(1, value);
    };
    writeRegister(0x0b, 0x12);
    clock.sync(RTC_PHASES_PER_SECOND - 5);
    writeRegister(0x0a, 0x76);
    assert.equal(clock.peek(1), 0x76);
    assert.equal(clock.read(1), 0x76);
    assert.equal(clock.wakeAt, Infinity);
    const stopped = 4 * RTC_PHASES_PER_SECOND;
    clock.sync(stopped);
    const state = clock.getState();
    clock = create();
    clock.setState(state);
    assert.equal(clock.read(1), 0x76);
    assert.equal(clock.secondsAt(stopped + RTC_PHASES_PER_SECOND), RTC_FIRST_SECOND);
    writeRegister(0x0a, 0x26);
    assert.equal(clock.read(1), 0x26);
    const update = stopped + RTC_PHASES_PER_SECOND / 2;
    assert.equal(clock.wakeAt, update);
    clock.sync(update - 1);
    assert.equal(clock.interruptLevel, 0);
    clock.sync(update);
    assert.equal(clock.interruptLevel, 1);
    assert.equal(clock.secondsAt(update), RTC_FIRST_SECOND + 1);
    assert.throws(() => writeRegister(0x0a, 0x06), /UNSUPPORTED_RTC_ACCESS|divider/);
});

test('a year of 100 since 1900 is the year 2000, as BSD writes it', () => {
    const clock = new Wired386DXRTC({memoryKiB: 64, disketteType: 0, equipment: 0, seconds: START});
    const writeRegister = (register, value) => {
        clock.write(0, register);
        clock.validate(1, true, value);
        clock.write(1, value);
    };
    const year = () => new Date(clock.secondsAt(0) * 1000).getUTCFullYear();
    writeRegister(0x09, 0xa1);
    assert.equal(clock.read(1), 0x01);
    assert.equal(year(), 2001);
    for (const [mode, value] of [[0x02, 0xa0], [0x06, 100]]) {
        writeRegister(0x0b, 0x82);
        writeRegister(0x0b, 0x80 | mode);
        writeRegister(0x04, mode & 4 ? 23 : 0x23);
        writeRegister(0x02, 0);
        writeRegister(0x00, 0);
        writeRegister(0x07, 1);
        writeRegister(0x08, mode & 4 ? 12 : 0x12);
        writeRegister(0x09, value);
        writeRegister(0x0b, mode);
        assert.equal(year(), 2000);
    }
    assert.throws(() => writeRegister(0x08, 13), /UNSUPPORTED_RTC_ACCESS|month/);
});

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: a program sets the time as Linux does`, () => {
        // Set mode, divider reset, a new minute, then both registers back.
        const program = [...write(0x0b, 0x82), ...write(0x0a, 0x76), ...write(0x02, 0x30), ...write(0x0b, 0x02), ...write(0x0a, 0x26)];
        assert.equal(finish(backend, [...program, ...read(0x02), ...post]), 0x30);
        assert.equal(finish(backend, [...write(0x0a, 0x76), 0xe4, 0x71, ...post]), 0x76);
    });
}

test('a drawn clock works like the stock one', () => {
    const program = [...read(0x07), ...post];
    const stock = createBoard('compiled', program);
    const rom = createI80386DXBootROM();
    rom.set([...program, 0xf4], 0x100);
    for (const seed of [1, 2]) {
        const {board, options} = createI80386DXCircuitBoard(draw386Board({rtc: true}, {seed}).document, {rom, rtcSeconds: START});
        assert.equal(options.rtc, true);
        board.stepPhase({reset: true});
        assert.deepEqual(run(board), seed === 1 ? run(stock) : stock.snapshot());
    }
});

test('the clock options are checked', () => {
    const create = options => () => createI80386DXMemoryBoard({enabled: true, ...options});
    assert.throws(create({rtc: 1}), /rtc/);
    assert.throws(create({rtcSeconds: START}), /rtcSeconds/);
    assert.throws(create({rtc: true, rtcSeconds: 0}), /rtcSeconds/);
    assert.throws(create({rtc: true, rtcSeconds: START + 0.5}), /rtcSeconds/);
});
