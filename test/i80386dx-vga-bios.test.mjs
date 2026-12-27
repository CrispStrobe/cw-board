import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createWiredVGAFonts, WIRED_VGA_FONTS} from '../src/experimental/i80386dx-vga-rom.js';
import {createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const WORDS = 0x600, DONE = 0x5a;
const FULL = {pit: true, speaker: true, refreshTimer: true, rtc: true, npx: true, resetPort: true, keyboard: true, mouse: true, keyboardIRQ: true};
/** Columns, rows, lines of a character, width and height of the picture. */
const SHAPES = new Map([
    [0x00, [40, 25, 16, 320, 400]], [0x01, [40, 25, 16, 320, 400]], [0x02, [80, 25, 16, 640, 400]], [0x03, [80, 25, 16, 640, 400]],
    [0x04, [40, 25, 8, 320, 200]], [0x05, [40, 25, 8, 320, 200]], [0x06, [80, 25, 8, 640, 200]], [0x0d, [40, 25, 8, 320, 200]],
    [0x0e, [80, 25, 8, 640, 200]], [0x0f, [80, 25, 14, 640, 350]], [0x10, [80, 25, 14, 640, 350]], [0x11, [80, 30, 16, 640, 480]],
    [0x12, [80, 30, 16, 640, 480]], [0x13, [40, 25, 8, 320, 200]]
]);
const fonts = Object.fromEntries(Object.entries(WIRED_VGA_FONTS).map(([height, place]) =>
    [height, createWiredVGAFonts().find(([start]) => start === place)[1]]));

/** The boot sector loads the program behind it to 9000h. */
function run(source, extra) {
    const media = createI80386DXFloppyBootImage();
    const code = assembleRaw(`
        xor ax,ax
        mov ds,ax
        mov es,ax
        mov di,${WORDS}
        cld
        ${source}
        mov al,${DONE}
        out 80h,al
        cli
        hlt`, 0x9000, {longJumps: true});
    const floppyImage = new Uint8Array(17 * 512);
    assert.ok(code.length <= 16 * 512, `${code.length}`);
    floppyImage.set(media.floppyImage);
    floppyImage.set(code, 512);
    floppyImage.set(assembleRaw(`
        xor ax,ax
        mov es,ax
        mov ax,${0x200 | Math.ceil(code.length / 512)}
        mov bx,9000h
        mov cx,2
        mov dx,0
        int 13h
        db 0eah
        dw 9000h, 0`, 0x7c00));
    const wired = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', atDMA: true, floppy: true, floppyBIOS: true, pic: true, interrupts: true,
        atPIC: true, com1: true, systemServices: true, vga: true, floppyImage, floppyGeometry: {...media.floppyGeometry, sectors: 17}, ...extra
    });
    wired.stepPhase({reset: true});
    for (let now = wired.snapshot(), last = -1; now.postByte !== DONE; last = now.phases, now = wired.snapshot()) {
        assert.ok(now.phases < 6e7 && now.phases !== last, 'the program does not end');
        wired.runPhases(10000);
    }
    return wired;
}

function bytes(wired, address, count) {
    const chips = [0, 1, 2, 3].map(lane => wired.inspectMemory(`ram${lane}`).bytes);
    return Array.from({length: count}, (_, index) => chips[(address + index) & 3][(address + index) >>> 2]);
}
const words = (wired, count, address = WORDS) => Array.from({length: count}, (_, index) => {
    const [low, high] = bytes(wired, address + 2 * index, 2);
    return low | high << 8;
});
const bios = (ax, {bx = 0, cx = 0, dx = 0} = {}) => `
    mov ax,${ax}
    mov bx,${bx}
    mov cx,${cx}
    mov dx,${dx}
    int 10h
`;
const mode = number => bios(number);
const at = (row, column, page = 0) => bios(0x0200, {bx: page << 8, dx: row << 8 | column});
const print = (text, color = 7) => [...text].map(character =>
    bios(0x0e00 | character.charCodeAt(0), {bx: color})).join('');
const keep = (...registers) => registers.map(register => `
    ${register === 'ax' ? '' : `mov ax,${register}`}
    stosw`).join('');
const keepWord = address => `
    mov ax,[${address}]
    stosw`;
const read = (row, column) => `${at(row, column)} ${bios(0x0800)}
    mov ah,0
    stosw`;
