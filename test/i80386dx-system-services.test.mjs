import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {
    createI80386DXFloppyBootImage, createI80386DXFloppyBootROM, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

function run(netBackend, source, options = {}, phases = 20000) {
    const media = createI80386DXFloppyBootImage();
    media.floppyImage.set(assembleRaw(source, 0x7c00));
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, atDMA: true, floppy: true,
        floppyBIOS: true, pic: true, interrupts: true, systemServices: true, ...media, ...options
    });
    board.stepPhase({reset: true});
    return board.runPhases(phases);
}

// Each call starts with the opposite carry, so the handler has to set it.
const calls = `
    mov ax,8812h
    stc
    int 15h
    jc failed
    cmp ax,0
    jne failed
    mov ax,0c034h
    clc
    int 15h
    jnc failed
    cmp ax,8634h
    jne failed
    cmp sp,8000h
    jne failed
    mov al,5ah
    jmp report
failed:
    mov al,0ffh
report:
    out 80h,al
    hlt
`;

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: INT 15h reports no extended memory and refuses other functions`, () => {
        const result = run(backend, calls);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
    });
}

test('compiled: INT 15h answers on a board with every BIOS option', () => {
    const result = run('compiled', calls.replace('0c034h', '4134h'),
        {com1: true, pit: true, rtc: true, atPIC: true, npx: true});
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.postByte, 0x5a);
});

// Only a board with the interrupt controllers and clock of an AT describes itself.
const configuration = `
    mov ax,0c034h
    stc
    int 15h
    jc failed
    cmp ax,34h
    jne failed
    mov ax,es
    cmp ax,0f000h
    jne failed
    cmp word ptr es:[bx],8
    jne failed
    cmp word ptr es:[bx+2],1fch
    jne failed
    cmp word ptr es:[bx+4],6000h
    jne failed
    cmp word ptr es:[bx+6],0
    jne failed
    cmp word ptr es:[bx+8],0
    jne failed
    cmp byte ptr es:[0fffeh],0fch
    jne failed
    cmp byte ptr es:[0fff7h],2fh
    jne failed
    cmp byte ptr es:[0fffah],2fh
    jne failed
    ${calls.slice(calls.indexOf('cmp sp'))}`;

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: INT 15h describes an AT`, () => {
        for (const options of [{}, {com1: true, pit: true, npx: true}, {extendedMemory: true, sramBytes: 0xa0000}]) {
            const result = run(backend, configuration, {rtc: true, atPIC: true, ...options});
            assert.equal(result.cpu.status, 'halted');
            assert.equal(result.postByte, 0x5a);
        }
        assert.equal(run(backend, configuration, {rtc: true}).postByte, 0xff);
    });
}

// The second pass finds the vectors which the first one left changed as after power-on.
const unusedVectors = `
        xor ax,ax
        mov ds,ax
    ${[0x05, 0x0f, 0x18, 0x5f, 0x67, 0x68, 0x78, 0x7a, 0xff].map(vector => `
        mov ax,0de00h
        int ${vector}
        cmp ax,0de00h
        jne failed`).join('')}
        jmp installed
    failed:
        mov al,0ffh
    report:
        out 80h,al
        hlt
    installed:
    ${[0x00, 0x06, 0x0b, 0x60, 0x66, 0x79].map(vector => `
        mov ax,[${vector * 4}]
        or ax,[${vector * 4 + 2}]
        jnz failed
        mov word ptr [${vector * 4}],1234h`).join('')}
        mov word ptr [${0x68 * 4 + 2}],0
        inc word ptr [600h]
        cmp word ptr [600h],2
        je passed
        int 19h
    passed:
        mov al,5ah
        jmp report
`;

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: interrupts nobody serves return on an AT`, () => {
        const result = run(backend, unusedVectors, {rtc: true, atPIC: true}, 200000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
    });
}

// Probes for later adapters and services, with the answer each one gets.
const probes = [
    [0x10, 0x1a00, 0x1a00], [0x10, 0x1200, 0x1200], [0x10, 0x4f00, 0x4f00], [0x16, 0x0305, 0x0305],
    [0x16, 0x0900, 0x0900], [0x14, 0x0400, 0x8000], [0x10, 0x0f00, 0x5003]
].map(([vector, ax, expected]) => `
    mov ax,${ax}
    int ${vector}
    cmp ax,${expected}
    jne failed
`).join('');

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: BIOS functions the ROM lacks return as on an older BIOS`, () => {
        const result = run(backend, `${probes}
            mov ax,0b101h
            clc
            int 1ah
            jnc failed
            cmp ax,0b101h
            jne failed
            mov ah,0
            int 1ah
            cmp cx,0
            ${calls.slice(calls.indexOf('jne failed'))}`, {com1: true});
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
    });
}

