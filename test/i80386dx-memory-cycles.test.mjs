import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {I8259} from '../src/i8259.js';
import {Wired386DX8237} from '../src/experimental/i80386dx-8237.js';
import {I80386DXPGA} from '../src/experimental/i80386dx-pga.js';
import {
    createI80386DXBootROM, createI80386DXCOM1InterruptROM, createI80386DXFloppyDemoImage, createI80386DXFloppyROM,
    createI80386DXMemoryBoard, createI80386DXTimerInterruptROM, createI80386DXTimerPollROM
} from '../src/experimental/i80386dx-memory-board.js';
import {createProtectedModeROM, PROTECTED} from './helpers/i80386dx-protected-rom.mjs';

// Count the memory cycles which bypass the per-phase scheduler, so that a
// parity result cannot pass merely because every batch fell back to it.
let direct = 0, idle = 0, polls = 0, sends = 0, acknowledged = 0, batching = false;
const {haltedAt, runMemoryCycles} = I80386DXPGA.prototype;
I80386DXPGA.prototype.haltedAt = function(interruptLevel) {
    const halted = haltedAt.call(this, interruptLevel);
    if (halted) idle++;
    return halted;
};
I80386DXPGA.prototype.runMemoryCycles = function(limit, interruptLevel, store) {
    batching = true;
    try { return runMemoryCycles.call(this, limit, interruptLevel, store); }
    finally {
        batching = false;
        direct += store.completed;
        if (store.completed && store.last.kind === 'io-read') polls++;
        if (store.completed && store.last.kind === 'io-write') sends++;
    }
};

// Interrupts acknowledged inside a batch.
const {acknowledge} = I8259.prototype;
I8259.prototype.acknowledge = function() {
    if (batching) acknowledged++;
    return acknowledge.call(this);
};

// Floppy bytes offered to a batch, which only the direct path asks about.
let offered = 0;
const {get: plainFloppyBytes} = Object.getOwnPropertyDescriptor(Wired386DX8237.prototype, 'plainFloppyBytes');
Object.defineProperty(Wired386DX8237.prototype, 'plainFloppyBytes', {
    get() {
        const count = plainFloppyBytes.call(this);
        offered += count;
        return count;
    }
});

const BUDGETS = [1, 3, 4, 5, 7, 8, 9, 13, 31, 32, 33, 97, 250];

function boot(netBackend, options) {
    const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', netBackend, ...options});
    board.stepPhase({reset: true});
    return board;
}

function program(source) {
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(source, 0x100), 0x100);
    return rom;
}

function memory(board) {
    return board.describeTopology().parts.filter(({id}) => /^(ram|rom|text)\d+$/.test(id))
        .map(({id}) => [id, board.inspectMemory(id)]);
}

/** Run batches of uneven length beside a board stepped phase by phase. */
function compare(options, {limit = 6000, stepped = 'compiled', budgets = BUDGETS, prepare = () => {}, before = () => {}} = {}) {
    const batched = boot('compiled', options), reference = boot(stepped, options);
    for (const board of [batched, reference]) prepare(board);
    direct = idle = polls = sends = offered = acknowledged = 0;
    const serial = [];
    let checkpoints = 0, state = batched.snapshot();
    for (let turn = 0; state.phases < limit; turn++) {
        for (const board of [batched, reference]) before(board, turn);
        const start = batched.snapshot().phases;
        const budget = budgets[turn % budgets.length];
        state = batched.runPhases(budget);
        assert.ok(state.phases - start <= budget);
        while (reference.snapshot().phases < state.phases) reference.stepPhase();
        assert.deepEqual(state, reference.snapshot());
        assert.equal(batched.canCheckpoint(), reference.canCheckpoint());
        const bytes = batched.drainSerial();
        assert.deepEqual(bytes, reference.drainSerial());
        serial.push(...bytes);
        if (stepped === 'compiled' && batched.canCheckpoint()) {
            // This includes the drivers of every net and the bank latches.
            assert.deepEqual(batched.saveCheckpoint(), reference.saveCheckpoint());
            checkpoints++;
        }
        if (state.phases === start) break;
    }
    assert.deepEqual(memory(batched), memory(reference));
    return {state, checkpoints, direct, idle, polls, sends, offered, acknowledged, serial, batched, reference};
}

for (const stepped of ['compiled', 'reference']) {
    test(`direct memory cycles match ${stepped} phases through floppy DMA, IRQ6 and timer ticks`, () => {
        const {state, direct} = compare({
            floppy: true, atDMA: true, pic: true, pit: true, com1: true,
            rom: createI80386DXFloppyROM({count: 4, pic: true}), ...createI80386DXFloppyDemoImage()
        }, {stepped});
        assert.equal(state.cpu.status, 'halted');
        assert.equal(state.isa8237.transferred, 4);
        assert.ok(state.pit.ticks > 0);
        assert.ok(direct > 100, String(direct));
    });

    test(`direct memory cycles carry an interrupt into its handler beside ${stepped} phases`, () => {
        const {state, direct} = compare({
            pic: true, pit: true, interrupts: true, rom: createI80386DXTimerInterruptROM()
        }, {stepped, limit: 1500});
        assert.equal(state.cpu.interruptCount, 1);
        assert.equal(state.postByte, 0x86);
        assert.ok(direct > 20, String(direct));
    });
}

test('a timer edge inside running code interrupts on the same phase at every batch length', () => {
    const rom = createI80386DXTimerInterruptROM();
    const halt = rom.indexOf(0xf4, 0x100);
    assert.ok(halt > 0x100 && halt < 0x200);
    // Spin instead of halting, so the edge arrives in the middle of a run.
    rom.set([0x90, 0xeb, 0xfd], halt);
    for (const budget of [1, 4, 6, 63, 64, 65, 1000]) {
        const {state, direct} = compare({pic: true, pit: true, interrupts: true, rom}, {limit: 1500, budgets: [budget]});
        assert.equal(state.cpu.interruptCount, 1);
        // Shorter batches can stay out of step with the four-phase cycles.
        if (budget < 4) assert.equal(direct, 0);
        if (budget > 6) assert.ok(direct > 0);
    }
});

test('polled timer output and COM1 interrupts keep their phases', () => {
    const polled = compare({pic: true, pit: true, rom: createI80386DXTimerPollROM()}, {limit: 3000});
    assert.ok(polled.direct > 20);
    const echoed = compare({com1: true, pic: true, interrupts: true, rom: createI80386DXCOM1InterruptROM()}, {
        limit: 3000,
        before: (board, turn) => { if (turn === 12) assert.equal(board.serialIn(0x41), true); }
    });
    assert.ok(echoed.state.cpu.interruptCount > 0);
    assert.ok(echoed.direct > 20);
    assert.ok(echoed.idle > 0);
});

test('line-status polls join a batch until a read has an effect', () => {
    const source = `
        mov ax,0
        mov ds,ax
        mov dx,03fbh
        mov al,3
        out dx,al
        mov dx,03fdh
        mov cx,20
    empty:
        in al,dx
        mov [0600h],al
        dec cx
        jnz empty
    wait:
        in al,dx
        test al,1
        jz wait
        out 80h,al
        in al,dx
        out 80h,al
        mov dx,03f8h
        in al,dx
        out 80h,al
        out dx,al
        mov dx,03fdh
        in al,dx
        out 80h,al
        cli
        hlt
    `;
    let ended = 0;
    for (const stepped of ['compiled', 'reference']) for (const budgets of [[4], [5, 7, 13], [22, 35, 90], [1000]]) {
        const sent = new Set();
        const {state, checkpoints, polls} = compare({com1: true, pic: true, pit: true, rom: program(source)}, {
            limit: 9000, budgets, stepped,
            // The second byte overruns the single holding register.
            before: board => {
                if (board.snapshot().phases < 3500 || sent.has(board)) return;
                assert.equal(board.serialIn(0x41), true);
                board.serialIn(0x42);
                sent.add(board);
            }
        });
        assert.equal(state.cpu.status, 'halted');
        assert.equal(state.postWrites, 4);
        assert.equal(state.postByte, 0x60);
        if (stepped === 'compiled') assert.ok(checkpoints > 0);
        ended += polls;
    }
    // Batches which end on a poll leave the port's data drivers to release.
    assert.ok(ended > 10, `${ended} polls`);
});

test('reads see bytes stored behind an unchanged address, in every bank and on the text page', () => {
    const access = (segment, offset) => `
        mov ax,${segment}
        mov ds,ax
        mov al,[${offset}]
        mov ax,05aa5h
        mov [${offset}],ax
        mov bx,[${offset}]
        mov ax,bx
        mov [${offset}],ah
        mov al,[${offset}]
        out 80h,al
        mov al,[${offset}]
    `;
    const source = targets => `${targets.map(([segment, offset]) => access(segment, offset)).join('\n')}\ncli\nhlt`;
    let compared = 0;
    const short = [5, 7, 9, 10, 13, 17, 22, 35, 90].map(budget => ({limit: 9000, budgets: [budget]}));
    const narrow = [[0, 0x601], [0, 0x603], [0, 0xfffc]];
    const banks = [0, 0x2000, 0x4000, 0x6000, 0x8000].flatMap(segment => [[segment, 0x601], [segment, 0x603]]);
    const textTargets = [...banks, [0xb800, 0], [0xb800, 0xffe]];
    // Only the floppy BIOS board has the text page, and it supplies the ROM.
    const floppyImage = new Uint8Array(1024);
    floppyImage.set(assembleRaw(source(textTargets), 0x7c00));
    floppyImage.set([0x55, 0xaa], 0x1fe);
    for (const [options, targets, runs] of [
        [{sramBytes: 0x10000, rom: program(source(narrow))}, narrow, short],
        [{sramBytes: 0xa0000, rom: program(source(banks))}, banks, short],
        [{sramBytes: 0xa0000, floppy: true, atDMA: true, floppyBIOS: true, com1: true, pic: true, interrupts: true,
            floppyImage, floppyGeometry: {cylinders: 1, heads: 1, sectors: 2, bytesPerSector: 512}},
        textTargets, [{limit: 60000, budgets: [97, 250, 401]}]]
    ]) for (const run of runs) {
        const {state, checkpoints, direct} = compare(options, run);
        assert.equal(state.cpu.status, 'halted');
        assert.ok(state.postWrites >= targets.length);
        assert.equal(state.postByte, 0x5a);
        compared += checkpoints;
        assert.ok(direct > 40);
    }
    assert.ok(compared > 20, `${compared} checkpoints`);
});

