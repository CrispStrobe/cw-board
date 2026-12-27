import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {RTC_PHASES_PER_SECOND} from '../src/experimental/i80386dx-rtc.js';
import {SoundBlasterSamples, soundBlasterSettings, Wired386DXSoundBlaster} from '../src/experimental/i80386dx-sound-blaster.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const DONE = 0x5a, BUDGETS = [1, 7, 250, 4001], BUFFER = 0x8000, ANSWERS = 0x600, INTERRUPTS = 0x6e0;
const BIOS = {atDMA: true, isa8237: true, floppy: true, pic: true, interrupts: true, atPIC: true, com1: true, floppyBIOS: true, systemServices: true};
const PATTERN = Uint8Array.from({length: 256}, (_, index) => index * 7 + 3);
const TIME_CONSTANT = 0xd3, PERIOD = RTC_PHASES_PER_SECOND * (256 - TIME_CONSTANT) / 1e6;

// The steps which the test program carries out.
const dsp = (...bytes) => [1, bytes.length, ...bytes];
const out = (port, value) => [2, port, value];
const interrupts = count => [3, count];
const read = count => [4, count];
const pause = loops => [5, loops];
const reset = [6];
const diskette = [7];
const poll = count => [8, count];
const dma = (mode, length, address = BUFFER) => [out(0x0a, 5), out(0x0c, 0), out(0x0b, mode), out(2, address & 255), out(2, address >> 8),
    out(3, length - 1 & 255), out(3, length - 1 >> 8), out(0x83, 0), out(0x0a, 1)].flat();
const START = [...reset, ...read(1), ...dsp(0xd1, 0x40, TIME_CONSTANT)];

const program = (steps, {port = 0x220, irq = 5} = {}) => `
    xor ax,ax
    mov ds,ax
    mov es,ax
    cld
    mov word ptr [${(8 + irq) * 4}],offset handler
    mov word ptr [${(8 + irq) * 4 + 2}],0
    mov byte ptr [${INTERRUPTS}],0
    mov di,${BUFFER}
    mov cx,256
    mov al,3
fill:
    stosb
    add al,7
    loop fill
    in al,21h
    and al,${0xff & ~(1 << irq)}
    out 21h,al
    mov di,${ANSWERS}
    mov si,offset steps
next:
    xor ax,ax
    lodsb
    mov bx,ax
    lodsb
    mov cx,ax
    add bx,bx
    jmp word ptr [bx+offset actions]
send:
    mov dx,${port + 12}
send_wait:
    in al,dx
    test al,80h
    jnz send_wait
    lodsb
    out dx,al
    loop send
    jmp next
output:
    mov dx,cx
    lodsb
    out dx,al
    jmp next
await:
    cli
    cmp byte ptr [${INTERRUPTS}],cl
    jae awaited
    sti
    hlt
    jmp await
awaited:
    sti
    jmp next
receive:
    mov dx,${port + 14}
receive_wait:
    in al,dx
    test al,80h
    jz receive_wait
    mov dx,${port + 10}
    in al,dx
    stosb
    loop receive
    jmp next
delay:
    loop delay
    jmp next
restart:
    dec si
    mov dx,${port + 6}
    mov al,1
    out dx,al
    in al,dx
    in al,dx
    in al,dx
    mov al,0
    out dx,al
    jmp next
disk:
    dec si
    sti
    push di
    mov ax,201h
    mov bx,9000h
    mov cx,1
    mov dx,0
    int 13h
    pop di
    jmp near ptr next
polling:
    sti
    cmp byte ptr [${INTERRUPTS}],cl
    jb polling
    jmp near ptr next
finish:
    mov al,${DONE}
    out 80h,al
    cli
    hlt
handler:
    push ax
    push dx
    inc byte ptr cs:[${INTERRUPTS}]
    mov dx,${port + 14}
    in al,dx
    mov al,20h
    out 20h,al
    pop dx
    pop ax
    iret
actions:
    dw finish, send, output, await, receive, delay, restart, disk, polling
steps:
    db ${[...steps, 0, 0].join(', ')}`;

