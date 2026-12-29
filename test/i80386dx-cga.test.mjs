import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {Wired386DXCGA} from '../src/experimental/i80386dx-cga.js';
import {createWiredCGAFont} from '../src/experimental/i80386dx-cga-rom.js';
import {createI80386DXBootROM, createI80386DXCGARingsROM, createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {RTC_PHASES_PER_SECOND} from '../src/experimental/i80386dx-rtc.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const WORDS = 0x600, READY = 0x11, DONE = 0x5a;
const FULL = {pit: true, speaker: true, refreshTimer: true, rtc: true, npx: true, resetPort: true, keyboard: true, mouse: true, keyboardIRQ: true};
const SCREEN = 0x8000, SCREEN_BYTES = 0x4000;

function options(source, extra = {}) {
    const media = createI80386DXFloppyBootImage();
    let code = assembleRaw(source, 0x7c00, {longJumps: true}), {floppyImage, floppyGeometry} = media;
    if (code.length > 510) {
        // The boot sector loads the longer programs.
        code = assembleRaw(source, 0x9000, {longJumps: true});
        floppyGeometry = {...floppyGeometry, sectors: 9};
        floppyImage = new Uint8Array(9 * 512);
        floppyImage.set(media.floppyImage);
        floppyImage.set(code, 512);
        code = assembleRaw(`
            xor ax,ax
            mov es,ax
            mov ax,${0x200 | Math.ceil(code.length / 512)}
            mov bx,9000h
            mov cx,2
            mov dx,0
            int 13h
            db 0eah
            dw 9000h, 0`, 0x7c00);
    }
    floppyImage.set(code);
    return {
        enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', atDMA: true, floppy: true, floppyBIOS: true, pic: true, interrupts: true,
        atPIC: true, com1: true, systemServices: true, cga: true, floppyImage, floppyGeometry, ...extra
    };
}
const board = (source, extra) => createI80386DXMemoryBoard(options(source, extra));

function runTo(wired, post, limit = 4e7) {
    for (let now = wired.snapshot(), last = -1; now.postByte !== post; last = now.phases, now = wired.snapshot()) {
        assert.ok(now.phases < limit && now.phases !== last, `no ${post}`);
        wired.runPhases(1000);
    }
}

function run(source, extra) {
    const wired = board(program(source), extra);
    wired.stepPhase({reset: true});
    runTo(wired, DONE);
    return wired;
}

function bytes(wired, address, count, bank = 'ram') {
    const chips = [0, 1, 2, 3].map(lane => wired.inspectMemory(`${bank}${lane}`).bytes);
    return Array.from({length: count}, (_, index) => chips[(address + index) & 3][(address + index) >>> 2]);
}
const screen = wired => Uint8Array.from(bytes(wired, SCREEN, SCREEN_BYTES, 'text'));
const words = (wired, count) => Array.from({length: count}, (_, index) => {
    const [low, high] = bytes(wired, WORDS + 2 * index, 2);
    return low | high << 8;
});
const hex = list => [...list].map(byte => byte.toString(16).padStart(2, '0')).join(' ');

const post = value => `
    mov al,${value}
    out 80h,al`;
const program = source => `
    xor ax,ax
    mov ds,ax
    mov es,ax
    mov di,${WORDS}
    cld
    ${source}
    ${post(DONE)}
    cli
    hlt`;
const bios = (ax, {bx = 0, cx = 0, dx = 0} = {}) => `
    mov ax,${ax}
    mov bx,${bx}
    mov cx,${cx}
    mov dx,${dx}
    int 10h
`;
const mode = number => bios(number);
const at = (row, column) => bios(0x0200, {dx: row << 8 | column});
const print = (text, color = 7) => [...text].map(character =>
    bios(0x0e00 | character.charCodeAt(0), {bx: color})).join('');
const keep = (...registers) => registers.map(register => `
    ${register === 'ax' ? '' : `mov ax,${register}`}
    stosw`).join('');
const out = (port, ...values) => `mov dx,${port}\n` + values.map(value => `mov al,${value}\n out dx,al\n`).join('');

/** A hash: a list of the differences between two pictures takes minutes and gigabytes. */
const digest = list => createHash('sha256').update(list).digest('hex');
const pictureOf = wired => {
    const {rgba, ...rest} = wired.renderDisplay();
    return {...rest, rgba: digest(rgba)};
};

/** The byte of a pixel's line and place in the memory of the graphics modes. */
const lineAt = y => (y & 1) * 0x2000 + (y >> 1) * 80;
const {low, high} = createWiredCGAFont();
const glyph = code => (code < 128 ? low : high).subarray((code & 127) * 8, (code & 127) * 8 + 8);
const cellLines = (memory, row, column) => Uint8Array.from({length: 8}, (_, line) => memory[lineAt(row * 8 + line) + column]);

test('the bootstrap starts the card in 80-column text and describes it', () => {
    for (const extra of [{}, FULL]) {
        const wired = run(`
        int 11h
        stosw
        ${bios(0x0f00)}
        ${keep('ax', 'bx')}
        mov ax,[463h]
        stosw
        mov ax,[465h]
        stosw
        mov ax,[44ch]
        stosw
        mov ax,[7ch]
        stosw
        mov ax,[7eh]
        stosw
        ${at(3, 5)}
        ${print('CGA')}
        ${bios(0x0300)}
        ${keep('cx', 'dx')}
        mov dx,3d4h
        mov al,15
        out dx,al
        inc dx
        in al,dx
        mov ah,0
        stosw`, extra);
        const [equipment, ...list] = words(wired, 11);
        assert.equal(equipment & 0x30, 0x20);
        assert.deepEqual(list, [0x5003, 0, 0x3d4, 0x3029, 0x1000, 0xf66e, 0xf000, 0x0607, 0x0308, 0xf8]);
        assert.equal(wired.readTextScreen()[3], '     CGA');
        const picture = wired.renderDisplay();
        assert.deepEqual([picture.mode, picture.width, picture.height], [3, 640, 200]);
        assert.match(String.fromCharCode(...wired.drainSerial()), /CGA/);
    }
});

test('the status port follows the frame of the 6845', () => {
    const wired = run(`
        mov dx,3dah
        mov bp,3
    frames:
        in al,dx
        test al,8
        jnz frames
        ${post(READY)}
    active:
        in al,dx
        test al,8
        jz active
        ${post(READY + 1)}
        dec bp
        jnz frames`);
    const other = board(program(`mov dx,3dah
    earlier:
        in al,dx
        test al,8
        jnz earlier
    start:
        in al,dx
        test al,8
        jz start
        ${post(1)}
    active:
        in al,dx
        test al,8
        jnz active
        ${post(2)}
    blank:
        in al,dx
        test al,8
        jz blank`));
    other.stepPhase({reset: true});
    const times = [1, 2, DONE].map(value => {
        while (other.snapshot().postByte !== value) other.runPhases(20);
        return other.snapshot().phases;
    });
    const frame = RTC_PHASES_PER_SECOND / 60;
    assert.ok(Math.abs(times[2] - times[0] - frame) < 1000, `${times}`);
    assert.ok(Math.abs(times[1] - times[0] - frame * 62 / 262) < 1000, `${times}`);
    assert.equal(wired.snapshot().postByte, DONE);
});

test('each mode sets the registers, the data area and the picture', () => {
    for (const [number, width, columns, page, register, color] of [
        [0, 320, 40, 0x800, 0x2c, 0x30], [1, 320, 40, 0x800, 0x28, 0x30], [3, 640, 80, 0x1000, 0x29, 0x30],
        [4, 320, 40, 0x4000, 0x2a, 0x30], [5, 320, 40, 0x4000, 0x2e, 0x30], [6, 640, 80, 0x4000, 0x1e, 0x3f]
    ]) {
        const wired = run(`
        push es
        mov ax,0b800h
        mov es,ax
        mov word ptr es:[3ffeh],1234h
        pop es
        ${mode(number)}
        ${bios(0x0f00)}
        stosw
        mov ax,[44ch]
        stosw
        mov ax,[465h]
        stosw
        mov ax,[450h]
        stosw`);
        assert.deepEqual(words(wired, 4), [columns << 8 | number, page, color << 8 | register, 0], `mode ${number}`);
        const picture = wired.renderDisplay();
        assert.deepEqual([picture.width, picture.height], [width, 200]);
        assert.equal(wired.readTextScreen() === null, number >= 4);
        const memory = screen(wired);
        assert.equal(hex(memory.subarray(0x3ffe)), number < 4 ? '20 07' : '00 00');
    }
    // Bit 7 keeps the memory.
    const wired = run(`${mode(4)} ${bios(0x0c03, {cx: 0, dx: 0})} ${mode(0x86)} ${bios(0x0f00)} stosw`);
    assert.deepEqual(words(wired, 1), [0x5086]);
    assert.equal(screen(wired)[0], 0xc0);
});

test('pixels go to their bits and those off the screen nowhere', () => {
    const wired = run(`
        ${mode(4)}
        ${bios(0x0c03, {cx: 319, dx: 199})}
        ${bios(0x0c02, {cx: 5, dx: 1})}
        ${bios(0x0c81, {cx: 5, dx: 1})}
        ${bios(0x0c03, {cx: 320, dx: 0})}
        ${bios(0x0c03, {cx: 0, dx: 200})}
        ${bios(0x0c03, {cx: 0xffff, dx: 0xffff})}
        ${bios(0x0d00, {cx: 5, dx: 1})}
        mov ah,0
        stosw
        ${bios(0x0d00, {cx: 6, dx: 1})}
        mov ah,0
        stosw`);
    assert.deepEqual(words(wired, 2), [3, 0]);
    const memory = screen(wired), expected = new Uint8Array(SCREEN_BYTES);
    expected[lineAt(199) + 79] = 3;
    expected[lineAt(1) + 1] = 0x30;
    assert.equal(digest(memory), digest(expected));
    const {rgba, width} = wired.renderDisplay();
    assert.equal(hex(rgba.subarray((width + 5) * 4, (width + 6) * 4)), 'ff ff ff ff');

    const fine = run(`
        ${mode(6)}
        ${bios(0x0c01, {cx: 639, dx: 2})}
        ${bios(0x0c01, {cx: 640, dx: 2})}
        ${bios(0x0c01, {cx: 9, dx: 3})}
        ${bios(0x0d00, {cx: 9, dx: 3})}
        mov ah,0
        stosw`);
    assert.deepEqual(words(fine, 1), [1]);
    const lines = new Uint8Array(SCREEN_BYTES);
    lines[lineAt(2) + 79] = 1;
    lines[lineAt(3) + 1] = 0x40;
    assert.equal(digest(screen(fine)), digest(lines));
});

test('the graphics modes draw, find and mix characters', () => {
    const wired = run(`
        ${mode(6)}
        ${at(2, 10)}
        ${bios(0x0941, {bx: 1, cx: 2})}
        ${bios(0x0800)}
        mov ah,0
        stosw
        ${at(2, 11)}
        ${bios(0x0942, {bx: 0x81, cx: 1})}
        ${at(3, 79)}
        ${bios(0x0a80, {bx: 1, cx: 2})}
        ${at(4, 0)}
        ${bios(0x0800)}
        mov ah,0
        stosw`);
    assert.deepEqual(words(wired, 2), [0x41, 0x80]);
    const memory = screen(wired);
    assert.deepEqual(cellLines(memory, 2, 10), Uint8Array.from(glyph(0x41)));
    assert.deepEqual(cellLines(memory, 2, 11), Uint8Array.from(glyph(0x41), (byte, line) => byte ^ glyph(0x42)[line]));
    assert.deepEqual(cellLines(memory, 3, 79), Uint8Array.from(glyph(0x80)));
    assert.deepEqual(cellLines(memory, 4, 0), Uint8Array.from(glyph(0x80)));

    const color = run(`
        ${mode(4)}
        ${at(24, 39)}
        ${bios(0x0941, {bx: 2, cx: 9})}
        ${bios(0x0800)}
        mov ah,0
        stosw`);
    assert.deepEqual(words(color, 1), [0x41]);
    const pixels = screen(color);
    for (let line = 0; line < 8; line++) for (let x = 0; x < 8; x++) {
        const byte = pixels[lineAt(192 + line) + 78 + (x >> 2)];
        assert.equal((byte >> (6 - 2 * (x & 3))) & 3, (glyph(0x41)[line] >> (7 - x)) & 1 ? 2 : 0);
    }
});

test('text scrolls in windows and at the end of the screen, in every mode', () => {
    for (const number of [1, 4, 6]) {
        const columns = number === 6 ? 80 : 40;
        const fill = [...'ABCDE'].map((letter, row) => at(row, 1) + bios(0x0900 | letter.charCodeAt(0), {bx: 1, cx: 3})).join('');
        const read = (row, column) => `${at(row, column)} ${bios(0x0800)} mov ah,0
        stosw`;
        const wired = run(`
        ${mode(number)}
        ${fill}
        ${bios(0x0601, {bx: 0, cx: 0x0002, dx: 0x0302})}
        ${[0, 1, 2, 3, 4].map(row => read(row, 2)).join('')}
        ${read(0, 1)} ${read(0, 3)}
        ${bios(0x0702, {bx: 0, cx: 0x0002, dx: 0x04ff})}
        ${[0, 1, 2, 3, 4].map(row => read(row, 2)).join('')}
        ${bios(0x0600, {bx: 0, cx: 0x0000, dx: 0xffff})}
        ${read(2, 1)}
        ${at(23, columns - 1)}
        ${print('XY')}
        ${bios(0x0300)}
        ${keep('dx')}
        ${print('\r\nZ\b')}
        ${bios(0x0300)}
        ${keep('dx')}
        ${read(22, columns - 1)} ${read(23, 0)} ${read(24, 0)}`);
        const text = words(wired, 18).map((value, index) => index === 13 || index === 14 ? value :
            value === 0 || value === 32 ? '.' : String.fromCharCode(value));
        assert.deepEqual(text, [...'BCD.E', ...'AA', ...'..BCD', '.', 0x1801, 0x1800, ...'XYZ'], `mode ${number}`);
    }
});

test('a string goes to its place, with or without attributes', () => {
    const wired = run(`
        ${mode(1)}
        ${at(9, 9)}
        push cs
        pop es
        mov bp,offset plain
        ${bios(0x1300, {bx: 0x1e, cx: 3, dx: 0x0102})}
        mov bp,offset colored
        ${bios(0x1303, {cx: 2, dx: 0x0205})}
        jmp near ptr finished
    plain:
        db 'abc'
    colored:
        db 'd', 4, 'e', 2
    finished:
        mov es,cx
        xor ax,ax
        mov es,ax
        ${bios(0x0300)}
        ${keep('dx')}`);
    const memory = screen(wired);
    assert.equal(hex(memory.subarray(84, 90)), '61 1e 62 1e 63 1e');
    assert.equal(hex(memory.subarray(170, 174)), '64 04 65 02');
    assert.deepEqual(words(wired, 1), [0x0207]);
    assert.equal(wired.readTextScreen()[1], '  abc');
});

test('the picture follows palette, start address, cursor and video enable', () => {
    const wired = run(`
        ${mode(4)}
        ${bios(0x0b00, {bx: 0x0001})}
        ${bios(0x0b01, {bx: 0x0100})}
        ${bios(0x0c02, {cx: 0, dx: 2})}
        ${out(0x3d4, 13)} ${out(0x3d5, 40)}`);
    const {rgba} = wired.renderDisplay();
    assert.equal(hex(rgba.subarray(0, 8)), 'aa 00 00 ff 00 00 aa ff');
    assert.equal(run(`${mode(4)} ${bios(0x0c03)} ${out(0x3d8, 2)}`).renderDisplay().rgba.some((value, index) => (index & 3) !== 3 && value), false);

    const text = run(`${mode(3)} ${at(1, 2)} ${bios(0x0100, {cx: 0x0007})}
    ${post(DONE)}
    turn:
        jmp turn`);
    const pictures = new Set();
    for (let count = 0; count < 20; count++) {
        const picture = text.renderDisplay();
        const lit = [];
        for (let i = 0; i < picture.rgba.length; i += 4) if (picture.rgba[i]) lit.push(i / 4);
        pictures.add(lit.length);
        if (lit.length) {
            assert.equal(lit[0], 8 * 640 + 16);
            assert.equal(lit.length, 64);
        }
        text.runPhases(400000);
    }
    assert.deepEqual([...pictures].sort(), [0, 64]);
    // About 160,000 phases make a frame, and the cursor turns every eight frames.
    const drawn = Array.from({length: 100}, () => {
        text.runPhases(100000);
        return text.renderDisplay();
    });
    const changes = drawn.filter((picture, index) => index && picture !== drawn[index - 1]).length;
    assert.ok(changes >= 7 && changes <= 8, `${changes} pictures`);

    // Codes 00h and FFh are blank, as is the space.
    const blank = run(`${mode(3)} ${bios(0x0100, {cx: 0x2000})} ${bios(0x0900, {bx: 7, cx: 5})} ${at(1, 0)} ${bios(0x09ff, {bx: 7, cx: 5})}`);
    assert.deepEqual([screen(blank)[0], screen(blank)[160]], [0, 0xff]);
    assert.equal(blank.renderDisplay().rgba.some((value, index) => (index & 3) !== 3 && value), false);
});

test('both solvers drive the ports and the memory of the card alike, without a BIOS', () => {
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(program(`
        ${out(0x3d8, 0x0a)} ${out(0x3d9, 0x31)} ${out(0x3d4, 14)}
        inc dx
        mov al,2
        out dx,al
        in al,dx
        stosb
        mov dx,3dah
        in al,dx
        stosb
        mov ax,0b800h
        mov ds,ax
        mov word ptr [0],1be4h
        mov byte ptr [3fffh],0c0h
        mov ax,[3ffeh]
        stosw`), 0x100, {longJumps: true}), 0x100);
    const boards = [];
    const [reference, compiled, direct] = [['reference', 1], ['compiled', 1], ['compiled', 1000]].map(([netBackend, budget]) => {
        const wired = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', netBackend, cga: true, rom});
        boards.push(wired);
        wired.stepPhase({reset: true});
        while (wired.snapshot().cpu.status !== 'halted') wired.runPhases(budget);
        return {state: wired.snapshot(), memory: digest(screen(wired)), words: words(wired, 2), start: hex(screen(wired).subarray(0, 2))};
    });
    assert.equal(reference.state.postByte, DONE);
    assert.equal(reference.words[0] & 0xff, 2);
    assert.equal(reference.words[1], 0xc020);
    assert.equal(reference.start, 'e4 1b');
    assert.deepEqual(compiled, reference);
    assert.deepEqual(direct, reference);
    assert.equal(hex(boards[2].renderDisplay().rgba.subarray(0, 16)), 'ff ff ff ff ff 55 ff ff 55 ff ff ff 00 00 aa ff');
});