// Phases between two POST writes around the wait. The PIT has a clock in every eight phases.
function waitClocks(netBackend, setup, microseconds) {
    const media = createI80386DXFloppyBootImage();
    media.floppyImage.set(assembleRaw(`
        ${setup}
        mov si,1234h
        mov bx,5678h
        mov cx,${microseconds >>> 16}
        mov dx,${microseconds & 0xffff}
        mov al,1
        out 80h,al
        mov ax,8600h
        stc
        int 15h
        jc failed
        cmp ax,8600h
        jne failed
        cmp cx,${microseconds >>> 16}
        jne failed
        cmp dx,${microseconds & 0xffff}
        jne failed
        cmp si,1234h
        jne failed
        cmp bx,5678h
        jne failed
        mov al,2
        jmp report
    failed:
        mov al,0ffh
    report:
        out 80h,al
        hlt
        jmp report`, 0x7c00));
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, atDMA: true, floppy: true,
        floppyBIOS: true, pic: true, interrupts: true, pit: true, systemServices: true, ...media
    });
    board.stepPhase({reset: true});
    const until = value => {
        let phases = 0;
        while (board.snapshot().postByte !== value) {
            assert.notEqual(board.snapshot().postByte, 0xff);
            assert.ok(phases < 4000000, `no POST ${value}`);
            board.runPhases(64);
            phases += 64;
        }
        return phases;
    };
    until(1);
    return until(2) / 8;
}

const timerModes = {
    'as the BIOS sets it': '',
    'in mode 2 with a short divisor': 'mov al,34h\nout 43h,al\nmov al,0\nout 40h,al\nmov al,8\nout 40h,al',
    'in mode 3 with a short divisor': 'mov al,36h\nout 43h,al\nmov al,0\nout 40h,al\nmov al,8\nout 40h,al'
};
for (const [name, setup] of Object.entries(timerModes)) {
    test(`compiled: INT 15h AH=86h waits at least the time asked with counter 0 ${name}`, () => {
        for (const microseconds of [0, 1000, 70000]) {
            const clocks = waitClocks('compiled', setup, microseconds);
            const asked = microseconds * 1.193182;
            assert.ok(clocks >= asked && clocks < asked * 1.1 + 1000, `${microseconds} us took ${clocks} clocks`);
        }
    });
}

test('reference: INT 15h AH=86h waits as on the compiled board', () => {
    assert.equal(waitClocks('reference', '', 200), waitClocks('compiled', '', 200));
});

test('compiled: INT 15h AH=86h refuses a wait which overflows the timer count', () => {
    const result = run('compiled', `
        mov ax,8600h
        mov cx,0ffffh
        clc
        int 15h
        mov al,5ah
        jc report
        mov al,0ffh
    report:
        out 80h,al
        hlt`, {pit: true});
    assert.equal(result.postByte, 0x5a);
});

// A guest hook answers AH=53h and passes other calls to the ROM, as resident programs do.
for (const backend of ['reference', 'compiled']) {
    test(`${backend}: a guest hook on INT 15h passes calls on to the ROM`, () => {
        const result = run(backend, `
            xor ax,ax
            mov ds,ax
            mov ax,[54h]
            mov [600h],ax
            mov ax,[56h]
            mov [602h],ax
            mov ax,offset hook
            mov [54h],ax
            mov [56h],cs
            mov ax,5300h
            int 15h
            cmp ax,1234h
            jne failed
            ${calls}
        hook:
            cmp ah,53h
            je own
            db 02eh, 0ffh, 02eh, 00h, 06h
        own:
            mov ax,1234h
            iret`);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
    });
}

test('compiled: without the system services, text functions the screen cannot show fault', () => {
    for (const setup of ['mov ax,0b00h', 'mov ax,1104h\nmov bl,1', 'mov ax,1300h\nmov bh,1', 'mov ax,1a00h']) {
        assert.throws(() => run('compiled', `${setup}\nint 10h\nhlt`, {com1: true, systemServices: false}),
            {code: 'UNSUPPORTED_BOOT_OPCODE'});
    }
});

