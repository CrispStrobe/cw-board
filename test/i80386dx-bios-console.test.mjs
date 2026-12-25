import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {WIRED_VIDEO_ENTRY} from '../src/experimental/i80386dx-video-rom.js';
import {createI80386DXFloppyBootImage, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

function boot(netBackend, source, options = {}) {
    const media = createI80386DXFloppyBootImage();
    media.floppyImage.set(assembleRaw(source, 0x7c00));
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, atDMA: true, floppy: true,
        floppyBIOS: true, com1: true, pic: true, interrupts: true, ...media, ...options
    });
    board.stepPhase({reset: true});
    return {board, media};
}

function read(board, start, size) {
    const banks = Array.from({length: 4}, (_, lane) => board.inspectMemory(`ram${lane}`).bytes);
    return Array.from({length: size}, (_, index) => {
        const address = start + index;
        return banks[address & 3][address >>> 2];
    });
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: the serial BIOS writes exact bytes and preserves registers, flags and a nonzero stack`, () => {
        const {board, media} = boot(backend, `
            mov ax,0100h
            mov ss,ax
            mov sp,0701h
            mov ax,0200h
            mov ds,ax
            mov ax,0b17eh
            mov [05f0h],ax
            mov dx,0a1b2h
            mov ax,0e2eh
            sti
            stc
            int 10h
            jnc failed
            cmp ax,0e2eh
            jne failed
            mov ax,dx
            cmp ax,0a1b2h
            jne failed
            mov ax,[05f0h]
            cmp ax,0b17eh
            jne failed
            mov ax,0e0dh
            int 10h
            mov ax,0e0ah
            int 10h
            cli
            mov al,5ah
            out 80h,al
            hlt
        failed:
            cli
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const result = board.runPhases(16000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
        assert.equal(result.cpu.sp, 0x701);
        assert.equal(result.cpu.softwareInterruptCount, 3);
        assert.equal(result.cpu.interruptCount, 1);
        assert.equal(result.isa8237.transferred, 512);
        assert.deepEqual(board.drainSerial(), [0x2e, 0x0d, 0x0a]);
        assert.deepEqual(board.drainSerial(), []);
        assert.deepEqual(read(board, 0x40, 4), [WIRED_VIDEO_ENTRY & 0xff, WIRED_VIDEO_ENTRY >>> 8, 0x00, 0xf0]);
        assert.deepEqual(board.exportFloppyImage(), media.floppyImage);
    });

    test(`${backend}: the relocated loader's CHS conversion builds the request from stack locals`, () => {
        const {board} = boot(backend, `
            mov bp,0600h
            mov word ptr [bp+18h],18
            mov word ptr [bp+1ah],2
            mov word ptr [bp+24h],0
            mov word ptr [bp-38h],827
            mov word ptr [bp-36h],0
            push bp
            mov dl,[bp+24h]
            test dl,dl
            jnz failed
            mov cx,[bp-38h]
            mov dx,[bp-36h]
            mov al,[bp+18h]
            mul byte ptr [bp+1ah]
            xchg ax,cx
            div cx
            xchg ax,dx
            div byte ptr [bp+18h]
            mov cx,dx
            mov dh,al
            xchg ch,cl
            ror cl,1
            ror cl,1
            or cl,ah
            inc cx
            mov dl,[bp+24h]
            mov ax,dx
            cmp ax,0100h
            jne failed
            mov ax,cx
            cmp ax,1612h
            jne failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const result = board.runPhases(14000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
        assert.deepEqual(read(board, 0x7ffe, 2), [0, 6]);
    });
}

for (const [name, com1, ax, bx = '0', code = 'UNSUPPORTED_BOOT_OPCODE'] of [
    ['COM1 is absent', false, '0e41h', '0', 'UNINITIALIZED_BOOT_VECTOR'],
    ['the guest requests an unsupported video function', true, '0b41h'],
    ['a character-only write selects another page', true, '0a41h', '0100h'],
    ['a string write selects another page', true, '1300h', '0100h'],
    ['a string write uses a reserved mode', true, '1304h'],
    ['the guest selects a graphics mode', true, '0012h'],
    ['the guest selects another display page', true, '0501h']
]) {
    test(`compiled: INT 10h is refused when ${name}`, () => {
        const {board} = boot('compiled', `mov bx,${bx}\nmov ax,${ax}\nint 10h\nhlt`, {com1});
        assert.throws(() => board.runPhases(14000), new RegExp(`${code}: INT 10h`));
        const result = board.snapshot();
        assert.equal(result.cpu.status, 'faulted');
        assert.equal(result.cpu.sp, 0x8000);
        assert.equal(result.cpu.softwareInterruptCount, undefined);
        assert.deepEqual(board.drainSerial(), []);
    });
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: the serial BIOS reports the current video mode, columns and active page`, () => {
        const {board} = boot(backend, `
            mov ax,0140h
            mov ds,ax
            mov bx,0a57ch
            mov dx,1234h
            mov ax,0f41h
            stc
            int 10h
            jnc failed
            cmp ax,5003h
            jne failed
            cmp bx,007ch
            jne failed
            cmp dx,1234h
            jne failed
            mov ax,ds
            cmp ax,0140h
            jne failed
            mov al,5eh
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const result = board.runPhases(16000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5e);
        assert.equal(result.cpu.softwareInterruptCount, 1);
        assert.deepEqual(board.drainSerial(), []);
    });

    test(`${backend}: DOS text cells retain the cursor and use their foreground and background colors`, () => {
        const {board} = boot(backend, `
            mov ax,0140h
            mov ds,ax
            xor bx,bx
            mov dx,004fh
            mov ax,0200h
            int 10h
            mov ax,0e41h
            int 10h
            mov ax,0300h
            int 10h
            cmp dx,0100h
            jne failed
            cmp cx,0607h
            jne failed

            mov bx,001fh
            mov cx,1
            mov ax,09dbh
            stc
            int 10h
            jnc failed
            cmp ax,09dbh
            jne failed
            cmp bx,001fh
            jne failed
            cmp cx,1
            jne failed
            mov ax,0300h
            int 10h
            cmp dx,0100h
            jne failed
            mov ax,ds
            cmp ax,0140h
            jne failed

            mov ax,0e08h
            int 10h
            mov ax,0e42h
            int 10h
            mov ax,0e08h
            int 10h
            mov ax,0e0dh
            int 10h
            mov ax,0e0ah
            int 10h
            mov ax,0300h
            int 10h
            cmp dx,0200h
            jne failed
            cli
            mov al,5bh
            out 80h,al
            hlt
        failed:
            cli
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5b);
        assert.deepEqual(read(board, 0x450, 2), [0, 2]);
        assert.equal(Buffer.from(board.drainSerial()).toString('utf8'),
            '\x1b[01;80HA\x1b7\x1b[0;97;44m█\x1b8\bB\b\r\n');
    });
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: BIOS character reads reflect cell writes, teletype color and clear-window attributes`, () => {
        const {board} = boot(backend, `
            xor bx,bx
            mov ax,0800h
            int 10h
            cmp ax,0720h
            je blank_screen
            jmp failed
        blank_screen:
            mov ax,0b800h
            mov es,ax
            mov di,00a4h
            mov ax,1e2eh
            mov es:[di],ax
            mov dx,0102h
            mov ax,0200h
            int 10h
            mov ax,0800h
            stc
            int 10h
            jnc failed
            cmp ax,1e2eh
            jne failed
            mov ax,0e58h
            int 10h
            mov ax,es:[di]
            cmp ax,1e58h
            jne failed
            mov bx,001ch
            mov cx,1
            mov ax,0941h
            int 10h
            mov ax,0800h
            int 10h
            cmp ax,1c41h
            jne failed
            xor bx,bx
            mov word ptr [0485h],8
            mov ax,1104h
            int 10h
            mov ax,[0485h]
            cmp ax,16
            jne failed
            mov ax,0800h
            int 10h
            cmp ax,1c41h
            jne failed
            mov bx,2f00h
            mov cx,0102h
            mov dx,0103h
            mov ax,0600h
            int 10h
            xor bx,bx
            mov ax,0800h
            int 10h
            cmp ax,2f20h
            jne failed
            mov ax,0300h
            int 10h
            cmp dx,0103h
            jne failed
            mov al,5ch
            out 80h,al
            cli
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            cli
            hlt
        `);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5c);
        assert.match(Buffer.from(board.drainSerial()).toString('utf8'),
            /\x1b7\x1b\[0;97;42m\x1b\[02;03H\x1b\[02X\x1b8$/);
    });

    test(`${backend}: the serial screen retains its shape and scrolls the text aperture at the bottom row`, () => {
        const {board} = boot(backend, `
            xor bx,bx
            mov cx,2000h
            mov ax,0100h
            int 10h
            mov ax,0300h
            int 10h
            cmp cx,2000h
            jne failed
            mov cx,0607h
            mov ax,0100h
            int 10h
            mov ax,0b800h
            mov es,ax
            mov di,00a0h
            mov ax,1e41h
            mov es:[di],ax
            mov dx,1800h
            mov ax,0200h
            int 10h
            mov ax,0e0ah
            int 10h
            mov ax,0800h
            int 10h
            cmp ax,0720h
            jne failed
            xor dx,dx
            mov ax,0200h
            int 10h
            mov ax,0800h
            int 10h
            cmp ax,1e41h
            jne failed
            mov al,5dh
            out 80h,al
            cli
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            cli
            hlt
        `);
        const result = board.runPhases(48000);
        assert.equal(result.cpu.status, 'halted', JSON.stringify(result.cpu));
        assert.equal(result.postByte, 0x5d);
        assert.equal(Buffer.from(board.drainSerial()).toString('utf8'), '\x1b[?25l\x1b[?25h\x1b[25;01H\n\x1b[01;01H');
    });
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: repeated CP437 cells clip at the end of page zero and preserve registers`, () => {
        const {board} = boot(backend, `
            xor bx,bx
            mov dx,184dh
            mov ax,0200h
            int 10h
            mov bx,8
            mov cx,0ffffh
            mov ax,09c4h
            stc
            int 10h
            jnc failed
            cmp ax,09c4h
            jne failed
            cmp bx,8
            jne failed
            cmp cx,0ffffh
            jne failed
            cmp dx,184dh
            jne failed
            xor cx,cx
            mov ax,0900h
            int 10h
            mov ax,0300h
            int 10h
            cmp dx,184dh
            jne failed
            cli
            mov al,5ch
            out 80h,al
            hlt
        failed:
            cli
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5c);
        assert.equal(result.cpu.sp, 0x8000);
        const banks = Array.from({length: 4}, (_, lane) => board.inspectMemory(`text${lane}`).bytes);
        const lastCells = Array.from({length: 8}, (_, i) => {
            const offset = (0x8000 + 80 * 25 * 2) - 8 + i;
            return banks[offset & 3][offset >>> 2];
        });
        assert.deepEqual(lastCells, [0x20, 7, 0xc4, 8, 0xc4, 8, 0xc4, 8]);
        assert.equal(Buffer.from(board.drainSerial()).toString('utf8'), '\x1b[25;78H\x1b7\x1b[0;90;40m───\x1b8');
    });
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: the BIOS scrolls the full text page and fills the exposed rows with BH`, () => {
        const {board} = boot(backend, `
            mov ax,0b800h
            mov es,ax
            xor di,di
            mov ax,1e41h
            mov es:[di],ax
            mov di,0140h
            mov ax,2f42h
            mov es:[di],ax
            mov di,0f9eh
            mov ax,3a43h
            mov es:[di],ax
            xor bx,bx
            mov dx,1805h
            mov ax,0200h
            int 10h
            mov ax,0602h
            mov bx,1e00h
            xor cx,cx
            mov dx,184fh
            stc
            int 10h
            jnc failed
            cmp ax,0602h
            jne failed
            cmp bx,1e00h
            jne failed
            cmp cx,0
            jne failed
            cmp dx,184fh
            jne failed
            xor bx,bx
            mov ax,0300h
            int 10h
            cmp dx,1805h
            jne failed
            cli
            mov al,5dh
            out 80h,al
            hlt
        failed:
            cli
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const result = board.runPhases(58000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5d);
        assert.equal(result.cpu.sp, 0x8000);
        const banks = Array.from({length: 4}, (_, lane) => board.inspectMemory(`text${lane}`).bytes);
        const cell = (row, column) => {
            const offset = 0x8000 + (row * 80 + column) * 2;
            return [banks[offset & 3][offset >>> 2], banks[(offset + 1) & 3][(offset + 1) >>> 2]];
        };
        assert.deepEqual(cell(0, 0), [0x42, 0x2f]);
        assert.deepEqual(cell(22, 79), [0x43, 0x3a]);
        for (const row of [23, 24]) {
            for (let column = 0; column < 80; column++) {
                assert.deepEqual(cell(row, column), [0x20, 0x1e]);
            }
        }
        assert.equal(Buffer.from(board.drainSerial()).toString('utf8'),
            '\x1b[25;06H\x1b7\x1b[0;93;44m\x1b[02S\x1b8');
    });
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: BIOS console renders CP437 glyphs as UTF-8 while retaining text-memory bytes`, () => {
        const {board} = boot(backend, `
            mov bx,0007h
            mov cx,1
            mov ax,091bh
            int 10h
            mov ax,0800h
            int 10h
            cmp ax,071bh
            jne failed

            mov dx,1
            mov ax,0200h
            int 10h
            mov ax,0e82h
            int 10h
            mov ax,0e7fh
            int 10h
            mov ax,0e0dh
            int 10h
            mov ax,0e0ah
            int 10h
            mov ax,0300h
            int 10h
            cmp dx,0100h
            jne failed

            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
        const lanes = Array.from({length: 4}, (_, lane) => board.inspectMemory(`text${lane}`).bytes);
        const firstCells = Array.from({length: 6}, (_, i) => lanes[i & 3][(0x8000 + i) >>> 2]);
        assert.deepEqual(firstCells, [0x1b, 7, 0x82, 7, 0x7f, 7]);
        assert.deepEqual(Buffer.from(board.drainSerial()),
            Buffer.from('\x1b7\x1b[0;37;40m←\x1b8\x1b[01;02Hé⌂\r\n'));
    });
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: character-only BIOS writes retain mixed cell attributes and the cursor`, () => {
        const {board} = boot(backend, `
            mov ax,0b800h
            mov es,ax
            xor di,di
            mov ax,1e2eh
            mov es:[di],ax
            inc di
            inc di
            mov ax,2f58h
            mov es:[di],ax
            inc di
            inc di
            mov es:[di],ax

            mov bx,00ffh
            mov cx,3
            mov ax,0a82h
            stc
            int 10h
            jnc failed
            cmp ax,0a82h
            jne failed
            cmp bx,00ffh
            jne failed
            cmp cx,3
            jne failed
            cmp di,4
            jne failed
            xor cx,cx
            mov ax,0a41h
            int 10h
            mov ax,0300h
            int 10h
            cmp dx,0
            jne failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
        const lanes = Array.from({length: 4}, (_, lane) => board.inspectMemory(`text${lane}`).bytes);
        const firstCells = Array.from({length: 6}, (_, i) => lanes[i & 3][(0x8000 + i) >>> 2]);
        assert.deepEqual(firstCells, [0x82, 0x1e, 0x82, 0x2f, 0x82, 0x2f]);
        assert.equal(Buffer.from(board.drainSerial()).toString('utf8'),
            '\x1b7\x1b[0;93;44mé\x1b[0;97;42méé\x1b8');
    });
}

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: BIOS scrolls a text rectangle in both directions and repaints its cells`, () => {
        const {board} = boot(backend, `
            mov ax,0b800h
            mov es,ax
            xor di,di
            mov ax,074ch
            mov es:[di],ax
            mov di,2
            mov ax,1741h
            mov es:[di],ax
            mov di,4
            mov es:[di],ax
            mov di,162
            mov ax,2742h
            mov es:[di],ax
            mov di,164
            mov es:[di],ax
            mov di,322
            mov ax,4743h
            mov es:[di],ax
            mov di,324
            mov es:[di],ax
            mov di,326
            mov ax,0752h
            mov es:[di],ax

            xor bx,bx
            mov dx,0405h
            mov ax,0200h
            int 10h
            mov cx,0001h
            mov dx,0202h
            mov bx,1e00h
            mov ax,0601h
            std
            stc
            int 10h
            jnc failed
            cmp ax,0601h
            jne failed
            cmp bx,1e00h
            jne failed
            cmp cx,0001h
            jne failed
            cmp dx,0202h
            jne failed
            pushf
            pop ax
            test ax,0400h
            jz failed

            mov bx,2f00h
            mov ax,0701h
            int 10h
            cmp cx,0001h
            jne failed
            cmp dx,0202h
            jne failed

            mov bx,3a00h
            mov cx,0405h
            mov dx,0405h
            mov ax,0700h
            int 10h
            mov bx,4e00h
            mov cx,184fh
            mov dx,0ffffh
            mov ax,0602h
            int 10h
            xor bx,bx
            mov ax,0300h
            int 10h
            cmp dx,0405h
            jne failed

            mov al,5ah
            out 80h,al
            cli
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            cli
            hlt
        `);
        const result = board.runPhases(64000);
        assert.equal(result.cpu.status, 'halted', JSON.stringify(result.cpu));
        assert.equal(result.postByte, 0x5a);
        const lanes = Array.from({length: 4}, (_, lane) => board.inspectMemory(`text${lane}`).bytes);
        const cell = (row, column) => {
            const offset = 0x8000 + (row * 80 + column) * 2;
            return [lanes[offset & 3][offset >>> 2], lanes[(offset + 1) & 3][(offset + 1) >>> 2]];
        };
        assert.deepEqual(cell(0, 0), [0x4c, 7]);
        assert.deepEqual(cell(2, 3), [0x52, 7]);
        for (const column of [1, 2]) {
            assert.deepEqual(cell(0, column), [0x20, 0x2f]);
            assert.deepEqual(cell(1, column), [0x42, 0x27]);
            assert.deepEqual(cell(2, column), [0x43, 0x47]);
        }
        assert.deepEqual(cell(4, 5), [0x20, 0x3a]);
        assert.deepEqual(cell(24, 79), [0x20, 0x4e]);
        assert.equal(Buffer.from(board.drainSerial()).toString('utf8'),
            '\x1b[05;06H' +
            '\x1b7\x1b[01;02H\x1b[0;37;42mBB\x1b[02;02H\x1b[0;37;41mCC\x1b[03;02H\x1b[0;93;44m  \x1b8' +
            '\x1b7\x1b[01;02H\x1b[0;97;42m  \x1b[02;02H\x1b[0;37;42mBB\x1b[03;02H\x1b[0;37;41mCC\x1b8' +
            '\x1b7\x1b[0;92;46m\x1b[05;06H\x1b[01X\x1b8' +
            '\x1b7\x1b[0;93;41m\x1b[25;80H\x1b[01X\x1b8');
    });
}

test('compiled: the BIOS scrolls a full page down without repainting every cell over COM1', () => {
    const {board} = boot('compiled', `
        mov ax,0b800h
        mov es,ax
        xor di,di
        mov ax,1741h
        mov es:[di],ax
        mov di,0efeh
        mov ax,2742h
        mov es:[di],ax
        mov di,0f9eh
        mov ax,4743h
        mov es:[di],ax

        xor cx,cx
        mov dx,184fh
        mov bx,1e00h
        mov ax,0701h
        int 10h
        mov al,5ah
        out 80h,al
        cli
        hlt
    `);
    const result = board.runPhases(80000);
    assert.equal(result.cpu.status, 'halted', JSON.stringify(result.cpu));
    assert.equal(result.postByte, 0x5a);
    const lanes = Array.from({length: 4}, (_, lane) => board.inspectMemory(`text${lane}`).bytes);
    const cell = (row, column) => {
        const offset = 0x8000 + (row * 80 + column) * 2;
        return [lanes[offset & 3][offset >>> 2], lanes[(offset + 1) & 3][(offset + 1) >>> 2]];
    };
    assert.deepEqual(cell(0, 0), [0x20, 0x1e]);
    assert.deepEqual(cell(1, 0), [0x41, 0x17]);
    assert.deepEqual(cell(24, 79), [0x42, 0x27]);
    assert.equal(Buffer.from(board.drainSerial()).toString('utf8'), '\x1b7\x1b[0;93;44m\x1b[01T\x1b8');
});

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: BIOS writes strings from ES:BP with uniform or inline attributes`, () => {
        const {board} = boot(backend, `
            xor bx,bx
            mov dx,0103h
            mov ax,0200h
            int 10h

            mov ax,0100h
            mov es,ax
            mov di,0201h
            mov ax,0c482h
            mov es:[di],ax
            ; The first inline character is at ES:FFFFh and its attribute wraps to ES:0000h.
            mov di,0ffffh
            mov al,82h
            mov es:[di],al
            xor di,di
            mov ax,0c42fh
            mov es:[di],ax
            inc di
            inc di
            mov al,47h
            mov es:[di],al
            mov ax,0200h
            mov ds,ax
            mov bp,0201h
            mov dx,024fh
            mov bx,001eh
            mov cx,2
            mov ax,1300h
            std
            stc
            int 10h
            jnc failed_first
            cmp ax,1300h
            jne failed_first
            cmp bx,001eh
            jne failed_first
            cmp cx,2
            jne failed_first
            cmp dx,024fh
            jne failed_first
            pushf
            pop ax
            test ax,0400h
            jz failed_first
            cld
            mov ax,ds
            cmp ax,0200h
            jne failed_first
            mov ax,es
            cmp ax,0100h
            jne failed_first
            mov ax,bp
            cmp ax,0201h
            jne failed_first
            mov ax,0300h
            int 10h
            cmp dx,0103h
            jne failed_first
            jmp second_string
        failed_first:
            jmp failed

        second_string:
            mov bp,0ffffh
            mov dx,0504h
            mov bx,1
            mov cx,2
            mov ax,1303h
            int 10h
            mov ax,0300h
            int 10h
            cmp dx,0506h
            jne failed
            mov dx,0708h
            xor cx,cx
            mov ax,1301h
            int 10h
            mov ax,0300h
            int 10h
            cmp dx,0708h
            jne failed
            mov al,5ah
            out 80h,al
            cli
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            cli
            hlt
        `, {sramBytes: 128 * 1024});
        const result = board.runPhases(42000);
        assert.equal(result.cpu.status, 'halted', JSON.stringify(result.cpu));
        assert.equal(result.postByte, 0x5a);
        const lanes = Array.from({length: 4}, (_, lane) => board.inspectMemory(`text${lane}`).bytes);
        const cell = (row, column) => {
            const offset = 0x8000 + (row * 80 + column) * 2;
            return [lanes[offset & 3][offset >>> 2], lanes[(offset + 1) & 3][(offset + 1) >>> 2]];
        };
        assert.deepEqual(cell(2, 79), [0x82, 0x1e]);
        assert.deepEqual(cell(3, 0), [0xc4, 0x1e]);
        assert.deepEqual(cell(5, 4), [0x82, 0x2f]);
        assert.deepEqual(cell(5, 5), [0xc4, 0x47]);
        assert.deepEqual(cell(7, 8), [0x20, 7]);
        assert.equal(Buffer.from(board.drainSerial()).toString('utf8'),
            '\x1b[02;04H\x1b7\x1b[03;80H\x1b[0;93;44mé\x1b[04;01H─\x1b8' +
            '\x1b7\x1b[06;05H\x1b[0;97;42mé\x1b[0;37;41m─\x1b8\x1b[06;07H\x1b[08;09H');
    });
}

test('compiled: BIOS string controls can backspace, ring the bell, and scroll the page', () => {
    const {board} = boot('compiled', `
        xor ax,ax
        mov es,ax
        mov bp,offset message
        mov dx,1802h
        mov bx,001eh
        mov cx,7
        mov ax,1301h
        int 10h
        mov ax,0300h
        int 10h
        cmp dx,1801h
        jne failed
        mov al,5ah
        out 80h,al
        cli
        hlt
    failed:
        mov al,0ffh
        out 80h,al
        cli
        hlt
    message:
        db 'A',8,'B',13,10,'C',7
    `);
    const result = board.runPhases(70000);
    assert.equal(result.cpu.status, 'halted', JSON.stringify(result.cpu));
    assert.equal(result.postByte, 0x5a);
    const lanes = Array.from({length: 4}, (_, lane) => board.inspectMemory(`text${lane}`).bytes);
    const cell = (row, column) => {
        const offset = 0x8000 + (row * 80 + column) * 2;
        return [lanes[offset & 3][offset >>> 2], lanes[(offset + 1) & 3][(offset + 1) >>> 2]];
    };
    assert.deepEqual(cell(23, 2), [0x42, 0x1e]);
    assert.deepEqual(cell(24, 0), [0x43, 0x1e]);
    assert.deepEqual(cell(24, 1), [0x20, 7]);
    assert.equal(Buffer.from(board.drainSerial()).toString('utf8'),
        '\x1b7\x1b[25;03H\x1b[0;93;44mA\x1b[25;03HB\x1b[25;01H' +
        '\x1b[0;37;40m\x1b[01S\x1b[0;93;44m\x1b[25;01HC\x07\x1b8\x1b[25;02H');
});

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: mode 83h keeps the text page and mode 03h resets and clears it`, () => {
        const {board} = boot(backend, `
            xor bx,bx
            mov dx,0304h
            mov ax,0200h
            int 10h
            mov ax,0100h
            mov cx,2000h
            int 10h

            mov ax,0b800h
            mov es,ax
            xor di,di
            mov ax,1e41h
            mov es:[di],ax
            mov di,0ffeh
            mov ax,2742h
            mov es:[di],ax
            xor di,di
            mov ax,0083h
            stc
            int 10h
            jnc failed_early
            cmp ax,0030h
            jne failed_early
            mov ax,es:[di]
            cmp ax,1e41h
            jne failed_early
            mov di,0ffeh
            mov ax,es:[di]
            cmp ax,2742h
            jne failed_early
            mov ax,0300h
            int 10h
            cmp dx,0
            jne failed_early
            cmp cx,0607h
            jne failed_early
            mov ax,0f00h
            int 10h
            cmp ax,5083h
            jne failed_early
            cmp bx,0
            jne failed_early
            jmp check_page
        failed_early:
            jmp failed

        check_page:
            mov dx,0102h
            mov ax,0200h
            int 10h
            mov byte ptr [0462h],1
            mov word ptr [044eh],1000h
            mov ax,0500h
            int 10h
            mov ax,[044eh]
            cmp ax,0
            jne failed
            mov ax,0300h
            int 10h
            cmp dx,0102h
            jne failed
            mov ax,0003h
            int 10h
            cmp ax,0030h
            jne failed
            mov ax,es:[di]
            cmp ax,0720h
            jne failed
            mov ax,0800h
            int 10h
            cmp ax,0720h
            jne failed
            mov ax,0f00h
            int 10h
            cmp ax,5003h
            jne failed
            cmp bx,0
            jne failed
            mov al,5ah
            out 80h,al
            cli
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            cli
            hlt
        `);
        const result = board.runPhases(78000);
        assert.equal(result.cpu.status, 'halted', JSON.stringify(result.cpu));
        assert.equal(result.postByte, 0x5a);
        assert.deepEqual(read(board, 0x449, 7), [3, 80, 0, 0, 16, 0, 0]);
        assert.deepEqual(read(board, 0x450, 2), [0, 0]);
        assert.deepEqual(read(board, 0x460, 3), [7, 6, 0]);
        assert.deepEqual(read(board, 0x484, 4), [24, 16, 0, 0x60]);
        assert.equal(Buffer.from(board.drainSerial()).toString(),
            '\x1b[04;05H\x1b[?25l\x1b[0;37;40m\x1b[01;01H\x1b[?25h' +
            '\x1b[02;03H\x1b[02;03H\x1b[0;37;40m\x1b[2J\x1b[01;01H\x1b[?25h');
    });
}