const letters = list => list.map(value => value === 0 || value === 32 ? '.' : String.fromCharCode(value)).join('');
/** The color of a pixel as six hexadecimal digits. */
const colorAt = ({rgba, width}, x, y) => [0, 1, 2].map(channel => rgba[(y * width + x) * 4 + channel].toString(16).padStart(2, '0')).join('');

test('the bootstrap starts the card in 80-column text and describes it', () => {
    for (const extra of [{}, FULL]) {
        const wired = run(`
        int 11h
        stosw
        ${bios(0x0f00)}
        ${keep('ax', 'bx')}
        ${['463h', '465h', '44ch', '484h', '485h', '7ch', '7eh', '10ch', '10eh'].map(keepWord).join('')}
        ${bios(0x1a00)}
        ${keep('ax', 'bx')}
        ${bios(0x1200, {bx: 0x10})}
        ${keep('bx', 'cx')}
        ${at(3, 5)}
        ${print('VGA')}
        ${bios(0x0300)}
        ${keep('cx', 'dx')}`, extra);
        const [equipment, ...list] = words(wired, 18);
        assert.equal(equipment & 0x30, 0x20);
        assert.deepEqual(list, [0x5003, 0, 0x3d4, 0x3029, 0x1000, 0x1018, 0x10, 0xe400, 0xf000, 0xc000, 0xf000, 0x1a1a, 8, 3, 9, 0x0607, 0x0308]);
        assert.equal(wired.readTextScreen()[3], '     VGA');
        const picture = wired.renderDisplay();
        assert.deepEqual([picture.width, picture.height], [720, 400]);
        assert.match(String.fromCharCode(...wired.drainSerial()), /VGA/);
        // The glyph in the picture is the one in the ROM.
        for (let line = 0; line < 16; line++) for (let x = 0; x < 8; x++) {
            const lit = fonts[16][0x56 * 16 + line] >> (7 - x) & 1;
            assert.equal(colorAt(picture, 5 * 9 + x, 3 * 16 + line), lit ? 'aaaaaa' : '000000');
        }
    }
});

test('each mode has its shape, its memory and its characters', () => {
    for (const [number, [columns, rows, height, , lines]] of SHAPES) {
        const color = number === 0x13 ? 0x2c : number === 0x0f || number === 6 || number === 0x11 ? 1 : 2;
        const wired = run(`
        ${mode(number)}
        ${bios(0x0f00)}
        stosw
        ${keepWord('484h')}
        ${keepWord('450h')}
        ${at(rows - 1, columns - 1)}
        ${bios(0x0941, {bx: color, cx: 9})}
        ${bios(0x0800)}
        mov ah,0
        stosw
        ${bios(0x0100, {cx: 0x2000})}`);
        assert.deepEqual(words(wired, 4), [columns << 8 | number, height << 8 | rows - 1, 0, 0x41], `mode ${number}`);
        const picture = wired.renderDisplay();
        assert.equal(wired.readTextScreen() === null, number >= 4);
        const dots = picture.width / columns, scale = picture.height / lines, wide = number < 4 ? dots : 8;
        let lit = 0;
        for (let line = 0; line < height; line++) for (let x = 0; x < 8; x++) {
            const set = fonts[height][0x41 * height + line] >> (7 - x) & 1;
            const shown = colorAt(picture, (columns - 1) * dots + Math.floor(x * dots / wide), ((rows - 1) * height + line) * scale);
            assert.equal(shown !== '000000', set === 1, `mode ${number}, line ${line}, dot ${x}: ${shown}`);
            lit += set;
        }
        assert.ok(lit > 10);
        assert.equal(colorAt(picture, 0, 0), '000000');
    }
});

test('text scrolls in windows and at the end of the screen, in every mode', () => {
    for (const number of [0x01, 0x04, 0x06, 0x0d, 0x10, 0x12, 0x13]) {
        const [columns, rows] = SHAPES.get(number);
        const wired = run(`
        ${mode(number)}
        ${[...'ABCDE'].map((letter, row) => at(row, 1) + bios(0x0900 | letter.charCodeAt(0), {bx: 1, cx: 3})).join('')}
        ${bios(0x0601, {bx: 0, cx: 0x0002, dx: 0x0302})}
        ${[0, 1, 2, 3, 4].map(row => read(row, 2)).join('')}
        ${read(0, 1)} ${read(0, 3)}
        ${bios(0x0702, {bx: 0, cx: 0x0002, dx: 0x04ff})}
        ${[0, 1, 2, 3, 4].map(row => read(row, 2)).join('')}
        ${bios(0x0600, {bx: 0, cx: 0x0000, dx: 0xffff})}
        ${read(2, 1)}
        ${at(rows - 2, columns - 1)}
        ${print('XY')}
        ${bios(0x0300)}
        ${keep('dx')}
        ${print('\r\nZ\b')}
        ${bios(0x0300)}
        ${keep('dx')}
        ${read(rows - 3, columns - 1)} ${read(rows - 2, 0)} ${read(rows - 1, 0)}`);
        const list = words(wired, 18);
        assert.deepEqual(list.splice(13, 2), [(rows - 1) << 8 | 1, (rows - 1) << 8], `mode ${number}`);
        assert.equal(letters(list), 'BCD.EAA..BCD.XYZ', `mode ${number}`);
    }
});