test('the system services change only the entry jump, vectors and disk scratch and add their handlers to the ROM', () => {
    const options = {int13: true, serialTeletype: true, pit: true, rtc: true, atPIC: true, npx: true};
    const stock = createI80386DXFloppyBootROM(options);
    const extended = createI80386DXFloppyBootROM({...options, systemServices: true});
    const changed = [...stock.keys()].filter(index => stock[index] !== extended[index]);
    assert.ok(changed.length > 0);
    assert.match(String.fromCharCode(...extended.slice(0xfff5, 0xfffd)), /^\d\d\/\d\d\/\d\d$/);
    assert.deepEqual(extended.slice(0xfff0, 0xfff5), stock.slice(0xfff0, 0xfff5));
    assert.ok(changed.every(index => (index >= 0x100 && index < 0x103) || (index >= 0x200 && index < 0x700) || (index >= 0x800 && index < 0xa00) || (index >= 0x1b00 && index < 0x1d80) || (index >= 0x1d80 && index < 0x1e20) || (index >= 0xfff5 && index < 0xfffd) || index === 0xfffe));
    assert.throws(() => run('compiled', 'int 15h\nhlt', {systemServices: false}), {code: 'UNINITIALIZED_BOOT_VECTOR'});
    assert.throws(() => createI80386DXMemoryBoard({enabled: true, systemServices: true}), /systemServices requires/);
});

// The first pass leaves the head on the last cylinder, DMA off and other segments, then restarts.
const restartOnce = cylinders => `
        xor ax,ax
        mov ds,ax
        cmp word ptr [600h],1234h
        je restarted
        mov word ptr [600h],1234h
        mov ax,0201h
        mov bx,8000h
        mov cx,${((cylinders - 1) << 8) | 1}
        mov dx,0
        int 13h
        jc failed
        mov dx,3f5h
        mov al,3
        out dx,al
        mov al,0dfh
        out dx,al
        mov al,3
        out dx,al
        mov ax,2000h
        mov ds,ax
        mov es,ax
        std
        sti
        int 19h
    restarted:
        pushf
        pop ax
        test ax,600h
        jnz failed
        mov ax,ss
        cmp ax,0
        jne failed
        cmp sp,8000h
        jne failed
        mov ax,0200h
        int 17h
        cmp ax,2900h
        jne failed
        mov al,5ah
        jmp report
    failed:
        mov al,0ffh
    report:
        out 80h,al
        hlt
`;

