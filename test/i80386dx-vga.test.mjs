import {LINEAR, PLANAR, TEXT, out, indexed, enter} from './helpers/wired-vga-mode.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {Wired386DXVGA} from '../src/experimental/i80386dx-vga.js';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {RTC_PHASES_PER_SECOND} from '../src/experimental/i80386dx-rtc.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const WORDS = 0x600, READY = 0x11, DONE = 0x5a;
const HARDWARE = {enabled: true, cpuPackage: 'pga132', netBackend: 'compiled', vga: true};
const post = value => `
    mov al,${value}
    out 80h,al`;
const program = source => `
    xor ax,ax
    mov ds,ax
    mov es,ax
    mov ss,ax
    mov sp,7000h
    mov di,${WORDS}
    cld
    ${source}
    ${post(DONE)}
    cli
    hlt`;
function board(source, extra = {}) {
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(program(source), 0x100, {longJumps: true}), 0x100);
    return createI80386DXMemoryBoard({...HARDWARE, rom, ...extra});
}

function run(source, extra, budget = 100000, limit = 4e7) {
    const wired = board(source, extra);
    wired.stepPhase({reset: true});
    while (wired.snapshot().cpu.status !== 'halted') {
        assert.ok(wired.snapshot().phases < limit);
        wired.runPhases(budget);
    }
    assert.equal(wired.snapshot().postByte, DONE);
    return wired;
}

function bytes(wired, address, count) {
    const chips = [0, 1, 2, 3].map(lane => wired.inspectMemory(`ram${lane}`).bytes);
    return Array.from({length: count}, (_, index) => chips[(address + index) & 3][(address + index) >>> 2]);
}
const words = (wired, count) => Array.from({length: count}, (_, index) => {
    const [low, high] = bytes(wired, WORDS + 2 * index, 2);
    return low | high << 8;
});
const hex = list => [...list].map(byte => byte.toString(16).padStart(2, '0')).join(' ');
const digest = list => createHash('sha256').update(list).digest('hex');
const planesOf = wired => wired.saveCheckpoint().vga.planes;
/** What two boards have to agree on. */
const resultOf = wired => {
    const {planes, ...registers} = wired.saveCheckpoint().vga;
    const {rgba, ...picture} = wired.renderDisplay();
    return {state: wired.snapshot(), registers, planes: planes.map(digest), picture: {...picture, rgba: digest(rgba)}, memory: bytes(wired, WORDS, 200)};
};

// Every way through the latches, and accesses of every width.
const PIPELINE = `
    ${enter(PLANAR)}
    mov ax,0a000h
    mov ds,ax
    mov ax,0ff08h
    mov dx,3ceh
    out dx,ax
    mov word ptr [10h],0a55ah
    mov dx,3c4h
    mov ax,0502h
    out dx,ax
    mov word ptr [11h],1234h
    db 66h
    mov ax,[10h]
    db 66h
    stosw
    ${indexed(0x3ce, [[4, 2]])}
    mov ax,[11h]
    stosw
    ${indexed(0x3ce, [[5, 1]])}
    ${indexed(0x3c4, [[2, 15]])}
    push es
    mov ax,ds
    mov es,ax
    push di
    mov si,10h
    mov di,50h
    mov cx,3
    rep movsb
    pop di
    pop es
    ${indexed(0x3ce, [[5, 2], [8, 0x3c], [3, 0x18]])}
    mov al,[50h]
    mov byte ptr [50h],9
    xchg al,[51h]
    stosb
    ${indexed(0x3ce, [[5, 3], [0, 6], [3, 3], [8, 0xff]])}
    mov al,[52h]
    mov byte ptr [52h],0c3h
    or byte ptr [53h],81h
    ${indexed(0x3ce, [[5, 8], [2, 6], [7, 14], [3, 0]])}
    mov ax,[50h]
    stosw
    mov ax,[52h]
    stosw
    ${indexed(0x3ce, [[5, 0], [0, 3], [1, 5]])}
    mov byte ptr [54h],0f0h
    push word ptr [54h]
    pop word ptr [56h]
    mov dx,3dah
    in al,dx
    mov dx,3c0h
    mov al,31h
    out dx,al
    in al,dx
    stosb
    ${out(0x3c7, 5)}
    inc dx
    inc dx
    in al,dx
    stosb
    in al,dx
    stosb
    in al,dx
    stosb
    in al,dx
    stosb
    mov dx,3cch
    in al,dx
    stosb
    xor ax,ax
    mov ds,ax`;

