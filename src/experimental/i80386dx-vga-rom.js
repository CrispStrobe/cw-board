import {assembleRaw} from '../i8086-asm.js';
import {buildFont, DEFAULT_DAC} from '../i8086-cga.js';

/** Far-called by the bootstrap, once the text service works. */
export const WIRED_VGA_SETUP_ENTRY = 0x4000;
/** Glyphs 0 to 255 for each cell height, with the leftmost pixel in bit 7. */
export const WIRED_VGA_FONTS = Object.freeze({16: 0xc000, 14: 0xd000, 8: 0xe000});
/** Where programs written for older cards expect the first 128 glyphs of 8x8 pixels. */
const OLD_FONT = 0xfa6e;

// Offsets in the BIOS data area at segment 40h.
const MODE = 0x49, COLUMNS = 0x4a, PAGE_BYTES = 0x4c, PAGE_START = 0x4e, CURSOR = 0x50, SHAPE = 0x60, PAGE = 0x62;
const CRTC_BASE = 0x63, MODE_LATCH = 0x65, COLOR_LATCH = 0x66, LAST_ROW = 0x84, HEIGHT = 0x85, CONTROL = 0x87;
const SWITCHES = 0x88, MODE_OPTIONS = 0x89, DISPLAY_CODE = 0x8a;
// Words of the frame which every service saves.
const AX = 0, ES = 2, DI = 8, BP = 6, DX = 12, CX = 14, BX = 16;
// And what it notes about the mode below them. A row of characters has LINES lines of LINE bytes.
const KIND = -2, LINE = -4, BASE = -6, CELL = -8, ROW = -10, LINES = -12, SLOT = -14, RECORD = -16, GLYPH = -32;
const LOCALS = 32;
// Kinds of picture memory.
const TEXT = 0, FOUR_COLORS = 1, TWO_COLORS = 2, PLANES = 3, BYTES = 4;

const bytes = values => {
    const list = [...values], rows = [];
    for (let index = 0; index < list.length; index += 16) {
        rows.push(`db ${list.slice(index, index + 16).map(value => `0${value.toString(16)}h`).join(',')}`);
    }
    return rows.join('\n        ');
};
const hex = text => text.trim().split(/\s+/).map(value => parseInt(value, 16));

// Register values of the standard modes, as SeaBIOS lists them in vgasrc/stdvgamodes.c.
const COLORS_16 = '00 01 02 03 04 05 14 07 38 39 3a 3b 3c 3d 3e 3f';
const ATTRIBUTES = {
    text: hex(`${COLORS_16} 0c 00 0f 08`),
    four: hex('00 13 15 17 02 04 06 07 10 11 12 13 14 15 16 17 01 00 03 00'),
    two: hex('00 17 17 17 17 17 17 17 17 17 17 17 17 17 17 17 01 00 01 00'),
    low: hex('00 01 02 03 04 05 06 07 10 11 12 13 14 15 16 17 01 00 0f 00'),
    mono: hex('00 08 00 00 18 18 00 00 00 08 00 00 00 18 00 00 01 00 01 00'),
    high: hex(`${COLORS_16} 01 00 0f 00`),
    high2: hex('00 3f 00 3f 00 3f 00 3f 00 3f 00 3f 00 3f 00 3f 01 00 0f 00'),
    bytes: hex('00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f 41 00 0f 00')
};
const GRAPHICS = {
    text: hex('00 00 00 00 00 10 0e 0f ff'), four: hex('00 00 00 00 00 30 0f 0f ff'), two: hex('00 00 00 00 00 00 0d 0f ff'),
    planes: hex('00 00 00 00 00 00 05 0f ff'), bytes: hex('00 00 00 00 00 40 05 0f ff')
};
const EGA = 0, CGA = 1, VGA = 2;
const MODES = [
    {modes: [0, 1], misc: 0x67, sequencer: '08 03 00 02', attributes: 'text', graphics: 'text', dac: EGA, kind: TEXT,
        crtc: '2d 27 28 90 2b a0 bf 1f 00 4f 0d 0e 00 00 00 00 9c 8e 8f 14 1f 96 b9 a3 ff',
        columns: 40, rows: 25, height: 16, pages: 8, pageBytes: 0x800, colors: 16},
    {modes: [2, 3], misc: 0x67, sequencer: '00 03 00 02', attributes: 'text', graphics: 'text', dac: EGA, kind: TEXT,
        crtc: '5f 4f 50 82 55 81 bf 1f 00 4f 0d 0e 00 00 00 00 9c 8e 8f 28 1f 96 b9 a3 ff',
        columns: 80, rows: 25, height: 16, pages: 8, pageBytes: 0x1000, colors: 16},
    {modes: [4, 5], misc: 0x63, sequencer: '09 03 00 02', attributes: 'four', graphics: 'four', dac: CGA, kind: FOUR_COLORS,
        crtc: '2d 27 28 90 2b 80 bf 1f 00 c1 00 00 00 00 00 00 9c 8e 8f 14 00 96 b9 a2 ff',
        columns: 40, rows: 25, height: 8, pages: 1, pageBytes: 0x4000, colors: 4},
    {modes: [6], misc: 0x63, sequencer: '01 01 00 06', attributes: 'two', graphics: 'two', dac: CGA, kind: TWO_COLORS,
        crtc: '5f 4f 50 82 54 80 bf 1f 00 c1 00 00 00 00 00 00 9c 8e 8f 28 00 96 b9 c2 ff',
        columns: 80, rows: 25, height: 8, pages: 1, pageBytes: 0x4000, colors: 2},
    {modes: [0x0d], misc: 0x63, sequencer: '09 0f 00 06', attributes: 'low', graphics: 'planes', dac: CGA, kind: PLANES,
        crtc: '2d 27 28 90 2b 80 bf 1f 00 c0 00 00 00 00 00 00 9c 8e 8f 14 00 96 b9 e3 ff',
        columns: 40, rows: 25, height: 8, pages: 8, pageBytes: 0x2000, colors: 16},
    {modes: [0x0e], misc: 0x63, sequencer: '01 0f 00 06', attributes: 'low', graphics: 'planes', dac: CGA, kind: PLANES,
        crtc: '5f 4f 50 82 54 80 bf 1f 00 c0 00 00 00 00 00 00 9c 8e 8f 28 00 96 b9 e3 ff',
        columns: 80, rows: 25, height: 8, pages: 4, pageBytes: 0x4000, colors: 16},
    ...[[0x0f, 'mono', 4], [0x10, 'high', 16]].map(([number, attributes, colors]) => ({
        modes: [number], misc: 0xa3, sequencer: '01 0f 00 06', attributes, graphics: 'planes', dac: EGA, kind: PLANES,
        crtc: '5f 4f 50 82 54 80 bf 1f 00 40 00 00 00 00 00 00 83 85 5d 28 0f 63 ba e3 ff',
        columns: 80, rows: 25, height: 14, pages: 2, pageBytes: 0x8000, colors
    })),
    ...[[0x11, 'high2', 2], [0x12, 'high', 16]].map(([number, attributes, colors]) => ({
        modes: [number], misc: 0xe3, sequencer: '01 0f 00 06', attributes, graphics: 'planes', dac: EGA, kind: PLANES,
        crtc: '5f 4f 50 82 54 80 0b 3e 00 40 00 00 00 00 00 00 ea 8c df 28 00 e7 04 e3 ff',
        columns: 80, rows: 30, height: 16, pages: 1, pageBytes: 0xa000, colors
    })),
    {modes: [0x13], misc: 0x63, sequencer: '01 0f 00 0e', attributes: 'bytes', graphics: 'bytes', dac: VGA, kind: BYTES,
        crtc: '5f 4f 50 82 54 80 bf 1f 00 41 00 00 00 00 00 00 9c 8e 8f 28 40 96 b9 a3 ff',
        columns: 40, rows: 25, height: 8, pages: 1, pageBytes: 0xfa00, colors: 256}
];
const LAST_MODE = 0x13;
// The ports 3D8h and 3D9h of a CGA, which programs read from the data area.
const MODE_LATCHES = [0x2c, 0x28, 0x2d, 0x29, 0x2a, 0x2e, 0x1e];

// AH=1Ch keeps the registers, the data area with the font pointers, and the colors, each if its bit is set.
const SAVED_PLACES = [[0x449, 30], [0x484, 7], [0x4a8, 4], [0x74, 4], [0x7c, 4], [0x10c, 4]];
const SAVED_REGISTERS = 6 + 5 + 25 + 9 + 21, SAVED_DATA = SAVED_PLACES.reduce((sum, [, count]) => sum + count, 0), SAVED_COLORS = 4 + 768;

