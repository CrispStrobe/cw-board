import {assembleRaw} from '../i8086-asm.js';
import {buildFont} from '../i8086-cga.js';

/** Far-called by the bootstrap, once the text service works. */
export const WIRED_CGA_SETUP_ENTRY = 0x3300;
/** Where programs expect the first 128 glyphs of 8x8 pixels. The others are ahead of them. */
export const WIRED_CGA_FONT = 0xfa6e;
const GLYPH_BYTES = 8;
const HIGH_FONT = WIRED_CGA_FONT - 128 * GLYPH_BYTES;

// Offsets in the BIOS data area at segment 40h.
const MODE = 0x49, COLUMNS = 0x4a, PAGE_BYTES = 0x4c, PAGE_START = 0x4e, CURSOR = 0x50, SHAPE = 0x60, PAGE = 0x62;
const CRTC_BASE = 0x63, MODE_LATCH = 0x65, COLOR_LATCH = 0x66, LAST_ROW = 0x84, CONTROL = 0x87;
// Words of the frame which every service saves.
const AX = 0, ES = 2, BP = 6, DX = 12, CX = 14, BX = 16;

const bytes = values => `db ${values.map(value => `0${value.toString(16)}h`).join(',')}`;

/** Glyphs 0 to 255 as the BIOS keeps them, with the leftmost pixel in bit 7. */
export function createWiredCGAFont() {
    const reverse = value => Array.from({length: 8}, (_, bit) => ((value >> bit) & 1) << (7 - bit)).reduce((a, b) => a | b);
    const rows = Uint8Array.from(buildFont(8, GLYPH_BYTES), reverse);
    // The shared font has a frame for 00h and a sign for FFh, which are blank on a PC.
    for (const code of [0x00, 0xff]) rows.fill(0, code * GLYPH_BYTES, (code + 1) * GLYPH_BYTES);
    return {low: rows.slice(0, 128 * GLYPH_BYTES), high: rows.slice(128 * GLYPH_BYTES), highBase: HIGH_FONT};
}

/**
 * INT 10h for the wired CGA. `next` keeps the 80-column text modes, with their copy on COM1. This
 * part sets the card's registers for them, and has modes 0, 1, 4, 5 and 6 to itself.
 */