test('both solvers and batches drive the ports and the planes alike', () => {
    const [reference, compiled, direct, short] = [['reference', 1], ['compiled', 1], ['compiled', 100000], ['compiled', 7]].map(([netBackend, budget]) =>
        resultOf(run(PIPELINE, {netBackend}, budget)));
    // The doubleword from plane 0 after both writes, and the word from plane 2.
    assert.equal(hex(reference.memory.slice(0, 6)), '5a 34 12 00 34 12');
    assert.equal(hex(reference.memory.slice(11, 17)), '31 05 00 01 06 e3');
    assert.deepEqual(compiled, reference);
    assert.deepEqual(direct, reference);
    assert.deepEqual(short, reference);
});

test('programs draw in 256 colors, through the linear window and in separate planes', () => {
    const wired = run(`
        ${enter(LINEAR)}
        mov ax,0a000h
        mov es,ax
        xor di,di
        mov dx,0
    lines:
        mov cx,320
    pixels:
        mov al,cl
        add al,dl
        stosb
        loop pixels
        inc dx
        cmp dx,200
        jb lines`);
    const picture = wired.renderDisplay();
    assert.deepEqual([picture.mode, picture.width, picture.height], [0x13, 320, 200]);
    assert.equal(wired.renderDisplay(), picture);
    for (const [x, y] of [[0, 0], [1, 0], [319, 0], [17, 99], [319, 199]]) {
        const value = ((320 - x) + y) & 255, red = value & 63, blue = value >> 2, at = (y * 320 + x) * 4;
        assert.equal(hex(picture.rgba.subarray(at, at + 4)), hex([red << 2 | red >> 4, 0, blue << 2 | blue >> 4, 255]), `${x} ${y}`);
    }
    const planar = run(`
        ${enter(LINEAR)}
        ${indexed(0x3c4, [[4, 6]])}
        ${indexed(0x3d4, [[0x14, 0], [0x17, 0xe3], [0x0d, 80]])}
        mov ax,0a000h
        mov es,ax
        ${[1, 2, 4, 8].map(mask => `${indexed(0x3c4, [[2, mask]])}
        mov byte ptr es:[80],${mask}
        mov byte ptr es:[161],${mask + 1}`).join('\n')}`).renderDisplay();
    assert.deepEqual([planar.width, planar.height], [320, 200]);
    assert.deepEqual([0, 1, 2, 3, 4].map(x => planar.rgba[x * 4] >> 2), [1, 2, 4, 8, 0]);
    assert.deepEqual([4, 5, 6, 7].map(x => planar.rgba[(320 + x) * 4] >> 2), [2, 3, 5, 9]);
});

test('sixteen colors come from four planes and the attribute registers', () => {
    const picture = run(`
        ${enter(PLANAR)}
        mov ax,0a000h
        mov es,ax
        ${indexed(0x3ce, [[5, 2], [8, 0x81]])}
        mov byte ptr es:[80 * 479 + 79],0bh
        mov al,es:[0]
        mov byte ptr es:[0],5`).renderDisplay();
    assert.deepEqual([picture.mode, picture.width, picture.height], [0x12, 640, 480]);
    const red = (x, y) => picture.rgba[(y * 640 + x) * 4] >> 2;
    assert.deepEqual([red(632, 479), red(633, 479), red(639, 479), red(0, 0), red(1, 0), red(7, 0)], [11, 0, 11, 5, 0, 5]);
});