// Offsets in the record of a mode: the registers in the order of their setting, then its shape.
const MISC_AT = 0, SEQUENCER_AT = 1, ATTRIBUTES_AT = 5, CRTC_AT = 25, GRAPHICS_AT = 50, SHAPE_AT = 59;
const KIND_AT = SHAPE_AT, COLUMNS_AT = SHAPE_AT + 1, LAST_ROW_AT = SHAPE_AT + 2, HEIGHT_AT = SHAPE_AT + 3, PAGE_MASK_AT = SHAPE_AT + 4,
    DAC_AT = SHAPE_AT + 5, PAGE_BYTES_AT = SHAPE_AT + 6, COLORS_AT = SHAPE_AT + 8;
const recordOf = mode => [
    mode.misc, ...hex(mode.sequencer), ...ATTRIBUTES[mode.attributes], ...hex(mode.crtc), ...GRAPHICS[mode.graphics],
    mode.kind, mode.columns, mode.rows - 1, mode.height, mode.pages - 1, mode.dac,
    mode.pageBytes & 0xff, mode.pageBytes >>> 8, mode.colors & 0xff, mode.colors >>> 8
];

/** The 64 colors of an EGA monitor: bits 0 to 2 are blue, green and red, bits 3 to 5 half as strong. */
const EGA_DAC = Array.from({length: 64}, (_, color) => [2, 1, 0].map(bit =>
    (color >> bit & 1) * 0x2a + (color >> bit + 3 & 1) * 0x15)).flat();
/** The 16 colors of a CGA monitor, with brown for dark yellow. Bit 4 is the intensity. */
const CGA_DAC = Array.from({length: 64}, (_, color) => (color & 0x17) === 6 ? [0x2a, 0x15, 0] :
    [2, 1, 0].map(bit => (color >> bit & 1) * 0x2a + (color >> 4 & 1) * 0x15)).flat();

/** The parts of the ROM besides the program, as [place, bytes]. */
export function createWiredVGAFonts() {
    const reverse = value => Array.from({length: 8}, (_, bit) => ((value >> bit) & 1) << (7 - bit)).reduce((a, b) => a | b);
    const fonts = Object.entries(WIRED_VGA_FONTS).map(([height, place]) => {
        const rows = Uint8Array.from(buildFont(8, Number(height)), reverse);
        // The shared font has a frame for 00h and a sign for FFh, which are blank on a PC.
        for (const code of [0x00, 0xff]) rows.fill(0, code * height, (code + 1) * height);
        return [place, rows];
    });
    const small = fonts.find(([place]) => place === WIRED_VGA_FONTS[8])[1];
    return [...fonts, [OLD_FONT, small.slice(0, 128 * 8)]];
}

/**
 * INT 10h for the wired VGA. `next` keeps the first page of 80 columns and 25 rows, with its copy
 * on COM1. Everything else is here: the registers of all modes, characters and pixels in them,
 * pages, palettes and fonts.
 */