test('code running from SRAM sees its own stores', () => {
    const {state} = compare({rom: program(`
        mov ax,0
        mov ds,ax
        mov al,0b0h
        mov [0600h],al
        mov al,033h
        mov [0601h],al
        mov ax,080e6h
        mov [0602h],ax
        mov al,0f4h
        mov [0604h],al
        mov al,077h
        mov [0601h],al
        jmp 0:0600h
    `)}, {limit: 3000});
    assert.equal(state.cpu.status, 'halted');
    assert.equal(state.postByte, 0x77);
});

const WIRING_ROM = program(`
    mov ax,0
    mov ds,ax
    mov al,1
    mov [0603h],al
    mov al,[0603h]
    out 80h,al
    hlt
`);

// Move the chip ends of some wires, as an author would when redrawing them.
const rewire = (part, pins) => wires => wires.map(link => link.to === part && Object.hasOwn(pins, link.toTerminal) ?
    {...link, toTerminal: pins[link.toTerminal]} : link);
const reversedPins = (prefix, count) => Object.fromEntries(Array.from({length: count}, (_, i) =>
    [`${prefix}${i}`, `${prefix}${count - 1 - i}`]));

test('wires forming the same nets run directly in any order', () => {
    const chained = wires => {
        // Run the chip select lines and one data line from chip to chip.
        const last = new Map();
        return wires.map(link => {
            if (!/^(ram|rom)\d$/.test(link.to) || !/^(a\d+|oeb)$/.test(link.toTerminal)) return link;
            const net = `${link.from}.${link.fromTerminal}`, previous = last.get(net) ?? {};
            last.set(net, {from: link.to, fromTerminal: link.toTerminal});
            return {...link, ...previous};
        });
    };
    for (const editWires of [
        wires => [...wires].reverse(),
        wires => wires.map(({from, fromTerminal, to, toTerminal}) =>
            ({from: to, fromTerminal: toTerminal.toUpperCase(), to: from, toTerminal: fromTerminal})),
        wires => [...wires, ...wires.slice(0, 40), {from: 'ram0', fromTerminal: 'a3', to: 'ram2', toTerminal: 'a3'}],
        chained
    ]) {
        const {state, direct} = compare({rom: WIRING_ROM, editWires}, {limit: 1000, stepped: 'reference'});
        assert.equal(state.postByte, 1);
        assert.ok(direct > 10, String(direct));
    }
});

test('permuted memory lines run directly and leave each bit where its wire goes', () => {
    const swapped = rewire('ram3', {d0: 'd1', d1: 'd0'});
    const inPlace = wires => {
        for (const link of wires) if (link.to === 'ram3' && /^d[01]$/.test(link.toTerminal)) {
            link.toTerminal = link.toTerminal === 'd0' ? 'd1' : 'd0';
        }
        return wires;
    };
    for (const editWires of [swapped, inPlace]) {
        const {state, direct, batched} = compare({rom: WIRING_ROM, editWires}, {limit: 1000, stepped: 'reference'});
        assert.equal(state.postByte, 1);
        assert.equal(batched.inspectMemory('ram3').bytes[0x603 >>> 2], 2);
        assert.ok(direct > 10, String(direct));
    }
    // A14 joins the reversal once the banks are large enough to use it.
    const rom = program(`
        mov ax,2000h
        mov ds,ax
        mov es,ax
        mov cx,20
        mov bx,0
        next:
        mov ax,bx
        mov [bx+0ffe0h],ax
        mov ax,[bx+0ffe0h]
        add dx,ax
        inc bx
        inc bx
        loop next
        mov ax,dx
        out 80h,al
        hlt
    `);
    for (const sramBytes of [0x20000, 0x40000, 0xa0000]) {
        const lane = rewire('ram2', {...reversedPins('d', 8), ...reversedPins('a', 15)});
        const bank = sramBytes > 0x20000 ? rewire('ram5', reversedPins('a', 15)) : wires => wires;
        const source = sramBytes > 0x20000 ? rom : WIRING_ROM;
        const {direct} = compare({rom: source, sramBytes, editWires: wires => bank(lane(wires))}, {limit: 9000});
        assert.ok(direct > 10, String(direct));
    }
});

test('a permuted ROM, traded chips and a high A14 keep their wired contents', () => {
    const trade = (a, b) => wires => wires.map(link => ({...link, to: link.to === a ? b : link.to === b ? a : link.to}));
    const highA14 = wires => wires.map(link => link.to === 'ram1' && link.toTerminal === 'a14' ?
        {...link, fromTerminal: 'vcc'} : link);
    for (const [editWires, check] of [
        [trade('ram0', 'ram3'), board => assert.equal(board.inspectMemory('ram0').bytes[0x180], 1)],
        [highA14, () => {}]
    ]) {
        const {state, direct, batched} = compare({rom: WIRING_ROM, editWires}, {limit: 1000, stepped: 'reference'});
        assert.equal(state.postByte, 1);
        check(batched);
        assert.ok(direct > 10);
    }
    // Burn the ROM for its wiring, then read it back through that wiring.
    const burned = WIRING_ROM.slice();
    for (let i = 1; i < burned.length; i += 4) burned[i] = (WIRING_ROM[i] & 0x7e) | (WIRING_ROM[i] >> 7) | ((WIRING_ROM[i] & 1) << 7);
    const {state, direct} = compare({rom: burned, editWires: rewire('rom1', {d0: 'd7', d7: 'd0'})}, {limit: 1000, stepped: 'reference'});
    assert.equal(state.postByte, 1);
    assert.ok(direct > 10);
});

test('a permuted bank follows floppy DMA and writes carried by the nets', () => {
    const editWires = wires => rewire('ram1', reversedPins('d', 8))(rewire('ram2', reversedPins('a', 14))(wires));
    const {state, direct} = compare({
        floppy: true, atDMA: true, pic: true, pit: true, com1: true, editWires,
        rom: createI80386DXFloppyROM({count: 4, pic: true}), ...createI80386DXFloppyDemoImage()
    });
    assert.equal(state.cpu.status, 'halted');
    assert.equal(state.isa8237.transferred, 4);
    assert.ok(direct > 100);
    const dma = compare({dma: true, rom: WIRING_ROM, editWires}, {limit: 900, before: (board, turn) => {
        if (turn % 3 === 0) board.requestDMA({kind: 'memory-write', address: 0x600, width: 4, value: 0x01020304 * (turn + 1)});
    }});
    assert.ok(dma.direct > 5);
});

test('a moved timer request still arrives on its own wire', () => {
    const moved = wires => wires.map(link => link.to !== 'pic' ? link :
        link.toTerminal === 'ir0' ? {...link, toTerminal: 'ir1'} : link.toTerminal === 'ir1' ? {...link, toTerminal: 'ir0'} : link);
    const rom = createI80386DXTimerInterruptROM();
    rom[0x10d - 2] = 0x24; // Install vector 9 in place of vector 8.
    const {state, direct} = compare({pit: true, pic: true, interrupts: true, rom, editWires: moved}, {limit: 1500});
    assert.equal(state.cpu.interruptCount, 1);
    assert.equal(state.cpu.status, 'halted');
    assert.ok(direct > 20);
});

test('wiring without a proven memory map never bypasses the nets', () => {
    const cut = (part, pin) => wires => wires.filter(link => link.to !== part || link.toTerminal !== pin);
    const join = (from, fromTerminal, to, toTerminal) => wires => [...wires, {from, fromTerminal, to, toTerminal}];
    const from = (part, pin, source) => wires => wires.map(link => link.to === part && link.toTerminal === pin ?
        {...link, fromTerminal: source} : link);
    for (const [name, editWires] of Object.entries({
        'data line cut': cut('ram3', 'd0'),
        'select cut': cut('ram0', 'csb'),
        'two data lines joined': join('ram3', 'd0', 'ram3', 'd1'),
        'address lines joined': join('ram3', 'a0', 'ram3', 'a1'),
        'address line held low': from('ram3', 'a13', 'a17'),
        'data line taken from another lane': wires => wires.map(link => link.to === 'ram3' && link.toTerminal === 'd0' ?
            {...link, fromTerminal: wires.find(other => other.to === 'ram0' && other.toTerminal === 'd0').fromTerminal} : link),
        'two chips on one select': from('ram1', 'csb', 'ram0_cs_n'),
        'write enable tied high': wires => wires.map(link => link.to === 'ram3' && link.toTerminal === 'web' ?
            {...link, from: 'inputs', fromTerminal: 'vcc'} : link),
        'output enable tied low': wires => wires.map(link => link.to === 'ram3' && link.toTerminal === 'oeb' ?
            {...link, from: 'inputs', fromTerminal: 'gnd'} : link),
        'POST on other data lines': wires => wires.map(link => link.to === 'post' && /^d[01]$/.test(link.toTerminal) ?
            {...link, toTerminal: link.toTerminal === 'd0' ? 'd1' : 'd0'} : link)
    })) {
        const run = (netBackend, step) => {
            let board;
            try {
                board = boot(netBackend, {rom: WIRING_ROM, editWires});
                step(board);
            } catch (error) { return {code: error.code, message: error.message, state: board?.snapshot()}; }
            return {state: board.snapshot(), memory: memory(board)};
        };
        direct = 0;
        const batched = run('compiled', board => { for (let i = 0; i < 10; i++) board.runPhases(60); });
        const expected = run('reference', board => {
            for (let i = 0; i < 600 && board.snapshot().cpu.status !== 'halted'; i++) board.stepPhase();
        });
        assert.equal(direct, 0, name);
        assert.deepEqual(batched, expected, name);
    }
});

test('a batch reports the same fault on the same phase', () => {
    const outside = 'mov ax,0a000h\nmov ds,ax\n';
    for (const [name, source] of [
        ['unsupported test register', 'mov al,1\ndb 0fh,24h,0f0h\nhlt'],
        ['unmapped write', `${outside}mov [0],ax\nhlt`],
        ['floating read', `${outside}mov al,[0]\nhlt`]
    ]) {
        const options = {rom: program(source), pit: true, pic: true};
        const catchFault = run => {
            try { run(); } catch (error) { return {code: error.code, message: error.message}; }
            assert.fail(name);
        };
        const stepped = boot('reference', options);
        const expected = catchFault(() => { for (let i = 0; i < 1500; i++) stepped.stepPhase(); });
        for (const budget of [5, 1500]) {
            const batched = boot('compiled', options);
            direct = 0;
            assert.deepEqual(catchFault(() => { for (let i = 0; i < 1500; i += budget) batched.runPhases(budget); }), expected, name);
            assert.ok(direct > 0);
            assert.deepEqual(batched.snapshot(), stepped.snapshot(), name);
            assert.deepEqual(memory(batched), memory(stepped), name);
            assert.throws(() => batched.runPhases(1), {code: 'BOARD_FAULTED'});
        }
    }
});