test('the rings ROM draws on a board of memory and the card, also from a drawing', () => {
    const settings = {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', cga: true};
    const rom = createI80386DXCGARingsROM();
    const stock = createI80386DXMemoryBoard({...settings, rom});
    const drawn = createI80386DXCircuitBoard(draw386Board(settings).document, {rom});
    assert.equal(drawn.options.cga, true);
    for (const wired of [stock, drawn.board]) {
        wired.stepPhase({reset: true});
        runTo(wired, 0xc6);
        assert.equal(wired.snapshot().cpu.status, 'halted');
    }
    assert.deepEqual(drawn.board.snapshot(), stock.snapshot());
    assert.deepEqual(pictureOf(drawn.board), pictureOf(stock));
    const {mode: number, width, height, rgba} = stock.renderDisplay();
    assert.deepEqual([number, width, height], [4, 320, 200]);
    const colors = ['0 0 0', '85 255 255', '255 85 255', '255 255 255'];
    const wrong = [];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const at = (y * width + x) * 4, ring = ((x - 160) ** 2 + (y - 100) ** 2) >> 10 & 3;
        if (rgba.subarray(at, at + 3).join(' ') !== colors[ring]) wrong.push([x, y]);
    }
    assert.deepEqual(wrong.slice(0, 5), []);
});

