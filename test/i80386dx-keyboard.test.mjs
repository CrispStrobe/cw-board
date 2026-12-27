import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {KEYBOARD_BYTE_PHASES} from '../src/experimental/i80386dx-keyboard-port.js';
import {terminalKeystrokes} from '../src/experimental/i80386dx-keystrokes.js';
import {createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const WORDS = 0x600, READY = 0x11, DONE = 0x5a;
const FULL = {pit: true, speaker: true, refreshTimer: true, rtc: true, atPIC: true, npx: true, nmi: true, haltCycle: true, keyboardIRQ: true};

function options(source, extra = {}) {
    const media = createI80386DXFloppyBootImage();
    media.floppyImage.set(assembleRaw(source, 0x7c00, {longJumps: true}));
    return {
        enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', atDMA: true, floppy: true, floppyBIOS: true,
        pic: true, interrupts: true, com1: true, systemServices: true, resetPort: true, keyboard: true, ...media, ...extra
    };
}
const board = (source, extra) => createI80386DXMemoryBoard(options(source, extra));

function boot(wired) {
    wired.stepPhase({reset: true});
    while (wired.snapshot().postByte !== READY) wired.runPhases(100);
}

function word(wired, address) {
    const byte = at => wired.inspectMemory(`ram${at & 3}`).bytes[at >>> 2];
    return byte(address) | byte(address + 1) << 8;
}

/** Stores COUNT keys from INT 16h, then the shift state. */
const store = (count, call = 0x10) => `
    xor ax,ax
    mov ds,ax
    mov es,ax
    mov di,${WORDS}
    cld
    sti
    mov al,${READY}
    out 80h,al
    mov cx,${count}
again:
    mov ah,${call}
    int 16h
    stosw
    loop again
    mov ah,12h
    int 16h
    stosw
    mov al,${DONE}
    out 80h,al
    cli
    hlt
`;

function typed(wired, keys, count, limit = 40000000) {
    for (let sent = 0; wired.snapshot().postByte !== DONE;) {
        if (sent < keys.length && wired.keyboardIn(keys[sent], {waitForRoom: true})) sent++;
        assert.ok(wired.runPhases(2000).phases < limit, `stopped after ${sent} keys`);
    }
    return Array.from({length: count + 1}, (_, index) => word(wired, WORDS + 2 * index));
}

const keystrokes = text => terminalKeystrokes(Buffer.from(text, 'latin1')).map(({codes}) => codes);
const hex = words => words.map(value => value.toString(16).padStart(4, '0')).join(' ');

test('every key of a US keyboard gives its word, alone and with Shift, Ctrl and Alt', () => {
    const cases = [
        ['a', 0x1e61], ['A', 0x1e41], ['\x01', 0x1e01], ['\x1ba', 0x1e00], ['1', 0x0231], ['!', 0x0221], ['\x1b1', 0x7800],
        ['=', 0x0d3d], ['+', 0x0d2b], ['\x1b=', 0x8300], ['@', 0x0340], ['\x00', 0x0300], ['\x1e', 0x071e], ['\x1f', 0x0c1f],
        ['[', 0x1a5b], ['{', 0x1a7b], ['\x1d', 0x1b1d], ['\x1c', 0x2b1c], ["'", 0x2827], ['"', 0x2822], ['`', 0x2960], ['~', 0x297e],
        ['/', 0x352f], ['?', 0x353f], [' ', 0x3920], ['\r', 0x1c0d], ['\n', 0x1c0a], ['\t', 0x0f09], ['\x7f', 0x0e08], ['\x08', 0x0e08],
        ['\x1b', 0x011b], ['\x1b[Z', 0x0f00], ['\x1b[A', 0x4800], ['\x1bOB', 0x5000], ['\x1b[1;5C', 0x7400], ['\x1b[1;5D', 0x7300],
        ['\x1b[1;3A', 0x9800], ['\x1b[H', 0x4700], ['\x1b[1;5H', 0x7700], ['\x1b[4~', 0x4f00], ['\x1b[2~', 0x5200], ['\x1b[3~', 0x5300],
        ['\x1b[3;5~', 0x9300], ['\x1b[5~', 0x4900], ['\x1b[6;5~', 0x7600], ['\x1b[6;3~', 0xa100],
        ['\x1bOP', 0x3b00], ['\x1b[1;2P', 0x5400], ['\x1b[1;5P', 0x5e00], ['\x1b[1;3P', 0x6800], ['\x1b[21~', 0x4400],
        ['\x1b[23~', 0x8500], ['\x1b[24;2~', 0x8800], ['\x1b[24;3~', 0x8c00], ['z', 0x2c7a]
    ];
    const keys = cases.map(([text]) => {
        return keystrokes(text).flat();
    });
    const wired = board(store(cases.length));
    boot(wired);
    const words = typed(wired, keys, cases.length);
    cases.forEach(([text, expected], index) => assert.equal(words[index].toString(16), expected.toString(16), JSON.stringify(text)));
    // Insert was pressed once and nothing is held down.
    assert.equal(words.at(-1), 0x0080);
    assert.equal(keystrokes('a\x80\x1b[99~b').length, 2);
    // Alt stays down long enough for a program to see it.
    const held = terminalKeystrokes(Buffer.from('\x1bf'));
    assert.deepEqual(held.map(({codes}) => codes), [[0x38], [0x21], [0xa1, 0xb8]]);
    assert.ok(held[1].wait > 100000 && held[2].wait > 100000);
});

test('locks, the number pad, gray keys and Alt codes', () => {
    const keys = [
        [0x3a, 0x3a, 0xba], [0x1e, 0x9e], [0x02, 0x82], [0x2a, 0x1e, 0x9e, 0xaa], [0x3a, 0xba], [0x1e, 0x9e],   // Caps Lock repeats once held
        [0x47, 0xc7], [0x2a, 0x47, 0xc7, 0xaa], [0x45, 0xc5], [0x47, 0xc7], [0x53, 0xd3], [0x36, 0x47, 0xc7, 0xb6], [0x4a, 0xca],
        [0xe0, 0x48, 0xe0, 0xc8], [0xe0, 0x2a, 0xe0, 0x48, 0xe0, 0xc8, 0xe0, 0xaa],                              // Fake shifts around an arrow
        [0xe0, 0x1c, 0xe0, 0x9c], [0xe0, 0x35, 0xe0, 0xb5],
        [0x38, 0x4f, 0xcf, 0x51, 0xd1, 0x4c, 0xcc, 0xb8],                                                        // Alt with 1, 3 and 5
        [0xe0, 0x38, 0x4a, 0xca, 0xe0, 0xb8], [0x46, 0xc6], [0xe0, 0x1d]
    ];
    const expected = [0x1e41, 0x0231, 0x1e61, 0x1e61, 0x4700, 0x4737, 0x4737, 0x532e, 0x4700, 0x4a2d, 0x4800, 0x4800, 0x1c0d, 0x352f, 0x0087, 0x4a00];
    for (const extra of [{}, FULL]) {
        const wired = board(store(expected.length + 1), extra);
        boot(wired);
        // The last key arrives with right Ctrl still down.
        const words = typed(wired, [...keys, [0x1e, 0x9e]], expected.length + 1);
        assert.equal(hex(words), hex([...expected, 0x1e01, 0x0434]));
    }
});

test('both solvers and batches of every length agree, also across a checkpoint', () => {
    const source = store(1), keys = keystrokes('B');
    const play = (extra, budget, resumeAt = Infinity) => {
        let wired = board(source, extra);
        wired.stepPhase({reset: true});
        const at = 12000;
        const advance = end => {
            // The last HLT, with interrupts off, ends the run.
            for (let now = wired.snapshot(); now.phases < end && now.postByte !== DONE; now = wired.snapshot()) {
                wired.runPhases(Math.min(budget, end - now.phases));
            }
        };
        advance(at);
        assert.equal(wired.snapshot().postByte, READY);
        for (const key of keys) assert.ok(wired.keyboardIn(key));
        if (resumeAt < Infinity) {
            advance(at + resumeAt);
            while (!wired.canCheckpoint()) wired.stepPhase();
            const checkpoint = wired.saveCheckpoint();
            wired = board(source, {...extra, checkpoint});
        }
        advance(at + 4.5 * KEYBOARD_BYTE_PHASES);
        assert.equal(wired.snapshot().postByte, DONE);
        while (wired.snapshot().cpu.status !== 'halted') wired.stepPhase();
        return {state: wired.snapshot(), words: hex([0, 1].map(index => word(wired, WORDS + 2 * index)))};
    };
    const expected = play({netBackend: 'reference'}, 1);
    assert.equal(expected.words, '3042 0002');
    for (const budget of [1, 7, 1000, 1000000]) assert.deepEqual(play({}, budget), expected, `${budget}`);
    for (const resumeAt of [1, 5000, 8192, 8300, 17000, 26000]) assert.deepEqual(play({}, 1000, resumeAt), expected, `${resumeAt}`);
});

/** A program which owns IRQ1 and the controller: answers go to WORDS as bytes. */
const drive = body => `
    cli
    xor ax,ax
    mov ds,ax
    mov es,ax
    mov di,${WORDS}
    cld
    mov al,0ffh
    out 21h,al
    ${body}
    mov al,${DONE}
    out 80h,al
    hlt
wait_answer:
    in al,64h
    test al,1
    jz wait_answer
    in al,60h
    stosb
    ret
`;

test('commands to the controller and the keyboard get the answers of an AT', () => {
    const send = (port, ...bytes) => bytes.map(byte => `mov al,${byte}\n out ${port},al\n`).join('');
    const wired = board(drive(`
        ${send('64h', 0xaa)} call wait_answer
        ${send('64h', 0xab)} call wait_answer
        ${send('64h', 0x20)} call wait_answer
        ${send('64h', 0xd0)} call wait_answer
        ${send('64h', 0x60)} ${send('60h', 0x54)}
        ${send('64h', 0x20)} call wait_answer
        in al,64h
        stosb
        ${send('60h', 0xee)} call wait_answer
        ${send('60h', 0xf2)} call wait_answer
        call wait_answer
        call wait_answer
        ${send('60h', 0xed)} call wait_answer
        ${send('60h', 0x07)} call wait_answer
        ${send('60h', 0xfe)} call wait_answer
        ${send('60h', 0x01)} call wait_answer
        ${send('60h', 0xff)} call wait_answer
        call wait_answer
    `));
    wired.stepPhase({reset: true});
    while (wired.snapshot().postByte !== DONE) assert.ok(wired.runPhases(5000).phases < 4e6);
    const bytes = Array.from({length: 16}, (_, index) => word(wired, WORDS + index) & 0xff);
    assert.deepEqual(bytes.map(byte => byte.toString(16)),
        [0x55, 0, 0x45, 0x01, 0x54, 0x1c, 0xee, 0xfa, 0xab, 0x41, 0xfa, 0xfa, 0xfa, 0xfe, 0xfa, 0xaa].map(byte => byte.toString(16)));
});

test('the keyboard names its scan code set and keeps to that one', () => {
    const send = value => `mov al,${value}\n out 60h,al\n call wait_answer\n`;
    const wired = board(drive(`
        ${send(0xf0)} ${send(0x02)}
        ${send(0xf0)} ${send(0x00)} call wait_answer
        ${send(0xf0)} ${send(0x01)}
        ${send(0x02)}
        ${send(0xf4)}
    `));
    wired.stepPhase({reset: true});
    while (wired.snapshot().postByte !== DONE) assert.ok(wired.runPhases(5000).phases < 4e6);
    assert.deepEqual(Array.from({length: 9}, (_, index) => word(wired, WORDS + index) & 0xff),
        [0xfa, 0xfa, 0xfa, 0xfa, 0x41, 0xfa, 0xfe, 0xfe, 0xfa]);
});

test('rare controller commands answer, and unknown ones do nothing', () => {
    const send = (port, ...bytes) => bytes.map(byte => `mov al,${byte}\n out ${port},al\n`).join('');
    const source = drive(`
        ${send('64h', 0xa4, 0xa5, 0xa6, 0xac, 0xdd, 0xdf, 0xff, 0xf1, 0x00)}
        in al,64h
        stosb
        ${send('64h', 0xc0)} call wait_answer
        ${send('64h', 0xe0)} call wait_answer
        ${send('64h', 0x75)} ${send('60h', 0xa7)}
        ${send('64h', 0x35)} call wait_answer
        ${send('64h', 0x20)} call wait_answer
        ${send('64h', 0xd2)} ${send('60h', 0x1e)}
        in al,64h
        stosb
        call wait_answer
        ${send('64h', 0xd3)} ${send('60h', 0x09)}
        in al,64h
        stosb
        call wait_answer
    `);
    const answers = extra => {
        const wired = board(source, extra);
        wired.stepPhase({reset: true});
        while (wired.snapshot().postByte !== DONE) assert.ok(wired.runPhases(5000).phases < 4e6);
        return Array.from({length: 9}, (_, index) => (word(wired, WORDS + index) & 0xff).toString(16));
    };
    assert.deepEqual(answers({mouse: true, atPIC: true}), ['1c', 'b0', '3', 'a7', '47', '15', '1e', '35', '9']);
    // Without a mouse port D3h does nothing, so the keyboard gets the byte and asks for it again.
    assert.deepEqual(answers({}), ['1c', 'b0', '3', 'a7', '45', '15', '1e', '14', 'fe']);
});

test('a disabled keyboard keeps its keys, and translation cannot be turned off', () => {
    const run = body => {
        const wired = board(drive(body));
        wired.stepPhase({reset: true});
        while (wired.snapshot().postByte !== READY) wired.runPhases(100);
        assert.ok(wired.keyboardIn([0x1e, 0x9e]));
        return wired;
    };
    const off = 'mov al,0adh\n out 64h,al\n mov al,11h\n out 80h,al\n mov cx,3000\nheld:\n loop held\n in al,64h\n stosb\n';
    const wired = run(`${off} mov al,0aeh\n out 64h,al\n call wait_answer\n call wait_answer\n`);
    while (wired.snapshot().postByte !== DONE) assert.ok(wired.runPhases(5000).phases < 4e6);
    assert.equal(word(wired, WORDS) & 1, 0);
    assert.equal(word(wired, WORDS + 1), 0x9e1e);
    assert.throws(() => run('mov al,11h\n out 80h,al\n mov cx,99\nspin:\n loop spin\n mov al,60h\n out 64h,al\n mov al,1\n out 60h,al\n').runPhases(50000),
        {code: 'UNSUPPORTED_KEYBOARD_COMMAND_BYTE'});
});

test('Ctrl-Alt-Del restarts, Ctrl-Break calls INT 1Bh and Pause waits for a key', () => {
    const marked = store(1).replace('sti', `
        inc word ptr [500h]
        mov word ptr [6ch],offset on_break
        mov [6eh],cs
        sti`) + `
        on_break:
            push ds
            push ax
            xor ax,ax
            mov ds,ax
            inc word ptr [502h]
            pop ax
            pop ds
            iret`;
    const wired = board(marked, FULL);
    boot(wired);
    const before = word(wired, 0x500);
    assert.ok(wired.keyboardIn([0x1d, 0x38, 0xe0, 0x53]));
    wired.runPhases(60000);
    while (word(wired, 0x500) === before) assert.ok(wired.runPhases(5000).phases < 1e7);
    assert.equal(word(wired, 0x500), before + 1);
    while (!wired.keyboardIn([0xe0, 0xd3, 0xb8, 0x9d])) wired.runPhases(1000);
    wired.runPhases(200000);
    assert.ok(wired.keyboardIn([0xe1, 0x1d, 0x45, 0xe1, 0x9d, 0xc5]));
    wired.runPhases(200000);
    assert.equal(word(wired, 0x418) & 8, 8);
    // The key which ends the pause is not stored.
    assert.ok(wired.keyboardIn([0x1e, 0x9e]));
    wired.runPhases(100000);
    assert.equal(word(wired, 0x418) & 8, 0);
    assert.notEqual(wired.snapshot().postByte, DONE);
    const breaks = word(wired, 0x502);
    assert.ok(wired.keyboardIn([0x1d, 0xe0, 0x46, 0xe0, 0xc6, 0x9d]));
    wired.runPhases(200000);
    assert.equal(word(wired, 0x502), breaks + 1);
    assert.equal(word(wired, WORDS), 0);
    assert.equal(wired.snapshot().postByte, DONE);
});

test('keys reach a program which never enables interrupts itself', () => {
    const waits = call => `
        pushf
        pop bx
        xor ax,ax
        mov ds,ax
        mov [${WORDS + 2}],bx
        cli
        mov al,${READY}
        out 80h,al
    again:
        mov ah,${call}
        int 16h
        ${call === 0x11 ? 'jz again' : ''}
        pushf
        pop bx
        mov [${WORDS}],ax
        mov [${WORDS + 4}],bx
        mov al,${DONE}
        out 80h,al
        hlt
    `;
    for (const call of [0x10, 0x11]) {
        const wired = board(waits(call));
        boot(wired);
        const [key] = typed(wired, keystrokes('k'), 0);
        assert.equal(hex([key]), '256b');
        assert.equal(word(wired, WORDS + 2) & 0x200, 0x200, 'the boot sector starts with interrupts enabled');
        assert.equal(word(wired, WORDS + 4) & 0x200, 0, 'INT 16h gives the caller its flag back');
    }
});

test('INT 15h AH=4Fh may change or drop a scan code', () => {
    const wired = board(store(2).replace('sti', `
        mov word ptr [54h],offset intercept
        mov [56h],cs
        sti`) + `
        intercept:
            cmp al,1eh
            jne not_a
            mov al,30h
        not_a:
            cmp al,2eh
            jne keep
            clc
            retf 2
        keep:
            stc
            retf 2`);
    boot(wired);
    assert.equal(hex(typed(wired, keystrokes('acd'), 2)), '3062 2064 0000');
});

test('the wire of IRQ1 carries the keys', () => {
    const source = store(1), key = [0x1e, 0x9e];
    const cut = board(source, {editWires: wires => wires.map(link => link.fromTerminal === 'irq1' ?
        {...link, from: 'inputs', fromTerminal: 'gnd'} : link)});
    boot(cut);
    assert.ok(cut.keyboardIn(key));
    assert.notEqual(cut.runPhases(200000).postByte, DONE);

    const settings = options(source);
    const {enabled, cpuPackage, netBackend, floppyImage, floppyGeometry, floppyBIOS, systemServices, ...rest} = settings;
    const drawn = createI80386DXCircuitBoard(draw386Board(settings).document, {floppyImage, floppyGeometry, floppyBIOS, systemServices});
    assert.equal(drawn.options.keyboard, true);
    const stock = board(source);
    for (const wired of [stock, drawn.board]) {
        boot(wired);
        assert.equal(hex(typed(wired, [key], 1)), '1e61 0000');
    }
    assert.deepEqual(drawn.board.snapshot(), stock.snapshot());
});

test('the keyboard needs its controller', () => {
    assert.throws(() => board(store(1), {resetPort: false}), /keyboard requires resetPort/);
    assert.throws(() => board(store(1), {com1: false}), /requires COM1/);
    assert.throws(() => board(store(1), {keyboard: 1}), TypeError);
    const without = board(store(1), {keyboard: false});
    assert.equal(without.keyboardIn([0x1e]), false);
    assert.throws(() => board(store(1)).keyboardIn([256]), RangeError);
});