test('a held or DMA-requesting board returns to phase scheduling between batches', () => {
    const {state, direct} = compare({
        dma: true, pit: true, pic: true, interrupts: true, rom: createI80386DXTimerInterruptROM()
    }, {limit: 1500, before: (board, turn) => {
        if (turn % 5 === 2) board.requestDMA({kind: turn % 2 ? 'memory-write' : 'memory-read', address: 0x503, width: 4, value: turn});
        if (turn % 7 === 3) for (let i = 0; i < 3; i++) board.stepPhase({holdLevel: true, holdReady: true});
    }});
    assert.equal(state.cpu.interruptCount, 1);
    assert.ok(direct > 20);
});

test('a halted CPU wakes on the same phase after skipping to each timer edge', () => {
    // Counter 0 in mode 3 interrupts periodically while the loop halts.
    const source = divisor => `
        mov ax,0
        mov ds,ax
        mov ss,ax
        mov sp,08000h
        mov ax,0200h
        mov [020h],ax
        mov ax,0f000h
        mov [022h],ax
        mov al,013h
        out 20h,al
        mov al,8
        out 21h,al
        mov al,1
        out 21h,al
        mov al,0feh
        out 21h,al
        mov al,036h
        out 43h,al
        mov al,${divisor & 255}
        out 40h,al
        mov al,${divisor >> 8}
        out 40h,al
        sti
    idle:
        hlt
        jmp idle
    `;
    for (const divisor of [60, 61, 300]) for (const budgets of [[1000], [2], [3, 4, 5, 77, 4096]]) {
        const rom = program(source(divisor));
        rom.set([0xb0, 0x20, 0xe6, 0x20, 0xe6, 0x80, 0xcf], 0x200); // EOI, count at the POST latch, IRET
        const stepped = budgets[0] === 1000 ? 'reference' : 'compiled';
        const {state, idle} = compare({pic: true, pit: true, interrupts: true, rom}, {limit: 9000, budgets, stepped});
        assert.ok(state.cpu.interruptCount > 1);
        assert.equal(state.postWrites, state.cpu.interruptCount - (state.cpu.status === 'halted' ? 0 : 1));
        assert.equal(idle > 0, budgets[0] !== 2);
    }
});

// Plain bytes, the divisor behind DLAB, loopback, then the transmitter interrupt.
const comSender = `
    mov ax,0
    mov ss,ax
    mov sp,07000h
    mov dx,03f8h
    mov cx,40
plain:
    mov al,cl
    out dx,al
    add dx,5
ready:
    in al,dx
    test al,20h
    jz ready
    sub dx,5
    dec cx
    jnz plain
    mov dx,03fbh
    mov al,83h
    out dx,al
    mov dx,03f8h
    mov al,0ch
    out dx,al
    mov dx,03fbh
    mov al,3
    out dx,al
    mov dx,03fch
    mov al,10h
    out dx,al
    mov dx,03f8h
    mov al,5ah
    out dx,al
    mov dx,03fch
    mov al,8
    out dx,al
    mov dx,03f9h
    mov al,2
    out dx,al
    mov dx,03f8h
    mov al,41h
    out dx,al
    in al,dx
    out 80h,al
    mov dx,03fah
    in al,dx
    mov dx,03f8h
    mov al,42h
    out dx,al
    cli
    hlt
`;

test('bytes sent by COM1 join a batch until one has another effect', () => {
    const base = {com1: true, pic: true, pit: true, rom: program(comSender)};
    let ended = 0;
    for (const stepped of ['compiled', 'reference']) for (const budgets of [[4], [5, 7, 13], [22, 35, 90], [1000]]) {
        const {state, checkpoints, sends, serial} = compare(base, {limit: 9000, budgets, stepped});
        assert.equal(state.cpu.status, 'halted');
        assert.equal(state.postByte, 0x5a);
        assert.deepEqual(serial, [...Array.from({length: 40}, (_, i) => 40 - i), 0x41, 0x42]);
        if (stepped === 'compiled') assert.ok(checkpoints > 0);
        ended += sends;
    }
    // Batches which end on a sent byte publish the levels of its cycle.
    assert.ok(ended > 10, `${ended} bytes`);
    const crossed = compare({...base, editWires: wires => wires.map(link => link.to === 'com1' && /^d[01]$/.test(link.toTerminal) ?
        {...link, toTerminal: link.toTerminal === 'd0' ? 'd1' : 'd0'} : link)}, {limit: 9000, budgets: [1000]});
    assert.equal(crossed.direct, 0);
    assert.deepEqual(crossed.serial.slice(0, 4), [40, 39, 37, 38]);
});

test('a quiet run stops at the first sample with serial output waiting', () => {
    const options = {com1: true, pic: true, pit: true, rom: program(comSender)};
    for (const samplePhases of [1, 3, 37, 64, 1024]) for (const budget of [1, 250, 9000]) {
        const board = boot('compiled', options), reference = boot('compiled', options);
        const waiting = reference.drainSerial();
        direct = 0;
        for (let turn = 0, state = board.snapshot(); state.phases < 9000 && state.cpu.status !== 'halted'; turn++) {
            const start = state.phases;
            state = board.runWhileSerialQuiet(budget, samplePhases);
            let expected, elapsed;
            do {
                reference.stepPhase();
                waiting.push(...reference.drainSerial());
                expected = reference.snapshot();
                elapsed = expected.phases - start;
            } while (elapsed < budget && expected.cpu.status !== 'halted' && !(waiting.length && elapsed % samplePhases === 0));
            assert.deepEqual(state, expected, `samples of ${samplePhases}, budget ${budget}`);
            // Now and then the caller leaves output waiting.
            if (turn % 5 !== 4) assert.deepEqual(board.drainSerial(), waiting.splice(0));
        }
        assert.ok(budget < 9 || direct > 100, `${direct} direct cycles`);
    }
});

// The BIOS halts for IRQ6 while the diskette controller moves its sectors.
const floppyReader = (editWires = wires => wires) => {
    const floppyImage = Uint8Array.from({length: 18 * 512}, (_, i) => i * 7 + (i >>> 8));
    floppyImage.set(assembleRaw(`
        mov ax,0
        mov ds,ax
        mov es,ax
        mov bx,09001h
        mov ax,0203h
        mov cx,2
        mov dx,0
        int 13h
        mov ax,0201h
        mov bx,0a000h
        mov cx,5
        int 13h
        mov al,ah
        out 80h,al
        cli
        hlt
    `, 0x7c00));
    floppyImage.set([0x55, 0xaa], 0x1fe);
    return {floppyImage, floppyGeometry: {cylinders: 1, heads: 1, sectors: 18, bytesPerSector: 512}, editWires,
        sramBytes: 0xa0000, floppy: true, atDMA: true, floppyBIOS: true, com1: true, pic: true, pit: true, interrupts: true};
};
const sram = (board, address, length) => Uint8Array.from({length}, (_, i) =>
    board.inspectMemory(`ram${(address + i) & 3}`).bytes[(address + i) >>> 2]);

test('floppy bytes move whole beside a halted CPU at every batch length', () => {
    const options = floppyReader();
    for (const [stepped, budgets] of [['reference', [1000]], ['compiled', [4096]], ['compiled', [11, 16, 17, 64, 97, 250]]]) {
        const {state, offered, checkpoints, batched} = compare(options, {limit: 120000, stepped, budgets});
        assert.equal(state.cpu.status, 'halted');
        assert.equal(state.postByte, 0);
        assert.equal(state.isa8237.transferred, 5 * 512);
        assert.deepEqual(sram(batched, 0x9001, 3 * 512), options.floppyImage.slice(512, 4 * 512));
        assert.deepEqual(sram(batched, 0xa000, 512), options.floppyImage.slice(4 * 512, 5 * 512));
        assert.ok(offered > 1000, `${offered} bytes`);
        if (stepped === 'compiled') assert.ok(checkpoints > 0);
    }
});

// Copy three sectors to the end of track 0, then format track 1.
const floppyWriter = () => {
    const options = {...floppyReader(), floppyWritable: true,
        floppyGeometry: {cylinders: 2, heads: 1, sectors: 18, bytesPerSector: 512}};
    const floppyImage = new Uint8Array(2 * 18 * 512);
    floppyImage.set(options.floppyImage);
    floppyImage.set(assembleRaw(`
        mov ax,0
        mov ds,ax
        mov es,ax
        mov bx,09001h
        mov ax,0204h
        mov cx,2
        mov dx,0
        int 13h
        mov ax,0303h
        mov cx,10
        int 13h
        jc done
        mov bx,09601h
        mov ax,0512h
        mov cx,0100h
        int 13h
    done:
        mov al,ah
        out 80h,al
        cli
        hlt
    `, 0x7c00));
    // One cylinder, head, sector and size record for each sector of the track.
    for (let sector = 1; sector <= 18; sector++) floppyImage.set([1, 0, sector, 2], 4 * 512 + (sector - 1) * 4);
    return {...options, floppyImage};
};

test('floppy writes and formatting move whole bytes out of SRAM at every batch length', () => {
    const options = floppyWriter();
    const expected = options.floppyImage.slice();
    expected.copyWithin(9 * 512, 512, 4 * 512);
    expected.fill(0xf6, 18 * 512);
    for (const [stepped, budgets] of [['reference', [1000]], ['compiled', [4096]], ['compiled', [11, 16, 17, 64, 97, 250]]]) {
        const {state, offered, checkpoints, batched, reference} = compare(options, {limit: 120000, stepped, budgets});
        assert.equal(state.cpu.status, 'halted');
        assert.equal(state.postByte, 0);
        assert.equal(state.isa8237.transferred, 8 * 512 + 18 * 4);
        assert.deepEqual(batched.exportFloppyImage(), expected);
        assert.deepEqual(reference.exportFloppyImage(), expected);
        assert.ok(offered > 3000, `${offered} bytes`);
        if (stepped === 'compiled') assert.ok(checkpoints > 0);
    }
});