test('batches of every length agree, also across a checkpoint', () => {
    const source = program(`
        ${mode(4)}
        ${post(READY)}
        ${print('Hi', 3)}
        ${bios(0x0c01, {cx: 100, dx: 101})}
        mov dx,3dah
    wait_retrace:
        in al,dx
        stosb
        test al,8
        jnz near_end
        cmp di,${WORDS + 40}
        jb wait_retrace
    near_end:`);
    const play = (budget, resumeAt = Infinity) => {
        let wired = board(source);
        wired.stepPhase({reset: true});
        while (![READY, DONE].includes(wired.snapshot().postByte)) wired.runPhases(budget);
        const start = wired.snapshot().phases;
        if (resumeAt < Infinity) {
            while (wired.snapshot().phases < start + resumeAt) wired.stepPhase();
            while (!wired.canCheckpoint()) wired.stepPhase();
            wired = board(source, {checkpoint: wired.saveCheckpoint()});
        }
        while (wired.snapshot().postByte !== DONE) wired.runPhases(budget);
        while (wired.snapshot().cpu.status !== 'halted') wired.stepPhase();
        return {state: wired.snapshot(), memory: digest(screen(wired)), picture: pictureOf(wired), status: bytes(wired, WORDS, 40)};
    };
    const expected = play(1);
    assert.ok(expected.status.some(value => value));
    assert.equal(expected.picture.width, 320);
    for (const budget of [7, 1000000]) assert.deepEqual(play(budget), expected, `${budget}`);
    for (const resumeAt of [100, 3000]) assert.deepEqual(play(1000, resumeAt), expected, `${resumeAt}`);
});

