import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {I80386DXPGA} from '../src/experimental/i80386dx-pga.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const PASS = 0x5a, FAIL = 0xff;
const BUDGETS = [1, 4, 7, 33, 250, 1021];
const HARDWARE = {
    sramBytes: 0xa0000, atDMA: true, floppy: true, pic: true, interrupts: true, extendedMemory: true
};
const FULL = {com1: true, pit: true, speaker: true, rtc: true, atPIC: true, npx: true, resetPort: true};

// Data transfers above 1 MiB which direct batches carried out.
let extended = 0;
const counted = new WeakSet();
const {runMemoryCycles} = I80386DXPGA.prototype;
I80386DXPGA.prototype.runMemoryCycles = function(limit, interruptLevel, store) {
    if (!counted.has(store)) {
        counted.add(store);
        for (const name of ['read', 'write']) {
            const access = store[name];
            store[name] = function(address, ...rest) {
                if (address >= 0x100000 && address < 0x900000) extended++;
                return access.call(this, address, ...rest);
            };
        }
    }
    return runMemoryCycles.call(this, limit, interruptLevel, store);
};

function software(source) {
    const media = createI80386DXFloppyBootImage();
    media.floppyImage.set(assembleRaw(source, 0x7c00, {longJumps: true}));
    return {floppyBIOS: true, systemServices: true, ...media};
}

function start(source, options = {}) {
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', ...HARDWARE, ...software(source), ...options
    });
    if (!options.checkpoint) board.stepPhase({reset: true});
    return board;
}

const report = `
    mov al,5ah
    jmp report
failed:
    mov al,0ffh
report:
    out 80h,al
    hlt
`;

// The same far address reaches 500h or 100500h, and each holds its own routine.
// Calls take turns, so stale instructions from the other side would show.
const GATE = `
    xor ax,ax
    mov ds,ax
    mov dx,0ffffh
    mov es,dx
    in al,92h
    cmp al,0
    jne failed
    mov word ptr [500h],01b3h       ; mov bl,1 and retf
    mov byte ptr [502h],0cbh
    cmp word ptr es:[510h],01b3h
    jne failed
    mov word ptr es:[600h],7777h    ; Wraps to 5F0h.
    cmp word ptr [5f0h],7777h
    jne failed
    mov al,2
    out 92h,al
    in al,92h
    cmp al,2
    jne failed
    cmp word ptr es:[510h],0
    jne failed
    mov word ptr es:[510h],02b3h
    mov byte ptr es:[512h],0cbh
    cmp word ptr [500h],01b3h
    jne failed
    mov cx,4
turns:
    db 9ah
    dw 510h, 0ffffh
    cmp bl,2
    jne failed
    mov al,0
    out 92h,al
    db 9ah
    dw 510h, 0ffffh
    cmp bl,1
    jne failed
    mov al,2
    out 92h,al
    loop turns
    ${report}
`;

// The same through the keyboard controller, with the commands which FDXMS sends.
const KEYBOARD_GATE = GATE.replaceAll('out 92h,al', 'call set_gate').replaceAll('in al,92h', 'call get_gate') + `
set_gate:
    mov ah,al
    mov al,0d1h
    out 64h,al
    in al,64h
    test al,3
    jnz failed
    mov al,ah
    or al,0ddh
    out 60h,al
    mov al,0ffh
    out 64h,al
    ret
get_gate:
    mov al,0d0h
    out 64h,al
    in al,64h
    test al,3
    jz failed
    in al,60h
    mov ah,al
    in al,64h
    test al,3
    jnz failed
    mov al,ah
    dec al                          ; Bit 0 is RESET, which is not active.
    ret
`;

const BLOCK = (from, to, words) => `
    mov word ptr [table+10h],0ffffh
    mov word ptr [table+12h],${from & 0xffff}
    mov byte ptr [table+14h],${from >>> 16}
    mov word ptr [table+18h],0ffffh
    mov word ptr [table+1ah],${to & 0xffff}
    mov byte ptr [table+1ch],${to >>> 16}
    mov si,offset table
    mov cx,${words}
    mov ax,87a5h
    stc
    int 15h
    jc failed
    cmp ax,00a5h
    jne failed
    cmp cx,${words}
    jne failed
`;