test('text takes its characters from the loaded font, with a cursor', () => {
    const wired = run(`
        ${enter(TEXT)}
        ${indexed(0x3c4, [[2, 4], [4, 6]])}
        ${indexed(0x3ce, [[5, 0], [6, 4]])}
        mov ax,0a000h
        mov es,ax
        mov word ptr es:[0c4h * 32],0ff01h
        mov word ptr es:[41h * 32],8118h
        ${indexed(0x3c4, [[2, 3], [4, 2]])}
        ${indexed(0x3ce, [[5, 0x10], [6, 14]])}
        mov ax,0b800h
        mov es,ax
        xor di,di
        mov cx,2000
        mov ax,0720h
        rep stosw
        mov word ptr es:[0],1ec4h
        mov word ptr es:[2],0241h
        mov word ptr es:[160 * 24],0742h
        ${indexed(0x3d4, [[0x0f, 2]])}`);
    const picture = wired.renderDisplay();
    assert.deepEqual([picture.mode, picture.width, picture.height], [3, 720, 400]);
    const line = (y, count) => Array.from({length: count}, (_, x) => picture.rgba[(y * 720 + x) * 4] >> 2).join(' ');
    assert.equal(line(0, 18), '1 1 1 1 1 1 1 14 14 0 0 0 2 2 0 0 0 0');
    assert.equal(line(1, 18), '14 14 14 14 14 14 14 14 14 2 0 0 0 0 0 0 2 0');
    const cursor = picture.rgba[(13 * 720 + 18) * 4] >> 2;
    assert.ok(cursor === 0 || cursor === 7);
    const text = wired.readTextScreen();
    assert.equal(text.length, 25);
    assert.deepEqual([text[0], text[1], text[24]], ['─A', '', 'B']);
});

test('the retrace bits follow the registers of the mode', () => {
    const card = new Wired386DXVGA();
    card.reset(0);
    const load = ({misc, seq, crtc}) => {
        card.write(2, misc);
        seq.forEach((value, index) => { card.write(4, index); card.write(5, value); });
        card.write(0x14, 0x11);
        card.write(0x15, 0);
        crtc.forEach((value, index) => { card.write(0x14, index); card.write(0x15, value); });
    };
    const measure = () => {
        const starts = [];
        let blank = 0, last = 1, count = 0;
        for (let phase = 0; phase < RTC_PHASES_PER_SECOND / 10; phase += 10) {
            card.sync(phase);
            const status = card.peek(0x1a), retrace = status >> 3 & 1;
            if (retrace && !last) starts.push(phase);
            blank += status & 1;
            count++;
            last = retrace;
        }
        return {hertz: RTC_PHASES_PER_SECOND * (starts.length - 1) / (starts.at(-1) - starts[0]), blank: blank / count};
    };
    for (const [mode, hertz, blank] of [[LINEAR, 70.09, 1 - 0.8 * 400 / 449], [PLANAR, 59.94, 1 - 0.8 * 480 / 525], [TEXT, 70.09, 1 - 0.8 * 400 / 449]]) {
        load(mode);
        const measured = measure();
        assert.ok(Math.abs(measured.hertz - hertz) < 0.1 && Math.abs(measured.blank - blank) < 0.01, `${JSON.stringify(measured)}`);
    }
    // The registers which set the width are locked, but for one bit.
    assert.equal(card.peek(0x15), 0xff);
    card.write(0x14, 0);
    card.write(0x15, 1);
    assert.equal(card.peek(0x15), 0x5f);
    card.write(0x14, 7);
    card.write(0x15, 0);
    assert.equal(card.peek(0x15), 0x0f);
});

test('numbers behind the last register of a VGA keep nothing', () => {
    // Each index port with its last register and the next number, as OpenBSD probes for other cards.
    const wired = run(program(`
        ${[[0x3c4, 4], [0x3ce, 8], [0x3d4, 0x18]].map(([port, last]) => [last, last + 1].map(index => `
            ${indexed(port, [[index, 0x05]])}
            inc dx
            in al,dx
            stosb`).join('')).join('')}
        ${[0x14, 0x15, 0x16].map(index => `
            mov dx,3dah
            in al,dx
            mov dx,3c0h
            mov al,${index}
            out dx,al
            mov al,5
            out dx,al
            mov al,${index}
            out dx,al
            inc dx
            in al,dx
            stosb`).join('')}`));
    assert.deepEqual(bytes(wired, WORDS, 9), [5, 0, 5, 0, 5, 0, 5, 0, 0]);
});

test('a CRTC number above 1Fh does not reach the register with the same low bits', () => {
    // XFree86 writes a start address of other cards to 33h and expects the row length in 13h to stay.
    const wired = run(program(`
        ${indexed(0x3d4, [[0x13, 0x28], [0x33, 0]])}
        in al,dx
        stosb
        inc dx
        in al,dx
        stosb
        dec dx
        mov al,13h
        out dx,al
        inc dx
        in al,dx
        stosb`));
    assert.deepEqual(bytes(wired, WORDS, 3), [0x33, 0, 0x28]);
    const card = new Wired386DXVGA();
    card.write(0x14, 0x33);
    const copy = new Wired386DXVGA();
    copy.setState(card.getState());
    copy.write(0x15, 0x55);
    assert.deepEqual([copy.peek(0x14), copy.peek(0x15), copy.getState().registers.crtc[0x13]], [0x33, 0, 0]);
});

