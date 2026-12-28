import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {Wired386DXNetwork, networkSettings} from '../src/experimental/i80386dx-network.js';
import {createLanWorld} from '../src/net/world.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const DONE = 0x5a, BUDGETS = [1, 7, 250, 4001];
const MAC = [2, 0, 0, 0x8b, 0x86, 1], PEER = [2, 0, 0, 1, 2, 3];
const BIOS = {atDMA: true, floppy: true, pic: true, interrupts: true, atPIC: true, com1: true, floppyBIOS: true, systemServices: true};
const FRAME = Uint8Array.from({length: 64}, (_, index) => index < 6 ? 0xff : index < 12 ? MAC[index - 6] : index * 3 & 255);
const ANSWER = Uint8Array.from({length: 64}, (_, index) => index < 6 ? MAC[index] : index < 12 ? PEER[index - 6] : 255 - index);

/** Send a broadcast, take the answer; the frames end with an interrupt or are polled. */
const program = ({port = 0x300, irq = 3, polled = false} = {}) => `
    cld
    mov word ptr [${(irq < 8 ? 8 + irq : 0x68 + irq) * 4}],offset handler
    mov word ptr [${(irq < 8 ? 8 + irq : 0x68 + irq) * 4 + 2}],0
    mov byte ptr [6e0h],0
    in al,21h
    and al,${0xff & ~(irq < 8 ? 1 << irq : 4)}
    out 21h,al
    in al,0a1h
    and al,${irq < 8 ? 0xff : 0xff & ~(1 << irq - 8)}
    out 0a1h,al
    mov dx,${port + 0x1f}
    in al,dx
    out dx,al
    mov si,offset setup
    call commands
    mov dx,${port + 0x10}
    mov di,600h
    mov cx,16
    db 0f3h, 6dh
    call commands
    mov dx,${port + 0x10}
    push si
    mov si,offset frame
    mov cx,32
    db 0f3h, 6fh
    pop si
    call commands
    sti
wait_both:
    ${polled ? `mov dx,${port + 7}
    in al,dx
    mov [6e0h],al` : ''}
    mov al,[6e0h]
    and al,3
    cmp al,3
    jnz wait_both
    call commands
    mov dx,${port + 0x10}
    mov di,640h
    mov cx,34
    db 0f3h, 6dh
    jmp finished
commands:
    mov dx,${port}
    lodsb
    cmp al,0ffh
    jz commands_end
    add dl,al
    lodsb
    out dx,al
    jmp commands
commands_end:
    ret
handler:
    push ax
    push dx
    mov dx,${port + 7}
    in al,dx
    or [6e0h],al
    out dx,al
    mov al,20h
    ${irq < 8 ? '' : 'out 0a0h,al'}
    out 20h,al
    pop dx
    pop ax
    iret
setup:
    db 0, 21h, 0eh, 49h, 0ah, 0, 0bh, 0, 0ch, 4, 0dh, 2, 1, 46h, 2, 80h, 3, 46h, 7, 0ffh, 0fh, ${polled ? 0 : 3}
    db 0, 61h, 1, ${MAC[0]}, 2, ${MAC[1]}, 3, ${MAC[2]}, 4, ${MAC[3]}, 5, ${MAC[4]}, 6, ${MAC[5]}, 7, 47h
    db 0, 22h, 0dh, 0, 0ah, 32, 0bh, 0, 8, 0, 9, 0, 0, 0ah, 0ffh
    db 7, 40h, 0ah, 64, 0bh, 0, 8, 0, 9, 40h, 0, 12h, 0ffh
    db 4, 40h, 5, 64, 6, 0, 0, 26h, 0ffh
    db 7, 40h, 0ah, 68, 0bh, 0, 8, 0, 9, 47h, 0, 0ah, 0ffh
frame:
    db ${FRAME.join(', ')}
finished:`;

function pc(settings = {}, extra = {}) {
    const media = createI80386DXFloppyBootImage();
    const code = assembleRaw(`
        xor ax,ax
        mov ds,ax
        mov es,ax
        ${program(settings)}
        mov al,${DONE}
        out 80h,al
        cli
        hlt`, 0x7c00, {longJumps: true});
    assert.ok(code.length <= 510, `${code.length} bytes`);
    media.floppyImage.set(code);
    const {port, irq} = settings;
    return {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', ...BIOS, ...media,
        network: port || irq ? {...(port ? {port} : {}), ...(irq ? {irq} : {})} : true, ...extra};
}

/** The wire: it keeps what the card sends and answers each frame. */
function connect(board, answer = ANSWER) {
    const sent = [];
    board.networkCard.link = {send(frame, card) {
        sent.push([...frame]);
        if (answer) card.deliver(answer);
    }};
    return sent;
}