const LARGE = 0x400000, LARGEST = 0x800000;
// The first move goes to the start, or across the address where A22 selects the other bank.
const firstMove = bytes => bytes > LARGE ? 0x3ffff5 : 0x100001;

// Moves to the ends of the memory and across its middle, where the highest address line changes.
const services = bytes => `
    jmp begin
    table db 48 dup(0)
begin:
    xor ax,ax
    mov ds,ax
    mov es,ax
    mov ah,88h
    stc
    int 15h
    jc failed
    cmp ax,${bytes >>> 10}
    jne failed
    mov ax,0e801h
    mov bx,sp
    stc
    int 15h
    jc failed
    cmp ax,${bytes >>> 10}
    jne failed
    cmp cx,ax
    jne failed
    or bx,dx
    jnz failed
    ${BLOCK(0x7c41, firstMove(bytes), 23)}
    ${BLOCK(firstMove(bytes), 0xfffd2 + bytes, 23)}
    ${BLOCK(0xfffd2 + bytes, 0x702, 23)}
    mov si,7c41h
    mov di,702h
    mov cx,23
    repe cmpsw
    jne failed
    in al,92h
    cmp al,0
    jne failed
    mov ax,2401h
    int 15h
    jc failed
    ${BLOCK(0x702, 0xffffd + bytes / 2, 8)}
    mov ax,2402h
    int 15h
    cmp ax,1
    jne failed
    mov ax,2403h
    int 15h
    and bx,2                        ; Bit 0 is for a keyboard controller.
    jz failed
    mov ax,2400h
    int 15h
    in al,92h
    cmp al,0
    jne failed
    mov word ptr [table+18h],14     ; One byte short.
    mov si,offset table
    mov cx,8
    mov ah,87h
    int 15h
    jnc failed
    cmp ah,2
    jne failed
    mov ax,4100h
    int 15h
    jnc failed
    ${report}
`;

const SERVICES = services(0x200000), LARGE_SERVICES = services(LARGE), LARGEST_SERVICES = services(LARGEST);

const reversed = (chip, prefix, count) => wires => wires.map(link => {
    const [, pin] = link.to === chip ? new RegExp(`^${prefix}(\\d+)$`).exec(link.toTerminal) ?? [] : [];
    return pin === undefined || Number(pin) >= count ? link : {...link, toTerminal: `${prefix}${count - 1 - Number(pin)}`};
});

const contents = board => board.describeTopology().parts.filter(({id}) => /^x?ram\d+$/.test(id))
    .map(({id}) => [id, board.inspectMemory(id)]);

function finish(board) {
    const state = board.runPhases(120000);
    assert.equal(state.cpu.status, 'halted');
    return state;
}