test('serial input, EOP# and edited wiring interrupt whole floppy bytes', () => {
    const during = (first, act) => {
        const seen = new Map();
        return (board, turn) => {
            const {isa8237} = board.snapshot();
            if (isa8237.transferred < first || !isa8237.requesting) return;
            const count = seen.get(board) ?? 0;
            seen.set(board, count + 1);
            act(board, count, turn);
        };
    };
    const budgets = [97, 250];
    const serial = compare(floppyReader(), {limit: 60000, budgets, before: during(700, (board, count) => {
        if (count === 0 || count === 3) board.serialIn(0x41 + count);
    })});
    assert.equal(serial.state.isa8237.transferred, 5 * 512);
    assert.ok(serial.offered > 500);
    const ended = compare(floppyReader(), {limit: 60000, budgets, before: during(700, (board, count) => {
        if (count < 2) assert.ok(board.setDMA8237EOP('primary', count === 0));
    })});
    assert.ok(ended.state.isa8237.externalEnds > 0);
    assert.ok(ended.offered > 0);
    // Swap two data pins of the diskette adapter. They carry every fourth byte.
    const options = floppyReader(wires => wires.map(link => link.from === 'fdc_dma' && /^d[01]$/.test(link.fromTerminal) ?
        {...link, fromTerminal: link.fromTerminal === 'd0' ? 'd1' : 'd0'} : link));
    const swapped = compare(options, {limit: 30000, budgets: [1000]});
    assert.equal(swapped.offered, 0);
    assert.ok(swapped.state.isa8237.transferred >= 512);
    assert.deepEqual(sram(swapped.batched, 0x7c00, 512),
        options.floppyImage.slice(0, 512).map((byte, i) =>
            i & 3 ? byte : (byte & 0xfc) | ((byte & 1) << 1) | ((byte >> 1) & 1)));
});

const out = (port, ...values) => `mov dx,0${port.toString(16)}h\n` + values.map(value => `mov al,${value}\nout dx,al\n`).join('');
const seen = port => `mov dx,0${port.toString(16)}h\nin al,dx\nout 80h,al\n`;

test('floppy, DMA and interrupt controller setup joins a batch until it has another effect', () => {
    const base = {floppy: true, atDMA: true, pic: true, pit: true, com1: true, ...createI80386DXFloppyDemoImage()};
    const source = [
        out(0x20, 0x13), out(0x21, 8, 1, 0xff),
        out(0x3f2, 0x0c), seen(0x3f7),
        'mov dx,03f4h\nmov cx,40\nready:\nin al,dx\ndec cx\njnz ready\n',
        // Leaving reset queued four statuses and IRQ6. Each command returns one.
        ...Array.from({length: 4}, () => out(0x3f5, 8) + seen(0x3f5) + seen(0x3f5)),
        out(0x3f5, 3, 0xdf, 2), out(0x3f5, 4, 0), seen(0x3f4), seen(0x3f5),
        out(0xd6, 0xc0), out(0xd4, 0),
        out(0x0c, 0), out(0x0b, 0x46), out(0x04, 0, 6), out(0x05, 0xff, 1), out(0x81, 0), out(0x0a, 2), seen(0x08),
        // Channels 0, 1 and 3 have no device, so unmasking them requests nothing.
        out(0x0b, 0x58, 0x65, 0xc3), out(0x82, 1), out(0x0a, 0, 1, 3),
        // One sector to 600h, with the channel masked until the controller requests it.
        out(0x0a, 6), out(0x3f5, 0x46, 0, 0, 0, 1, 2, 1, 0x1b, 0xff), out(0x0c, 0), out(0x0a, 2),
        'mov dx,03f4h\nbusy:\nin al,dx\ntest al,40h\njz busy\n',
        ...Array.from({length: 7}, () => seen(0x3f5)), seen(0x08), out(0x20, 0x20), 'cli\nhlt'
    ].join('');
    let ended = 0;
    for (const [stepped, budgets] of [['reference', [1000]], ['compiled', [4, 9]], ['compiled', [5, 7, 13, 90]], ['compiled', [4096]]]) {
        const {state, direct, polls, checkpoints, batched} = compare({...base, rom: program(source)}, {limit: 60000, stepped, budgets});
        assert.equal(state.fault, null);
        assert.equal(state.cpu.status, 'halted');
        assert.equal(state.isa8237.transferred, 512);
        assert.deepEqual(sram(batched, 0x600, 512), base.floppyImage.slice(0, 512));
        ended += polls;
        assert.ok(direct > 100);
        if (stepped === 'compiled') assert.ok(checkpoints > 0);
    }
    // Batches which end on a read leave the controller's data drivers to release.
    assert.ok(ended > 10, `${ended} reads`);
});

test('a recalibration interrupts again after a reset interrupt which nobody asked about', () => {
    const base = {floppy: true, atDMA: true, pic: true, pit: true, com1: true, ...createI80386DXFloppyDemoImage()};
    let address = 0x600;
    const kept = port => `mov dx,${port}\nin al,dx\nmov [${address++}],al\n`;
    const poll = () => out(0x20, 0x0c) + kept(0x20);
    const source = [
        'xor ax,ax\nmov ds,ax\n', out(0x20, 0x13), out(0x21, 8, 1, 0xbf), out(0x3f2, 0x0c),
        poll(), out(0x20, 0x20), poll(), out(0x3f5, 3, 0xdf, 2), poll(), out(0x3f5, 7, 0), poll(), out(0x20, 0x20),
        out(0x3f5, 8), kept(0x3f5), kept(0x3f5), out(0x3f5, 8), kept(0x3f5), poll(), 'cli\nhlt'
    ].join('');
    for (const [stepped, budgets] of [['reference', [1000]], ['compiled', BUDGETS], ['compiled', [4096]]]) {
        const {state, batched} = compare({...base, rom: program(source)}, {limit: 20000, stepped, budgets});
        assert.equal(state.fault, null);
        assert.equal(state.cpu.status, 'halted');
        assert.deepEqual([...sram(batched, 0x600, 8)], [0x86, 0, 0, 0x86, 0x20, 0, 0x80, 0]);
    }
});

test('READ ID names each sector in turn, and an invalid command returns 80h', () => {
    const base = {floppy: true, atDMA: true, pic: true, pit: true, com1: true, floppyImage: new Uint8Array(9 * 512),
        floppyGeometry: {cylinders: 1, heads: 1, sectors: 9, bytesPerSector: 512}};
    let address = 0x600;
    const keep = count => Array.from({length: count}, () => `in al,dx\nmov [${address++}],al\n`).join('');
    const source = [
        'xor ax,ax\nmov ds,ax\n', out(0x20, 0x13), out(0x21, 8, 1, 0xff), out(0x3f2, 0x0c),
        ...Array.from({length: 4}, () => out(0x3f5, 8) + seen(0x3f5) + seen(0x3f5)),
        out(0x3f5, 0x4a, 0), keep(7), out(0x3f5, 0x4a, 0), keep(7),
        out(0x3f5, 0x10), keep(1), 'cli\nhlt'
    ].join('');
    for (const [stepped, budgets] of [['reference', [1000]], ['compiled', BUDGETS], ['compiled', [4096]]]) {
        const {state, batched} = compare({...base, rom: program(source)}, {limit: 20000, stepped, budgets});
        assert.equal(state.fault, null);
        assert.equal(state.cpu.status, 'halted');
        assert.deepEqual([...sram(batched, 0x600, 15)], [0, 0, 0, 0, 0, 1, 2, 0, 0, 0, 0, 0, 2, 2, 0x80]);
    }
});

test('a program moves sectors itself when SPECIFY turns DMA off', () => {
    const geometry = {cylinders: 1, heads: 1, sectors: 2, bytesPerSector: 512};
    const floppyImage = Uint8Array.from({length: 1024}, (_, i) => (i * 7 + (i >>> 8)) & 0xff);
    const base = {floppy: true, atDMA: true, pic: true, pit: true, floppyImage, floppyGeometry: geometry, floppyWritable: true};
    let label = 0;
    // Wait for RQM, and leave once the controller has no more bytes to move.
    const poll = move => {
        const n = label++;
        return `poll${n}:\nmov dx,03f4h\nin al,dx\ntest al,80h\njz poll${n}\ntest al,20h\njz done${n}\n` +
            `inc dx\n${move}jmp poll${n}\ndone${n}:\n`;
    };
    const results = at => 'mov dx,03f5h\n' + Array.from({length: 7}, (_, i) => `in al,dx\nmov [${at + i}],al\n`).join('');
    const source = [
        'xor ax,ax\nmov ds,ax\n', out(0x20, 0x13), out(0x21, 8, 1, 0xff), out(0x3f2, 0x0c),
        ...Array.from({length: 4}, () => out(0x3f5, 8) + seen(0x3f5) + seen(0x3f5)),
        out(0x3f5, 3, 0xdf, 3),
        // Sector 1 to 800h, then the same bytes to sector 2.
        out(0x3f5, 0x46, 0, 0, 0, 1, 2, 1, 0x1b, 0xff), 'mov bx,800h\n', poll('in al,dx\nmov [bx],al\ninc bx\n'), results(0x600),
        out(0x3f5, 0x45, 0, 0, 0, 2, 2, 2, 0x1b, 0xff), 'mov bx,800h\n', poll('mov al,[bx]\ninc bx\nout dx,al\n'), results(0x610),
        'cli\nhlt'
    ].join('');
    for (const [stepped, budgets] of [['compiled', [5, 7, 13, 90]], ['reference', [4096]]]) {
        const {state, batched} = compare({...base, rom: program(source)}, {limit: 100000, stepped, budgets});
        assert.equal(state.fault, null);
        assert.equal(state.cpu.status, 'halted');
        assert.equal(state.isa8237.transferred, 0);
        assert.deepEqual(sram(batched, 0x800, 512), floppyImage.slice(0, 512));
        // Without a terminal count both commands run past their last sector.
        for (const at of [0x600, 0x610]) assert.deepEqual([...sram(batched, at, 7)], [0x40, 0x80, 0, 1, 0, 1, 2]);
        const image = batched.exportFloppyImage();
        for (const at of [0, 512]) assert.deepEqual(image.slice(at, at + 512), floppyImage.slice(0, 512));
    }
});