test('a drawn card and a card with permuted memory lines work alike', () => {
    const source = program(`${mode(4)} ${print('ok', 2)}`);
    const settings = options(source);
    const {floppyImage, floppyGeometry, floppyBIOS, systemServices} = settings;
    const drawn = createI80386DXCircuitBoard(draw386Board(settings).document, {floppyImage, floppyGeometry, floppyBIOS, systemServices});
    assert.equal(drawn.options.cga, true);
    const swapped = board(source, {editWires: wires => wires.map(link => /^text/.test(link.to) && /^a[34]$/.test(link.toTerminal) ?
        {...link, toTerminal: link.toTerminal === 'a3' ? 'a4' : 'a3'} : link)});
    const stock = board(source);
    for (const wired of [stock, drawn.board, swapped]) {
        wired.stepPhase({reset: true});
        runTo(wired, DONE);
    }
    assert.deepEqual(drawn.board.snapshot(), stock.snapshot());
    assert.deepEqual(pictureOf(swapped), pictureOf(stock));
    assert.ok(stock.renderDisplay().rgba.some((value, index) => (index & 3) !== 3 && value));
});

test('the card is an option which asks for the BIOS parts it needs', () => {
    assert.throws(() => board('hlt', {cga: 1}), TypeError);
    assert.throws(() => board('hlt', {systemServices: false}), /cga with floppyBIOS requires systemServices/);
    assert.throws(() => board('hlt', {com1: false}), RangeError);
    assert.equal(board('hlt', {cga: false}).renderDisplay(), null);
});