export function assembleWiredCGA(next) {
    return assembleRaw(`
        push ds
        push ax
        xor ax,ax
        mov ds,ax
        mov ax,offset services
        mov [40h],ax
        mov ax,0f000h
        mov [42h],ax
        mov [7eh],ax
        mov ax,${HIGH_FONT}
        mov [7ch],ax                ; INT 1Fh points to the upper glyphs.
        and byte ptr [410h],0cfh
        or byte ptr [410h],20h      ; The equipment word shows a color adapter with 80 columns.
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
        mov si,40h
        mov ds,si
        mov si,0b800h
        mov es,si
        cmp ah,0
        je set_mode
        cmp ah,0bh
        jne not_palette
        call palette
        jmp finish
    not_palette:
        mov bl,[${MODE}]
        and bl,0feh
        cmp bl,2
        jne own_mode
        call text_service
        cmp ah,1
        je shape_80
        cmp ah,2
        je cursor_80
        cmp ah,0eh
        je cursor_80
        cmp ah,13h
        jne finish
    cursor_80:
        call show_cursor
        jmp finish
    shape_80:
        call show_shape
    finish:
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

    ; The 80-column service gets the caller's registers. Its answers go into the frame, and AH keeps
    ; the function.
    text_service:
        mov ax,[bp+${AX}]
        push ax
        push bp
        push ds
        push es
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
        pop es
        pop ds
        pop bp
        pop ax
        ret

    own_mode:
        cmp ah,13h
        ja finish
        mov bl,ah
        xor bh,bh
        shl bx,1
        mov dx,[bp+${DX}]
        mov cx,[bp+${CX}]
        call word ptr cs:[bx+functions]
        jmp finish
    functions:
        dw offset nothing, offset set_shape, offset set_cursor, offset read_cursor
        dw offset light_pen, offset nothing, offset window, offset window
        dw offset read_character, offset write_characters, offset write_characters, offset nothing
        dw offset write_pixel, offset read_pixel, offset teletype, offset read_mode
        dw offset nothing, offset nothing, offset nothing, offset write_string
    nothing:
        ret

    ; ---- Modes ----
    set_mode:
        mov bl,al
        and bl,7fh
        cmp bl,6
        ja finish
        xor bh,bh
        mov dx,3d8h
        mov al,cs:[bx+mode_values]
        and al,0f7h                 ; No picture while the timing changes
        out dx,al
        mov si,offset wide_timing
        cmp bl,2
        jb narrow_timing
        cmp bl,4
        jb timing_known
        mov si,offset graphics_timing
        jmp timing_known
    narrow_timing:
        mov si,offset text_timing
    timing_known:
        mov dl,0d4h
        xor ah,ah
    next_timing:
        mov al,ah
        out dx,al
        inc dx
        mov al,cs:[si]
        out dx,al
        dec dx
        inc si
        inc ah
        cmp ah,16
        jb next_timing
        mov word ptr [${CRTC_BASE}],dx
        mov al,[bp+${AX}]
        test al,80h
        jnz memory_ready
        xor ax,ax
        cmp bl,4
        jae clear_memory
        mov ax,0720h
    clear_memory:
        xor di,di
        mov cx,2000h
        rep stosw
    memory_ready:
        mov al,bl
        and al,0feh
        cmp al,2
        je wide_text
        mov [${MODE}],bl
        mov al,cs:[bx+mode_columns]
        xor ah,ah
        mov [${COLUMNS}],ax
        mov ax,4000h
        cmp bl,4
        jae page_size_known
        mov ax,800h
    page_size_known:
        mov [${PAGE_BYTES}],ax
        xor ax,ax
        mov [${PAGE_START}],ax
        mov [${PAGE}],al
        mov si,${CURSOR}
        mov cx,8
    clear_cursors:
        mov [si],ax
        inc si
        inc si
        loop clear_cursors
        mov word ptr [${SHAPE}],0607h
        mov byte ptr [${LAST_ROW}],24
        mov al,[bp+${AX}]
        and al,80h
        mov [${CONTROL}],al
        mov al,30h
        cmp bl,6
        jne mode_answer
        mov al,3fh
    mode_answer:
        mov [bp+${AX}],al
        jmp enable_picture
    wide_text:
        push bx
        call text_service
        pop bx
        and byte ptr [${CONTROL}],80h
    enable_picture:
        mov al,30h
        cmp bl,6
        jne color_known
        mov al,3fh
    color_known:
        call set_color
        mov al,cs:[bx+mode_values]
        mov [${MODE_LATCH}],al
        mov dx,3d8h
        out dx,al
        jmp finish

    mode_values:
        ${bytes([0x2c, 0x28, 0x2d, 0x29, 0x2a, 0x2e, 0x1e])}
    mode_columns:
        ${bytes([40, 40, 80, 80, 40, 40, 80])}
    text_timing:
        ${bytes([0x38, 0x28, 0x2d, 0x0a, 0x1f, 0x06, 0x19, 0x1c, 0x02, 0x07, 0x06, 0x07, 0, 0, 0, 0])}
    wide_timing:
        ${bytes([0x71, 0x50, 0x5a, 0x0a, 0x1f, 0x06, 0x19, 0x1c, 0x02, 0x07, 0x06, 0x07, 0, 0, 0, 0])}
    graphics_timing:
        ${bytes([0x38, 0x28, 0x2d, 0x0a, 0x7f, 0x06, 0x64, 0x70, 0x02, 0x01, 0x06, 0x07, 0, 0, 0, 0])}

    read_mode:
        mov al,[${CONTROL}]
        and al,80h
        or al,[${MODE}]
        mov ah,[${COLUMNS}]
        mov [bp+${AX}],ax
        mov al,[${PAGE}]
        mov [bp+${BX + 1}],al
        ret

    palette:
        mov bx,[bp+${BX}]
        mov al,[${COLOR_LATCH}]
        cmp bh,0
        jne choose_palette
        and al,0e0h
        and bl,1fh
        or al,bl
        jmp set_color
    choose_palette:
        and al,0dfh
        test bl,1
        jz set_color
        or al,20h
    set_color:
        mov [${COLOR_LATCH}],al
        mov dx,3d9h
        out dx,al
        ret

    ; ---- Cursor ----
    light_pen:
        mov byte ptr [bp+${AX + 1}],0
        ret

    set_shape:
        mov [${SHAPE}],cx
    show_shape:
        mov cx,[${SHAPE}]
        mov ah,10
        jmp crtc_word

    read_cursor:
        mov ax,[${SHAPE}]
        mov [bp+${CX}],ax
        mov ax,[${CURSOR}]
        mov [bp+${DX}],ax
        ret

    set_cursor:
        mov [${CURSOR}],dx
    show_cursor:
        test byte ptr [${MODE_LATCH}],2
        jnz cursor_hidden
        mov dx,[${CURSOR}]
        mov al,[${COLUMNS}]
        mul dh
        xor dh,dh
        add ax,dx
        mov cx,ax
        mov ah,14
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
    cursor_hidden:
        ret

    ; ---- Characters ----
    ; DI is the place of row DH, column DL. A row of characters takes 80 bytes of text or 4 lines of
    ; 80 bytes in each bank.
    place:
        push ax
        push dx
        mov al,80
        cmp byte ptr [${MODE}],4
        jb row_bytes_known
        mov al,160
    row_bytes_known:
        mul dh
        cmp byte ptr [${MODE}],4
        jb row_known
        shl ax,1
    row_known:
        xor dh,dh
        cmp byte ptr [${MODE}],6
        je column_known
        shl dx,1
    column_known:
        add ax,dx
        mov di,ax
        pop dx
        pop ax
        ret

    ; SI steps through the 8 lines of a glyph, DI through those of its cell.
    next_line:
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
        cmp byte ptr [${MODE}],4
        jae draw_glyph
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
        mov cx,8
    glyph_line:
        lodsb
        push ds
        push ax
        mov ax,40h
        mov ds,ax
        pop ax
        cmp byte ptr [${MODE}],6
        pop ds
        jne color_line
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
    line_drawn:
        call next_line
        loop glyph_line
        pop ds
        jmp drawn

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

    ; DS:SI is the glyph of AL.
    glyph:
        push ax
        xor ah,ah
        test al,80h
        jnz upper_glyph
        mov si,${WIRED_CGA_FONT}
        shl ax,1
        shl ax,1
        shl ax,1
        add si,ax
        mov ax,cs
        mov ds,ax
        pop ax
        ret
    upper_glyph:
        and al,7fh
        shl ax,1
        shl ax,1
        shl ax,1
        push bx
        xor bx,bx
        mov ds,bx
        lds si,[7ch]
        pop bx
        add si,ax
        pop ax
        ret

    write_characters:
        mov al,[bp+${AX}]
        xor ah,ah
        cmp byte ptr [bp+${AX + 1}],9
        jne write_ready
        inc ah
    write_ready:
        mov bl,[bp+${BX}]
        mov dx,[${CURSOR}]
        jcxz written
    write_next:
        cmp dh,24
        ja written
        call draw
        inc dl
        cmp dl,[${COLUMNS}]
        jb write_more
        mov dl,0
        inc dh
    write_more:
        loop write_next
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
        mov dx,[${CURSOR}]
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
        cmp dh,24
        jbe typed
        mov dh,24
        push ax
        push bx
        push cx
        push dx
        mov ax,0601h
        mov bh,7
        cmp byte ptr [${MODE}],4
        jb scroll_line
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
        mov [${CURSOR}],dx
        ret

    write_string:
        mov ax,[${CURSOR}]
        push ax
        mov [${CURSOR}],dx
        mov si,[bp+${BP}]
        jcxz string_done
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
        loop string_next
    string_done:
        pop ax
        test byte ptr [bp+${AX}],1
        jnz string_cursor
        mov [${CURSOR}],ax
    string_cursor:
        jmp show_cursor

    read_character:
        mov dx,[${CURSOR}]
        call place
        cmp byte ptr [${MODE}],4
        jae read_glyph
        mov ax,es:[di]
        mov [bp+${AX}],ax
        ret
    ; Collect the 8 lines on the stack and look for them in both fonts.
    read_glyph:
        push bp
        sub sp,8
        mov bp,sp
        xor si,si
    collect_line:
        cmp byte ptr [${MODE}],6
        je collect_bits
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
        jmp keep_line
    collect_bits:
        mov al,es:[di]
    keep_line:
        mov [bp+si],al
        call next_line
        inc si
        cmp si,8
        jb collect_line
        push ds
        push es
        mov ax,ss
        mov es,ax
        xor al,al
    try_glyph:
        call glyph
        mov di,bp
        mov cx,4
        repe cmpsw
        je glyph_found
        inc al
        jnz try_glyph
    glyph_found:
        pop es
        pop ds
        add sp,8
        pop bp
        mov [bp+${AX}],al
        ret

    ; ---- Windows ----
    window:
        mov ax,[bp+${AX}]
        mov bh,[bp+${BX + 1}]
        cmp dh,24
        jbe window_rows
        mov dh,24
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
        jmp clear_window            ; Rows CH to DH are free now.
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
    clear_window:
        call clear_row
        inc ch
        cmp ch,dh
        jbe clear_window
        ret

    ; Bytes of a line from column CL to DL, in CX, and 1 or 8 lines in AH.
    row_shape:
        mov al,dl
        sub al,cl
        inc al
        cmp byte ptr [${MODE}],6
        je shape_width
        shl al,1
    shape_width:
        mov cl,al
        xor ch,ch
        mov ah,1
        cmp byte ptr [${MODE}],4
        jb shape_lines
        mov ah,8
    shape_lines:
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
        dec ah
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
        cmp byte ptr [${MODE}],4
        jb clear_text
    clear_line:
        push cx
        push di
        mov al,bh
        rep stosb
        pop di
        pop cx
        call next_line
        dec ah
        jnz clear_line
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

    ; ---- Pixels ----
    ; DI is the byte of column CX in line DX, CL its shift and AH its mask. Carry if there is none.
    pixel:
        cmp byte ptr [${MODE}],4
        jb no_pixel
        cmp dx,200
        jae no_pixel
        xor di,di
        shr dx,1
        jnc even_line
        mov di,2000h
    even_line:
        mov al,80
        mul dl
        add di,ax
        mov ax,cx
        cmp byte ptr [${MODE}],6
        je wide_pixel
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
    wide_pixel:
        cmp ax,640
        jae no_pixel
        shr ax,1
        shr ax,1
        shr ax,1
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
        mov bl,al
        and al,ah
        shl al,cl
        test bl,80h
        jnz mix_pixel
        shl ah,cl
        not ah
        and ah,es:[di]
        or al,ah
        mov es:[di],al
        ret
    mix_pixel:
        xor es:[di],al
    pixel_done:
        ret

    read_pixel:
        call pixel
        jc pixel_done
        mov al,es:[di]
        shr al,cl
        and al,ah
        mov [bp+${AX}],al
        ret
    `, WIRED_CGA_SETUP_ENTRY, {longJumps: true});
}