// Everything here leaves OUT and INT where they are: counts latched and read, masks and an EOI without a request.
const quietPorts = secondary => {
    const pics = secondary ? [0x20, 0xa0] : [0x20];
    return `
    ${out(0x43, 0x00)}${seen(0x40)}${seen(0x40)}${seen(0x40)}${seen(0x40)}
        nop
    ${out(0x43, 0x80)}${seen(0x42)}${seen(0x42)}
    ${pics.map(port => seen(port + 1) + out(port + 1, 0xff) + seen(port + 1) + out(port + 1, 0xfb) + seen(port) +
        out(port, 0x20, 0x62)).join('')}`;
};

test('timer counts and interrupt masks join a batch at the tick they fall on', () => {
    for (const atPIC of [false, true]) {
        const options = {pit: true, speaker: true, pic: true, interrupts: true, com1: true,
            ...(atPIC && {atPIC: true, refreshTimer: true, rtc: true, atDMA: true, floppy: true, ...createI80386DXFloppyDemoImage()})};
        const rom = program(`
            ${out(0x20, atPIC ? 0x11 : 0x13)}${out(0x21, 8, ...(atPIC ? [4] : []), 1, 0xfb)}
            ${atPIC ? out(0xa0, 0x11) + out(0xa1, 0x70, 2, 1, 0xff) : ''}
            ${out(0x43, 0x34)}${out(0x40, 0x34, 0x12)}${out(0x43, 0xb6)}${out(0x42, 37, 0)}${atPIC ? out(0x43, 0x54) + out(0x41, 18) : ''}
            ${out(0x61, 1)}
            mov cx,12
        again:
            ${quietPorts(atPIC)}
            ${atPIC ? out(0x43, 0x40) + seen(0x41) + seen(0x61) : ''}
            dec cx
            jz done
            jmp near ptr again
        done:
            cli
            hlt
        `);
        for (const [stepped, budgets] of [['reference', [1000]], ['compiled', BUDGETS], ['compiled', [4, 9]], ['compiled', [4096]]]) {
            const {state, direct, polls, sends, checkpoints} = compare({...options, rom}, {limit: 60000, stepped, budgets});
            assert.equal(state.fault, null);
            assert.equal(state.cpu.status, 'halted');
            assert.ok(direct > 600, String(direct));
            if (stepped === 'compiled' && budgets.length > 1) {
                assert.ok(polls > 5 && sends > 5, `${polls} reads, ${sends} writes`);
                assert.ok(checkpoints > 0);
            }
        }
    }
});

test('clock, keyboard status, display and POST ports join a batch at the phase they fall on', () => {
    const clock = (register, port = 0x71) => `mov al,${register}\nout 70h,al\n` + seen(port);
    const base = {pit: true, speaker: true, refreshTimer: true, pic: true, atPIC: true, interrupts: true, com1: true, rtc: true,
        resetPort: true, cga: true};
    const source = keyboard => `
        ${out(0x20, 0x11)}${out(0x21, 8, 4, 1, 0xfb)}${out(0xa0, 0x11)}${out(0xa1, 0x70, 2, 1, 0xfe)}
        ${out(0x70, 0x0a)}${out(0x71, 0x26)}
        ${out(0x70, 0x0b)}${out(0x71, 0x42)}
        ${out(0x3d8, 0x29)}
        mov cx,20
    again:
        ${clock(0)}${clock(0x0a)}${clock(0x8b)}${clock(0x0d)}${clock(0x0e, 0x70)}
        ${seen(0x64)}${seen(0x64)}
        ${out(0x3d4, 0x0e)}${out(0x3d5, 1)}${out(0x3d4, 0x0f)}${out(0x3d5, 0x23)}${seen(0x3d5)}${seen(0x3da)}
        ${clock(0x0c)}${clock(0x0c)}
        nop
        ${seen(0x3da)}${seen(0x64)}
        dec cx
        jz done
        jmp near ptr again
    done:
        ${keyboard ? seen(0x64) + seen(0x60) : out(0x80, 0x5a)}
        cli
        hlt
    `;
    for (const keyboard of [false, true]) {
        const options = {...base, keyboard, rom: program(source(keyboard))};
        for (const [stepped, budgets] of [['reference', [1000]], ['compiled', BUDGETS], ['compiled', [4, 9]], ['compiled', [4096]]]) {
            const {state, direct, polls, sends, checkpoints} = compare(options, {
                limit: 90000, stepped, budgets,
                // The byte arrives between two status reads.
                before(board, turn) { if (keyboard && turn === 1) assert.equal(board.keyboardIn([0x1e]), true); }
            });
            assert.equal(state.fault, null);
            assert.equal(state.cpu.status, 'halted');
            assert.equal(state.postByte, keyboard ? 0x1e : 0x5a);
            // Budgets of 4 and 9 leave half of the cycles out of step.
            const share = direct * 4 / state.phases;
            assert.ok(share > (budgets.length === 2 ? 0.4 : 0.8), String(share));
            if (stepped === 'compiled' && budgets.length > 1) {
                assert.ok(polls > 5 && sends > 5, `${polls} reads, ${sends} writes`);
                assert.ok(checkpoints > 0);
            }
        }
    }
});

test('interrupts through the secondary PIC join a batch', () => {
    // The clock interrupts the handler of COM1 on IR12 only under special full nesting, and the timer interrupts both.
    const save = 'push ax\npush dx\n', leave = 'pop dx\npop ax\niret\n';
    const end = `
        ${out(0xa0, 0x20, 0x0b)}
        in al,dx
        out 80h,al
        cmp al,0
        jne ended
        ${out(0x20, 0x20)}
    ended:
        ${leave}`;
    const handlers = {
        0x20: `${save}inc bl\n${seen(0x40)}${out(0x20, 0x20)}${leave}`,
        0x70: `${save}inc bh\n${out(0x70, 0x0c)}${seen(0x71)}${seen(0x71)}${end}`,
        0x74: `${save}${seen(0x3fa)}
            push cx
            mov cx,60
            sti
        linger:
            loop linger
            cli
            pop cx
            ${end}`
    };
    const source = icw4 => `
        xor ax,ax
        mov ds,ax
        mov ss,ax
        mov sp,8000h
        mov bx,0
        ${Object.keys(handlers).map((vector, i) => `
            mov word ptr [${vector * 4}],${0x800 + i * 0x100}
            mov word ptr [${vector * 4 + 2}],0f000h`).join('')}
        ${out(0x20, 0x11)}${out(0x21, 0x20, 4, icw4, 0xfa)}${out(0xa0, 0x11)}${out(0xa1, 0x70, 2, 1, 0xee)}
        ${out(0x43, 0x34)}${out(0x40, 250, 0)}
        ${out(0x70, 0x0a)}${out(0x71, 0x23)}${out(0x70, 0x0b)}${out(0x71, 0x42)}${out(0x3fc, 8)}
        sti
    again:
        ${out(0x3f9, 0, 2)}
        mov cx,40
    wait_loop:
        loop wait_loop
        jmp again
    `;
    const editWires = wires => wires.map(link => link.from === 'com1' && link.fromTerminal === 'irq' ?
        {from: 'inputs', fromTerminal: 'gnd', to: 'pic', toTerminal: 'ir4'} :
        link.to === 'pic_secondary' && link.toTerminal === 'ir4' ? {...link, from: 'com1', fromTerminal: 'irq'} : link);
    for (const icw4 of [0x01, 0x11]) {
        const rom = program(source(icw4));
        Object.values(handlers).forEach((handler, i) => rom.set(assembleRaw(handler, 0x800 + i * 0x100), 0x800 + i * 0x100));
        const options = {pit: true, speaker: true, refreshTimer: true, pic: true, atPIC: true, interrupts: true, com1: true, rtc: true,
            rom, editWires};
        for (const [stepped, budgets] of [['reference', [1000]], ['compiled', BUDGETS], ['compiled', [250, 97]], ['compiled', [4096]]]) {
            const vectors = new Set();
            let nested = false;
            const {state, direct, acknowledged} = compare(options, {
                limit: 60000, stepped, budgets,
                before(board) {
                    const {cpu, picSecondary} = board.snapshot();
                    vectors.add(cpu.lastVector);
                    nested ||= picSecondary.isr === 0x11;
                }
            });
            assert.equal(state.fault, null);
            assert.ok(state.cpu.interruptCount > 100, String(state.cpu.interruptCount));
            // Both controllers count a vector of the secondary one.
            assert.ok(acknowledged > state.cpu.interruptCount, String(acknowledged));
            assert.ok(direct * 4 / state.phases > 0.85, String(direct * 4 / state.phases));
            if (budgets === BUDGETS) {
                assert.deepEqual([0x20, 0x70, 0x74].filter(vector => !vectors.has(vector)), []);
                assert.equal(nested, icw4 === 0x11);
            }
        }
    }
});

test('disk commands and whole transfers agree with a stepped board beside their interrupts', () => {
    const task = (count, sector, command) => `
        mov bp,0
        ${out(0x1f1, 0)}${out(0x1f2, count)}${out(0x1f3, sector)}${out(0x1f4, 1)}${out(0x1f5, 0)}${out(0x1f6, 0xa1)}${out(0x1f7, command)}`;
    const asked = label => `
    ${label}:
        cmp bp,0
        je ${label}
        mov bp,0`;
    // The last word of a sector is followed by more of the same instruction, which the busy drive ignores.
    const words = (opcode, count) => `
        mov si,0
        mov cx,${count}
        mov dx,1f0h
        db 0f3h, ${opcode}`;
    const source = disabled => `
        xor ax,ax
        mov ds,ax
        mov es,ax
        mov ss,ax
        mov sp,8000h
        mov word ptr [20h],800h
        mov word ptr [22h],0f000h
        mov word ptr [1d8h],900h
        mov word ptr [1dah],0f000h
        cld
        ${out(0x20, 0x11)}${out(0x21, 8, 4, 1, 0xfa)}${out(0xa0, 0x11)}${out(0xa1, 0x70, 2, 1, disabled ? 0xff : 0xbf)}
        ${out(0x43, 0x34)}${out(0x40, 250, 0)}
        sti
        ${disabled ? out(0x3f6, 2) : out(0x3f6, 0)}
        mov di,4000h
        ${task(2, 3, 0x20)}
        ${disabled ? 'mov cx,400\nfirst:\nloop first' : asked('first')}
        ${words('6dh', 256 + 9)}
        ${disabled ? 'second:\nmov dx,1f7h\nin al,dx\ntest al,8\njz second' : asked('second')}
        ${words('6dh', 256)}
        ${task(1, 5, 0x30)}
        ${words('6fh', 256 + 3)}
        ${disabled ? '' : asked('third')}
        ${task(1, 1, 0x91)}
        ${seen(0x1f7)}${seen(0x1f1)}${seen(0x3f6)}
        ${out(0x3f6, disabled ? 6 : 4)}${seen(0x3f6)}${seen(0x1f7)}${out(0x3f6, disabled ? 2 : 0)}${seen(0x3f6)}${seen(0x1f7)}${seen(0x1f1)}
        ${out(0x80, 0xa5)}
        cli
        hlt
    `;
    const image = Uint8Array.from({length: 4 * 2 * 9 * 512}, (_, i) => (i * 7 + (i >> 9)) & 255);
    for (const disabled of [false, true]) {
        const rom = program(source(disabled));
        rom.set(assembleRaw(`push ax\npush dx\n${out(0x20, 0x20)}pop dx\npop ax\niret`, 0x800), 0x800);
        rom.set(assembleRaw(`push ax\npush dx\n${seen(0x1f7)}inc bp\n${out(0xa0, 0x20)}${out(0x20, 0x20)}pop dx\npop ax\niret`, 0x900), 0x900);
        const options = {pit: true, speaker: true, refreshTimer: true, pic: true, atPIC: true, interrupts: true, com1: true, rtc: true, rom,
            hardDisk: {image, cylinders: 4, heads: 2, sectors: 9}};
        for (const [stepped, budgets] of [['reference', [1000]], ['compiled', BUDGETS], ['compiled', [250, 97]], ['compiled', [4096]]]) {
            const {state, direct, batched, reference} = compare(options, {limit: 90000, stepped, budgets});
            assert.equal(state.fault, null);
            assert.equal(state.postByte, 0xa5);
            assert.deepEqual(batched.exportHardDiskImage(), reference.exportHardDiskImage());
            assert.notDeepEqual(batched.exportHardDiskImage(), image);
            assert.ok(direct * 4 / state.phases > (budgets === BUDGETS ? 0.8 : 0.9), String(direct * 4 / state.phases));
        }
    }
});