test('the card answers only where its registers say, and an open bus elsewhere', () => {
    const source = `
        push ds
        mov ax,0b800h
        mov ds,ax
        mov word ptr [0],1234h
        mov ax,[0]
        stosw
        ${enter(LINEAR)}
        mov word ptr [2],1234h
        mov ax,[2]
        stosw
        mov ax,0a000h
        mov ds,ax
        mov word ptr [2],1234h
        mov ax,[2]
        stosw
        pop ds`;
    const wired = run(source, {openBus: true});
    assert.deepEqual(words(wired, 3), [0xffff, 0xffff, 0x1234]);
    assert.deepEqual(resultOf(wired), resultOf(run(source, {openBus: true}, 1)));
    assert.throws(() => run(source), {code: 'UNMAPPED_CYCLE'});
});

test('code runs from the planes and leaves its last bytes in the latches', () => {
    // Write mode 1 stores the latches, which hold the last byte of the instruction itself.
    const source = `
        ${enter(PLANAR)}
        mov ax,0a000h
        mov es,ax
        push di
        mov si,offset routine
        xor di,di
        mov cx,offset finish - offset routine
        push ds
        mov ax,0f000h
        mov ds,ax
        rep movsb
        pop ds
        pop di
        db 9ah
        dw 0, 0a000h
        jmp near ptr finish
    routine:
        ${indexed(0x3ce, [[5, 1]])}
        mov al,0
        mov es:[100h],al
        mov es:[200h],al
        retf
    finish:`;
    const expected = resultOf(run(source, {}, 1));
    assert.deepEqual(resultOf(run(source)), expected);
    const plane = planesOf(run(source))[0];
    assert.deepEqual([plane[0x100], plane[0x200]], [1, 2]);
});

test('the state of the card goes through a checkpoint', () => {
    const source = `
        ${enter(LINEAR)}
        ${post(READY)}
        mov ax,0a000h
        mov es,ax
        xor di,di
        mov cx,2000
    fill:
        mov ax,di
        stosw
        mov dx,3dah
        in al,dx
        loop fill`;
    const expected = resultOf(run(source));
    for (const later of [50, 9999]) {
        let wired = board(source);
        wired.stepPhase({reset: true});
        while (wired.snapshot().postByte !== READY) wired.runPhases(100);
        for (let count = 0; count < later; count++) wired.stepPhase();
        while (!wired.canCheckpoint()) wired.stepPhase();
        wired = board(source, {checkpoint: wired.saveCheckpoint()});
        while (wired.snapshot().cpu.status !== 'halted') wired.runPhases(1000);
        assert.deepEqual(resultOf(wired), expected);
    }
});

test('a drawn card works like the stock one, also behind the A20 gate', () => {
    const extra = {sramBytes: 0xa0000, extendedMemory: true};
    const source = `
        ${enter(LINEAR)}
        in al,92h
        and al,0fdh
        out 92h,al
        mov ax,0ffffh
        mov es,ax
        mov ax,0a000h
        mov ds,ax
        mov byte ptr [5],77h
        mov al,[5]
        xor bx,bx
        mov ds,bx
        stosb`;
    const stock = run(source, extra);
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(program(source), 0x100, {longJumps: true}), 0x100);
    const drawn = createI80386DXCircuitBoard(draw386Board({...HARDWARE, ...extra}, {chipsPerBoard: 3}).document, {rom});
    assert.equal(drawn.options.vga, true);
    drawn.board.stepPhase({reset: true});
    while (drawn.board.snapshot().cpu.status !== 'halted') drawn.board.runPhases(1000);
    assert.deepEqual(resultOf(drawn.board), resultOf(stock));
    assert.equal(planesOf(stock)[1][4], 0x77);
});

test('the card is an option of its own', () => {
    assert.throws(() => board('hlt', {vga: 1}), TypeError);
    assert.throws(() => board('hlt', {cga: true}), RangeError);
    assert.equal(board('hlt').renderDisplay(), null);
    assert.equal(board('hlt').readTextScreen(), null);
});