test('a PC with every option starts, restarts and keeps the vectors its bootstrap sets last', () => {
    const everything = {...FULL, sramBytes: 0xa0000, extendedMemory: true, openBus: true,
        hardDisk: {image: new Uint8Array(512), cylinders: 1, heads: 1, sectors: 1}};
    const wired = run(`
        mov si,5000h
        inc word ptr [si]
        cmp word ptr [si],2
        jae again
        int 19h
    again:
        mov ax,[si]
        stosw
        mov ax,[104h]
        stosw
        mov ax,[4ch]
        stosw
        mov ah,88h
        int 15h
        stosw`, everything);
    const [starts, disk, diskette, extended] = words(wired, 4);
    // INT 41h's table lies in the hard-disk BIOS, which has taken INT 13h over.
    assert.deepEqual([starts, extended], [2, 2048]);
    assert.ok(disk >= 0x2300 && disk < 0x2a00 && diskette >= 0x2300 && diskette < 0x2a00, `${disk} ${diskette}`);
});

test('the cursor blinks on a copy of the text, and only shown bytes make a new picture', () => {
    const card = new Wired386DXCGA(), bytes = new Uint8Array(0x4000);
    card.reset(0);
    for (let address = 0; address < bytes.length; address += 2) bytes.set([0x20, 0x07], address);
    const FRAMES = Math.round(RTC_PHASES_PER_SECOND / 60) * 8;
    const render = phases => card.render(address => bytes[address], phases);
    card.write(8, 0x29);
    const shown = render(0), before = shown.rgba.slice();
    assert.equal(render(FRAMES - 1), shown);
    bytes[4000] = 0x41;
    assert.equal(render(0), shown, 'the byte after the last line is not on the screen');
    const hidden = render(FRAMES);
    assert.notEqual(hidden, shown);
    assert.ok(Buffer.from(shown.rgba.buffer).equals(Buffer.from(before.buffer)), 'a kept picture stays as it was');
    assert.ok(before.some((value, index) => value !== hidden.rgba[index]), 'the cursor was on the screen');
    assert.equal(render(FRAMES * 2 - 1), hidden);
    bytes[0] = 0x41;
    assert.notEqual(render(FRAMES), hidden);
});