function restart(netBackend, cylinders, options = {}) {
    const {floppyImage: sector} = createI80386DXFloppyBootImage();
    sector.set(assembleRaw(restartOnce(cylinders), 0x7c00));
    const floppyGeometry = {cylinders, heads: 1, sectors: 1, bytesPerSector: 512};
    const floppyImage = new Uint8Array(cylinders * 512);
    floppyImage.set(sector);
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, atDMA: true, floppy: true, floppyBIOS: true,
        pic: true, interrupts: true, systemServices: true, floppyImage, floppyGeometry, ...options
    });
    board.stepPhase({reset: true});
    return board.runPhases(200000);
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: INT 19h starts the diskette again from a used machine`, () => {
        const result = restart(backend, 3);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
    });
}

test('compiled: INT 19h returns from track 79 with every BIOS option', () => {
    const result = restart('compiled', 80, {com1: true, pit: true, rtc: true, atPIC: true, npx: true});
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.postByte, 0x5a);
});

test('compiled: the text screen shows what a program draws without the BIOS', () => {
    const {floppyImage, floppyGeometry} = createI80386DXFloppyBootImage();
    floppyImage.set(assembleRaw(`
        mov ax,0b800h
        mov es,ax
        mov ax,1f48h
        mov es:[0],ax
        mov ax,1f69h
        mov es:[2],ax
        mov ax,07b0h
        mov es:[${(24 * 80 + 79) * 2}],ax
        hlt
    `, 0x7c00));
    const options = {enabled: true, cpuPackage: 'pga132', atDMA: true, floppy: true, floppyBIOS: true,
        pic: true, interrupts: true, floppyImage, floppyGeometry};
    const swapped = wires => wires.map(link => link.to === 'text0' && /^(d[07]|a[01])$/.test(link.toTerminal) ?
        {...link, toTerminal: {d0: 'd7', d7: 'd0', a0: 'a1', a1: 'a0'}[link.toTerminal]} : link);
    for (const editWires of [undefined, swapped]) {
        const board = createI80386DXMemoryBoard({...options, netBackend: 'compiled', com1: true, editWires});
        board.stepPhase({reset: true});
        assert.equal(board.runPhases(60000).cpu.status, 'halted');
        const screen = board.readTextScreen();
        assert.equal(screen.length, 25);
        assert.equal(screen[0], 'Hi');
        assert.equal(screen[24], `${' '.repeat(79)}░`);
    }
    assert.equal(createI80386DXMemoryBoard({...options, netBackend: 'compiled'}).readTextScreen(), null);
    assert.equal(createI80386DXMemoryBoard({...options, netBackend: 'reference', com1: true}).readTextScreen(), null);
});

// Calls outside a text screen with one page, which would clear or scroll it in the plain handler.
const foreign = [
    [0x0013], [0x0093], [0x0001], [0x0007], [0x0501], [0x0b00], [0x0c07], [0x0d00], [0x1302, 0x0107],
    [0x1304, 0x0007], [0x1301, 0x0007, 1, 0x1900], [0x1104, 0x0001], [0x0200, 0x0100, 0, 0x0101],
    [0x0300, 0x0100], [0x0800, 0x0100], [0x0941, 0x0107, 5], [0x0a41, 0x0100, 5], [0x0600, 0x0700, 0x1900, 0x1a00],
    [0x0701, 0x0700, 0x0050, 0x0060], [0x0600, 0x0700, 0x0500, 0x0400], [0x0600, 0x0700, 0x0005, 0x0104]
].map(([ax, bx = 0, cx = 0x1111, dx = 0x1818]) => `
    mov ax,${ax}
    mov bx,${bx}
    mov cx,${cx}
    mov dx,${dx}
    int 10h
    cmp ax,${ax}
    jne failed
    cmp bx,${bx}
    jne failed
    cmp cx,${cx}
    jne failed
    cmp dx,${dx}
    jne failed`).join('');

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: INT 10h leaves the screen alone for a page, mode or window it lacks`, () => {
        const floppyGeometry = {cylinders: 2, heads: 1, sectors: 5, bytesPerSector: 512};
        const floppyImage = new Uint8Array(2 * 5 * 512);
        const program = assembleRaw(`
            mov ax,0e58h
            int 10h
            jmp start
        failed:
            mov al,0ffh
            jmp report
        start:
            ${foreign}
            mov ax,0400h
            int 10h
            cmp ax,0
            jne failed
            mov ax,0002h
            int 10h
            mov ax,0e59h
            int 10h
            mov ah,2
            mov bh,0
            mov dx,1950h
            int 10h
            cmp dx,1950h
            jne failed
            mov ah,3
            int 10h
            cmp dx,1900h
            jne failed
            mov al,5ah
        report:
            out 80h,al
            hlt`, 0x8000, {longJumps: true});
        // The program is longer than the boot sector, so sectors 2 to 5 hold it.
        floppyImage.set(createI80386DXFloppyBootImage().floppyImage);
        floppyImage.set(assembleRaw(`
            mov ax,0204h
            mov bx,8000h
            mov cx,2
            mov dx,0
            int 13h
            db 0eah
            dw 8000h, 0`, 0x7c00));
        assert.ok(program.length <= 2048);
        floppyImage.set(program, 512);
        const board = createI80386DXMemoryBoard({
            enabled: true, cpuPackage: 'pga132', netBackend: backend, atDMA: true, floppy: true, floppyBIOS: true,
            pic: true, interrupts: true, com1: true, systemServices: true, floppyImage, floppyGeometry
        });
        board.stepPhase({reset: true});
        const result = board.runPhases(120000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
        const output = Buffer.from(board.drainSerial()).toString('latin1');
        assert.equal(output.slice(output.indexOf('X')), 'X\x1b[0;37;40m\x1b[2J\x1b[01;01H\x1b[?25hY\x1b[26;01H');
    });
}

// The sector covers the bytes where the stock ROM keeps its disk scratch.
const readLow = offset => `
        xor ax,ax
        mov ds,ax
        mov es,ax
        mov ss,ax
        mov sp,7000h
        mov cx,2
    again:
        push cx
        mov ax,0201h
        mov bx,${offset}
        mov cx,1
        mov dx,0
        int 13h
        pop cx
        jc refused
        cmp ax,1
        jne failed
        loop again
        mov ah,8
        mov dx,0
        int 13h
        jc failed
        xor ax,ax
        mov es,ax
        test byte ptr [43eh],80h
        jz failed
        cld
        mov si,7c00h
        mov di,${offset}
        mov cx,100h
        db 0f3h
        cmpsw
        jne failed
        mov al,5ah
        jmp report
    refused:
        mov al,ah
        jmp report
    failed:
        mov al,0ffh
    report:
        out 80h,al
        hlt
    `;

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: INT 13h reads to 0500h, where boot loaders put a directory or a kernel`, () => {
        const post = (offset, options) => {
            const result = run(backend, readLow(offset), options, 60000);
            assert.equal(result.cpu.status, 'halted');
            return result.postByte;
        };
        assert.equal(post('500h'), 0x5a);
        assert.equal(post('4ffh'), 0x09);
        assert.equal(post('500h', {systemServices: false}), 0x09);
    });
}