function modeCard(mode) {
    const card = new Wired386DXVGA();
    card.reset(0);
    const state = card.getState();
    for (const key of ['seq', 'gc', 'crtc', 'attr']) state.registers[key] = mode[key];
    state.registers.misc = mode.misc;
    state.paletteShown = true;
    card.setState(state);
    return card;
}

test('VGA reuse tracks all lanes, plane mask, decoded aperture and palette', () => {
    const card = modeCard(LINEAR);
    const base = 0xa0000;
    card.writeMemory(base, 4, 0x04030201);
    const first = card.render(0);
    assert.equal(first.width, 320);
    card.writeMemory(base, 4, 0x04030201);
    assert.ok(card.render(0) === first, 'identical dword');
    card.writeMemory(0xb8000, 1, 0xff);
    assert.ok(card.render(0) === first, 'outside the aperture');
    card.write(4, 2);
    card.write(5, 7);
    card.writeMemory(base, 4, 0xff030201);
    assert.equal(card.readMemory(base, 4), 0x04030201);
    assert.ok(card.render(0) === first, 'fourth plane masked');
    card.write(5, 15);
    card.writeMemory(base, 4, 0xff030201);
    const second = card.render(0);
    assert.ok(second !== first);
    assert.equal(card.readMemory(base, 4), 0xff030201);
    card.write(7, 1);
    card.write(8, 1);
    assert.ok(card.render(0) === second, 'DAC indices');
    card.write(9, 63);
    assert.ok(card.render(0) !== second, 'DAC data');
});

test('VGA reuse compares latch results even when CPU data stays constant', () => {
    const card = modeCard(LINEAR);
    const base = 0xa0000;
    card.writeMemory(base, 1, 42);
    card.readMemory(base, 1);
    const first = card.render(0);
    card.write(14, 5);
    card.write(15, 0x41);
    card.writeMemory(base, 1, 0);
    assert.ok(card.render(0) === first, 'latches match');
    card.readMemory(base + 4, 1);
    card.writeMemory(base, 1, 0);
    assert.equal(card.readMemory(base, 1), 0);
    const second = card.render(0);
    assert.ok(second !== first);
    card.write(15, 0x21);
    assert.ok(card.render(0) !== second, 'shift mode changes scanout');
});

test('VGA reuse preserves frames across host routing changes and resets on restore', () => {
    const card = modeCard(LINEAR);
    const first = card.render(0);
    const state = card.getState();
    card.write(14, 6);
    card.write(15, 13);
    assert.equal(card.decodes(0xa0000), false);
    assert.ok(card.render(0) === first);
    card.write(15, 12);
    assert.ok(card.render(0) !== first);
    card.setState(state);
    assert.deepEqual(card.render(0), first);
});

test('VGA reuse matches fresh scanout between planar writes and repeated host transfers', () => {
    const card = modeCard(LINEAR), fresh = new Wired386DXVGA();
    card.write(8, 1);
    for (const component of [63, 0, 0]) card.write(9, component);
    let previous = card.render(0), reused = 0;
    for (let i = 0; i < 32; i++) {
        card.write(4, 2);
        card.write(5, 1 << (i & 3));
        card.writeMemory(0xa0000, 4, 0x01010101);
        const frame = card.render(0);
        if (previous === frame) reused++;
        previous = frame;
        fresh.setState(card.getState());
        assert.deepEqual(frame, fresh.render(0));
    }
    assert.equal(reused, 28);
});