function pc(steps, extra = {}) {
    const media = createI80386DXFloppyBootImage(), code = assembleRaw(program(steps, extra.soundBlaster), 0x7c00, {longJumps: true});
    assert.ok(code.length <= 510, `${code.length} bytes`);
    media.floppyImage.set(code);
    return {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', ...BIOS, ...media, adlib: true, soundBlaster: true, ...extra};
}

function start(options) {
    const levels = [], board = createI80386DXMemoryBoard({...options, onSoundBlaster: (...level) => levels.push(level)});
    if (!options.checkpoint) board.stepPhase({reset: true});
    return {board, levels};
}

function finish(board, budget = 250, limit = 4e6) {
    let state = board.snapshot();
    while (state.postByte !== DONE || state.cpu.status !== 'halted') {
        const {phases} = state;
        state = board.runPhases(budget);
        assert.ok(state.phases < limit && state.phases !== phases, `the program did not end: ${state.cpu.eip.toString(16)}`);
    }
    return state;
}

const bytesAt = (board, address, length) => Array.from({length}, (_, index) =>
    board.inspectMemory(`ram${(address + index) & 3}`).bytes[(address + index) >>> 2]);

/** Run on both solvers and in every batch size, which must agree. */
function everywhere(options) {
    const run = (extra, budget) => {
        const {board, levels} = start({...options, ...extra});
        return {state: finish(board, budget), levels, board};
    };
    const {board, ...expected} = run({});
    for (const {board: _, ...other} of [run({netBackend: 'reference'}), ...BUDGETS.map(budget => run({}, budget))]) assert.deepEqual(other, expected);
    return {...expected, board};
}

/** The times between the levels, in sample periods. */
const steps = levels => levels.slice(1).map(([, phase], index) => (phase - levels[index][1]) / PERIOD);

const SINGLE = [...START, ...dma(0x49, 40), ...dsp(0x14, 39, 0), ...interrupts(1), ...pause(255), ...dsp(0xd3)];

test('a block plays at its rate and ends with an interrupt', () => {
    const {state, levels, board} = everywhere(pc(SINGLE));
    assert.deepEqual(levels.map(([level]) => level), [...PATTERN.subarray(0, 40), 128]);
    assert.ok(steps(levels.slice(0, 40)).every(time => Math.abs(time - 1) < 0.01));
    assert.deepEqual(bytesAt(board, ANSWERS, 1), [0xaa]);
    const {mode, irq, interrupts: count, dma: stream} = state.soundBlaster;
    assert.deepEqual([mode, irq, count, stream.transferred, stream.terminalCounts], ['idle', false, 1, 40, 1]);
});

test('auto-init blocks follow without a gap until they are told to end', () => {
    const {levels} = everywhere(pc([...START, ...dma(0x59, 32), ...dsp(0x48, 15, 0, 0x1c), ...poll(3), ...dsp(0xda), ...interrupts(4), ...pause(200)]));
    assert.deepEqual(levels.map(([level]) => level), [...PATTERN.subarray(0, 32), ...PATTERN.subarray(0, 32)]);
    assert.ok(steps(levels).every(time => Math.abs(time - 1) < 0.01));
});

test('a pause holds the level, and the sound goes on where it stopped', () => {
    for (const wait of [150, 151, 152, 153]) {
        const {levels} = everywhere(pc([...START, ...dma(0x49, 40), ...dsp(0x14, 39, 0), ...pause(wait), ...dsp(0xd0), ...pause(200), ...dsp(0xd4),
            ...interrupts(1), ...pause(100)]));
        assert.deepEqual(levels.map(([level]) => level), [...PATTERN.subarray(0, 40)]);
        assert.equal(steps(levels).filter(time => time > 1.5).length, 1);
    }
});

test('high speed takes no commands, and a reset ends it', () => {
    const {board, levels, state} = everywhere(pc([...START, ...dma(0x59, 32), ...dsp(0x48, 31, 0, 0x90), ...interrupts(2), ...reset, ...dsp(0xd8), ...read(1),
        ...dma(0x49, 32), ...dsp(0x91), ...interrupts(3), ...reset, ...read(1)]));
    // The first reset only ended the transfer. The last one came after the end.
    assert.deepEqual(bytesAt(board, ANSWERS, 3), [0xaa, 0xff, 0xaa]);
    // That one came before the last byte's time.
    const block = PATTERN.subarray(0, 32);
    assert.deepEqual(levels.map(([level]) => level), [...block, ...block, ...block.subarray(0, 31), 128]);
    assert.equal(state.soundBlaster.mode, 'idle');
});

test('the DSP answers for itself, records silence and interrupts on command', () => {
    const {board, state} = everywhere(pc([...START, ...dsp(0xe1, 0xe0, 0x35, 0xd8), ...read(4), ...dsp(0x20), ...read(1), ...dma(0x45, 8), ...dsp(0x24, 7, 0),
        ...interrupts(1), ...dsp(0xf2), ...interrupts(2), ...dsp(0x80, 9, 0), ...interrupts(3), ...dsp(0x10, 200, 0x17, 1, 0)]));
    assert.deepEqual(bytesAt(board, ANSWERS, 6), [0xaa, 2, 1, 0xca, 0xff, 0x80]);
    assert.deepEqual(bytesAt(board, BUFFER, 9), [...Array(8).fill(0x80), PATTERN[8]]);
    assert.deepEqual([state.soundBlaster.level, state.soundBlaster.unsupported], [200, ['17h']]);
});

/** Auto-init sound beside a loop, with the timer interrupting. */
function beside(work, {timeConstant, command = 0x1c, mode = 0x59, extra = {}}) {
    const outputs = [...dma(mode, 200)], ports = [];
    for (let index = 0; index < outputs.length; index += 3) ports.push(`mov al,${outputs[index + 2]}`, `out ${outputs[index + 1]},al`);
    const code = assembleRaw(`
        xor ax,ax
        mov ds,ax
        mov es,ax
        cld
        mov word ptr [20h],offset tick
        mov word ptr [22h],0
        mov word ptr [34h],offset sound
        mov word ptr [36h],0
        ${ports.join('\n')}
        in al,21h
        and al,0deh
        out 21h,al
        mov al,34h
        out 43h,al
        mov al,0
        out 40h,al
        mov al,3
        out 40h,al
        mov dx,22ch
        ${[0xd1, 0x40, timeConstant, 0x48, 99, 0, command].map(byte => `mov al,${byte}\nout dx,al`).join('\n')}
        sti
        mov cx,0
        mov si,7101h
    again:
        ${work}
        loop again
        hlt
    tick:
        push ax
        inc word ptr [6f0h]
        mov al,20h
        out 20h,al
        pop ax
        iret
    sound:
        push ax
        push dx
        inc word ptr [6f2h]
        mov dx,22eh
        in al,dx
        mov al,20h
        out 20h,al
        pop dx
        pop ax
        iret`, 0x7c00, {longJumps: true});
    assert.ok(code.length <= 510, `${code.length} bytes`);
    const media = createI80386DXFloppyBootImage();
    media.floppyImage.set(code);
    return {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', ...BIOS, pit: true, ...media, adlib: true, soundBlaster: true, ...extra};
}

const WORK = {
    memory: 'mov ax,[si]\nadd ax,cx\nmov [si+2],ax\npush ax\npop bx',
    halted: 'hlt',
    locked: 'db 0f0h\ninc word ptr [si]\nxchg ax,[si+3]\ndb 0f0h, 66h\ninc word ptr [si+5]',
    ports: 'in al,21h\nmov dx,388h\nin al,dx\nmov dx,22eh\nout 80h,al\nin al,40h',
    registers: 'mov ax,cx\nmul cx\nmov bx,ax\nshr bx,3\ndb 60h, 61h',
    strings: 'push cx\nmov si,7100h\nmov di,7300h\nmov cx,9\nrep movsw\npop cx'
};

function alike(options, name, seed, phases = 30000) {
    const stepped = start(options), batched = start(options), state = [stepped, batched].map(({board}) => {
        // The BIOS comes first.
        while (!board.snapshot().soundBlaster.dma.transferred) board.runPhases(500);
        return board.snapshot();
    });
    const end = state[0].phases + phases;
    let random = seed;
    while (state[0].phases < end) {
        random = Math.imul(random, 1103515245) + 12345 >>> 0;
        // Batches of any length, seldom at an end which suits a byte.
        const length = 1 + (random >>> 16) % (random & 0x1000 ? 40 : 900);
        const outcomes = [[stepped, 1], [batched, length]].map(([{board}, budget], index) => {
            try {
                for (let done = 0; done < length; done += budget) board.runPhases(budget);
                return null;
            } catch (error) { return error.message; } finally { state[index] = board.snapshot(); }
        });
        assert.equal(outcomes[1], outcomes[0], name);
        assert.deepEqual(state[1], state[0], `${name} at ${state[0].phases}`);
        if (outcomes[0]) break;
    }
    assert.deepEqual(batched.levels, stepped.levels);
    for (const id of ['ram0', 'ram1', 'ram2', 'ram3']) assert.deepEqual(batched.board.inspectMemory(id).bytes, stepped.board.inspectMemory(id).bytes);
    return {...batched, state: state[1], ended: state[1].phases < end};
}

test('sound bytes move whole beside every kind of work', () => {
    let seed = 1;
    for (const [name, work] of Object.entries(WORK)) {
        for (const timeConstant of [0xd3, 0xfb, 0xff]) {
            const {state} = alike(beside(work, {timeConstant}), `${name} ${timeConstant}`, seed++);
            assert.ok(state.soundBlaster.dma.transferred > (timeConstant === 0xd3 ? 60 : 250), `${name}: ${state.soundBlaster.dma.transferred} bytes`);
        }
        const recording = alike(beside(work, {timeConstant: 0xf9, command: 0x2c, mode: 0x55}), `${name} recording`, seed++);
        assert.deepEqual(bytesAt(recording.board, BUFFER, 200), Array(200).fill(0x80));
    }
});

test('sound bytes move whole beside a coprocessor and up to an instruction which fails', () => {
    const {state} = alike(beside('db 0dbh, 0e3h, 0d9h, 0e8h, 0d9h, 0ebh, 0deh, 0f9h, 0ddh, 1ch, 9bh', {timeConstant: 0xe3, extra: {npx: true}}), 'npx', 91);
    assert.ok(state.soundBlaster.dma.transferred > 80);
    for (let seed = 100; seed < 116; seed++) {
        const nops = 'nop\n'.repeat(seed & 15);
        const {ended} = alike(beside(`${nops}cmp cx,${65500 - seed}\nja fine\ndb 0fh, 0a6h\nfine:`, {timeConstant: 0xff}), `fault ${seed}`, seed);
        assert.ok(ended);
    }
});

test('the diskette and the sound share the 8237', () => {
    const {board, levels} = everywhere(pc([...START, ...dsp(0x40, 0xf8), ...dma(0x49, 256), ...dsp(0x14, 255, 0), ...diskette, ...dsp(0xe0, 0), ...read(1), ...interrupts(1), ...pause(255)]));
    assert.deepEqual(bytesAt(board, 0x9000, 4), bytesAt(board, 0x7c00, 4));
    assert.deepEqual(levels.map(([level]) => level), [...PATTERN]);
});

test('the other settings work, and a drawn card works like the stock one', () => {
    const settings = {port: 0x240, irq: 7}, options = pc(SINGLE, {soundBlaster: settings}), stock = start(options), end = finish(stock.board);
    assert.equal(stock.levels.length, 41);
    const {floppyImage, floppyGeometry, floppyBIOS, systemServices} = options, levels = [];
    const {board, options: derived} = createI80386DXCircuitBoard(draw386Board(options, {seed: 4}).document,
        {floppyImage, floppyGeometry, floppyBIOS, systemServices, soundBlaster: settings, onSoundBlaster: (...level) => levels.push(level)});
    assert.deepEqual(derived.soundBlaster, settings);
    board.stepPhase({reset: true});
    assert.deepEqual(finish(board), end);
    assert.deepEqual(levels, stock.levels);
});

test('without its DREQ wire the card stays silent', () => {
    const {board, levels} = start(pc(SINGLE, {editWires: wires => wires.map(link => link.toTerminal === 'dreq1' ? {...link, from: 'inputs', fromTerminal: 'gnd'} : link)}));
    board.runPhases(3e6);
    assert.deepEqual([levels.length, board.snapshot().soundBlaster.dma.requesting], [0, true]);
});

test('a checkpoint in the middle of a block keeps the sound', () => {
    const options = pc(SINGLE), whole = start(options), end = finish(whole.board), first = start(options);
    while (first.levels.length < 9) first.board.runPhases(1);
    while (!first.board.canCheckpoint()) first.board.stepPhase();
    const heard = first.levels.length, checkpoint = first.board.saveCheckpoint(), second = start({...options, checkpoint});
    assert.deepEqual(second.levels, [[first.levels.at(-1)[0], checkpoint.phases]]);
    assert.deepEqual(finish(second.board), end);
    assert.deepEqual([...first.levels.slice(0, heard), ...second.levels.slice(1)], whole.levels);
    assert.throws(() => createI80386DXMemoryBoard({...options, soundBlaster: false, checkpoint}), /CHECKPOINT_MISMATCH/);
});

test('a single-cycle command takes over from auto-init at the end of the block', () => {
    const card = new Wired386DXSoundBlaster(null, () => 0), send = (...bytes) => bytes.forEach(byte => card.write(12, byte, 0));
    send(0x40, 0, 0x48, 3, 0, 0x1c, 0x14, 1, 0);
    let bytes = 0, phase = 0;
    while (card.requesting) {
        card.acceptPinByte(bytes++, 0);
        card.sync(phase = card.wakeAt);
    }
    assert.deepEqual([bytes, card.inspect().interrupts, card.inspect().mode], [6, 2, 'idle']);
    assert.equal(phase, Math.ceil(6 * 256 * RTC_PHASES_PER_SECOND / 1e6));
});

test('the samples are the mean level of their time', () => {
    const samples = new SoundBlasterSamples();
    samples.write(192, 192);
    samples.write(64, 480);
    assert.deepEqual([...samples.render(400)], [0, 0.5]);
    assert.deepEqual([...samples.render(768)], [0, -0.5]);
});

test('the option checks its settings and what it needs', () => {
    assert.deepEqual(soundBlasterSettings(true), {port: 0x220, irq: 5});
    for (const settings of [1, null, {port: 0x230}, {irq: 4}, {dma: 1}]) assert.throws(() => soundBlasterSettings(settings), /soundBlaster/);
    const board = options => () => createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', ...BIOS, floppyBIOS: false, systemServices: false, adlib: true, ...options});
    assert.throws(board({soundBlaster: true, adlib: false}), /requires adlib/);
    assert.throws(board({soundBlaster: {irq: 7}, printer: true}), /irq 7 is taken/);
    assert.throws(board({onSoundBlaster() {}}), /onSoundBlaster/);
    assert.equal('soundBlaster' in board({})().snapshot(), false);
});