test('pixels have their color, and those off the screen go nowhere', () => {
    for (const [number, [columns, rows, height]] of SHAPES) {
        if (number < 4) continue;
        const width = columns * 8, lines = rows * height;
        const top = number === 0x13 ? 0xc5 : number === 4 || number === 5 ? 3 : number === 6 ? 1 : 0x0d;
        const mixed = number === 0x13 ? 0x81 : top ^ 1;
        const wired = run(`
        ${mode(number)}
        ${bios(0x0c00 | top, {cx: width - 1, dx: lines - 1})}
        ${bios(0x0c00 | top, {cx: 5, dx: 1})}
        ${bios(0x0c81, {cx: 5, dx: 1})}
        ${[[width, 0], [0, lines], [0xffff, 0xffff]].map(([cx, dx]) => bios(0x0c00 | top, {cx, dx})).join('')}
        ${[[width - 1, lines - 1], [5, 1], [4, 1], [6, 1], [0, 0], [0, 1]].map(([cx, dx]) => `${bios(0x0d00, {cx, dx})}
        mov ah,0
        stosw`).join('')}`);
        assert.deepEqual(words(wired, 6), [top, mixed, 0, 0, 0, 0], `mode ${number}`);
    }
});

test('characters with bit 7 mix with the picture, except in 256 colors', () => {
    for (const number of [0x04, 0x06, 0x0e, 0x12, 0x13]) {
        const wired = run(`
        ${mode(number)}
        ${at(2, 3)}
        ${bios(0x0941, {bx: 1, cx: 1})}
        ${bios(0x0941, {bx: 0x81, cx: 1})}
        ${read(2, 3)}
        ${bios(0x0942, {bx: 1, cx: 1})}
        ${bios(0x0943, {bx: 1, cx: 1})}
        ${read(2, 3)}`);
        assert.equal(letters(words(wired, 2)), number === 0x13 ? 'AC' : '.C', `mode ${number}`);
    }
});

test('pages keep their text, cursor and picture', () => {
    for (const number of [3, 0x0d]) {
        const wired = run(`
        ${mode(number)}
        ${print('one')}
        ${at(1, 2, 1)}
        ${bios(0x0958, {bx: 0x0107, cx: 2})}
        ${bios(0x0300, {bx: 0x0100})}
        ${keep('dx')}
        ${bios(0x0501)}
        ${print('two')}
        ${bios(0x0f00)}
        ${keep('bx')}
        ${keepWord('44eh')}
        ${bios(0x0300)}
        ${keep('dx')}
        ${bios(0x0300, {bx: 0x0100})}
        ${keep('dx')}
        mov dx,3d4h
        mov al,0ch
        out dx,al
        inc dx
        in al,dx
        mov ah,0
        stosw`);
        const start = number === 3 ? 0x1000 : 0x2000;
        assert.deepEqual(words(wired, 6), [0x0102, 0x0100, start, 0x0003, 0x0105, number === 3 ? start >>> 9 : start >>> 8]);
        if (number === 3) assert.equal(wired.readTextScreen()[1], '  two');
        const back = run(`${mode(number)} ${print('one')} ${bios(0x0501)} ${print('two')} ${bios(0x0500)} ${print('!')} ${read(0, 0)} ${read(0, 3)}`);
        assert.equal(letters(words(back, 2)), 'o!');
    }
});