test('accessed and dirty bits of fresh pages are set at the phase a stepped board sets them', () => {
    // Pages 4000h to 6000h lose their accessed and dirty bits, and so does the directory entry on every round.
    const rom = createProtectedModeROM({timerWork: `
        push es
        push bx
        push cx
        push si
        push di
        mov ax,10h
        mov es,ax
        mov cx,6
    renew:
        push cx
        mov bx,2000h
        and word ptr [bx],0ff9fh
        mov bx,3010h
        and word ptr [bx],0ff9fh
        and word ptr [bx+4],0ff9fh
        and word ptr [bx+8],0ff9fh
        db 0fh, 20h, 0d8h
        db 0fh, 22h, 0d8h
        test cx,1
        jz strings
        mov ax,[4100h]
        mov [4102h],ax
        inc word ptr [5100h]
        xchg ax,[6100h]
        jmp renewed
    strings:
        mov si,4ffch
        mov di,5ffch
        mov cx,4
        cld
        db 0f3h
        movsw
    renewed:
        pop cx
        dec cx
        jnz renew
        pop di
        pop si
        pop cx
        pop bx
        pop es
    `});
    const options = {pit: true, speaker: true, pic: true, interrupts: true, dma: true, rom};
    for (const [stepped, budgets] of [['reference', [1000]], ['compiled', BUDGETS], ['compiled', [11, 97, 503]], ['compiled', [4096]]]) {
        const {state, batched} = compare(options, {limit: 150000, stepped, budgets});
        assert.equal(state.fault, null);
        assert.equal(state.postByte, PROTECTED.exitPost);
        const entries = sram(batched, 0x3010, 12);
        assert.ok([0, 4, 8].every(at => entries[at] & 0x20), String(entries));
    }
});

test('protected code reads the timer and sets interrupt masks at the tick it does so', () => {
    // OUTSB reads its byte before the port cycle, and INSB writes its byte afterwards.
    const rom = createProtectedModeROM({timerWork: `
        push dx
        push cx
        push si
        push di
        push es
        mov ax,10h
        mov es,ax
        mov di,520h
        mov cx,6
    count_ports:
        mov dx,43h
        mov byte ptr [530h],0
        mov si,530h
        db 6eh
        mov dx,40h
        db 6ch, 6ch
        ${quietPorts(false)}
        ${out(0x21, 0xfe)}
        dec cx
        jz counted
        jmp near ptr count_ports
    counted:
        pop es
        pop di
        pop si
        pop cx
        pop dx
    `});
    const options = {pit: true, speaker: true, pic: true, interrupts: true, dma: true, rom};
    for (const [stepped, budgets] of [['compiled', BUDGETS], ['compiled', [11, 97, 503]], ['compiled', [4096]], ['reference', [1000]]]) {
        const {state, direct, polls, sends, batched} = compare(options, {limit: 150000, stepped, budgets});
        assert.equal(state.fault, null);
        assert.equal(state.postByte, PROTECTED.exitPost);
        assert.ok(new Set(sram(batched, 0x520, 12)).size > 4);
        assert.ok(direct > 3000, String(direct));
        if (budgets === BUDGETS) assert.ok(polls > 10 && sends > 10, `${polls} reads, ${sends} writes`);
    }
});

test('masks and EOIs beside waiting requests change INTR on the same phase', () => {
    // The timer asks every few instructions, so each access meets IRR both empty and set.
    const handler = `
        push ax
        push dx
        ${out(0x21, 0xff)}${seen(0x40)}${out(0x20, 0x20)}${seen(0x21)}${out(0x21, 0xfe)}
        pop dx
        pop ax
        iret
    `;
    const rom = program(`
        xor ax,ax
        mov ds,ax
        mov ss,ax
        mov sp,8000h
        mov word ptr [20h],200h
        mov word ptr [22h],0f000h
        ${out(0x20, 0x13)}${out(0x21, 8, 1, 0xfe)}${out(0x43, 0x34)}${out(0x40, 90, 0)}
    again:
        sti
        ${out(0x21, 0xff)}${out(0x43, 0)}${seen(0x40)}${seen(0x40)}${out(0x21, 0xfe)}
        cli
        ${seen(0x21)}${out(0x21, 0xff, 0xfe)}
        jmp near ptr again
    `);
    rom.set(assembleRaw(handler, 0x200), 0x200);
    for (const [stepped, budgets] of [['reference', [1000]], ['compiled', BUDGETS], ['compiled', [13, 250]], ['compiled', [4096]]]) {
        const {state, direct} = compare({pit: true, pic: true, interrupts: true, rom}, {limit: 30000, stepped, budgets});
        assert.equal(state.fault, null);
        assert.ok(state.cpu.interruptCount > 10, String(state.cpu.interruptCount));
        assert.ok(direct > 500, String(direct));
    }
});

test('an EOI joins a batch beside a request which stays masked', () => {
    // COM1 asks for its empty transmitter all the time, behind the mask of IRQ4.
    const source = request => {
        const rom = program(`
            xor ax,ax
            mov ds,ax
            mov ss,ax
            mov sp,8000h
            mov word ptr [20h],200h
            mov word ptr [22h],0f000h
            ${out(0x20, 0x13)}${out(0x21, 8, 1, 0xfe)}${out(0x3fc, 8)}${out(0x3f9, request)}${out(0x43, 0x34)}${out(0x40, 90, 0)}
            sti
        again:
            inc bx
            jmp near ptr again
        `);
        rom.set(assembleRaw(`push ax\npush dx\n${out(0x20, 0x20)}${seen(0x20)}pop dx\npop ax\niret`, 0x200), 0x200);
        return rom;
    };
    for (const [stepped, budgets] of [['reference', [1000]], ['compiled', BUDGETS], ['compiled', [13, 250]], ['compiled', [4096]]]) {
        const [quiet, waiting] = [0, 2].map(request =>
            compare({pit: true, pic: true, interrupts: true, com1: true, rom: source(request)}, {limit: 30000, stepped, budgets}));
        assert.equal(waiting.state.fault, null);
        assert.equal(waiting.state.pic.irr & 0x10, 0x10);
        assert.ok(waiting.state.cpu.interruptCount > 10, String(waiting.state.cpu.interruptCount));
        assert.equal(waiting.direct, quiet.direct);
    }
});

test('an EOI with another interrupt waiting raises INTR on the same phase', () => {
    // COM1's handler polls until the timer has also asked, then ends its own service.
    const source = `
        mov ax,0
        mov ds,ax
        mov ss,ax
        mov sp,08000h
        mov ax,0200h
        mov [020h],ax
        mov [030h],ax
        mov ax,0f000h
        mov [022h],ax
        mov [032h],ax
        ${out(0x20, 0x13)}${out(0x21, 8, 1, 0xee)}${out(0x3fc, 8)}${out(0x3f9, 1)}${out(0x43, 0x36)}${out(0x40, 100, 0)}
        sti
    idle:
        nop
        jmp idle
    `;
    const rom = program(source);
    rom.set(assembleRaw(`
        push ax
        push dx
        push cx
        mov cx,60
    linger:
        dec cx
        jnz linger
        mov dx,03f8h
        in al,dx
        mov al,20h
        out 20h,al
        out 80h,al
        pop cx
        pop dx
        pop ax
        iret
    `, 0x200), 0x200);
    for (const [stepped, budgets] of [['reference', [1000]], ['compiled', [4, 9]], ['compiled', [13, 250]], ['compiled', [4096]]]) {
        const {state, direct} = compare({com1: true, pic: true, pit: true, interrupts: true, rom}, {limit: 20000, stepped, budgets,
            before: (board, turn) => { if (turn % 9 === 2) board.serialIn(0x40 + turn % 9); }});
        assert.ok(state.cpu.interruptCount > 3);
        assert.ok(state.postWrites > 2);
        assert.ok(direct > 100);
    }
});