for (const [name, source, size] of [
    ['the A20 gate', GATE, {}], ['the keyboard controller', KEYBOARD_GATE, {resetPort: true}], ['INT 15h', SERVICES, {}], ['INT 15h with 4 MiB', LARGE_SERVICES, {extendedMemory: LARGE}],
    ['INT 15h with 8 MiB', LARGEST_SERVICES, {extendedMemory: LARGEST}]
]) {
    const full = {...FULL, ...size};
    for (const [hardware, options] of [['plain', size], ['full', full], ['pipelined', {pipelining: true, ...size}]]) {
        test(`${name}: both solvers agree on a ${hardware} board`, () => {
            const [reference, compiled] = ['reference', 'compiled'].map(netBackend => {
                const board = start(source, {...options, netBackend});
                return {board, state: finish(board)};
            });
            assert.equal(compiled.state.postByte, PASS);
            assert.deepEqual(compiled.state, reference.state);
            assert.deepEqual(contents(compiled.board), contents(reference.board));
        });
    }

    test(`${name}: direct batches and checkpoints keep every phase`, () => {
        const permuted = wires => reversed('xram1', 'a', size.extendedMemory ? 20 : 19)(reversed('xram2', 'd', 8)(wires));
        for (const options of [full, {...full, editWires: permuted}]) {
            extended = 0;
            const stepped = start(source, options), batched = start(source, options);
            // The last five checkpoints on each side of the gate. One can hold 8 MiB.
            const open = [], closed = [];
            let state = batched.snapshot();
            for (let turn = 0; state.postByte === null || state.cpu.status !== 'halted'; turn++) {
                assert.ok(state.phases < 120000);
                state = batched.runPhases(BUDGETS[turn % BUDGETS.length]);
                while (stepped.snapshot().phases < state.phases) {
                    stepped.stepPhase();
                    if (!stepped.canCheckpoint() || stepped.snapshot().phases % 5 !== 0) continue;
                    const checkpoint = stepped.saveCheckpoint(), {a20Port, resetPort} = checkpoint;
                    const side = a20Port.latch !== 0 || resetPort.open ? open : closed;
                    side.push(checkpoint);
                    if (side.length > 5) side.shift();
                }
                assert.deepEqual(state, stepped.snapshot());
            }
            assert.equal(state.postByte, PASS);
            assert.ok(extended > 4, String(extended));
            assert.ok(open.length > 1 && closed.length > 1);
            for (const checkpoint of [...open, ...closed]) assert.deepEqual(start(source, {...options, checkpoint}).runPhases(120000), state);
            assert.deepEqual(contents(batched), contents(stepped));
        }
    });
}

for (const bytes of [0x200000, LARGE, LARGEST]) {
    test(`the block move fills the chips which its addresses select, with ${bytes >>> 20} MiB`, () => {
        const source = services(bytes), board = start(source, {extendedMemory: bytes});
        finish(board);
        const boot = assembleRaw(source, 0x7c00, {longJumps: true});
        const at = address => board.inspectMemory(`xram${(address & (bytes - 1)) >= LARGE ? 4 + (address & 3) : address & 3}`)
            .bytes[(address & (Math.min(bytes, LARGE) - 1)) >>> 2];
        const copy = base => Array.from({length: 16}, (_, i) => at(base + i));
        for (const base of [firstMove(bytes), 0xfffd2 + bytes, 0xffffd + bytes / 2]) {
            assert.deepEqual(copy(base), [...boot.subarray(0x41, 0x51)]);
        }
        let used = 0;
        for (const [, {bytes: held}] of contents(board).filter(([id]) => id.startsWith('xram'))) for (const byte of held) used += Number(byte !== 0);
        const moved = [[0x41, 46], [0x41, 46], [0x41, 16]].reduce((sum, [from, length]) =>
            sum + boot.subarray(from, from + length).filter(Boolean).length, 0);
        assert.equal(used, moved);
    });
}

test('the size is part of a checkpoint, and 0x200000 is the default one', () => {
    const save = extendedMemory => {
        const board = start(GATE, {extendedMemory});
        while (!board.canCheckpoint()) board.stepPhase();
        return board.saveCheckpoint();
    };
    const [small, large, largest] = [true, LARGE, LARGEST].map(save);
    assert.deepEqual(save(0x200000), small);
    assert.equal(finish(start(GATE, {extendedMemory: 0x200000, checkpoint: small})).postByte, PASS);
    assert.throws(() => start(GATE, {extendedMemory: true, checkpoint: large}));
    assert.throws(() => start(GATE, {extendedMemory: LARGE, checkpoint: small}));
    assert.throws(() => start(GATE, {extendedMemory: LARGE, checkpoint: largest}));
});

