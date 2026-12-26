import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {KEYBOARD_BYTE_PHASES} from '../src/experimental/i80386dx-keyboard-port.js';
import {createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {Wired386DXMouse} from '../src/experimental/i80386dx-mouse.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const WORDS = 0x600, READY = 0x11, DONE = 0x5a;
const FULL = {pit: true, speaker: true, refreshTimer: true, rtc: true, npx: true, nmi: true, haltCycle: true, keyboardIRQ: true};

function options(source, extra = {}) {
    const media = createI80386DXFloppyBootImage();
    media.floppyImage.set(assembleRaw(source, 0x7c00, {longJumps: true}));
    return {
        enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', atDMA: true, floppy: true, floppyBIOS: true, pic: true, interrupts: true,
        atPIC: true, com1: true, systemServices: true, resetPort: true, keyboard: true, mouse: true, ...media, ...extra
    };
}
const board = (source, extra) => createI80386DXMemoryBoard(options(source, extra));

function runTo(wired, post, limit = 2e7) {
    while (wired.snapshot().postByte !== post) assert.ok(wired.runPhases(1000).phases < limit, `no ${post}`);
}

function boot(wired) {
    wired.stepPhase({reset: true});
    runTo(wired, READY);
}

function bytes(wired, address, count) {
    return Array.from({length: count}, (_, index) => wired.inspectMemory(`ram${(address + index) & 3}`).bytes[(address + index) >>> 2]);
}
const hex = list => list.map(byte => byte.toString(16).padStart(2, '0')).join(' ');

const START = `
    xor ax,ax
    mov ds,ax
    mov es,ax
    mov di,${WORDS}
    cld
    sti`;
const post = value => `
    mov al,${value}
    out 80h,al`;
const service = (function_, bh = 0) => `
    mov ax,${0xc200 + function_}
    mov bh,${bh}
    int 15h`;
const PACKETS = 0x700;
// Keeps the four words of every call, with the count at PACKETS.
const HANDLER = `
on_mouse:
    push bp
    mov bp,sp
    push di
    push ds
    xor ax,ax
    mov ds,ax
    mov di,[${PACKETS}]
    mov ax,[bp+12]
    mov [di+${PACKETS + 2}],ax
    mov ax,[bp+10]
    mov [di+${PACKETS + 4}],ax
    mov ax,[bp+8]
    mov [di+${PACKETS + 6}],ax
    mov ax,[bp+6]
    mov [di+${PACKETS + 8}],ax
    add di,8
    mov [${PACKETS}],di
    pop ds
    pop di
    pop bp
    retf`;
/** Waits for this many packets from an enabled mouse, then ends. */
const listen = packets => `${START}
    xor ax,ax
    mov [${PACKETS}],ax
    mov bx,offset on_mouse
    mov ax,0c207h
    int 15h
    jc failed
    ${service(5, 3)}
    jc failed
    ${service(0, 1)}
    jc failed
    ${post(READY)}
wait_packets:
    cmp word ptr [${PACKETS}],${8 * packets}
    jb wait_packets
    ${post(DONE)}
    cli
    hlt
failed:
    ${post(0xff)}
    cli
    hlt
    ${HANDLER}`;

test('packets hold the buttons and the motion with its signs', () => {
    const mouse = new Wired386DXMouse();
    const say = value => {
        mouse.receive(value);
        return drain();
    };
    const drain = () => {
        const list = [];
        while (mouse.pending) list.push(mouse.send());
        return hex(list);
    };
    mouse.move(5, 5, 1);
    assert.equal(drain(), '');
    assert.equal(say(0xff), 'fa aa 00');
    assert.equal(say(0xf4), 'fa');
    mouse.move(5, -3, 0);
    assert.equal(drain(), '28 05 fd');
    mouse.move(-300, 0, 1);
    assert.equal(drain(), '19 01 00 19 d3 00');
    mouse.move(0, 0, 1);
    assert.equal(drain(), '');
    mouse.move(0, 0, 6);
    assert.equal(drain(), '0e 00 00');
    assert.equal(say(0xe9), 'fa 23 02 64');
    assert.equal(say(0xf3), 'fa');
    assert.equal(say(40), 'fa');
    assert.equal(say(0xf3), 'fa');
    assert.equal(say(41), 'fe');
    assert.equal(say(0xe8), 'fa');
    assert.equal(say(3), 'fa');
    assert.equal(say(0xe7), 'fa');
    assert.equal(say(0xe9), 'fa 33 03 28');
    assert.equal(say(0xf0), 'fa');
    mouse.move(1, 1, 0);
    assert.equal(drain(), '');
    assert.equal(say(0xeb), 'fa 08 01 01');
    assert.equal(say(0xfe), '01');
    assert.equal(say(0xf2), 'fa 00');
    assert.equal(say(0x12), 'fe');
    assert.equal(say(0xf6), 'fa');
    assert.equal(say(0xe9), 'fa 00 02 64');
});

test('INT 15h AH=C2h sets up the mouse', () => {
    const keep = `
    pushf
    pop cx
    and cl,1
    mov al,cl
    stosb
    mov al,ah
    stosb`;
    const source = `${START}
    int 11h
    stosb
    ${service(0, 1)} ${keep}
    ${service(1)} ${keep}
    mov ax,bx
    stosw
    ${service(4)} ${keep}
    mov al,bh
    stosb
    ${service(2, 2)} ${keep}
    ${service(3, 1)} ${keep}
    ${service(6, 2)} ${keep}
    ${service(6)}
    mov al,bl
    stosb
    mov al,cl
    stosb
    mov al,dl
    stosb
    ${service(2, 7)} ${keep}
    ${service(3, 4)} ${keep}
    ${service(5, 9)} ${keep}
    ${service(5)} ${keep}
    ${service(8)} ${keep}
    mov ah,55h
    int 15h
    ${keep}
    in al,0a1h
    stosb
    ${post(DONE)}
    hlt`;
    const answers = [
        '01 05', '00 00', 'aa 00', '00 00', '00', '00 00', '00 00', '00 00', '10 01 28',
        '01 02', '01 02', '01 02', '01 02', '01 01', '01 86'
    ].join(' ');
    for (const extra of [{}, FULL, {sramBytes: 0xa0000, extendedMemory: true}]) {
        const wired = board(source, extra);
        wired.stepPhase({reset: true});
        runTo(wired, DONE);
        const [equipment, ...list] = bytes(wired, WORDS, answers.split(' ').length + 2);
        assert.equal(equipment & 4, 4);
        assert.equal(hex(list.slice(0, -1)), answers);
        assert.equal(list.at(-1) & 0x10, 0);
    }
});

test('the handler gets each packet, with keys in between', () => {
    for (const extra of [{}, FULL]) {
        const wired = board(listen(4), extra);
        boot(wired);
        assert.ok(wired.mouseIn({dx: 5, dy: -3}));
        assert.ok(wired.keyboardIn([0x1e, 0x9e]));
        wired.runPhases(8 * KEYBOARD_BYTE_PHASES);
        assert.ok(wired.mouseIn({dx: -300, buttons: 1}));
        wired.runPhases(8 * KEYBOARD_BYTE_PHASES);
        assert.ok(wired.mouseIn({}));
        runTo(wired, DONE);
        assert.equal(hex(bytes(wired, PACKETS + 2, 32)), [
            '28 00 05 00 fd 00 00 00', '19 00 01 00 00 00 00 00', '19 00 d3 00 00 00 00 00', '08 00 00 00 00 00 00 00'
        ].join(' '));
        assert.equal(hex(bytes(wired, 0x41e, 2)), '61 1e');
    }
});

test('both solvers and batches of every length agree, also across a checkpoint', () => {
    const source = listen(2);
    const play = (extra, budget, resumeAt = Infinity) => {
        let wired = board(source, extra);
        wired.stepPhase({reset: true});
        const at = 72000;
        const advance = end => {
            for (let now = wired.snapshot(); now.phases < end && now.postByte !== DONE; now = wired.snapshot()) {
                wired.runPhases(Math.min(budget, end - now.phases));
            }
        };
        advance(at);
        assert.equal(wired.snapshot().postByte, READY);
        assert.ok(wired.mouseIn({dx: 300, dy: 2, buttons: 2}));
        if (resumeAt < Infinity) {
            advance(at + resumeAt);
            while (!wired.canCheckpoint()) wired.stepPhase();
            const checkpoint = wired.saveCheckpoint();
            wired = board(source, {...extra, checkpoint});
        }
        advance(at + 9 * KEYBOARD_BYTE_PHASES);
        assert.equal(wired.snapshot().postByte, DONE);
        while (wired.snapshot().cpu.status !== 'halted') wired.stepPhase();
        return {state: wired.snapshot(), packets: hex(bytes(wired, PACKETS, 18))};
    };
    const expected = play({netBackend: 'reference'}, 1000);
    assert.equal(expected.packets, '10 00 0a 00 ff 00 02 00 00 00 0a 00 2d 00 00 00 00 00');
    for (const budget of [1, 7, 1000000]) assert.deepEqual(play({}, budget), expected, `${budget}`);
    for (const resumeAt of [1, 8192, 8300, 17000, 30000]) assert.deepEqual(play({}, 1000, resumeAt), expected, `${resumeAt}`);
});

test('the controller tells the bytes of the mouse apart and can hold them back', () => {
    const send = (port, ...list) => list.map(byte => `mov al,${byte}\n out ${port},al\n`).join('');
    const take = 'call wait_answer\n';
    const wired = board(`${START}
    cli
    ${send('64h', 0xa9)} ${take}
    ${send('64h', 0xa7, 0x20)} ${take}
    ${send('64h', 0xa8, 0x20)} ${take}
    ${send('64h', 0x60)} ${send('60h', 0x55)}
    ${send('64h', 0xd4)} ${send('60h', 0xf4)} ${take}
    ${send('64h', 0xa7)}
    ${post(READY)}
    mov cx,3000
held:
    loop held
    in al,64h
    stosb
    ${send('64h', 0xa8)} ${take} ${take} ${take}
    ${post(DONE)}
    hlt
wait_answer:
    in al,64h
    test al,1
    jz wait_answer
    and al,20h
    stosb
    in al,60h
    stosb
    ret`);
    boot(wired);
    assert.ok(wired.mouseIn({dx: 1}));
    runTo(wired, DONE);
    const [zero, status, ...list] = [...bytes(wired, WORDS, 8), ...bytes(wired, WORDS + 9, 6)];
    assert.deepEqual([zero, status], [0, 0]);
    assert.equal(hex(list), '00 67 00 47 20 fa 20 08 20 01 20 00');
    assert.equal(bytes(wired, WORDS + 8, 1)[0] & 0x21, 0);
});

test('the wire of IRQ12 carries the packets, also on a drawn board', () => {
    const source = listen(1);
    const cut = board(source, {editWires: wires => wires.map(link => link.fromTerminal === 'irq12' ?
        {...link, from: 'inputs', fromTerminal: 'gnd'} : link)});
    boot(cut);
    assert.ok(cut.mouseIn({dx: 1}));
    assert.notEqual(cut.runPhases(200000).postByte, DONE);

    const settings = options(source);
    const {enabled, cpuPackage, netBackend, floppyImage, floppyGeometry, floppyBIOS, systemServices, ...rest} = settings;
    const drawn = createI80386DXCircuitBoard(draw386Board(settings).document, {floppyImage, floppyGeometry, floppyBIOS, systemServices});
    assert.equal(drawn.options.mouse, true);
    const stock = board(source);
    for (const wired of [stock, drawn.board]) {
        boot(wired);
        assert.ok(wired.mouseIn({dx: 1, dy: 1, buttons: 4}));
        runTo(wired, DONE);
        assert.equal(hex(bytes(wired, PACKETS + 2, 8)), '0c 00 01 00 01 00 00 00');
    }
    assert.deepEqual(drawn.board.snapshot(), stock.snapshot());
});

test('the mouse needs the keyboard and the second PIC', () => {
    const source = listen(1);
    assert.throws(() => board(source, {keyboard: false}), /mouse requires keyboard and atPIC/);
    assert.throws(() => board(source, {atPIC: false}), /mouse requires keyboard and atPIC/);
    assert.throws(() => board(source, {systemServices: false}), /mouse with floppyBIOS requires systemServices/);
    assert.throws(() => board(source, {mouse: 1}), TypeError);
    assert.equal(board(source, {mouse: false}).mouseIn({dx: 1}), false);
    assert.throws(() => board(source).mouseIn({buttons: 8}), RangeError);
    assert.throws(() => board(source).mouseIn({dx: 0.5}), RangeError);
});