test('a small font gives 50 rows, and the next mode set 25 again', () => {
    const wired = run(`
        ${mode(3)}
        ${bios(0x1112)}
        ${keepWord('484h')}
        ${keepWord('44ch')}
        ${at(49, 0)}
        ${print('last\r\nnext')}
        push es
        ${bios(0x1130, {bx: 0x0300})}
        mov bx,es
        pop es
        ${keep('bp', 'bx', 'cx', 'dx')}`);
    const [rows, page, place, segment, height, lastRow] = words(wired, 6);
    assert.deepEqual([rows, page, place, segment, height, lastRow & 0xff], [0x0831, 0x2000, 0xe000, 0xf000, 8, 49]);
    const text = wired.readTextScreen();
    assert.equal(text.length, 50);
    assert.deepEqual(text.slice(48), ['last', 'next']);
    const picture = wired.renderDisplay();
    for (let line = 0; line < 8; line++) for (let x = 0; x < 8; x++) {
        assert.equal(colorAt(picture, x, 49 * 8 + line) !== '000000', (fonts[8][0x6e * 8 + line] >> (7 - x) & 1) === 1);
    }
    const again = run(`${mode(3)} ${bios(0x1111)} ${keepWord('484h')} ${mode(3)} ${keepWord('484h')} ${print('A')}`);
    assert.deepEqual(words(again, 2), [0x0e1b, 0x1018]);
    assert.equal(again.readTextScreen().length, 25);
});

test('text modes take the number of lines which AH=12h chose', () => {
    // As the boot code of Linux makes 43 rows: 350 lines, mode 3 again, small characters.
    for (const [choice, options, switches, height, scan, small] of [[0, 0x81, 0xf8, 8, 400, 25], [1, 0x01, 0xf9, 14, 350, 43], [2, 0x11, 0xf9, 16, 400, 50]]) {
        const wired = run(`
            ${bios(0x1200 | choice, {bx: 0x30})}
            ${keep('ax')}
            ${mode(3)}
            ${keepWord('484h')}
            ${keepWord('488h')}
            ${print('Lines')}
            ${at(24, 0)}
            ${print('first\r\nlast')}`);
        const [answer, rows, saved] = words(wired, 3);
        assert.deepEqual([answer & 0xff, rows, saved], [0x12, height << 8 | 24, options << 8 | switches], `${choice}`);
        const text = wired.readTextScreen();
        assert.equal(text.length, 25);
        assert.deepEqual(text.slice(23), ['first', 'last']);
        const picture = wired.renderDisplay();
        assert.deepEqual([picture.width, picture.height], [choice === 2 ? 720 : 640, scan]);
        const cell = picture.width / 80, tall = scan / 25;
        for (let line = 0; line < tall; line++) for (let x = 0; x < 8; x++) {
            const lit = fonts[height][0x6c * height + Math.floor(line * height / tall)] >> (7 - x) & 1;
            assert.equal(colorAt(picture, x, 24 * tall + line) !== '000000', lit === 1, `${choice}, line ${line}`);
        }
        const again = run(`
            ${bios(0x1200 | choice, {bx: 0x30})}
            ${mode(3)}
            ${bios(0x1112)}
            ${keepWord('484h')}
            ${at(small - 1, 0)}
            ${print('end')}
            ${mode(0x12)}
            ${mode(1)}
            ${keepWord('484h')}
            ${bios(0x1b00)}`);
        assert.deepEqual(words(again, 2), [0x0800 | small - 1, height << 8 | 24]);
        assert.equal(bytes(again, WORDS + 4 + 0x2a, 1)[0], choice);
        const forty = again.renderDisplay();
        assert.deepEqual([forty.width, forty.height], [choice === 2 ? 360 : 320, scan]);
    }
    assert.deepEqual(words(run(`${bios(0x1203, {bx: 0x30})} ${keep('ax')} ${keepWord('488h')}`), 2), [0x1203, 0x11f9]);
});