// The first pass leaves the gate open, and one word above 1 MiB.
test('a reset opens the gate for the first fetch, and the ROM closes it again', () => {
    const source = `
        xor ax,ax
        mov ds,ax
        mov dx,0ffffh
        mov es,dx
        cmp word ptr [600h],1234h
        je second
        mov word ptr [600h],1234h
        mov al,2
        out 92h,al
        mov word ptr es:[610h],4321h
        mov al,0
        out 92h,al
        mov al,0feh
        out 64h,al
        hlt
    second:
        in al,92h
        cmp al,0
        jne failed
        cmp word ptr es:[610h],1234h
        jne failed
        mov al,2
        out 92h,al
        cmp word ptr es:[610h],4321h
        jne failed
        ${report}`;
    const [reference, compiled] = ['reference', 'compiled'].map(netBackend =>
        finish(start(source, {resetPort: true, netBackend})));
    assert.equal(compiled.postByte, PASS);
    assert.deepEqual(compiled, reference);
});

test('INT 15h answers for both lines of the gate and closes both', () => {
    const source = `
        mov ax,2403h
        int 15h
        cmp bx,3
        jne failed
        mov al,0d1h
        out 64h,al
        mov al,0dfh
        out 60h,al
        in al,92h
        cmp al,0
        jne failed
        mov ax,2402h
        int 15h
        jc failed
        cmp ax,1
        jne failed
        mov ax,2400h
        int 15h
        jc failed
        cmp ax,0
        jne failed
        mov ax,2402h
        int 15h
        cmp ax,0
        jne failed
        mov al,0d0h
        out 64h,al
        in al,60h
        cmp al,1
        jne failed
        mov ax,2401h
        int 15h
        cmp ax,1
        jne failed
        mov ax,2402h
        int 15h
        cmp ax,1
        jne failed
        ${report}`;
    const [reference, compiled] = ['reference', 'compiled'].map(netBackend =>
        finish(start(source, {resetPort: true, netBackend})));
    assert.equal(compiled.postByte, PASS);
    assert.deepEqual(compiled, reference);
});

test('a restart closes the line of the keyboard controller', () => {
    const state = finish(start(`
        xor ax,ax
        mov ds,ax
        cmp word ptr [600h],1234h
        je second
        mov word ptr [600h],1234h
        mov al,0d1h
        out 64h,al
        mov al,0dfh
        out 60h,al
        mov al,0feh
        out 64h,al
        hlt
    second:
        mov al,0d0h
        out 64h,al
        in al,60h
        cmp al,1
        jne failed
        ${report}`, {resetPort: true}));
    assert.equal(state.postByte, PASS);
});

test('the keyboard controller refuses bytes for a keyboard, a held reset and other commands', () => {
    for (const [source, code] of [
        ['mov al,0f4h\nout 60h,al\nhlt', 'UNSUPPORTED_KEYBOARD_DATA'],
        ['mov al,0d1h\nout 64h,al\nmov al,2\nout 60h,al\nhlt', 'UNSUPPORTED_KEYBOARD_OUTPUTS'],
        ['mov al,0d1h\nout 64h,al\nmov al,0ffh\nout 64h,al\nmov al,3\nout 60h,al\nhlt', 'UNSUPPORTED_KEYBOARD_DATA'],
        ['mov al,0aah\nout 64h,al\nhlt', 'UNSUPPORTED_RESET_PORT_COMMAND']
    ]) assert.throws(() => start(source, {resetPort: true}).runPhases(120000), {code});
});

test('the wires of the gate are what moves A20', () => {
    const stuck = wires => wires.map(link => link.from === 'a20_port' && link.to === 'a20_gate' ?
        {...link, from: 'inputs', fromTerminal: 'vcc'} : link);
    assert.equal(finish(start(GATE, {editWires: stuck})).postByte, FAIL);
    // Without its wire the controller's input stays at the pull-down, and port 92h still works.
    const cut = wires => wires.filter(link => link.from !== 'reset_port' || link.to !== 'a20_gate');
    for (const [source, result] of [[KEYBOARD_GATE, FAIL], [GATE, PASS]]) {
        assert.equal(finish(start(source, {resetPort: true, editWires: cut})).postByte, result);
    }
});