test('interrupt frames join a batch from running code and from HLT', () => {
    // The timer outranks COM1 and can interrupt its handler.
    for (const wait of ['nop', 'hlt']) {
        const rom = program(`
            mov ax,0
            mov ds,ax
            mov ss,ax
            mov sp,07fffh
            mov ax,0200h
            mov [020h],ax
            mov [030h],ax
            mov ax,0f000h
            mov [022h],ax
            mov [032h],ax
            ${out(0x20, 0x13)}${out(0x21, 8, 1, 0xee)}${out(0x3fc, 8)}${out(0x3f9, 1)}${out(0x43, 0x36)}${out(0x40, 100, 0)}
        idle:
            cli
            mov cx,9
        busy:
            dec cx
            jnz busy
            sti
            ${wait}
            jmp idle
        `);
        rom.set(assembleRaw(`
            push ax
            push dx
            sti
            nop
            mov dx,03f8h
            in al,dx
            cli
            ${out(0x20, 0x20)}
            pop dx
            pop ax
            iret
        `, 0x200), 0x200);
        for (const [stepped, budgets] of [['reference', [1000]], ['compiled', BUDGETS], ['compiled', [20, 22, 23, 61]], ['compiled', [4096]]]) {
            const {state, acknowledged} = compare({com1: true, pic: true, pit: true, interrupts: true, rom}, {limit: 12000, stepped, budgets,
                before: (board, turn) => { if (turn % 5 === 2) board.serialIn(turn & 0x7f); }});
            assert.ok(state.cpu.interruptCount > 5);
            assert.ok(acknowledged > 0, `${wait} ${budgets}`);
        }
    }
});

test('an interrupt without room for its frame shuts down on the same phase', () => {
    const rom = program(`
        mov ax,0
        mov ds,ax
        mov ss,ax
        mov sp,3
        ${out(0x20, 0x13)}${out(0x21, 8, 1, 0xfe)}${out(0x43, 0x36)}${out(0x40, 100, 0)}
        sti
    idle:
        jmp idle
    `);
    const options = {pic: true, pit: true, interrupts: true, rom};
    for (const budget of [4, 13, 4160]) {
        const batched = boot('compiled', options), stepped = boot('reference', options);
        for (let i = 0; i < 4160; i += budget) batched.runPhases(budget);
        assert.equal(batched.snapshot().cpu.status, 'shutdown');
        while (stepped.snapshot().phases < batched.snapshot().phases) stepped.stepPhase();
        assert.deepEqual(batched.snapshot(), stepped.snapshot());
    }
});

test('unconnected DMA channels keep their settings', () => {
    const report = port => `in al,${port}\nout 80h,al\n`;
    const rom = program(`
        ${out(0x0c, 0)}${out(0x00, 0x34, 0x12)}${out(0x01, 0x78, 0x56)}
        ${out(0x02, 0x11, 0x22)}${out(0x07, 0x33, 0x44)}
        ${out(0x0b, 0x58, 0x65, 0xc3, 0x46)}${out(0x82, 0x9a)}${out(0x83, 0xbc)}${out(0x81, 0)}
        ${out(0x0f, 0x0f)}${out(0x0a, 0, 1, 3)}${out(0x09, 0, 1, 2, 3)}
        ${out(0x0c, 0)}${report(0)}${report(0)}${report(1)}${report(1)}
        ${report(2)}${report(2)}${report(7)}${report(7)}${report('82h')}${report('83h')}${report(8)}
        cli
        hlt
    `);
    const options = {floppy: true, atDMA: true, pic: true, pit: true, ...createI80386DXFloppyDemoImage(), rom};
    const board = boot('reference', options);
    const posted = [];
    for (let i = 0, last = 0; i < 6000 && board.snapshot().cpu.status !== 'halted'; i++) {
        board.stepPhase();
        const {postByte, postWrites} = board.snapshot();
        if (postWrites !== last) posted.push(postByte);
        last = postWrites;
    }
    assert.deepEqual(posted, [0x34, 0x12, 0x78, 0x56, 0x11, 0x22, 0x33, 0x44, 0x9a, 0xbc, 0]);
    for (const budgets of [BUDGETS, [4096]]) assert.equal(compare(options, {budgets}).state.cpu.status, 'halted');
});

test('a rejected controller write faults on the same phase', () => {
    const leave = out(0x3f2, 0x0c);
    for (const [code, source] of [
        ['FDC_HELD_RESET', out(0x3f5, 3)],
        ['UNSUPPORTED_FDC_COMMAND', leave + out(0x3f5, 0x42)],
        ['FDC_FIFO_DIRECTION', leave + out(0x3f5, 3, 0xdf, 3) + out(0x3f5, 0x46, 0, 0, 0, 1, 2, 1, 0x1b, 0xff, 0)],
        ['FDC_FIFO_DIRECTION', leave + out(0x3f5, 4, 0, 3)],
        ['FDC_FIFO_DIRECTION', leave + seen(0x3f5)],
        ['UNSUPPORTED_DMA_MODE', out(0x0b, 0xc6)],
        ['UNSUPPORTED_DMA_MODE', out(0x08, 1)],
        ['UNSUPPORTED_DMA_CHANNEL', out(0x09, 5)],
        ['UNSUPPORTED_DMA_PAGE', out(0x81, 1)],
        ['PIC_NOT_INITIALIZED', out(0x20, 0x20)],
        ['UNSUPPORTED_PIC_COMMAND', out(0x20, 0x13) + out(0x21, 8, 1) + out(0x20, 0x88)]
    ]) {
        const options = {floppy: true, atDMA: true, pic: true, pit: true, ...createI80386DXFloppyDemoImage(), rom: program(`${source}cli\nhlt`)};
        const stepped = boot('reference', options);
        assert.throws(() => { for (let i = 0; i < 4000; i++) stepped.stepPhase(); }, {code});
        for (const budget of [4, 13, 4000]) {
            const batched = boot('compiled', options);
            direct = 0;
            assert.throws(() => { for (let i = 0; i < 4000; i += budget) batched.runPhases(budget); }, {code});
            assert.ok(budget < 9 || direct > 0, code);
            assert.deepEqual(batched.snapshot(), stepped.snapshot(), code);
        }
    }
});

test('rotated priority, special mask and automatic EOI order two wired requests', () => {
    // IRQ0 and IRQ4 are both waiting when the CPU first allows interrupts.
    const source = (icw4, setup, eoi = '') => `
        cli
        xor ax,ax
        mov ds,ax
        mov ss,ax
        mov sp,7000h
        mov di,0700h
        mov ax,offset timer
        mov [0020h],ax
        mov ax,0f000h
        mov [0022h],ax
        mov ax,offset serial
        mov [0030h],ax
        mov ax,0f000h
        mov [0032h],ax
    ` + out(0x20, 0x13) + out(0x21, 8, icw4) + setup + out(0x3fc, 8) + out(0x3f9, 2) + out(0x43, 0x10) + out(0x40, 2) + `
        mov cx,40
    wait:
        loop wait
        sti
        mov cx,40
    settle:
        loop settle
        cli
        hlt
    timer:
        push ax
        mov al,10h
        jmp note
    serial:
        push ax
        push dx
        mov dx,03f9h
        mov al,0
        out dx,al
        pop dx
        mov al,14h
    note:
        mov [di],al
        inc di
        sti
        nop
        nop
        nop
        cli
        ${eoi}
        pop ax
        iret
    `;
    const run = (...args) => {
        const options = {com1: true, pic: true, pit: true, interrupts: true, rom: program(source(...args))};
        let result;
        for (const [stepped, budgets] of [['reference', [1000]], ['compiled', [4, 13, 64, 97]]]) {
            result = compare(options, {limit: 6000, stepped, budgets});
            assert.equal(result.state.fault, null);
            assert.equal(result.state.cpu.status, 'halted');
            assert.equal(result.state.cpu.interruptCount, 2);
            assert.ok(result.direct > 20);
        }
        return [...Array(2).keys()].map(i => result.batched.inspectMemory('ram' + i).bytes[0x1c0]).concat(result.state.pic.isr);
    };
    const plain = 'mov al,20h\nout 20h,al', rotate = 'mov al,0a0h\nout 20h,al';
    assert.deepEqual(run(1, '', plain), [0x10, 0x14, 0]);
    // Name IR0 lowest, which puts IR4 first.
    assert.deepEqual(run(1, out(0x20, 0xc0), plain), [0x14, 0x10, 0]);
    assert.deepEqual(run(1, out(0x20, 0xc0), rotate), [0x14, 0x10, 0]);
    // A new ICW1 restores the fixed order.
    assert.deepEqual(run(1, out(0x20, 0xc0) + out(0x20, 0x13) + out(0x21, 8, 1), plain), [0x10, 0x14, 0]);
    // No handler sends an EOI.
    assert.deepEqual(run(3, ''), [0x10, 0x14, 0]);
    assert.deepEqual(run(3, out(0x20, 0x80, 0xc0)), [0x14, 0x10, 0]);
    // IR0 stays in service, but masking it in special mask mode admits IR4.
    assert.deepEqual(run(1, out(0x20, 0x68), 'in al,21h\nor al,1\nout 21h,al'), [0x10, 0x14, 0x11]);
});

test('rewritten code runs in its new form at every distance from the store', () => {
    // MOV AX,imm16 and RETF, moved over a line boundary and patched in place.
    const source = `
        cli
        cld
        xor ax,ax
        mov ds,ax
        mov es,ax
        mov ss,ax
        mov sp,7000h
        mov [0702h],ax
        mov bx,0800h
        mov si,20fch
    place:
        mov [0700h],si
        mov di,si
        mov al,0b8h
        stosb
        stosb
        stosb
        mov al,0cbh
        stosb
        mov cx,3
    patch:
        mov di,si
        inc di
        mov ax,cx
        stosb
        call far [0700h]
        mov di,bx
        stosw
        mov bx,di
        mov di,si
        inc di
        inc di
        mov al,5
        stosb
        call far [0700h]
        mov di,bx
        stosw
        mov bx,di
        dec cx
        jnz patch
        mov di,si
        mov al,0bah
        stosb
        call far [0700h]
        mov ax,dx
        mov di,bx
        stosw
        mov bx,di
        inc si
        cmp si,2101h
        jnz place
        hlt
    `;
    // What the calls return at each place. Building it leaves B8 in the high byte.
    const values = [0xb803, 0x503, 0x502, 0x502, 0x501, 0x501, 0x501];
    const expected = Array.from({length: 0x2101 - 0x20fc}, () => values.flatMap(value => [value & 0xff, value >>> 8])).flat();
    // Short batches leave some stores to the nets, just before a longer batch runs the new code.
    for (const [stepped, budgets] of [['reference', [4096]], ['compiled', [4096]], ['compiled', [3, 3, 3, 3, 3, 3, 3, 3, 200]]]) {
        const {state, direct, batched} = compare({rom: program(source)}, {limit: 20000, stepped, budgets});
        assert.equal(state.cpu.status, 'halted');
        assert.deepEqual(sram(batched, 0x800, expected.length), Uint8Array.from(expected));
        assert.ok(direct > 500, String(direct));
    }
});