/**
 * A program for a board with only memory and the card: colored rings in mode 4, one line after
 * the other. It ends with C6h in the POST latch.
 */
export function assembleCGARings(origin) {
    return assembleRaw(`
        cld
        mov ax,cs
        mov ds,ax
        mov ax,0b800h
        mov es,ax
        mov si,offset registers
        xor bx,bx
    next_register:
        mov dx,3d4h
        mov al,bl
        out dx,al
        inc dx
        lodsb
        out dx,al
        inc bx
        cmp bx,16
        jb next_register
        xor ax,ax
        xor di,di
        mov cx,2000h
        rep stosw
        mov dx,3d9h
        mov al,30h                  ; Bright cyan, magenta and white on black
        out dx,al
        dec dx
        mov al,0ah                  ; 320 x 200 pixels, video on
        out dx,al

        xor bp,bp
        mov bx,35600                ; Square of the distance from the center, 160 and 100 away
    next_line:
        mov ax,bp
        shr ax,1
        mov cl,80
        mul cl
        test bp,1
        jz even_line
        add ax,2000h                ; Odd lines are in the second bank
    even_line:
        mov di,ax
        mov dx,bx
        mov si,-319                 ; From one square to the next
        mov cl,80
    next_byte:
        mov ch,4
    next_pixel:
        mov ah,dh
        shr ah,1
        shr ah,1
        and ah,3
        shl al,1
        shl al,1
        or al,ah
        add dx,si
        add si,2
        dec ch
        jnz next_pixel
        stosb
        dec cl
        jnz next_byte
        mov ax,bp
        add ax,ax
        sub ax,199
        add bx,ax
        inc bp
        cmp bp,200
        jb next_line
        mov al,0c6h
        out 80h,al
        hlt
    registers:
        ${bytes([0x38, 0x28, 0x2d, 0x0a, 0x7f, 0x06, 0x64, 0x70, 0x02, 0x01, 0x06, 0x07, 0, 0, 0, 0])}
    `, origin, {longJumps: true});
}