function start(options, answer) {
    const board = createI80386DXMemoryBoard(options), sent = connect(board, answer);
    board.stepPhase({reset: true});
    return {board, sent};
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

const bytes = (board, address, count) => Array.from({length: count}, (_, index) =>
    board.inspectMemory(`ram${(address + index) & 3}`).bytes[(address + index) >>> 2]);

function check(board, sent) {
    assert.deepEqual(sent, [[...FRAME]]);
    assert.deepEqual(bytes(board, 0x600, 32), [...MAC.flatMap(byte => [byte, byte]), ...Array(16).fill(0), 0x57, 0x57, 0x57, 0x57]);
    // Status, next page, and the length with the check sequence.
    assert.deepEqual(bytes(board, 0x640, 4), [1, 0x48, 68, 0]);
    assert.deepEqual(bytes(board, 0x644, 64), [...ANSWER]);
    const {network} = board.snapshot();
    assert.deepEqual([network.sent, network.received, network.ignored, network.dropped, network.waiting], [1, 1, 0, 0, 0]);
}

for (const polled of [false, true]) {
    test(`a frame goes out and its answer comes in, ${polled ? 'polled' : 'with interrupts'}`, () => {
        const ends = ['reference', 'compiled'].map(netBackend => {
            const {board, sent} = start(pc({polled}, {netBackend}));
            const state = finish(board);
            check(board, sent);
            return state;
        });
        assert.deepEqual(ends[0], ends[1]);
        for (const budget of BUDGETS) {
            const {board, sent} = start(pc({polled}));
            const state = finish(board, budget);
            check(board, sent);
            // A program which ends on `hlt` stops at the same phase in every budget.
            assert.deepEqual(state, ends[1], `budget ${budget}`);
        }
    });
}

test('the jumpers move the ports and the interrupt', () => {
    for (const settings of [{port: 0x280, irq: 5}, {port: 0x340, irq: 9}, {port: 0x320, irq: 10}, {irq: 11}]) {
        const {board, sent} = start(pc(settings));
        finish(board);
        check(board, sent);
    }
});

test('the interrupt takes the drawn wire', () => {
    const rewire = pin => wires => wires.map(link => link.fromTerminal === 'lan_irq' ? {...link, from: 'inputs', fromTerminal: 'gnd'} :
        pin && link.to === 'pic' && link.toTerminal === pin ? {...link, from: 'lan', fromTerminal: 'lan_irq'} : link);
    const loose = start(pc({}, {editWires: rewire()}));
    loose.board.runPhases(400000);
    assert.equal(loose.sent.length, 1);
    assert.notEqual(loose.board.snapshot().postByte, DONE);
    // The jumper says 3, the wire 5, and so does the program.
    const {board, sent} = start(pc({irq: 5}, {network: true, editWires: rewire('ir5')}));
    finish(board);
    check(board, sent);
});

test('a checkpoint with a frame on the wire carries on', () => {
    for (const [name, reached] of [['out', ({network}) => (network.imr & 3) && network.running && !network.sent],
        ['in', ({network}) => network.waiting === 1]]) {
        const options = pc(), whole = start(options), end = finish(whole.board);
        const first = start(options);
        while (!reached(first.board.snapshot())) first.board.runPhases(1);
        // Into the transmission.
        if (name === 'out') while (!first.board.networkCard.getState().sending) first.board.runPhases(1);
        while (!first.board.canCheckpoint()) first.board.stepPhase();
        assert.equal(first.sent.length, name === 'out' ? 0 : 1);
        const second = createI80386DXMemoryBoard({...options, checkpoint: first.board.saveCheckpoint()});
        const sent = connect(second);
        assert.deepEqual(finish(second), end);
        check(second, [...first.sent, ...sent]);
    }
    const {board} = start(pc());
    while (!board.canCheckpoint()) board.stepPhase();
    assert.throws(() => createI80386DXMemoryBoard({...pc({irq: 5}), checkpoint: board.saveCheckpoint()}), /CHECKPOINT_MISMATCH/);
});

test('a drawn card works like the stock one', () => {
    const options = pc({port: 0x280, irq: 10}), stock = start(options);
    const {floppyImage, floppyGeometry, floppyBIOS, systemServices, network} = options;
    const {document} = draw386Board(options, {seed: 6});
    for (const part of document.parts) if (/^lan/.test(part.id) && part.params.role) delete part.params.role;
    const {board, options: derived} = createI80386DXCircuitBoard(document, {floppyImage, floppyGeometry, floppyBIOS, systemServices, network});
    assert.deepEqual(derived.network, networkSettings(network));
    const sent = connect(board);
    board.stepPhase({reset: true});
    assert.deepEqual(finish(board), finish(stock.board));
    check(board, sent);
});

/** The card alone, started like a driver starts it. */
function card({pstart = 0x46, pstop = 0x80} = {}) {
    let now = 0;
    const lan = new Wired386DXNetwork(networkSettings(true), () => now);
    const write = (...pairs) => { for (let i = 0; i < pairs.length; i += 2) lan.write(pairs[i], pairs[i + 1]); };
    write(0, 0x21, 0x0e, 0x49, 0x0c, 4, 1, pstart, 2, pstop, 3, pstart, 7, 0xff, 0, 0x61);
    MAC.forEach((byte, index) => write(1 + index, byte));
    write(7, pstart + 1, 0, 0x22);
    return {lan, write, pass(phases) { now += phases; lan.sync(now); }};
}

test('a frame takes its time at 10 Mbit/s, in both directions at once', () => {
    const {lan, write, pass} = card(), sent = [];
    lan.link = {send: frame => sent.push(frame.length)};
    write(4, 0x40, 5, 1500 & 255, 6, 1500 >> 8, 0, 0x26);
    // 1524 bytes of 0.8 microseconds, at 9,545,456 phases a second.
    const duration = Math.ceil(1524 * 0.8e-6 * 9545456);
    assert.equal(lan.wakeAt, duration);
    assert.equal(lan.peek(0), 0x26);
    lan.deliver(ANSWER.subarray(0, 42));
    pass(duration - 1);
    assert.deepEqual([sent, lan.peek(4), lan.peek(7) & 2, lan.inspect().received], [[], 0, 0, 1]);
    pass(1);
    assert.deepEqual([sent, lan.peek(4), lan.peek(7) & 2, lan.peek(0)], [[1500], 1, 2, 0x22]);
});

test('a full ring holds the wire until the program makes room', () => {
    const {lan, write, pass} = card({pstop: 0x4c});
    for (let index = 0; index < 8; index++) lan.deliver(ANSWER);
    pass(1e6);
    const {received} = lan.inspect();
    assert.ok(received > 0 && received < 8);
    assert.equal(lan.wakeAt, Infinity);
    for (let index = 0; index < 8; index++) {
        write(0, 0x62);
        const current = lan.peek(7);
        write(0, 0x22, 3, current === 0x46 ? 0x4b : current - 1);
        pass(1e6);
    }
    assert.deepEqual([lan.inspect().received, lan.inspect().waiting, lan.inspect().dropped], [8, 0, 0]);
});

test('the request falls on the wire before the next frame raises it', () => {
    const {lan, write, pass} = card();
    write(0x0f, 1);
    lan.deliver(ANSWER);
    pass(1e4);
    lan.deliver(ANSWER);
    assert.equal(lan.interruptLevel, 1);
    write(7, 0xff);
    assert.deepEqual([lan.interruptLevel, lan.lowered], [0, true]);
    pass(1e4);
    assert.equal(lan.interruptLevel, 0);
    // The board has driven the line.
    lan.lowered = false;
    pass(1);
    assert.equal(lan.interruptLevel, 1);
});

test('a remote transfer goes on at the start of the ring', () => {
    const {lan, write, pass} = card({pstart: 0x46, pstop: 0x4c}), long = Uint8Array.from({length: 700}, (_, index) => index < 12 ? ANSWER[index] : index * 7);
    const read = count => Array.from({length: count}, (_, index) => {
        const port = 0x10 + (index & 1), byte = lan.peek(port);
        lan.read(port);
        return byte;
    });
    // Three pages of each frame: the second goes from 4Ah over the end to 47h.
    lan.deliver(long);
    pass(1e6);
    write(3, 0x49);
    lan.deliver(long);
    pass(1e6);
    write(8, 0, 9, 0x4a, 0x0a, 704 & 255, 0x0b, 704 >> 8, 0, 0x0a);
    assert.deepEqual(read(704).slice(4), [...long]);
    assert.equal(lan.peek(7) & 0x40, 0x40);
    assert.equal(lan.peek(9), 0x46);
});

test('each access moves a word in word mode and a byte in byte mode', () => {
    const {lan, write} = card();
    const read = (count, port = () => 0x10) => Array.from({length: count}, (_, index) => {
        const byte = lan.peek(port(index));
        lan.read(port(index));
        return byte;
    });
    const address = (count, at = 0) => write(8, at & 255, 9, at >> 8, 0x0a, count, 0x0b, 0, 7, 0x40);
    const twice = MAC.flatMap(byte => [byte, byte]);
    for (const [mode, count, port, expected] of [[0x48, 12, undefined, twice], [0x49, 6, undefined, MAC], [0x49, 12, index => 0x10 + index % 4, twice]]) {
        write(0x0e, mode);
        address(12);
        write(0, 0x0a);
        assert.deepEqual(read(count, port), expected);
        assert.equal(lan.peek(7) & 0x40, 0x40);
    }
    address(8, 0x4000);
    write(0, 0x12, 0x10, 1, 0x11, 2, 0x10, 3, 0x11, 4, 0x10, 5, 0x10, 6);
    assert.equal(lan.peek(7) & 0x40, 0x40);
    address(8, 0x4000);
    write(0x0e, 0x48, 0, 0x0a);
    assert.deepEqual(read(8), [1, 2, 3, 4, 5, 0xff, 6, 0xff]);
});

test('frames left in the ring raise the receive status again', () => {
    const {lan, write, pass} = card();
    write(0x0f, 1);
    lan.deliver(ANSWER);
    lan.deliver(ANSWER);
    pass(1e4);
    write(3, 0x47, 7, 0xff);
    lan.lowered = false;
    // Two milliseconds.
    pass(19090);
    assert.equal(lan.interruptLevel, 0);
    pass(1);
    assert.equal(lan.interruptLevel, 1);
    write(3, 0x48, 7, 0xff);
    lan.lowered = false;
    assert.deepEqual([lan.interruptLevel, lan.wakeAt], [0, Infinity]);
});

test('only frames for a listening card come in', () => {
    const other = Uint8Array.from(ANSWER, (byte, index) => index === 5 ? 9 : byte);
    for (const [name, pairs, frame] of [['another station', [], other], ['monitor mode', [0x0c, 0x24], ANSWER],
        ['loopback', [0x0d, 2], ANSWER], ['a stopped card', [0, 0x21], ANSWER]]) {
        const {lan, write, pass} = card();
        write(...pairs);
        lan.deliver(frame);
        pass(1e5);
        assert.deepEqual([lan.inspect().received, lan.inspect().ignored], [0, 1], name);
    }
    const {lan, write, pass} = card();
    lan.link = {send: () => assert.fail('loopback reached the wire')};
    write(0x0d, 2, 4, 0x40, 5, 64, 6, 0, 0, 0x26);
    pass(1e5);
    assert.equal(lan.peek(7) & 2, 2);
});

test('a command with neither start nor stop leaves the card on or off line', () => {
    const {lan, write, pass} = card();
    write(0, 0x60);
    lan.deliver(ANSWER);
    pass(1e5);
    assert.equal(lan.inspect().received, 1);
    write(0, 0x21, 0, 0x60);
    lan.deliver(ANSWER);
    pass(1e5);
    assert.deepEqual([lan.inspect().received, lan.inspect().ignored], [1, 1]);
});

test('the status bits follow the transfers and the stop', () => {
    const {lan, write, pass} = card();
    write(7, 0xff, 0, 0x22);
    assert.equal(lan.peek(7), 0, 'an abort ends no transfer');
    write(0x0a, 0, 0x0b, 0, 0, 0x0a);
    assert.equal(lan.peek(7), 0x40, 'a transfer of no bytes is over at once');
    write(0, 0x21);
    assert.equal(lan.peek(7), 0xc0);
    write(7, 0xff);
    assert.equal(lan.peek(7), 0x80, 'the reset status stays');
    write(0, 0x22);
    assert.equal(lan.peek(7), 0);
    write(4, 0x40, 5, 64, 6, 0, 0, 0x26, 0, 0x21);
    assert.equal(lan.peek(7), 0, 'the frame ends first');
    pass(1e4);
    assert.equal(lan.peek(7), 0x82);
    write(0, 0xa1);
    assert.deepEqual([1, 2, 4, 12, 14].map(register => lan.peek(register)), [0x46, 0x80, 0x40, 4, 0x49]);
});

test('two boards meet on a simulated LAN', () => {
    const {lan} = createLanWorld(), boards = [pc(), pc({}, {network: {mac: PEER}})].map(options => createI80386DXMemoryBoard(options));
    for (const board of boards) {
        lan.attach(board.networkCard);
        board.stepPhase({reset: true});
    }
    for (let step = 0; step < 2000; step++) for (const board of boards) board.runPhases(250);
    // Each hears the broadcast of the other one, unless it has ended before the card listens.
    const counts = boards.map(board => board.snapshot().network);
    assert.deepEqual(counts.map(({sent}) => sent), [1, 1]);
    assert.ok(counts.some(({received}) => received === 1));
});

test('the option checks what it needs', () => {
    assert.throws(() => createI80386DXMemoryBoard({enabled: true, network: 1}), /network/);
    for (const [settings, message] of [[{port: 0x360}, /network\.port/], [{irq: 4}, /network\.irq/], [{mac: [1, 2, 3, 4, 5, 6]}, /network\.mac/],
        [{speed: 100}, /no setting speed/], [{irq: 10}, /requires atPIC/]]) {
        assert.throws(() => createI80386DXMemoryBoard({enabled: true, network: settings}), message);
    }
    const without = createI80386DXMemoryBoard({enabled: true});
    assert.equal(without.networkCard, null);
    assert.equal('network' in without.snapshot(), false);
});