test('floppy bytes share the bus with running code at every batch length', () => {
    const base = {floppy: true, atDMA: true, pic: true, pit: true, com1: true, ...createI80386DXFloppyDemoImage()};
    const source = code => [
        out(0x3f2, 0x0c), 'mov dx,03f4h\nmov cx,40\nready:\nin al,dx\ndec cx\njnz ready\n',
        ...Array.from({length: 4}, () => out(0x3f5, 8) + seen(0x3f5) + seen(0x3f5)),
        out(0x3f5, 3, 0xdf, 2), out(0xd6, 0xc0), out(0xd4, 0),
        out(0x0c, 0), out(0x0b, 0x46), out(0x04, 0, 6), out(0x05, 0xff, 1), out(0x81, 0), out(0x0a, 2),
        'mov ax,0\nmov ds,ax\nmov bx,0700h\n', out(0x3f5, 0x46, 0, 0, 0, 1, 2, 1, 0x1b, 0xff), code
    ].join('');
    // Code which stores beside the buffer, reads it while it fills, sends
    // POST bytes, masks the channel for a while, takes the bus for a locked
    // exchange and halts part way.
    const busy = 'mov cx,30\nagain:\nmov al,6\nout 0ah,al\nnop\nnop\nmov al,2\nout 0ah,al\nmov [0901h],cx\nmov ax,[bx]\nxchg ax,[0905h]\nadd [0903h],ax\nout 80h,al\ndec cx\njnz again\ncli\nhlt';
    // LMSW leaves the segments as they are but takes every instruction off the planned forms.
    const guarded = `mov ax,1\ndb 0fh,01h,0f0h\n${busy}`;
    for (const code of [busy, guarded]) for (const [stepped, budgets] of [
        ['reference', [1000]], ['compiled', [4096]], ['compiled', [8, 9, 10, 11, 14, 21, 97]]
    ]) {
        const {state, batched} = compare({...base, rom: program(source(code))}, {limit: 30000, stepped, budgets});
        assert.equal(state.fault, null);
        assert.equal(state.cpu.status, 'halted');
        assert.equal(state.isa8237.transferred, 512);
        assert.deepEqual(sram(batched, 0x600, 512), base.floppyImage.slice(0, 512));
    }
    // The same code beside a sector going the other way, from the buffer it changes.
    const writing = code => source(code).replace(out(0x0b, 0x46), out(0x0b, 0x4a)).replace('mov al,70\n', 'mov al,69\n');
    const fill = 'mov ax,0\nmov ds,ax\nmov bx,0600h\nfill:\nmov [bx],bx\nadd bx,2\ncmp bx,0800h\njne fill\n';
    const filled = Uint8Array.from({length: 512}, (_, i) => i & 1 ? 6 + (i >>> 8) : i);
    const written = {...base, floppyWritable: true, rom: program(fill + writing(busy.replace('[0905h]', '[0705h]')))};
    for (const [stepped, budgets] of [['reference', [1000]], ['compiled', [4096]], ['compiled', [8, 9, 10, 11, 14, 21, 97]]]) {
        const {state, batched, reference, offered} = compare(written, {limit: 30000, stepped, budgets});
        assert.equal(state.fault, null);
        assert.equal(state.cpu.status, 'halted');
        assert.equal(state.isa8237.transferred, 512);
        assert.ok(offered > 0);
        const sector = batched.exportFloppyImage();
        assert.deepEqual(sector, reference.exportFloppyImage());
        assert.deepEqual(sector.slice(0, 0x100), filled.slice(0, 0x100));
        assert.notDeepEqual(sector, filled);
    }
    // Trade two data pins of the diskette adapter. They carry every fourth byte.
    const swapped = compare({...written, rom: program(fill + writing('cli\nhlt')),
        editWires: wires => wires.map(link => link.from === 'fdc_dma' && /^d[01]$/.test(link.fromTerminal) ?
            {...link, fromTerminal: link.fromTerminal === 'd0' ? 'd1' : 'd0'} : link)}, {limit: 30000, budgets: [1000]});
    assert.equal(swapped.offered, 0);
    assert.equal(swapped.state.isa8237.transferred, 512);
    assert.deepEqual(swapped.batched.exportFloppyImage(), filled.map((byte, i) =>
        i & 3 ? byte : (byte & 0xfc) | ((byte & 1) << 1) | ((byte >> 1) & 1)));
    const outside = 'mov ax,0a000h\nmov ds,ax\n';
    let shared = 0;
    for (const fault of ['db 0fh,0ffh', `${outside}mov [0],ax`, `${outside}mov al,[0]`, 'mov ax,[0ffffh]']) for (let lead = 0; lead < 6; lead++) {
        const options = {...base, rom: program(source('nop\n'.repeat(40 + lead) + fault + '\nhlt'))};
        const caught = (board, step) => {
            try { for (let i = 0; i < 30000; i++) step(board); } catch (error) { return {code: error.code, message: error.message}; }
            assert.fail(fault);
        };
        const stepped = boot('compiled', options), batched = boot('compiled', options);
        const expected = caught(stepped, board => board.stepPhase());
        let before = 0;
        assert.deepEqual(caught(batched, board => { before = board.snapshot().isa8237.transferred; board.runPhases(1000); }), expected);
        const state = batched.snapshot();
        if (state.isa8237.transferred > before + 1) shared++;
        assert.deepEqual(state, stepped.snapshot(), `${fault} ${lead}`);
        assert.deepEqual(memory(batched), memory(stepped));
    }
    assert.ok(shared > 0);
});

test('paged ring 3 code with faults, locks and timer interrupts keeps its phases', () => {
    const options = {pit: true, pic: true, interrupts: true, dma: true, rom: createProtectedModeROM()};
    const requestDMA = (board, turn) => {
        if (turn % 9 === 4) board.requestDMA({kind: 'memory-write', address: 0x7800 + (turn & 0xfc), width: 4, value: turn});
    };
    const permuted = wires => rewire('ram2', {...reversedPins('d', 8), ...reversedPins('a', 15)})(rewire('ram3', {d0: 'd1', d1: 'd0'})(wires));
    // Uneven batches end between the read and the write of a locked INC.
    for (const [editWires, stepped, budgets, before] of [
        [undefined, 'compiled', BUDGETS, undefined], [undefined, 'compiled', [1000], requestDMA],
        [permuted, 'compiled', [11, 19, 45, 97, 503], requestDMA], [undefined, 'reference', [77, 1000], undefined]
    ]) {
        const {state, direct, checkpoints, batched} = compare({...options, ...(editWires && {editWires})},
            {limit: 90000, stepped, budgets, before});
        assert.equal(state.cpu.status, 'halted');
        assert.equal(state.postByte, PROTECTED.exitPost);
        assert.ok(state.cpu.interruptCount >= 3);
        assert.deepEqual(sram(batched, PROTECTED.locked, 2), Uint8Array.of(40, 0));
        assert.ok(direct > 1000, String(direct));
        assert.ok(stepped !== 'compiled' || checkpoints > 10, String(checkpoints));
    }
});

// The handler counts in SI; a second edge inside it has to wait for its IRET.
const NMI_LOOP = `
    xor ax,ax
    mov ds,ax
    mov ss,ax
    mov sp,7000h
    mov si,0
    mov word ptr [8],offset handler
    mov word ptr [10],0f000h
    mov cx,60
again:
    mov [500h],cx
    push cx
    pop bx
    mov ss,ax
    mov sp,7000h
    add bx,[500h]
    loop again
    hlt
    hlt
handler:
    inc si
    mov [502h],si
    mov ax,si
    out 80h,al
    xor ax,ax
    iret`;

for (const stepped of ['compiled', 'reference']) {
    test(`direct memory cycles stop for an NMI beside ${stepped} phases`, () => {
        let services = 0, total = 0;
        // Shift the edges against the instructions, the frame and the handler.
        for (let skew = 0; skew < (stepped === 'compiled' ? 24 : 4); skew++) {
            const {state, direct} = compare({nmi: true, rom: program(NMI_LOOP)}, {
                stepped, limit: 9000, budgets: [41, 61, 30 + skew],
                before(board, turn) {
                    if (turn % 9 === 4) board.stepPhase({nmiLevel: true});
                    // A held level, and an edge soon after the last one.
                    if (turn % 27 === 13) for (let i = 0; i < 6; i++) board.stepPhase({nmiLevel: true});
                    if (turn % 27 === 5) board.stepPhase({nmiLevel: true});
                }
            });
            assert.equal(state.cpu.lastVector, 2);
            services += state.cpu.interruptCount;
            total += direct;
        }
        assert.ok(services > 20 && total > 2000, `${services} services, ${total} direct cycles`);
    });
}

test('an NMI from any source but the switch keeps every phase on the nets', () => {
    const editWires = wires => wires.map(link => link.from !== 'nmi_switch' ? link :
        {...link, from: 'inputs', fromTerminal: 'gnd'});
    const {direct} = compare({nmi: true, rom: program(NMI_LOOP), editWires}, {limit: 1500});
    assert.equal(direct, 0);
});

for (const stepped of ['compiled', 'reference']) {
    test(`port 70h masks a wired NMI beside ${stepped} phases`, () => {
        const mask = value => `mov al,${value}\nout 70h,al\n`;
        const source = NMI_LOOP.replace('mov cx,60\n', `mov cx,60\n${mask('8fh')}`)
            .replace('loop again\n', `loop again\n${mask('0fh')}mov cx,60\nlast:\nloop last\n`);
        const pulses = {nmi: true, rtc: true, rom: program(source)};
        let masked = 0;
        const {state, direct} = compare(pulses, {
            stepped, limit: 12000,
            before(board, turn) {
                const {cpu} = board.snapshot();
                // Pulses in the masked loop are lost.
                if (turn > 20 && turn < 60 && turn % 5 === 0) {
                    board.stepPhase({nmiLevel: true});
                    assert.deepEqual([cpu.interruptCount, board.snapshot().cpu.nmiPending], [0, false]);
                    masked++;
                }
            }
        });
        assert.ok(masked > 4 && direct > 100, `${masked} pulses, ${direct} direct cycles`);
        assert.equal(state.cpu.interruptCount, 0);
        // A level held through the unmasking is an edge there.
        const board = boot(stepped, pulses);
        for (let phase = 0; phase < 12000; phase++) board.stepPhase({nmiLevel: phase > 1500});
        assert.deepEqual([board.snapshot().cpu.interruptCount, board.snapshot().postByte], [1, 1]);
    });
}