test('packed VGA scanout wraps at 64 KiB and restarts below a split in all address modes', () => {
    const card = modeCard(LINEAR), state = card.getState();
    const {crtc, dac} = state.registers;
    crtc[1] = 2; // three groups, twelve pixels
    crtc[0x0c] = crtc[0x0d] = 255;
    crtc[0x18] = 1;
    crtc[7] &= ~0x10;
    crtc[9] &= ~0x40;
    for (let i = 0; i < 256; i++) dac[i * 3] = i & 63;
    for (const shift of [0, 1, 2]) {
        crtc[0x14] = shift === 2 ? 0x40 : 0;
        crtc[0x17] = shift === 1 ? 0xa3 : 0xe3;
        state.planes.forEach((plane, lane) => {
            plane.fill(0);
            plane[65536 - (1 << shift)] = lane + 1;
            plane[0] = lane + 5;
            plane[1 << shift] = lane + 9;
            plane[2 << shift] = lane + 13;
        });
        card.setState(state);
        const frame = card.render(0);
        const red = Array.from({length: 24}, (_, i) => frame.rgba[i * 4] >> 2);
        assert.deepEqual(red, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
            5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    }
});

test('VGA switches from panned to packed rows at line compare and refreshes changed DAC entries', () => {
    const card = modeCard(LINEAR), state = card.getState();
    const {crtc, attr, dac} = state.registers;
    attr[0x13] = 2;
    attr[0x10] |= 0x20;
    crtc[0x18] = 1;
    crtc[7] &= ~0x10;
    crtc[9] &= ~0x40;
    state.planes[0][0] = 1;
    state.planes[1][0] = 2;
    dac[3] = 1;
    dac[6] = 2;
    card.setState(state);
    const frame = card.render(0);
    assert.equal(frame.rgba[0], 8);
    assert.equal(frame.rgba[320 * 4], 4);
    card.write(8, 2);
    card.write(9, 63);
    assert.equal(card.render(0).rgba[0], 255);
    assert.equal(frame.rgba[0], 8);
    card.write(6, 1);
    assert.equal(card.render(0).rgba[0], dac[0] * 4 + (dac[0] >> 4));
});

test('all glyph bytes use the correct foreground and background across the ninth dot', () => {
    const card = modeCard(TEXT), state = card.getState();
    const {crtc, attr, dac} = state.registers;
    crtc[1] = 255;
    crtc[10] = 0x20; // cursor off
    attr[16] = 4; // line drawing, high intensity backgrounds
    for (let color = 0; color < 16; color++) dac[color * 3] = color;
    for (let code = 0; code < 256; code++) {
        state.planes[0][code * 2] = code;
        state.planes[1][code * 2] = (code ^ 0xab);
        state.planes[2][code * 32] = code;
    }
    card.setState(state);
    const frame = card.render(0);
    for (let code = 0; code < 256; code++) {
        const color = code ^ 0xab;
        for (let dot = 0; dot < 9; dot++) {
            const on = dot === 8 ? code >= 192 && code < 224 && (code & 1) : code & (128 >> dot);
            assert.equal(frame.rgba[(code * 9 + dot) * 4] >> 2, on ? color & 15 : color >> 4);
        }
    }
});

test('planar and paired scanout crop shifted rows under all plane masks', () => {
    const card = modeCard(PLANAR), state = card.getState();
    const {crtc, attr, dac, gc} = state.registers;
    crtc[1] = 2;
    crtc[7] &= ~0x42;
    crtc[0x12] = 1;
    for (let color = 0; color < 16; color++) dac[color * 3] = color;
    state.planes.forEach((plane, lane) => {
        for (let i = 0; i < 84; i++) plane[i] = i * 19 + lane * 57;
    });
    for (const paired of [false, true]) {
        gc[5] = paired ? 32 : 0;
        for (let mask = 0; mask < 16; mask++) {
            attr[18] = mask;
            attr[19] = mask & 7;
            card.setState(state);
            const frame = card.render(0);
            assert.deepEqual([frame.width, frame.height], [24, 2]);
            for (let i = 0; i < 48; i++) {
                const x = i % 24 + (mask & 7);
                const at = (i >= 24 ? 80 : 0) + (x >> 3);
                let color = 0;
                for (let bit = 0; bit < 4; bit++) {
                    const lane = paired ? (bit & 2) + ((x >> 2) & 1) : bit;
                    const shift = paired ? 6 - 2 * (x & 3) + (bit & 1) : 7 - (x & 7);
                    if (state.planes[lane][at] & (1 << shift)) color |= 1 << bit;
                }
                assert.equal(frame.rgba[i * 4] >> 2, color & mask);
            }
        }
    }
});

test('VGA cursor follows the wrapped text address, including skew', () => {
    const card = modeCard(TEXT), state = card.getState();
    const {crtc, dac} = state.registers;
    crtc[12] = crtc[13] = 255; // start at FFFFh, cursor at zero
    state.planes[1][0] = 1;
    dac[3] = 63;
    card.setState(state);
    const dot = () => card.render(0).rgba[(13 * 720 + 9) * 4];
    assert.equal(dot(), 255);
    crtc[14] = crtc[15] = 255;
    crtc[11] |= 32;
    card.setState(state);
    assert.equal(dot(), 255);
});

test('VGA transient mode without a complete output row does not publish an invalid image', () => {
    const card = modeCard(LINEAR);
    const state = card.getState();
    state.registers.crtc[7] &= ~0x42;
    state.registers.crtc[18] = 0;
    card.setState(state);
    assert.ok(card.render(0) === null);
    card.write(20, 18);
    card.write(21, 1);
    assert.equal(card.render(0).height, 1);
});

test('VGA port rewrites preserve the frame and still advance palette ports', () => {
    const card = modeCard(TEXT), first = card.render(0);
    const {dac, dacMask} = card.getState().registers;
    for (const [port, value] of [[20, 14], [21, 0], [4, 1], [5, 0], [6, dacMask],
        [0, 0x23], [0, 3], [8, 0], [9, dac[0] | 192], [9, dac[1]], [9, dac[2]]]) {
        card.write(port, value);
        assert.ok(card.render(0) === first, 'port ' + port);
    }
    assert.equal(card.peek(8), 1);
    card.write(0, 0x23);
    card.write(0, 4);
    assert.equal(card.peek(1), 4);
    assert.ok(card.render(0) !== first);
});

test('VGA port timing and graphics-mode cursor writes leave pixels alone', () => {
    const card = modeCard(LINEAR), first = card.render(0);
    for (const [port, value] of [[2, 0x67], [20, 0], [21, 100], [20, 15], [21, 42], [4, 3], [5, 4]]) {
        card.write(port, value);
        assert.ok(card.render(0) === first, 'port ' + port);
    }
    card.write(20, 13);
    card.write(21, 1);
    assert.ok(card.render(0) !== first);
});

test('VGA port changes agree with fresh scanout and retrace timing across modes', () => {
    const fresh = new Wired386DXVGA();
    for (const mode of [TEXT, PLANAR, LINEAR]) {
        const card = modeCard(mode), state = card.getState();
        const {crtc, dac} = state.registers;
        crtc[1] = 7;
        crtc[7] &= ~0x42;
        crtc[18] = 31;
        crtc[17] &= 0x7f;
        state.planes.forEach((plane, lane) => {
            for (let i = 0; i < plane.length; i++) plane[i] = i * 19 + lane * 47;
        });
        for (let i = 0; i < dac.length; i++) dac[i] = (i * 13) & 63;
        card.setState(state);
        card.render(0);
        card.peek(0x1a);
        const check = () => {
            fresh.setState(card.getState());
            const cached = card.render(0), expected = fresh.render(0);
            assert.deepEqual(cached, expected);
            for (let phase = 0; phase < 500000; phase += 1031) {
                card.sync(phase);
                fresh.sync(phase);
                assert.equal(card.peek(0x1a), fresh.peek(0x1a));
            }
        };
        for (const [port, index, value] of [
            [20, 0, 72], [20, 1, 9], [20, 6, 90], [20, 7, 0], [20, 16, 50], [20, 17, 7],
            [20, 18, 19], [4, 1, 9], [4, 3, 5], [20, 13, 1], [20, 15, 2], [20, 8, 33],
            [20, 24, 7], [20, 23, 0xe3], [14, 5, 0x40], [14, 6, 5], [4, 0, 0], [4, 0, 3]
        ]) {
            card.write(port, index);
            card.write(port + 1, value);
            check();
        }
        for (const [port, value] of [[2, 0x63], [2, 0x67], [6, 7], [0, 3], [0, 1], [0, 0x20]]) {
            card.write(port, value);
            check();
        }
    }
});

test('VGA readback follows guest byte panning and a fixed status row on the wired PC', () => {
    const mode = {...TEXT, crtc: [...TEXT.crtc], attr: [...TEXT.attr]};
    mode.crtc[7] &= ~0x10;
    mode.crtc[9] &= ~0x40;
    mode.crtc[24] = 15; // restart at address zero after the first character row
    mode.crtc[13] = 4;
    mode.crtc[8] = 32; // pan the top by one character
    mode.attr[16] |= 0x20;
    const wired = run(`
        ${enter(mode)}
        mov ax,0b800h
        mov es,ax
        mov word ptr es:[0],2242h
        mov word ptr es:[8],3343h
        mov word ptr es:[10],1141h`);
    const {rgba, width} = wired.renderDisplay();
    assert.equal(rgba[0] >> 2, 1);
    assert.equal(rgba[16 * width * 4] >> 2, 2);
    assert.deepEqual(wired.readTextScreen().slice(0, 2).map(row => row[0]), ['A', 'B']);
});

for (const [name, registers, row, address, fixed] of [
    ['byte pan with wrap', {8: 64, 12: 255, 13: 255}, 0, 2],
    ['preset row scan', {8: 16}, 0, 160],
    ['double scan', {8: 16, 9: 0xcf}, 1, 320],
    ['split retaining pan', {7: 15, 8: 32, 9: 15, 24: 15}, 1, 2],
    ['split resetting pan', {7: 15, 8: 32, 9: 15, 24: 15}, 1, 0, true],
    ['scan bits on address lines 13 and 14', {8: 3, 23: 0xa0}, 0, 0x6000],
    ['byte addressing', {8: 32, 23: 0xe3}, 0, 1],
    ['doubleword addressing', {8: 32, 20: 0x40}, 0, 4]
]) {
    test('VGA readback matches the first visible cell with ' + name, () => {
        const card = modeCard(TEXT), state = card.getState();
        const {crtc, attr, dac} = state.registers;
        Object.assign(crtc, registers);
        if (fixed) attr[16] |= 0x20;
        dac[3] = 63;
        state.planes[0][address] = 65;
        state.planes[1][address] = 0x11;
        card.setState(state);
        const frame = card.render(0);
        const line = row * 16 * (crtc[9] & 128 ? 2 : 1);
        assert.equal(frame.rgba[line * frame.width * 4], 255);
        assert.equal(card.text[row][0], 65);
    });
}

const blinkStep = 8 * Math.round(RTC_PHASES_PER_SECOND / 70);
function blinkingCard(cursor, blink, large = false) {
    const card = modeCard(TEXT), state = card.getState();
    const {crtc, dac} = state.registers;
    if (!cursor) crtc[10] |= 32;
    if (large) crtc[1] = 255;
    state.planes[1][0] = 1;
    state.planes[1][2] = blink ? 0x81 : 1;
    state.planes[2][0] = 0xff;
    dac[3] = 63;
    card.setState(state);
    return card;
}

for (const [cursor, blink] of [[true, true], [true, false], [false, true], [false, false]]) {
    test('VGA revisits idle phases with cursor=' + cursor + ' blink=' + blink, () => {
        const card = blinkingCard(cursor, blink), seen = new Map();
        for (const step of [0, 1, 2, 3, 4, 7, 6, 5, 0]) {
            const frame = card.render(step * blinkStep);
            const key = step & ((cursor ? 1 : 0) | (blink ? 2 : 0));
            assert.equal(frame.rgba[13 * 720 * 4], cursor && !(key & 1) ? 255 : 0);
            assert.equal(frame.rgba[9 * 4], key & 2 ? 0 : 255);
            if (seen.has(key)) assert.ok(frame === seen.get(key), 'reused phase ' + key);
            seen.set(key, frame);
        }
    });
}

test('oversized VGA modes keep only the current picture', () => {
    const card = blinkingCard(true, true, true), first = card.render(0);
    assert.ok(card.render(1) === first);
    card.render(blinkStep);
    assert.ok(card.render(0) !== first);
});

test('VGA replaces a transferred pixel buffer before returning that phase again', () => {
    const card = blinkingCard(true, true), first = card.render(0);
    const pixels = structuredClone(first.rgba, {transfer: [first.rgba.buffer]});
    assert.ok(Buffer.from(card.render(0).rgba).equals(pixels));
});

test('idle VGA phases survive repeated bytes and expire together on guest changes', () => {
    const card = blinkingCard(true, true);
    const frames = () => [0, 1, 2, 3].map(step => card.render(step * blinkStep));
    const first = frames();
    card.writeMemory(0xb8000, 2, 0x0100);
    frames().forEach((frame, i) => assert.ok(frame === first[i]));
    const saved = card.getState();
    for (const change of [
        () => card.writeMemory(0xb8000, 2, 0x0200),
        () => { card.write(0x14, 15); card.write(0x15, 1); },
        () => { card.write(8, 1); card.write(9, 32); },
        () => card.setState(saved)
    ]) {
        change();
        const reference = new Wired386DXVGA();
        const state = card.getState();
        frames().forEach((frame, i) => {
            reference.setState(state);
            assert.deepEqual(frame.rgba, reference.render(i * blinkStep).rgba);
        });
    }
});