test('CGA reuses unchanged text and graphics but samples newly visible bytes and restored memory', () => {
    const card = new Wired386DXCGA(), bytes = new Uint8Array(0x4000);
    card.reset(0);
    card.write(8, 0x29);
    const reg = (index, value) => { card.write(4, index); card.write(5, value); };
    const cursorTime = Math.round(RTC_PHASES_PER_SECOND / 60) * 8;
    bytes.fill(0x20);
    bytes[1] = 7;
    let reads = 0;
    const byteAt = index => { reads++; return bytes[index]; };
    const render = (time, revision = 0) => card.render(byteAt, time, revision);
    const first = render(0);
    assert.equal(reads, 4000);
    reads = 0;
    assert.equal(render(1), first);
    const hidden = render(cursorTime);
    assert.notEqual(hidden, first);
    assert.equal(render(2 * cursorTime), first);
    assert.equal(reads, 0);
    reg(10, 0x20);
    assert.equal(render(0), hidden, 'disabled cursor uses the unmodified text');
    assert.equal(render(cursorTime), hidden);
    assert.equal(reads, 0);
    bytes[4000] = 0x41;
    bytes[4001] = 7;
    assert.equal(render(0, 1), hidden);
    reads = 0;
    reg(13, 1);
    const shifted = render(0, 1);
    assert.equal(reads, 4000);
    assert.ok(shifted.rgba.some((value, i) => i % 4 !== 3 && value));
    card.write(8, 0x0a);
    reads = 0;
    const graphics = render(0, 1);
    assert.equal(reads, bytes.length);
    reads = 0;
    assert.equal(render(2 * cursorTime, 1), graphics);
    card.write(9, 0x31);
    assert.notEqual(render(0, 1), graphics);
    assert.equal(reads, 0);
    const saved = card.getState();
    bytes[0] ^= 0xff;
    card.setState(saved);
    render(0, 1);
    assert.equal(reads, bytes.length);
});