test('a drawn circuit has the gate, the chips and the reset port', () => {
    const hardware = {...HARDWARE, resetPort: true};
    const {board, options} = createI80386DXCircuitBoard(draw386Board(hardware, {chipsPerBoard: 3}).document, software(SERVICES));
    assert.equal(options.extendedMemory, true);
    assert.equal(options.resetPort, true);
    board.stepPhase({reset: true});
    assert.deepEqual(finish(board), finish(start(SERVICES, {resetPort: true})));
});

test('a drawn circuit takes the size from its chips', () => {
    const hardware = {...HARDWARE, extendedMemory: LARGE};
    const {document} = draw386Board(hardware, {chipsPerBoard: 3});
    const {board, options} = createI80386DXCircuitBoard(document, software(LARGE_SERVICES));
    assert.equal(options.extendedMemory, LARGE);
    board.stepPhase({reset: true});
    assert.deepEqual(finish(board), finish(start(LARGE_SERVICES, {extendedMemory: LARGE})));
    document.parts.find(({kind}) => kind === 'as6c8008').kind = 'as6c4008';
    assert.throws(() => createI80386DXCircuitBoard(document, software(LARGE_SERVICES)), {code: 'DRAWN_PART'});
});

test('a drawn circuit with the bank select has 8 MiB', () => {
    const hardware = {...HARDWARE, extendedMemory: LARGEST};
    const {document} = draw386Board(hardware, {chipsPerBoard: 3});
    const {board, options} = createI80386DXCircuitBoard(document, software(LARGEST_SERVICES));
    assert.equal(options.extendedMemory, LARGEST);
    board.stepPhase({reset: true});
    assert.deepEqual(finish(board), finish(start(LARGEST_SERVICES, {extendedMemory: LARGEST})));
});

test('A22 is what selects the bank', () => {
    for (const [pin, unused] of [['gnd', /^xram[4-7]$/], ['vcc', /^xram[0-3]$/]]) {
        const board = start(LARGEST_SERVICES, {
            extendedMemory: LARGEST,
            editWires: wires => wires.map(link => link.to === 'xram_bank' && link.toTerminal === 'a22' ?
                {...link, from: 'inputs', fromTerminal: pin} : link)
        });
        finish(board);
        for (const [id, {bytes}] of contents(board)) {
            if (id.startsWith('xram')) assert.equal(bytes.every(byte => byte === 0), unused.test(id), `${id} with A22 at ${pin}`);
        }
    }
});

test('CMOS reports the memory with a valid checksum', () => {
    const state = finish(start(`
        jmp begin
        read: out 70h,al
        in al,71h
        ret
    begin:
        mov al,18h
        call read
        mov ah,al
        mov al,17h
        call read
        cmp ax,2048
        jne failed
        mov al,31h
        call read
        cmp al,8
        jne failed
        xor bx,bx
        mov cx,1e10h
    sum:
        mov al,cl
        call read
        mov ah,0
        add bx,ax
        inc cl
        dec ch
        jnz sum
        mov al,2eh
        call read
        mov ah,al
        mov al,2fh
        call read
        cmp ax,bx
        jne failed
        ${report}`, {rtc: true}));
    assert.equal(state.postByte, PASS);
});

test('the board refuses other port values, sizes and buses', () => {
    const fast = start('mov al,3\nout 92h,al\nhlt');
    assert.throws(() => fast.runPhases(120000), {code: 'UNSUPPORTED_A20_PORT_VALUE'});
    const stock = start('in al,92h\nhlt', {extendedMemory: false});
    assert.throws(() => stock.runPhases(120000), {code: 'FLOATING'});
    for (const extendedMemory of [1, 0x100000, 0x600000, 0x1000000, '4096']) assert.throws(() => start(GATE, {extendedMemory}), TypeError);
    assert.throws(() => start(GATE, {sramBytes: 0x40000}), RangeError);
    assert.throws(() => start(GATE, {nativeBusModule: {}}), RangeError);
});