test('a program loads its own characters for text and graphics', () => {
    const wired = run(`
        ${mode(3)}
        mov bp,offset glyph
        ${bios(0x1100, {bx: 0x1000, cx: 1, dx: 0x41})}
        ${bios(0x0100, {cx: 0x2000})}
        ${print('AB')}
        jmp near ptr finished
    glyph:
        db 81h, 42h, 24h, 18h, 18h, 24h, 42h, 81h, 0ffh, 0, 0ffh, 0, 0ffh, 0, 0ffh, 0
    finished:`);
    const rows = [0x81, 0x42, 0x24, 0x18, 0x18, 0x24, 0x42, 0x81, 0xff, 0, 0xff, 0, 0xff, 0, 0xff, 0];
    const picture = wired.renderDisplay();
    for (let line = 0; line < 16; line++) for (let x = 0; x < 8; x++) {
        assert.equal(colorAt(picture, x, line) !== '000000', (rows[line] >> (7 - x) & 1) === 1);
        assert.equal(colorAt(picture, 9 + x, line) !== '000000', (fonts[16][0x42 * 16 + line] >> (7 - x) & 1) === 1);
    }
    const drawn = run(`
        ${mode(0x12)}
        ${bios(0x1123, {bx: 3})}
        ${keepWord('484h')}
        ${at(42, 1)}
        ${print('A', 4)}
        ${read(42, 1)}`);
    assert.deepEqual(words(drawn, 2), [0x082a, 0x41]);
    const small = drawn.renderDisplay();
    for (let line = 0; line < 8; line++) for (let x = 0; x < 8; x++) {
        assert.equal(colorAt(small, 8 + x, 42 * 8 + line), fonts[8][0x41 * 8 + line] >> (7 - x) & 1 ? 'aa0000' : '000000');
    }
});