test('CGA blinking attributes follow guest time with no further text writes', () => {
    const card = new Wired386DXCGA();
    card.reset(0);
    card.write(8, 0x29);
    card.write(4, 10);
    card.write(5, 0x20);
    const initial = card.render(index => index === 0 ? 65 : index === 1 ? 0x87 : 0, 0, 1);
    const blink = Math.round(RTC_PHASES_PER_SECOND / 60) * 16;
    const off = card.render(assert.fail, blink, 1);
    assert.ok(initial.rgba.some((value, index) => value !== off.rgba[index]));
    assert.deepEqual(card.render(assert.fail, 2 * blink, 1).rgba, initial.rgba);
});

test('CGA screen and text readers share changes across direct and single phase writes', () => {
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(`
        mov dx,3d8h
        mov al,29h
        out dx,al
        mov ax,0b800h
        mov ds,ax
        mov word ptr [0],0741h
        mov word ptr [2],0742h
        hlt
    `, 0x100), 0x100);
    const swap = wires => wires.map(w => w.to === 'text0' && ['d0', 'd1'].includes(w.toTerminal) ?
        {...w, toTerminal: w.toTerminal === 'd0' ? 'd1' : 'd0'} : w);
    const run = (budget, editWires) => {
        const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', netBackend: 'compiled',
            cga: true, rom, editWires});
        board.stepPhase({reset: true});
        const initial = board.renderDisplay();
        const lines = board.readTextScreen();
        lines[0] = 'caller mutation';
        assert.equal(board.readTextScreen()[0], '');
        let state, picture;
        do {
            state = board.runPhases(budget);
            picture = board.renderDisplay();
            assert.ok(board.renderDisplay() === picture);
        } while (state.cpu.status !== 'halted' && state.phases < 512);
        assert.equal(state.cpu.status, 'halted');
        assert.equal(board.readTextScreen()[0], 'AB');
        assert.ok(initial !== picture);
        assert.ok(picture.rgba.some((v, i) => i % 4 !== 3 && v));
        return picture;
    };
    assert.deepEqual(run(1, swap), run(512));
});

test('CGA register changes, scrolling and intermittent unversioned reads match fresh rendering', () => {
    const card = new Wired386DXCGA();
    const ram = Uint8Array.from({length: 0x4000}, (_, i) => (i * 13 + (i >> 8)) & 255);
    const read = index => ram[index];
    const reg = (index, value) => { card.write(4, index); card.write(5, value); };
    card.reset(0);
    card.write(8, 0x29);
    let revision = 0;
    const check = () => {
        const fresh = new Wired386DXCGA();
        fresh.setState(card.getState());
        const expected = fresh.render(read, 0);
        const actual = card.render(read, 0, revision);
        assert.equal(actual.width, expected.width);
        assert.equal(actual.height, expected.height);
        assert.equal(digest(actual.rgba), digest(expected.rgba));
    };
    check();
    reg(15, 5);
    check();
    reg(12, 0x1f);
    reg(13, 0xf0);
    check();
    card.write(8, 0x28);
    check();
    card.write(8, 0x20);
    check();
    card.write(8, 0x29);
    check();
    ram[0] ^= 0x7f;
    revision++;
    check();
    card.render(() => 0, 0);
    check();
    card.reset(0);
    check();
});

const cursorInterval = 8 * Math.round(RTC_PHASES_PER_SECOND / 60);
function textCard(mode, start = 0) {
    const card = new Wired386DXCGA();
    card.reset(0);
    card.write(8, mode);
    const reg = (index, value) => { card.write(4, index); card.write(5, value); };
    reg(10, 0);
    reg(11, 0);
    reg(12, start >> 8);
    reg(13, start & 255);
    reg(14, 0);
    reg(15, 0);
    return {card, reg};
}