export function assembleWiredVGA(next) {
    return assembleRaw(`
        push ds
        push ax
        xor ax,ax
        mov ds,ax
        mov ax,offset services
        mov [40h],ax
        mov ax,0f000h
        mov [42h],ax
        and byte ptr [410h],0cfh
        or byte ptr [410h],20h      ; The equipment word shows a color adapter with 80 columns.
        mov byte ptr [${0x400 + SWITCHES}],0f9h
        mov byte ptr [${0x400 + MODE_OPTIONS}],11h
        mov byte ptr [${0x400 + DISPLAY_CODE}],8
        mov ax,3
        int 10h
        pop ax
        pop ds
        retf

    services:
        cld
        push bx
        push cx
        push dx
        push si
        push di
        push bp
        push ds
        push es
        push ax
        mov bp,sp
        sub sp,${LOCALS}
        mov si,40h
        mov ds,si
        cmp ah,0
        je set_mode
        cmp ah,1ch
        ja finish
        ; The other service has the first page of the usual text screen.
        cmp ah,13h
        ja own_service
        mov dl,bh
        mov bl,[${MODE}]
        and bl,0feh
        cmp bl,2
        jne own_service
        cmp byte ptr [${LAST_ROW}],24
        jne own_service
        cmp byte ptr [${PAGE}],0
        jne own_service
        mov bl,ah
        xor bh,bh
        mov al,cs:[bx+forwarded]
        cmp al,1
        jb own_service
        je forward
        or dl,dl                    ; Page
        jnz own_service
    forward:
        call text_service
        mov word ptr [bp+${SLOT}],${CURSOR}
        mov word ptr [bp+${KIND}],${TEXT}
        cmp ah,1
        je forwarded_shape
        cmp ah,2
        je forwarded_cursor
        cmp ah,0eh
        je forwarded_cursor
        cmp ah,13h
        jne finish
    forwarded_cursor:
        call show_cursor
        jmp finish
    forwarded_shape:
        call show_shape
    finish:
        mov sp,bp
        pop ax
        pop es
        pop ds
        pop bp
        pop di
        pop si
        pop dx
        pop cx
        pop bx
        iret
    forwarded:                      ; 1 for functions of the active page, 2 for those with a page in BH
        ${bytes([0, 1, 2, 0, 0, 0, 1, 1, 2, 2, 2, 0, 0, 0, 1, 0, 0, 0, 0, 2])}

    ; The other service gets the caller's registers. Its answers go into the frame, and AH keeps
    ; the function.
    text_service:
        mov ax,[bp+${AX}]
        push ax
        push bp
        push ds
        mov bx,[bp+${BX}]
        mov cx,[bp+${CX}]
        mov dx,[bp+${DX}]
        mov es,[bp+${ES}]
        push bp
        mov bp,[bp+${BP}]
        pushf
        db 9ah
        dw ${next}, 0f000h
        pop bp
        mov [bp+${AX}],ax
        mov [bp+${BX}],bx
        mov [bp+${CX}],cx
        mov [bp+${DX}],dx
        pop ds
        pop bp
        pop ax
        ret

    own_service:
        call describe
        mov ax,[bp+${AX}]
        mov bl,ah
        xor bh,bh
        shl bx,1
        mov dx,[bp+${DX}]
        mov cx,[bp+${CX}]
        call word ptr cs:[bx+functions]
        jmp finish
    functions:
        dw offset nothing, offset set_shape, offset set_cursor, offset read_cursor
        dw offset light_pen, offset select_page, offset window, offset window
        dw offset read_character, offset write_characters, offset write_characters, offset palette
        dw offset write_pixel, offset read_pixel, offset teletype, offset read_mode
        dw offset colors, offset fonts, offset alternates, offset write_string
        dw offset nothing, offset nothing, offset nothing, offset nothing
        dw offset nothing, offset nothing, offset display_code, offset functionality
        dw offset card_state
    paged:                          ; Functions with a page in BH
        ${bytes([0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0])}
    nothing:
        ret

    ; ---- What the services know about the mode ----
    describe:
        mov bl,[${MODE}]
        cmp bl,${LAST_MODE}
        jbe mode_known
        mov bl,3
    mode_known:
        xor bh,bh
        shl bx,1
        mov si,cs:[bx+records]
        or si,si
        jnz record_known
        mov si,offset record_3
    record_known:
        mov [bp+${RECORD}],si
        mov ax,0a000h
        mov bl,cs:[si+${KIND_AT}]
        xor bh,bh
        cmp bl,${PLANES}
        jae memory_known
        mov ax,0b800h
    memory_known:
        mov es,ax
        mov [bp+${KIND}],bx
        mov al,cs:[bx+cell_bytes]
        xor ah,ah
        mov [bp+${CELL}],ax
        mov cl,[${HEIGHT}]
        xor ch,ch
        mov ax,[${COLUMNS}]
        shl ax,1
        cmp bl,${FOUR_COLORS}
        jb row_of_text
        mov ax,40
        cmp bl,${PLANES}
        jb row_of_lines
        mov ax,320
        ja row_of_lines
        mov ax,[${COLUMNS}]
    row_of_lines:
        mul cx
        jmp row_known
    row_of_text:
        mov cx,1
    row_known:
        mov [bp+${ROW}],ax
        mov [bp+${LINES}],cx
        mov ax,320
        cmp bl,${BYTES}
        je line_known
        mov ax,[${COLUMNS}]
    line_known:
        mov [bp+${LINE}],ax
        mov bl,[bp+${AX + 1}]
        mov al,[${PAGE}]
        cmp byte ptr cs:[bx+paged],0
        je use_page
        mov al,[bp+${BX + 1}]
    ; AL is the page of this service.
    use_page:
        and al,cs:[si+${PAGE_MASK_AT}]
        xor ah,ah
        mov bx,ax
        shl bx,1
        add bx,${CURSOR}
        mov [bp+${SLOT}],bx
        mul word ptr [${PAGE_BYTES}]
        mov [bp+${BASE}],ax
        ret
    cell_bytes:
        ${bytes([2, 2, 1, 1, 8])}

    ; ---- Registers ----
    ; Set CX registers from index AH at port DX and the one after it, from CS:SI.
    indexed:
        mov al,ah
        out dx,al
        inc dx
        mov al,cs:[si]
        out dx,al
        dec dx
        inc si
        inc ah
        loop indexed
        ret

    sequencer:                      ; AH to register AL
        push dx
        mov dx,3c4h
        jmp register
    graphics:
        push dx
        mov dx,3ceh
    register:
        push ax
        out dx,al
        inc dx
        mov al,ah
        out dx,al
        pop ax
        pop dx
        ret

    attribute:                      ; AH to register AL. The picture is off until show_picture.
        push dx
        push ax
        mov dx,3dah
        in al,dx
        pop ax
        push ax
        mov dx,3c0h
        out dx,al
        mov al,ah
        out dx,al
        pop ax
        pop dx
        ret
    read_attribute:                 ; Register AL to AH
        push dx
        push ax
        mov dx,3dah
        in al,dx
        pop ax
        push ax
        mov dx,3c0h
        out dx,al
        inc dx
        in al,dx
        mov dl,al
        pop ax
        mov ah,dl
        pop dx
        ret
    show_picture:
        push dx
        push ax
        mov dx,3dah
        in al,dx
        mov dx,3c0h
        mov al,20h
        out dx,al
        pop ax
        pop dx
        ret

    crtc_word:                      ; CX goes to register AH and the one after it.
        mov dx,3d4h
        mov al,ah
        out dx,al
        inc dx
        mov al,ch
        out dx,al
        dec dx
        mov al,ah
        inc al
        out dx,al
        inc dx
        mov al,cl
        out dx,al
        ret

    ; ---- Modes ----
    set_mode:
        mov bl,al
        and bl,7fh
        cmp bl,${LAST_MODE}
        ja finish
        xor bh,bh
        mov si,bx
        shl si,1
        mov si,cs:[si+records]
        or si,si
        jz finish
        mov [bp+${RECORD}],si
        mov dx,3dah
        in al,dx
        mov dx,3c0h
        xor al,al
        out dx,al                   ; No picture while the timing changes
        mov dx,3c2h
        mov al,cs:[si+${MISC_AT}]
        out dx,al
        test byte ptr [${MODE_OPTIONS}],8
        jnz palette_kept
        call default_palette
    palette_kept:
        mov si,[bp+${RECORD}]
        inc si
        mov ax,100h
        call sequencer
        mov dx,3c4h
        mov ah,1
        mov cx,4
        call indexed
        mov ax,300h
        call sequencer
        xor cx,cx
    next_attribute:
        mov al,cl
        mov ah,cs:[si]
        inc si
        call attribute
        inc cx
        cmp cl,20
        jb next_attribute
        mov ax,14h
        call attribute
        mov dx,3d4h
        mov al,11h                  ; Open the lower registers.
        out dx,al
        inc dx
        xor al,al
        out dx,al
        dec dx
        xor ah,ah
        mov cx,25
        call indexed
        mov [${CRTC_BASE}],dx
        mov dx,3ceh
        xor ah,ah
        mov cx,9
        call indexed
        mov dx,3c6h
        mov al,0ffh
        out dx,al

        mov si,[bp+${RECORD}]
        call text_timing
        test byte ptr [bp+${AX}],80h
        jnz memory_ready
        xor ax,ax
        xor di,di
        mov cx,8000h
        mov dx,0a000h
        cmp byte ptr cs:[si+${KIND_AT}],${PLANES}
        jae clear_memory
        mov dx,0b800h
        mov cx,4000h
        cmp byte ptr cs:[si+${KIND_AT}],${TEXT}
        jne clear_memory
        mov ax,0720h
    clear_memory:
        mov es,dx
        rep stosw
    memory_ready:
        cmp byte ptr cs:[si+${KIND_AT}],${TEXT}
        jne font_ready
        push bx
        call mode_height
        mov bh,al
        mov bl,0
        call load_rom_font
        pop bx
    font_ready:
        mov al,bl
        and al,0feh
        cmp al,2
        jne shape_ready
        push bx
        mov bh,[${CONTROL}]
        push bx
        call text_service
        pop bx
        mov [${CONTROL}],bh
        pop bx
    shape_ready:
        mov si,[bp+${RECORD}]
        mov [${MODE}],bl
        xor ah,ah
        mov al,cs:[si+${COLUMNS_AT}]
        mov [${COLUMNS}],ax
        mov al,cs:[si+${LAST_ROW_AT}]
        mov [${LAST_ROW}],al
        call mode_height
        mov [${HEIGHT}],ax
        mov ax,cs:[si+${PAGE_BYTES_AT}]
        mov [${PAGE_BYTES}],ax
        xor ax,ax
        mov [${PAGE_START}],ax
        mov [${PAGE}],al
        mov di,${CURSOR}
        mov cx,8
    clear_cursors:
        mov [di],ax
        inc di
        inc di
        loop clear_cursors
        cmp byte ptr cs:[si+${KIND_AT}],${TEXT}
        jne no_shape
        mov ax,0607h
    no_shape:
        mov [${SHAPE}],ax
        and byte ptr [${CONTROL}],1
        mov al,[bp+${AX}]
        and al,80h
        or al,60h
        or [${CONTROL}],al
        mov ax,3000h                ; Ports 3D8h and 3D9h, if the mode has them, and the answer
        mov dl,20h
        cmp bl,6
        ja latches_known
        mov al,cs:[bx+mode_latches]
        mov dl,30h
        jb latches_known
        mov ah,3fh
        mov dl,ah
    latches_known:
        mov [${MODE_LATCH}],ax
        mov [bp+${AX}],dl
        call own_fonts
        mov word ptr [bp+${SLOT}],${CURSOR}
        mov al,cs:[si+${KIND_AT}]
        xor ah,ah
        mov [bp+${KIND}],ax
        or al,al
        jnz mode_ready
        call show_shape
    mode_ready:
        call show_picture
        jmp finish

    ; Zero if the mode at CS:SI is text and programs asked for other than 400 lines by AH=12h. Then
    ; AL is 80h for 200 lines, and 0 for 350.
    chosen_lines:
        mov al,[${MODE_OPTIONS}]
        and al,90h
        test al,10h
        jnz lines_chosen
        cmp byte ptr cs:[si+${KIND_AT}],${TEXT}
    lines_chosen:
        ret

    mode_height:                    ; AX is the height of the characters of the mode at CS:SI.
        call chosen_lines
        mov ah,0
        jnz usual_height
        or al,al
        mov al,8
        jnz mode_height_known
        mov al,14
        ret
    usual_height:
        mov al,cs:[si+${HEIGHT_AT}]
    mode_height_known:
        ret

    ; Text of 200 or 350 lines, in cells which are 8 pixels wide. 200 lines are shown twice each.
    text_timing:
        call chosen_lines
        jnz timing_known
        push si
        push bx
        mov bl,al
        mov dx,3cch
        in al,dx
        and al,0fbh
        mov si,offset timing_200
        or bl,bl
        jnz clock_known
        xor al,0c0h                 ; The signs of the sync pulses tell a monitor the lines.
        mov si,offset timing_350
    clock_known:
        mov dl,0c2h
        out dx,al
        mov ax,100h
        call sequencer
        mov dx,3c4h
        mov al,1
        out dx,al
        inc dx
        in al,dx
        or al,1
        out dx,al
        mov ax,300h
        call sequencer
        mov ax,13h
        call attribute
        mov dx,3d4h
        mov cx,6
    next_timing:
        mov ax,cs:[si]
        inc si
        inc si
        out dx,al
        inc dx
        mov al,ah
        out dx,al
        dec dx
        loop next_timing
        pop bx
        pop si
    timing_known:
        ret
    timing_200:                     ; Numbers and values of CRTC registers, the lines from modes 0Eh and 10h
        ${bytes([9, 0xc7, 0x10, 0x9c, 0x11, 0x8e, 0x12, 0x8f, 0x15, 0x96, 0x16, 0xb9])}
    timing_350:
        ${bytes([9, 0x4d, 0x10, 0x83, 0x11, 0x85, 0x12, 0x5d, 0x15, 0x63, 0x16, 0xba])}

    ; INT 43h points to the glyphs of height [HEIGHT], INT 1Fh to the upper half of the small ones.
    own_fonts:
        push ds
        push ax
        push bx
        mov bh,[${HEIGHT}]
        call rom_font
        xor bx,bx
        mov ds,bx
        mov word ptr [7ch],${WIRED_VGA_FONTS[8] + 128 * 8}
        mov bx,cs
        mov [7eh],bx
        mov [10ch],ax
        mov [10eh],bx
        pop bx
        pop ax
        pop ds
        ret

    rom_font:                       ; AX is the place of the font of height BH.
        mov ax,${WIRED_VGA_FONTS[8]}
        cmp bh,14
        jb rom_font_known
        mov ax,${WIRED_VGA_FONTS[14]}
        je rom_font_known
        mov ax,${WIRED_VGA_FONTS[16]}
    rom_font_known:
        ret

    default_palette:                ; Of the record at CS:SI
        push bx
        push cx
        push si
        mov al,cs:[si+${DAC_AT}]
        mov cx,192
        mov si,offset ega_dac
        cmp al,${CGA}
        jb dac_known
        mov si,offset cga_dac
        je dac_known
        mov si,offset vga_dac
        mov cx,768
    dac_known:
        mov dx,3c8h
        xor al,al
        out dx,al
        inc dx
        mov bx,768
        sub bx,cx
    next_dac:
        mov al,cs:[si]
        inc si
        out dx,al
        loop next_dac
        mov cx,bx
        jcxz dac_filled
        xor al,al
    fill_dac:
        out dx,al
        loop fill_dac
    dac_filled:
        test byte ptr [${MODE_OPTIONS}],2
        jz palette_ready
        xor bx,bx
        mov cx,256
        call sum_grays
    palette_ready:
        pop si
        pop cx
        pop bx
        ret

    read_mode:
        mov al,[${CONTROL}]
        and al,80h
        or al,[${MODE}]
        mov ah,[${COLUMNS}]
        mov [bp+${AX}],ax
        mov al,[${PAGE}]
        mov [bp+${BX + 1}],al
        ret

    select_page:
        cmp al,7
        ja page_selected
        mov si,[bp+${RECORD}]
        and al,cs:[si+${PAGE_MASK_AT}]
        mov [${PAGE}],al
        call use_page
        mov cx,[bp+${BASE}]
        mov [${PAGE_START}],cx
        cmp byte ptr [bp+${KIND}],${TEXT}
        jne show_page
        shr cx,1
    show_page:
        mov ah,12
        call crtc_word
        jmp show_cursor
    page_selected:
        ret

    ; ---- Cursor ----
    light_pen:
        mov byte ptr [bp+${AX + 1}],0
        ret

    set_shape:
        mov [${SHAPE}],cx
    ; Programs describe the cursor for characters of 8 lines, and the card has taller ones.
    show_shape:
        mov cx,[${SHAPE}]
        and cx,3f1fh
        test byte ptr [${CONTROL}],1
        jnz shape_known
        mov bl,[${HEIGHT}]
        cmp bl,8
        jbe shape_known
        cmp cl,8
        jae shape_known
        cmp ch,20h
        jae shape_known
        mov al,cl
        sub al,ch
        push ax
        mov al,ch
        inc al
        mul bl
        shr ax,1
        shr ax,1
        shr ax,1
        dec al
        mov ch,al
        mov al,cl
        inc al
        mul bl
        shr ax,1
        shr ax,1
        shr ax,1
        dec al
        mov cl,al
        pop ax
        cmp al,1                    ; Two lines stay two lines at the bottom of the cell.
        jne shape_known
        mov ch,cl
        dec ch
    shape_known:
        mov ah,10
        jmp crtc_word

    read_cursor:
        mov ax,[${SHAPE}]
        mov [bp+${CX}],ax
        mov bx,[bp+${SLOT}]
        mov ax,[bx]
        mov [bp+${DX}],ax
        ret

    set_cursor:
        mov bx,[bp+${SLOT}]
        mov [bx],dx
    show_cursor:                    ; If it is the one of the active page
        cmp byte ptr [bp+${KIND}],${TEXT}
        jne cursor_hidden
        mov bl,[${PAGE}]
        xor bh,bh
        shl bx,1
        add bx,${CURSOR}
        cmp bx,[bp+${SLOT}]
        jne cursor_hidden
        mov dx,[bx]
        mov al,[${COLUMNS}]
        mul dh
        xor dh,dh
        add ax,dx
        mov cx,[${PAGE_START}]
        shr cx,1
        add cx,ax
        mov ah,14
        jmp crtc_word
    cursor_hidden:
        ret

    ; ---- Characters ----
    place:                          ; DI is the place of row DH, column DL.
        push ax
        push dx
        push dx
        mov al,dh
        xor ah,ah
        mul word ptr [bp+${ROW}]
        mov di,ax
        pop ax
        mul byte ptr [bp+${CELL}]
        add di,ax
        add di,[bp+${BASE}]
        pop dx
        pop ax
        ret

    next_line:                      ; DI steps through the lines of a cell.
        cmp byte ptr [bp+${KIND}],${PLANES}
        jb banked_line
        add di,[bp+${LINE}]
        ret
    banked_line:
        xor di,2000h
        test di,2000h
        jnz same_pair
        add di,80
    same_pair:
        ret

    ; Draw AL at DX. BL is the color, and in text the attribute if AH is not 0.
    draw:
        push ax
        push cx
        push si
        push di
        call place
        cmp byte ptr [bp+${KIND}],${TEXT}
        jne draw_glyph
        mov es:[di],al
        or ah,ah
        jz drawn
        mov es:[di+1],bl
    drawn:
        pop di
        pop si
        pop cx
        pop ax
        ret
    draw_glyph:
        push ds
        call glyph
        mov cx,[bp+${LINES}]
        cmp byte ptr [bp+${KIND}],${PLANES}
        je draw_planes
    glyph_line:
        lodsb
        cmp byte ptr [bp+${KIND}],${TWO_COLORS}
        jb color_line
        ja byte_line
        test bl,80h
        jz store_line
        xor al,es:[di]
    store_line:
        mov es:[di],al
        jmp line_drawn
    color_line:
        call double
        push cx
        push ax
        mov al,bl
        and al,3
        mov cl,55h
        mul cl
        mov ah,al
        pop cx
        and ax,cx
        pop cx
        xchg al,ah
        test bl,80h
        jz store_color_line
        xor ax,es:[di]
    store_color_line:
        mov es:[di],ax
        jmp line_drawn
    byte_line:
        push cx
        push di
        mov ah,al
        mov cx,8
    glyph_byte:
        xor al,al
        shl ah,1
        jnc store_byte
        mov al,bl
    store_byte:
        stosb
        loop glyph_byte
        pop di
        pop cx
    line_drawn:
        call next_line
        loop glyph_line
    glyph_drawn:
        pop ds
        jmp drawn

    ; The planes of the color get the glyph, and the others nothing unless bit 7 asks for a mix.
    draw_planes:
        push dx
        mov dx,3c4h
        mov al,2
        out dx,al
        inc dx
        mov ah,bl
        and ah,0fh
        test bl,80h
        jnz mix_planes
    plane_line:
        mov al,ah
        out dx,al
        lodsb
        mov es:[di],al
        mov al,ah
        xor al,0fh
        out dx,al
        mov byte ptr es:[di],0
        add di,[bp+${LINE}]
        loop plane_line
        jmp planes_drawn
    mix_planes:
        mov al,ah
        out dx,al
        mov ax,1803h
        call graphics
    mix_line:
        lodsb
        xchg es:[di],al
        add di,[bp+${LINE}]
        loop mix_line
        mov ax,3
        call graphics
    planes_drawn:
        mov al,0fh
        out dx,al
        pop dx
        jmp glyph_drawn

    ; Every bit of AL twice, in AX.
    double:
        push bx
        push cx
        mov bl,al
        mov cx,8
    double_bit:
        shl ax,1
        shl ax,1
        shl bl,1
        jnc double_next
        or al,3
    double_next:
        loop double_bit
        pop cx
        pop bx
        ret

    ; DS:SI is the glyph of AL. The modes of a CGA have their upper glyphs at INT 1Fh.
    glyph:
        push ax
        push bx
        xor bx,bx
        mov ds,bx
        xor ah,ah
        cmp byte ptr [bp+${KIND}],${PLANES}
        jae any_glyph
        test al,80h
        jz any_glyph
        and al,7fh
        lds si,[7ch]
        shl ax,1
        shl ax,1
        shl ax,1
        jmp glyph_known
    any_glyph:
        lds si,[10ch]
        mul byte ptr [bp+${LINES}]
    glyph_known:
        add si,ax
        pop bx
        pop ax
        ret

    write_characters:
        mov al,[bp+${AX}]
        xor ah,ah
        cmp byte ptr [bp+${AX + 1}],9
        jne write_ready
        inc ah
    write_ready:
        mov bx,[bp+${SLOT}]
        mov dx,[bx]
        mov bl,[bp+${BX}]
        or cx,cx
        jz written
    write_next:
        cmp dh,[${LAST_ROW}]
        ja written
        call draw
        inc dl
        cmp dl,[${COLUMNS}]
        jb write_more
        mov dl,0
        inc dh
    write_more:
        dec cx
        jnz write_next
    written:
        ret

    teletype:
        mov al,[bp+${AX}]
        mov bl,[bp+${BX}]
        xor ah,ah
        call put_character
        jmp show_cursor

    ; Draw AL at the cursor and move it, as for draw.
    put_character:
        push bx
        mov bx,[bp+${SLOT}]
        mov dx,[bx]
        pop bx
        cmp al,7
        je typed
        cmp al,8
        je type_back
        cmp al,10
        je type_line
        cmp al,13
        je type_return
        call draw
        inc dl
        cmp dl,[${COLUMNS}]
        jb typed
        mov dl,0
    type_line:
        inc dh
        cmp dh,[${LAST_ROW}]
        jbe typed
        mov dh,[${LAST_ROW}]
        push ax
        push bx
        push cx
        push dx
        mov ax,0601h
        mov bh,7
        cmp byte ptr [bp+${KIND}],${TEXT}
        je scroll_line
        mov bh,0
    scroll_line:
        xor cx,cx
        mov dl,[${COLUMNS}]
        dec dl
        call scroll
        pop dx
        pop cx
        pop bx
        pop ax
        jmp typed
    type_back:
        or dl,dl
        jz typed
        dec dl
        jmp typed
    type_return:
        mov dl,0
    typed:
        push bx
        mov bx,[bp+${SLOT}]
        mov [bx],dx
        pop bx
        ret

    write_string:
        mov bx,[bp+${SLOT}]
        mov ax,[bx]
        push ax
        mov [bx],dx
        mov si,[bp+${BP}]
        or cx,cx
        jz string_done
    string_next:
        push es
        mov es,[bp+${ES}]
        mov bl,[bp+${BX}]
        mov al,es:[si]
        inc si
        test byte ptr [bp+${AX}],2
        jz string_color
        mov bl,es:[si]
        inc si
    string_color:
        pop es
        mov ah,1
        call put_character
        dec cx
        jnz string_next
    string_done:
        pop ax
        test byte ptr [bp+${AX}],1
        jnz string_cursor
        mov bx,[bp+${SLOT}]
        mov [bx],ax
    string_cursor:
        jmp show_cursor

    read_character:
        mov bx,[bp+${SLOT}]
        mov dx,[bx]
        call place
        cmp byte ptr [bp+${KIND}],${TEXT}
        jne read_glyph
        mov ax,es:[di]
        mov [bp+${AX}],ax
        ret
    ; Collect the lines of the cell in the frame, with a bit for every pixel which is not black, and
    ; look for them in the font.
    read_glyph:
        cmp byte ptr [bp+${KIND}],${PLANES}
        jne collect
        mov ax,0f07h
        call graphics
        mov ax,2
        call graphics
        mov ax,805h                 ; A read compares the pixels with black.
        call graphics
    collect:
        xor si,si
    collect_line:
        cmp byte ptr [bp+${KIND}],${TWO_COLORS}
        jb collect_pairs
        mov al,es:[di]
        je keep_line
        not al
        cmp byte ptr [bp+${KIND}],${PLANES}
        je keep_line
        push di
        mov cx,8
    collect_byte:
        shl al,1
        cmp byte ptr es:[di],0
        je byte_clear
        or al,1
    byte_clear:
        inc di
        loop collect_byte
        pop di
        jmp keep_line
    collect_pairs:
        mov ax,es:[di]
        xchg al,ah
        mov cx,8
        xor bl,bl
    collect_pair:
        shl bl,1
        test ax,0c000h
        jz pair_clear
        inc bl
    pair_clear:
        shl ax,1
        shl ax,1
        loop collect_pair
        mov al,bl
    keep_line:
        mov [bp+si${GLYPH}],al
        call next_line
        inc si
        cmp si,[bp+${LINES}]
        jb collect_line
        cmp byte ptr [bp+${KIND}],${PLANES}
        jne find_glyph
        mov ax,5
        call graphics
    find_glyph:
        push ds
        mov ax,ss
        mov es,ax
        xor al,al
    try_glyph:
        call glyph
        lea di,[bp${GLYPH}]
        mov cx,[bp+${LINES}]
        repe cmpsb
        je glyph_found
        inc al
        jnz try_glyph
    glyph_found:
        pop ds
        mov [bp+${AX}],al
        ret

    ; ---- Windows ----
    window:
        mov bh,[bp+${BX + 1}]
        cmp dh,[${LAST_ROW}]
        jbe window_rows
        mov dh,[${LAST_ROW}]
    window_rows:
        cmp dl,[${COLUMNS}]
        jb window_columns
        mov dl,[${COLUMNS}]
        dec dl
    window_columns:
        cmp dh,ch
        jb no_window
        cmp dl,cl
        jae scroll
    no_window:
        ret

    ; Move the window from CX to DX by AL rows, up if AH is 6. BH fills the new rows.
    scroll:
        or al,al
        jz clear_window
        mov bl,dh
        sub bl,ch
        inc bl                      ; Rows of the window
        cmp al,bl
        jae clear_window
        cmp byte ptr [bp+${KIND}],${PLANES}
        jne scroll_rows
        push ax
        mov ax,105h                 ; Bytes move in all planes at once.
        call graphics
        pop ax
    scroll_rows:
        cmp ah,7
        je scroll_down
    scroll_up:
        push dx
        mov dh,ch
        add dh,al
        call copy_row
        pop dx
        inc ch
        mov bl,ch
        add bl,al
        cmp bl,dh
        jbe scroll_up
        jmp scrolled                ; Rows CH to DH are free now.
    scroll_down:
        xchg ch,dh                  ; CH is the row to fill, DH the first one.
    scroll_down_row:
        push dx
        mov dh,ch
        sub dh,al
        call copy_row
        pop dx
        dec ch
        mov bl,ch
        sub bl,al
        cmp bl,dh
        jge scroll_down_row
        xchg ch,dh
    scrolled:
        cmp byte ptr [bp+${KIND}],${PLANES}
        jne clear_window
        mov ax,5
        call graphics
    clear_window:
        call clear_row
        inc ch
        cmp ch,dh
        jbe clear_window
        ret

    row_shape:                      ; CX is the bytes of a line from column CL to DL, AX the lines.
        mov al,dl
        sub al,cl
        inc al
        mul byte ptr [bp+${CELL}]
        mov cx,ax
        mov ax,[bp+${LINES}]
        ret

    ; Copy the columns CL to DL of row DH to row CH.
    copy_row:
        push ax
        push cx
        push dx
        push si
        push di
        push dx
        mov dl,cl
        call place
        mov si,di
        mov dh,ch
        call place
        pop dx
        call row_shape
    copy_line:
        push cx
        push si
        push di
        push ds
        push es
        pop ds
        rep movsb
        pop ds
        pop di
        pop si
        pop cx
        call next_line
        xchg si,di
        call next_line
        xchg si,di
        dec ax
        jnz copy_line
        pop di
        pop si
        pop dx
        pop cx
        pop ax
        ret

    clear_row:
        push ax
        push cx
        push dx
        push di
        push dx
        mov dh,ch
        mov dl,cl
        call place
        pop dx
        call row_shape
        cmp byte ptr [bp+${KIND}],${PLANES}
        jb not_planes
        jne clear_line
        push ax
        mov ah,bh
        xor al,al
        call graphics
        mov ax,0f01h                ; Every write is the color of BH.
        call graphics
        pop ax
        call clear_lines
        mov ax,1
        call graphics
        xor ax,ax
        call graphics
        jmp cleared
    not_planes:
        cmp byte ptr [bp+${KIND}],${TEXT}
        je clear_text
    clear_line:
        call clear_lines
        jmp cleared
    clear_text:
        shr cx,1
        mov ah,bh
        mov al,' '
        rep stosw
    cleared:
        pop di
        pop dx
        pop cx
        pop ax
        ret

    clear_lines:                    ; AX lines of CX bytes from DI on
        push cx
        push di
        push ax
        mov al,bh
        rep stosb
        pop ax
        pop di
        pop cx
        call next_line
        dec ax
        jnz clear_lines
        ret

    ; ---- Pixels ----
    ; DI is the byte of column CX in line DX. In modes with several pixels in a byte CL is its shift
    ; and AH its mask. Carry if there is none.
    pixel:
        mov bl,[bp+${KIND}]
        cmp bl,${TEXT}
        je no_pixel
        push dx
        mov ax,[bp+${LINES}]
        mov dl,[${LAST_ROW}]
        inc dl
        mul dl
        pop dx
        cmp dx,ax
        jae no_pixel
        cmp bl,${PLANES}
        jb banked_pixel
        push dx
        mov ax,[bp+${LINE}]
        mul dx
        mov di,ax
        pop dx
        add di,[bp+${BASE}]
        mov ax,cx
        cmp bl,${PLANES}
        je bit_pixel
        cmp ax,320
        jae no_pixel
        add di,ax
        clc
        ret
    banked_pixel:
        xor di,di
        shr dx,1
        jnc even_line
        mov di,2000h
    even_line:
        mov al,80
        mul dl
        add di,ax
        mov ax,cx
        cmp bl,${TWO_COLORS}
        je bit_pixel
        cmp ax,320
        jae no_pixel
        shr ax,1
        shr ax,1
        add di,ax
        not cl
        and cl,3
        shl cl,1
        mov ah,3
        clc
        ret
    bit_pixel:
        shr ax,1
        shr ax,1
        shr ax,1
        cmp ax,[${COLUMNS}]
        jae no_pixel
        add di,ax
        not cl
        and cl,7
        mov ah,1
        clc
        ret
    no_pixel:
        stc
        ret

    write_pixel:
        call pixel
        jc pixel_done
        mov al,[bp+${AX}]
        cmp byte ptr [bp+${KIND}],${PLANES}
        ja store_pixel
        je plane_pixel
        mov bl,al
        and al,ah
        shl al,cl
        test bl,80h
        jnz mix_pixel
        shl ah,cl
        not ah
        and ah,es:[di]
        or al,ah
    store_pixel:
        mov es:[di],al
        ret
    mix_pixel:
        xor es:[di],al
    pixel_done:
        ret
    plane_pixel:
        mov bl,al
        shl ah,cl
        mov al,8
        call graphics               ; Only this bit
        mov ah,bl
        xor al,al
        call graphics
        mov ax,0f01h
        call graphics
        mov ax,3
        test bl,80h
        jz pixel_way
        mov ah,18h
    pixel_way:
        call graphics
        xchg es:[di],al
        mov ax,3
        call graphics
        mov ax,1
        call graphics
        mov ax,0ff08h
        call graphics
        xor ax,ax
        jmp graphics

    read_pixel:
        call pixel
        jc pixel_done
        mov al,es:[di]
        cmp byte ptr [bp+${KIND}],${PLANES}
        ja pixel_read
        je read_planes
        shr al,cl
        and al,ah
    pixel_read:
        mov [bp+${AX}],al
        ret
    read_planes:
        xor bl,bl
        mov ax,304h
    read_plane:
        call graphics
        mov bh,es:[di]
        shr bh,cl
        shr bh,1
        rcl bl,1
        dec ah
        jns read_plane
        mov ax,4
        call graphics
        mov al,bl
        jmp pixel_read

    ; ---- Colors ----
    palette:                        ; AH=0Bh, the colors of a CGA
        mov bx,[bp+${BX}]
        or bh,bh
        jnz choose_palette
        mov al,[${COLOR_LATCH}]
        and al,0e0h
        mov ah,bl
        and ah,1fh
        or al,ah
        mov [${COLOR_LATCH}],al
        mov ah,bl
        and ah,0fh
        test ah,8
        jz background_known
        add ah,8                    ; Intensity is bit 4 of a color.
    background_known:
        xor al,al
        call attribute
        and bl,10h
        mov bh,0efh
        jmp change_colors
    choose_palette:
        and byte ptr [${COLOR_LATCH}],0dfh
        and bl,1
        jz palette_known
        or byte ptr [${COLOR_LATCH}],20h
    palette_known:
        mov bh,0feh
    change_colors:                  ; The other three colors keep the bits of BH and get those of BL.
        mov al,1
    change_color:
        call read_attribute
        and ah,bh
        or ah,bl
        call attribute
        inc al
        cmp al,4
        jb change_color
        jmp show_picture

    colors:                         ; AH=10h
        cmp al,1bh
        ja colors_done
        mov bl,al
        xor bh,bh
        shl bx,1
        mov si,cs:[bx+color_functions]
        mov bx,[bp+${BX}]
        mov es,[bp+${ES}]
        jmp si
    color_functions:
        dw offset set_color, offset set_border, offset set_colors, offset set_blink
        dw offset colors_done, offset colors_done, offset colors_done, offset get_color
        dw offset get_border, offset get_colors, offset colors_done, offset colors_done
        dw offset colors_done, offset colors_done, offset colors_done, offset colors_done
        dw offset set_dac, offset colors_done, offset set_dacs, offset set_dac_page
        dw offset colors_done, offset get_dac, offset colors_done, offset get_dacs
        dw offset set_mask, offset get_mask, offset get_dac_page, offset gray_dacs
    colors_done:
        ret
    set_border:
        mov bl,11h
    set_color:
        cmp bl,14h
        ja colors_done
        mov ax,bx
        call attribute
        jmp show_picture
    set_colors:
        mov di,dx
        xor al,al
    set_next_color:
        mov ah,es:[di]
        inc di
        call attribute
        inc al
        cmp al,16
        jb set_next_color
        mov al,11h
        mov ah,es:[di]
        call attribute
        jmp show_picture
    set_blink:
        mov al,10h
        call read_attribute
        and ah,0f7h
        and byte ptr [${MODE_LATCH}],0dfh
        test bl,1
        jz blink_known
        or ah,8
        or byte ptr [${MODE_LATCH}],20h
    blink_known:
        call attribute
        jmp show_picture
    get_border:
        mov bl,11h
    get_color:
        cmp bl,14h
        ja colors_done
        mov al,bl
        call read_attribute
        mov [bp+${BX + 1}],ah
        jmp show_picture
    get_colors:
        mov di,dx
        xor al,al
    get_next_color:
        call read_attribute
        mov es:[di],ah
        inc di
        inc al
        cmp al,16
        jb get_next_color
        mov al,11h
        call read_attribute
        mov es:[di],ah
        jmp show_picture
    set_dac:                        ; Red is in DH, green in CH and blue in CL.
        mov ah,dh
        mov dx,3c8h
        mov al,bl
        out dx,al
        inc dx
        mov al,ah
        out dx,al
        mov al,ch
        out dx,al
        mov al,cl
        out dx,al
        ret
    get_dac:
        mov dx,3c7h
        mov al,bl
        out dx,al
        mov dl,0c9h
        in al,dx
        mov [bp+${DX + 1}],al
        in al,dx
        mov ah,al
        in al,dx
        mov [bp+${CX}],ax
        ret
    set_dacs:                       ; CX colors from BX on, at ES:DX
        mov di,dx
        mov dx,3c8h
        mov al,bl
        out dx,al
        inc dx
        call three_bytes
        jcxz dacs_done
    set_next_dac:
        mov al,es:[di]
        inc di
        out dx,al
        loop set_next_dac
    dacs_done:
        ret
    get_dacs:
        mov di,dx
        mov dx,3c7h
        mov al,bl
        out dx,al
        mov dl,0c9h
        call three_bytes
        jcxz dacs_done
    get_next_dac:
        in al,dx
        stosb
        loop get_next_dac
        ret
    three_bytes:
        mov ax,cx
        shl cx,1
        add cx,ax
        ret
    set_dac_page:
        mov al,10h
        call read_attribute
        or bl,bl
        jnz set_dac_number
        and ah,7fh
        test bh,1
        jz dac_split_known
        or ah,80h
    dac_split_known:
        call attribute
        jmp show_picture
    set_dac_number:                 ; 16 pages of 16 colors or 4 of 64
        test ah,80h
        jnz dac_number_known
        shl bh,1
        shl bh,1
    dac_number_known:
        mov ah,bh
        and ah,0fh
        mov al,14h
        call attribute
        jmp show_picture
    get_dac_page:
        mov al,14h
        call read_attribute
        mov bh,ah
        mov al,10h
        call read_attribute
        mov bl,1
        test ah,80h
        jnz dac_page_known
        dec bl
        shr bh,1
        shr bh,1
    dac_page_known:
        mov [bp+${BX}],bx
        jmp show_picture
    set_mask:
        mov dx,3c6h
        mov al,bl
        out dx,al
        ret
    get_mask:
        mov dx,3c6h
        in al,dx
        mov [bp+${BX}],al
        ret
    gray_dacs:
        jcxz dacs_done
    sum_grays:                      ; CX colors from BL on: 30% red, 59% green and 11% blue
        push si
    sum_gray:
        mov dx,3c7h
        mov al,bl
        out dx,al
        mov dl,0c9h
        in al,dx
        mov ah,77
        mul ah
        mov si,ax
        in al,dx
        mov ah,151
        mul ah
        add si,ax
        in al,dx
        mov ah,28
        mul ah
        add ax,si
        add ax,80h
        dec dx
        mov al,bl
        out dx,al
        inc dx
        mov al,ah
        out dx,al
        out dx,al
        out dx,al
        inc bl
        loop sum_gray
        pop si
        ret

    ; ---- Fonts ----
    fonts:                          ; AH=11h
        mov bx,[bp+${BX}]
        cmp al,30h
        je font_information
        cmp al,20h
        jae graphics_fonts
        push ax
        and al,0efh
        cmp al,3
        jb load_font
        je select_blocks
        cmp al,4
        jne no_font
    load_font:
        or al,al
        jz load_own_font
        mov bh,14
        cmp al,2
        jb rom_height_known
        mov bh,8
        je rom_height_known
        mov bh,16
    rom_height_known:
        call load_rom_font
        jmp font_loaded
    load_own_font:
        mov es,[bp+${ES}]
        mov si,[bp+${BP}]
        call load_glyphs
    font_loaded:
        pop ax
        test al,10h
        jnz use_height
        ret
    select_blocks:
        mov ax,100h
        call sequencer
        mov ah,bl
        mov al,3
        call sequencer
        mov ax,300h
        call sequencer
    no_font:
        pop ax
        ret

    ; Text of characters with BH lines. The number of rows follows from the lines of the picture.
    use_height:
        cmp byte ptr [bp+${KIND}],${TEXT}
        jne height_used
        mov dx,3d4h
        mov al,9
        out dx,al
        inc dx
        in al,dx
        and al,0e0h
        mov ah,bh
        dec ah
        and ah,1fh
        or al,ah
        out dx,al
        mov al,bh
        xor ah,ah
        mov [${HEIGHT}],ax
        call shown_lines
        inc ax
        div bh
        dec al
        mov [${LAST_ROW}],al
        inc al
        mul byte ptr [${COLUMNS}]
        shl ax,1
        add ax,7ffh
        and ax,0f800h
        mov [${PAGE_BYTES}],ax
        jmp show_shape
    height_used:
        ret

    shown_lines:                    ; AX is the last line of the picture. Lines shown twice count once.
        push dx
        mov dx,3d4h
        mov al,7
        out dx,al
        inc dx
        in al,dx
        xor ah,ah
        test al,2
        jz ninth_bit_known
        inc ah
    ninth_bit_known:
        test al,40h
        jz tenth_bit_known
        or ah,2
    tenth_bit_known:
        dec dx
        mov al,12h
        out dx,al
        inc dx
        in al,dx
        push ax
        dec dx
        mov al,9
        out dx,al
        inc dx
        in al,dx
        test al,80h
        pop ax
        jz lines_known
        shr ax,1
    lines_known:
        pop dx
        ret

    load_rom_font:                  ; All glyphs of height BH to block BL
        push ax
        push cx
        push dx
        push si
        push es
        call rom_font
        mov si,ax
        mov ax,cs
        mov es,ax
        mov cx,256
        xor dx,dx
        call load_glyphs
        pop es
        pop si
        pop dx
        pop cx
        pop ax
        ret

    ; CX glyphs of BH lines at ES:SI become the characters from DX on of block BL.
    load_glyphs:
        push ds
        push es
        push cx
        push di
        mov ax,100h
        call sequencer
        mov ax,402h                 ; Plane 2 alone, one byte after the other
        call sequencer
        mov ax,704h
        call sequencer
        mov ax,300h
        call sequencer
        mov ax,204h
        call graphics
        mov ax,5
        call graphics
        mov ax,406h
        call graphics
        push cx
        mov ah,bl
        and ah,3
        mov cl,6
        shl ah,cl
        mov al,bl
        and al,4
        mov cl,3
        shl al,cl
        or ah,al
        xor al,al
        mov di,dx
        mov cl,5
        shl di,cl
        add di,ax
        pop cx
        push es
        pop ds
        mov ax,0a000h
        mov es,ax
        jcxz glyphs_loaded
    load_glyph:
        push cx
        push di
        mov cl,bh
        xor ch,ch
        rep movsb
        pop di
        pop cx
        add di,32
        loop load_glyph
    glyphs_loaded:
        mov ax,100h
        call sequencer
        mov ax,302h
        call sequencer
        mov ax,304h
        call sequencer
        mov ax,300h
        call sequencer
        mov ax,4
        call graphics
        mov ax,1005h
        call graphics
        mov ax,0e06h
        call graphics
        pop di
        pop cx
        pop es
        pop ds
        ret

    ; Glyphs for the graphics modes: INT 1Fh for the upper ones of a CGA mode, INT 43h for the others.
    graphics_fonts:
        cmp al,24h
        ja height_used
        mov si,[bp+${BP}]
        mov dx,[bp+${ES}]
        xor di,di
        mov es,di
        cmp al,21h
        jae character_font
        mov es:[7ch],si
        mov es:[7eh],dx
        ret
    character_font:
        je character_font_known
        mov dx,cs
        mov cx,14
        cmp al,23h
        jb rom_characters
        mov cx,8
        je rom_characters
        mov cx,16
    rom_characters:
        mov bh,cl
        call rom_font
        mov si,ax
    character_font_known:
        mov es:[10ch],si
        mov es:[10eh],dx
        mov [${HEIGHT}],cx
        mov al,[bp+${DX}]           ; The caller's number of rows, or 14, 25 or 43
        cmp bl,3
        ja height_used
        or bl,bl
        jz graphics_rows_known
        mov al,14
        cmp bl,2
        jb graphics_rows_known
        mov al,25
        je graphics_rows_known
        mov al,43
    graphics_rows_known:
        dec al
        mov [${LAST_ROW}],al
        ret

    font_information:
        mov ax,[${HEIGHT}]
        mov [bp+${CX}],ax
        mov al,[${LAST_ROW}]
        mov [bp+${DX}],al
        mov bl,bh
        cmp bl,7
        ja height_used
        xor bh,bh
        xor ax,ax
        mov es,ax
        cmp bl,1
        ja rom_information
        mov bx,7ch
        jb font_vector
        mov bx,10ch
    font_vector:
        mov ax,es:[bx]
        mov dx,es:[bx+2]
        jmp font_place_known
    rom_information:
        shl bx,1
        mov ax,cs:[bx+font_places-4]
        mov dx,cs
    font_place_known:
        mov [bp+${BP}],ax
        mov [bp+${ES}],dx
        ret
    font_places:                    ; The tables for cells of 9 dots are those of 8.
        dw ${WIRED_VGA_FONTS[14]}, ${WIRED_VGA_FONTS[8]}, ${WIRED_VGA_FONTS[8] + 128 * 8}
        dw ${WIRED_VGA_FONTS[14]}, ${WIRED_VGA_FONTS[16]}, ${WIRED_VGA_FONTS[16]}

    ; ---- What the card can do ----
    alternates:                     ; AH=12h
        mov bl,[bp+${BX}]
        cmp bl,10h
        je memory_information
        mov ah,al
        cmp bl,30h
        je scan_lines
        cmp ah,1
        ja height_used
        cmp bl,31h
        je default_palettes
        cmp bl,32h
        je memory_access
        cmp bl,33h
        je gray_palettes
        cmp bl,34h
        je cursor_scaling
        cmp bl,36h
        jne height_used
        mov al,1                    ; The picture is off if AL is 1.
        mov cl,5
        mov dx,3c4h
        jmp switch_bit
    default_palettes:
        mov al,0f7h
        mov cl,3
        jmp mode_option
    gray_palettes:
        xor ah,1
        mov al,0fdh
        mov cl,1
    mode_option:
        and [${MODE_OPTIONS}],al
        shl ah,cl
        or [${MODE_OPTIONS}],ah
        jmp alternate_done
    cursor_scaling:
        and byte ptr [${CONTROL}],0feh
        or [${CONTROL}],ah
        jmp alternate_done
    memory_access:
        xor ah,1
        shl ah,1
        mov dx,3cch
        in al,dx
        and al,0fdh
        or al,ah
        mov dl,0c2h
        out dx,al
        jmp alternate_done
    switch_bit:
        out dx,al
        inc dx
        in al,dx
        and al,0dfh
        shl ah,cl
        or al,ah
        out dx,al
        jmp alternate_done
    scan_lines:                     ; The next text mode has 200, 350 or 400 lines.
        cmp al,2
        ja height_used
        mov ax,910h
        je lines_kept
        mov al,0
        cmp byte ptr [bp+${AX}],1
        je lines_kept
        mov ax,880h
    lines_kept:
        and byte ptr [${MODE_OPTIONS}],6fh
        or [${MODE_OPTIONS}],al
        and byte ptr [${SWITCHES}],0f0h
        or [${SWITCHES}],ah
    alternate_done:
        mov byte ptr [bp+${AX}],12h
        ret
    memory_information:             ; A color monitor, 256 KiB and the switches
        mov word ptr [bp+${BX}],3
        mov al,[${SWITCHES}]
        and ax,0fh
        mov [bp+${CX}],ax
        ret

    display_code:                   ; AH=1Ah
        cmp al,1
        ja height_used
        mov bx,[bp+${BX}]
        jb read_display_code
        mov [${DISPLAY_CODE}],bl
        jmp display_code_done
    read_display_code:
        mov bl,[${DISPLAY_CODE}]
        xor bh,bh
        mov [bp+${BX}],bx
    display_code_done:
        mov [bp+${AX}],ah
        ret

    functionality:                  ; AH=1Bh
        cmp word ptr [bp+${BX}],0
        jne height_used
        mov es,[bp+${ES}]
        mov di,[bp+${DI}]
        mov ax,offset supported
        stosw
        mov ax,cs
        stosw
        mov si,${MODE}
        mov cx,30
        rep movsb
        mov si,${LAST_ROW}
        mov cx,3
        rep movsb
        mov al,[${DISPLAY_CODE}]
        xor ah,ah
        stosw
        mov si,[bp+${RECORD}]
        mov ax,cs:[si+${COLORS_AT}]
        stosw
        mov al,cs:[si+${PAGE_MASK_AT}]
        inc al
        stosb
        call shown_lines
        mov bx,ax
        mov al,1
        cmp bx,349
        je lines_code_known
        inc al
        cmp bx,399
        je lines_code_known
        inc al
        cmp bx,479
        je lines_code_known
        xor al,al                   ; 200
    lines_code_known:
        stosb
        mov dx,3c4h
        mov al,3
        out dx,al
        inc dx
        in al,dx
        mov bl,al                   ; Block of attribute bit 3 = 0 is in bits 0, 1 and 4.
        and al,3
        test bl,10h
        jz primary_known
        or al,4
    primary_known:
        stosb
        mov al,bl
        shr al,1
        shr al,1
        and al,3
        test bl,20h
        jz secondary_known
        or al,4
    secondary_known:
        stosb
        mov al,10h
        call read_attribute
        call show_picture
        mov bl,1
        test byte ptr [${MODE_OPTIONS}],2
        jz summing_known
        or bl,2
    summing_known:
        test byte ptr [${MODE_OPTIONS}],8
        jz loading_known
        or bl,8
    loading_known:
        test byte ptr [${CONTROL}],1
        jnz scaling_known
        or bl,10h
    scaling_known:
        test ah,8
        jz blinking_known
        or bl,20h
    blinking_known:
        mov al,bl
        stosb
        xor ax,ax
        stosb
        stosw
        mov al,3                    ; 256 KiB
        stosb
        xor al,al
        stosb
        mov al,4                    ; A color monitor
        stosb
        xor ax,ax
        mov cx,6
        rep stosw
        mov byte ptr [bp+${AX}],1bh
        ret

    card_state:                     ; AH=1Ch
        test cx,0fff8h
        jnz nothing
        cmp al,2
        ja nothing
        mov byte ptr [bp+${AX}],1ch
        mov bx,cx
        mov es,[bp+${ES}]
        mov di,[bp+${BX}]
        mov si,di
        cmp al,1
        je save_state
        ja restore_state
        mov ax,63
        test bl,1
        jz size_of_data
        add ax,${SAVED_REGISTERS}
    size_of_data:
        test bl,2
        jz size_of_colors
        add ax,${SAVED_DATA}
    size_of_colors:
        test bl,4
        jz size_known
        add ax,${SAVED_COLORS}
    size_known:
        mov cl,6
        shr ax,cl
        mov [bp+${BX}],ax
        ret

    save_state:
        test bl,1
        jz save_data
        mov dl,0c4h
        call save_port
        mov dl,0ceh
        call save_port
        mov dl,0d4h
        call save_port
        mov dl,0cch
        call save_port
        mov dl,0cah
        call save_port
        mov dl,0dah
        in al,dx
        mov dl,0c0h
        call save_port
        mov ah,1                    ; The sequencer's reset comes last.
        mov cx,4
        mov dl,0c4h
        call save_registers
        xor ah,ah
        inc cx
        call save_registers
        xor ah,ah
        mov cx,25
        mov dl,0d4h
        call save_registers
        xor ah,ah
        mov cx,9
        mov dl,0ceh
        call save_registers
        xor al,al
        mov cx,21
    save_attribute:
        call read_attribute
        mov es:[di],ah
        inc di
        inc al
        loop save_attribute
        call restore_indexes
    save_data:
        test bl,2
        jz save_colors
        mov si,offset saved_places
        push ds
        xor ax,ax
        mov ds,ax
    save_place:
        push si
        mov cx,cs:[si+2]
        mov si,cs:[si]
        rep movsb
        pop si
        add si,4
        cmp si,offset saved_places_end
        jb save_place
        pop ds
    save_colors:
        test bl,4
        jz state_done
        mov dl,0c7h
        call save_port
        inc dx
        call save_port
        mov ah,al
        mov dl,0c6h
        call save_port
        inc dx
        xor al,al
        out dx,al
        mov dl,0c9h
        mov cx,768
    save_color:
        call save_port
        loop save_color
        dec dx
        mov al,ah
        out dx,al
        mov al,14h
        call read_attribute
        mov es:[di],ah
        jmp show_picture
    state_done:
        ret
    save_port:
        mov dh,3
        in al,dx
        stosb
        ret
    save_registers:                 ; CX registers from AH on, of the index at DX
        mov dh,3
    save_register:
        mov al,ah
        out dx,al
        inc dx
        in al,dx
        stosb
        dec dx
        inc ah
        loop save_register
        ret

    restore_state:
        test bl,1
        jz restore_data
        add si,3
        mov dl,0c2h
        call restore_port
        mov dl,0dah
        call restore_port
        inc si
        mov ax,100h
        call sequencer              ; Holds it in reset.
        mov ah,1
        mov cx,4
        mov dl,0c4h
        call restore_registers
        xor ah,ah
        inc cx
        call restore_registers
        mov dl,0d4h
        mov ax,11h                  ; Unlocks the first registers.
        out dx,al
        inc dx
        mov al,ah
        out dx,al
        dec dx
        mov cx,25
        call restore_registers
        xor ah,ah
        mov cx,9
        mov dl,0ceh
        call restore_registers
        xor al,al
        mov cx,21
    restore_attribute:
        mov ah,es:[si]
        inc si
        call attribute
        inc al
        loop restore_attribute
        push si
        call restore_indexes
        pop si
    restore_data:
        test bl,2
        jz restore_colors
        push ds
        push es
        push bx
        push es
        pop ds
        xor ax,ax
        mov es,ax
        mov bx,offset saved_places
    restore_place:
        mov di,cs:[bx]
        mov cx,cs:[bx+2]
        rep movsb
        add bx,4
        cmp bx,offset saved_places_end
        jb restore_place
        pop bx
        pop es
        pop ds
    restore_colors:
        test bl,4
        jz state_done
        mov ah,es:[si+1]
        add si,2
        mov dl,0c6h
        call restore_port
        mov dl,0c8h
        xor al,al
        out dx,al
        inc dx
        mov cx,768
    restore_color:
        call restore_port
        loop restore_color
        dec dx
        mov al,ah
        out dx,al
        mov ah,es:[si]
        mov al,14h
        call attribute
        jmp show_picture
    restore_port:
        mov dh,3
        mov al,es:[si]
        inc si
        out dx,al
        ret
    restore_registers:
        mov dh,3
    restore_register:
        mov al,ah
        out dx,al
        inc dx
        call restore_port
        dec dx
        inc ah
        loop restore_register
        ret
    restore_indexes:                ; From the first bytes of the caller's area
        mov si,[bp+${BX}]
        mov dl,0c4h
        call restore_port
        mov dl,0ceh
        call restore_port
        mov dl,0d4h
        call restore_port
        mov dl,0dah
        in al,dx
        mov al,es:[si+2]
        mov dl,0c0h
        out dx,al
        ret
    saved_places:
        ${SAVED_PLACES.map(place => `dw ${place.join(',')}`).join('\n        ')}
    saved_places_end:

    supported:
        ${bytes([0x7f, 0xe0, 0x0f, 0, 0, 0, 0, 0x07, 8, 2, 0xff, 0x0e, 0, 0, 0, 0])}
    mode_latches:
        ${bytes(MODE_LATCHES)}
    records:
        ${Array.from({length: LAST_MODE + 1}, (_, number) => {
            const mode = MODES.find(({modes}) => modes.includes(number));
            return mode ? `dw offset record_${mode.modes.at(-1)}` : 'dw 0';
        }).join('\n        ')}
    ${MODES.map(mode => `record_${mode.modes.at(-1)}:
        ${bytes(recordOf(mode))}`).join('\n    ')}
    ega_dac:
        ${bytes(EGA_DAC)}
    cga_dac:
        ${bytes(CGA_DAC)}
    vga_dac:
        ${bytes(DEFAULT_DAC)}
    `, WIRED_VGA_SETUP_ENTRY, {longJumps: true});
}