test('the palette services set and read the registers', () => {
    const wired = run(`
        ${mode(0x13)}
        ${bios(0x1010, {bx: 7, cx: 0x1f3f, dx: 0x0a00})}
        ${bios(0x1015, {bx: 7})}
        ${keep('cx', 'dx')}
        push di
        mov dx,offset three
        mov ax,1012h
        mov bx,8
        mov cx,3
        int 10h
        pop di
        push di
        mov dx,di
        mov ax,1017h
        mov cx,3
        int 10h
        pop di
        add di,10
        ${bios(0x101b, {bx: 7, cx: 1})}
        ${bios(0x1015, {bx: 7})}
        ${keep('cx', 'dx')}
        ${bios(0x1000, {bx: 0x2a05})}
        ${bios(0x1007, {bx: 5})}
        ${keep('bx')}
        ${bios(0x1001, {bx: 0x0300})}
        ${bios(0x1008)}
        ${keep('bx')}
        ${bios(0x1018, {bx: 0x3f})}
        ${bios(0x1019)}
        ${keep('bx')}
        ${bios(0x1018, {bx: 0xff})}
        ${bios(0x1013, {bx: 0x0100})}
        ${bios(0x1013, {bx: 0x0501})}
        ${bios(0x101a)}
        ${keep('bx')}
        ${bios(0x0c08, {cx: 0, dx: 0})}
        jmp near ptr finished
    three:
        db 1, 2, 3, 4, 5, 6, 7, 8, 9
    finished:`);
    const gray = (77 * 10 + 151 * 31 + 28 * 63 + 128) >> 8;
    const list = words(wired, 13);
    assert.deepEqual(list.slice(0, 2), [0x1f3f, 0x0a00]);
    assert.deepEqual(bytes(wired, WORDS + 4, 9), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.deepEqual([list[7], list[8] >>> 8], [gray << 8 | gray, gray]);
    assert.deepEqual([list[9], list[10] >>> 8, list[11] & 0xff, list[12]], [0x2a05, 3, 0x3f, 0x0501]);
    assert.equal(colorAt(run(`${mode(4)} ${bios(0x0b00, {bx: 0x0001})} ${bios(0x0b00, {bx: 0x0100})} ${bios(0x0c02)}`).renderDisplay(), 0, 0), 'aa0000');
});

test('a set mode keeps the picture for bit 7 and ignores unknown numbers', () => {
    const wired = run(`
        ${mode(0x0d)}
        ${bios(0x0c0e, {cx: 9, dx: 9})}
        ${mode(0x8d)}
        ${bios(0x0d00, {cx: 9, dx: 9})}
        mov ah,0
        stosw
        ${bios(0x0f00)}
        stosw
        ${mode(0x0a)}
        ${mode(0x5e)}
        ${bios(0x0f00)}
        stosw
        ${mode(3)}
        mov ax,4f00h
        int 10h
        stosw`);
    assert.deepEqual(words(wired, 4), [0x0e, 0x288d, 0x288d, 0x4f00]);
});

test('the information services describe the mode', () => {
    const wired = run(`
        ${mode(0x12)}
        ${bios(0x1b00)}
        ${keep('ax')}
        ${bios(0x1d00)}
        ${keep('ax')}`);
    // AH=1Bh fills 64 bytes and leaves DI alone, so the answer in AX overwrites the first two.
    const table = bytes(wired, WORDS, 64);
    assert.deepEqual(words(wired, 2), [0x1b1b, 0x1d00]);
    assert.equal(table[4], 0x12);
    assert.deepEqual([table[5], table[0x22], table[0x23], table[0x25], table[0x27], table[0x29], table[0x2a], table[0x31]], [80, 29, 16, 8, 16, 1, 3, 3]);
});

test('the CMOS RAM leaves the display type to the card, as systems expect of a VGA', () => {
    for (const [card, display] of [[{}, 0], [{vga: false, cga: true}, 0x20]]) {
        const wired = run(`
            mov al,14h
            out 70h,al
            in al,71h
            stosb
            mov al,[410h]
            stosb`, {rtc: true, ...card});
        assert.deepEqual(bytes(wired, WORDS, 2).map(value => value & 0x30), [display, 0x20]);
    }
});

test('the state of the card comes back after another mode', () => {
    const state = (action, address, parts = 7) => bios(0x1c00 | action, {bx: address, cx: parts});
    const PARTS = [1, 2, 4, 7];
    const wired = run(`
        ${PARTS.map(parts => state(0, 0x1234, parts) + keep('ax', 'bx')).join('')}
        ${state(0, 0x1234, 8)}
        ${keep('ax', 'bx')}
        ${state(3, 0x1234)}
        ${keep('ax', 'bx')}
        ${mode(0x12)}
        ${bios(0x1000, {bx: 0x0905})}
        ${bios(0x1010, {bx: 0x09, cx: 0x2a15, dx: 0x3f00})}
        ${bios(0x1010, {bx: 0xff, cx: 0x0102, dx: 0x0300})}
        ${at(7, 9)}
        mov dx,3c4h
        mov al,2
        out dx,al
        mov dx,3ceh
        mov al,8
        out dx,al
        ${state(1, 0x8000)}
        ${keep('ax', 'bx')}
        ${mode(3)}
        ${bios(0x1112)}
        ${bios(0x1010, {bx: 0x09})}
        ${state(2, 0x8000)}
        ${keep('ax', 'bx')}
        mov dx,3c4h
        in al,dx
        mov ah,al
        mov dx,3ceh
        in al,dx
        stosw
        ${state(1, 0x8400)}
        ${bios(0x0f00)}
        ${keep('ax')}
        ${bios(0x0300)}
        ${keep('dx')}
        ; A mode 12h with an empty screen, as the text left its characters there
        ${bios(0x0600, {dx: 0x1d4f})}
        ${bios(0x0c05, {cx: 100, dx: 470})}`, FULL);
    assert.deepEqual(words(wired, 19), [
        0x1c1c, 2, 0x1c1c, 1, 0x1c1c, 13, 0x1c1c, 14, 0x1c00, 0x1234, 0x1c03, 0x1234, 0x1c1c, 0x8000, 0x1c1c, 0x8000, 0x0208, 0x5012, 0x0709
    ]);
    const saved = bytes(wired, 0x8000, 891);
    assert.deepEqual(bytes(wired, 0x8400, 891), saved);
    assert.deepEqual(bytes(wired, 0x8000 + 891, 5), [0, 0, 0, 0, 0]);
    // The graphics registers follow 6 indexes, 5 sequencer and 25 CRTC registers; the colors come last.
    assert.equal(saved[5], 0x20);
    assert.deepEqual(saved.slice(36, 45), [0, 0, 0, 0, 0, 0, 5, 0x0f, 0xff]);
    assert.equal(saved[45 + 5], 9);
    assert.deepEqual(saved.slice(119 + 3 + 9 * 3, 119 + 3 + 10 * 3), [0x3f, 0x2a, 0x15]);
    assert.deepEqual(saved.slice(119 + 3 + 255 * 3, 119 + 3 + 768), [3, 1, 2]);
    const picture = wired.renderDisplay();
    assert.deepEqual([picture.width, picture.height], [640, 480]);
    assert.equal(colorAt(picture, 100, 470), 'ffaa55');
    assert.equal(colorAt(picture, 101, 470), '000000');
});

test('the card needs the services which its BIOS is for', () => {
    const media = createI80386DXFloppyBootImage();
    const options = {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', atDMA: true, floppy: true, floppyBIOS: true, pic: true, interrupts: true,
        atPIC: true, vga: true, ...media};
    assert.throws(() => createI80386DXMemoryBoard(options), /vga with floppyBIOS requires systemServices/);
});