for (const mode of [0x28, 0x29]) {
    test('wired CGA wraps the cursor at the 14-bit counter in mode ' + mode, () => {
        const {card, reg} = textCard(mode, 0x3fff);
        const read = address => address === 1 ? 15 : 0;
        const lit = (time = 0) => card.render(read, time, 1).rgba[8 * 4];
        assert.equal(lit(), 255);
        assert.equal(lit(cursorInterval), 0);
        reg(12, 0x1f); // Same RAM bytes, different 6845 address.
        assert.equal(lit(), 0);
        reg(14, 0x20);
        assert.equal(lit(), 255);
    });
}

test('wired CGA readback follows guest row changes with unchanged display RAM', () => {
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(`
        mov dx,3d8h
        mov al,29h
        out dx,al
        mov ax,0b800h
        mov ds,ax
        mov word ptr [0],0741h
        mov word ptr [160],0742h
        mov dx,3d4h
        mov al,6
        out dx,al
        inc dx
        mov al,1
        out dx,al
        mov al,2
        out dx,al
        hlt
    `, 0x100), 0x100);
    const board = createI80386DXMemoryBoard({enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', cga: true, rom});
    board.stepPhase({reset: true});
    const screens = new Map();
    for (let i = 0; i < 1024; i++) {
        const state = board.runPhases(1);
        const picture = board.renderDisplay();
        if (picture.height <= 16) screens.set(picture.height, board.readTextScreen());
        if (state.cpu.status === 'halted') break;
    }
    assert.deepEqual(screens.get(8), ['A']);
    assert.deepEqual(screens.get(16), ['A', 'B']);
});

test('wired CGA reuses both attribute phases with and without the cursor', () => {
    const {card} = textCard(0x29);
    const read = i => [32, 7, 65, 0x87][i] ?? 0;
    const frames = [0, 1, 2, 3].map(i => card.render(read, i * cursorInterval, 1));
    assert.equal(new Set(frames.map(frame => digest(frame.rgba))).size, 4);
    for (const i of [4, 7, 5, 6]) assert.ok(card.render(assert.fail, i * cursorInterval, 1) === frames[i % 4]);
    card.render(() => 0, 0, 2);
    for (const i of [0, 1, 2, 3]) assert.ok(card.render(assert.fail, i * cursorInterval, 2) !== frames[i]);
});

for (const [mode, step] of [[0x29, 0], [0x29, 1], [0x0a, 0]]) {
    test('wired CGA repairs transferred pixels for mode ' + mode + ' step ' + step, () => {
        const {card} = textCard(mode);
        const time = step * cursorInterval;
        const picture = card.render(index => index & 255, time, 1);
        const hash = digest(picture.rgba);
        structuredClone(picture.rgba, {transfer: [picture.rgba.buffer]});
        assert.equal(digest(card.render(assert.fail, time, 1).rgba), hash);
    });
}

test('wired CGA timing and graphics colour writes preserve idle text pictures', () => {
    const {card, reg} = textCard(0x29);
    const first = card.render(index => index === 1 ? 7 : 0, 0, 1);
    reg(0, 110);
    reg(4, 35);
    card.write(9, 0x31);
    assert.ok(card.render(assert.fail, 0, 1) === first);
    reg(9, 15);
    assert.equal(card.render(assert.fail, 0, 1).height, 400);
});

test('wired CGA graphics ignore text-only settings while following palette writes', () => {
    const {card, reg} = textCard(0x0a);
    const first = card.render(() => 0, 0, 1);
    reg(6, 12);
    reg(9, 15);
    assert.ok(card.render(assert.fail, 0, 1) === first);
    card.write(9, 0x31);
    assert.ok(card.render(assert.fail, 0, 1) !== first);
});

test('wired CGA oversized text retains the current blink layer only', () => {
    const {card, reg} = textCard(0x29);
    reg(6, 34);
    reg(9, 15);
    const first = card.render(i => i === 1 ? 0x87 : 0, 0, 1);
    assert.ok(card.render(assert.fail, 1, 1) === first);
    card.render(assert.fail, 2 * cursorInterval, 1);
    const again = card.render(assert.fail, 4 * cursorInterval, 1);
    assert.ok(again !== first);
    assert.equal(digest(again.rgba), digest(first.rgba));
});
