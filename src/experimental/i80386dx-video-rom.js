import {assembleRaw} from '../i8086-asm.js';

export const WIRED_VIDEO_ENTRY = 0xd00;
export const TEXT_ROWS = 25;
export const TEXT_COLUMNS = 80;
export const WIRED_CURSOR_POSITION = 0x450;
export const WIRED_CURSOR_SHAPE = 0x460;
export const WIRED_TEXT_MODE = 0x449;
export const WIRED_TEXT_COLUMNS = 0x44a;
const WIRED_TEXT_PAGE_SIZE = 0x44c;
const WIRED_TEXT_PAGE_START = 0x44e;
const WIRED_TEXT_PAGE = 0x462;
const WIRED_TEXT_LAST_ROW = 0x484;
export const WIRED_TEXT_FONT_HEIGHT = 0x485;
const WIRED_TEXT_CONTROL = 0x487;
export const TEXT_FONT_HEIGHT = 16;
export const TEXT_CURSOR_SHAPE = 0x0607;
export const WIRED_TEXT_BASE = 0xb8000;
export const WIRED_TEXT_PAGE_BYTES = 0x1000;
export const WIRED_TEXT_BYTES = TEXT_COLUMNS * TEXT_ROWS * 2;
const TEXT_SEGMENT = WIRED_TEXT_BASE >>> 4;

const TEXT_MODE_DATA = `
        mov byte ptr [${WIRED_TEXT_MODE}],3
        mov word ptr [${WIRED_TEXT_COLUMNS}],${TEXT_COLUMNS}
        mov word ptr [${WIRED_TEXT_PAGE_SIZE}],${WIRED_TEXT_PAGE_BYTES}
        mov word ptr [${WIRED_TEXT_PAGE_START}],0
        mov word ptr [${WIRED_CURSOR_POSITION}],0
        mov word ptr [${WIRED_CURSOR_SHAPE}],${TEXT_CURSOR_SHAPE}
        mov byte ptr [${WIRED_TEXT_PAGE}],0
        mov byte ptr [${WIRED_TEXT_LAST_ROW}],${TEXT_ROWS - 1}
        mov word ptr [${WIRED_TEXT_FONT_HEIGHT}],${TEXT_FONT_HEIGHT}
`;

export function assembleWiredVideoData() {
    return assembleRaw(`${TEXT_MODE_DATA}
        mov byte ptr [${WIRED_TEXT_CONTROL}],60h
    `);
}

// Each ROM entry holds the UTF-8 bytes for one CP437 display cell.
// The first two rows use the PC text-mode glyphs for C0 positions.
export const CP437_GLYPHS = [
    ...' ☺☻♥♦♣♠•◘○◙♂♀♪♫☼',
    ...'►◄↕‼¶§▬↨↑↓→←∟↔▲▼',
    ...Array.from({length: 95}, (_, index) => String.fromCharCode(0x20 + index)),
    '⌂',
    ...'ÇüéâäàåçêëèïîìÄÅ',
    ...'ÉæÆôöòûùÿÖÜ¢£¥₧ƒ',
    ...'áíóúñÑªº¿⌐¬½¼¡«»',
    ...'░▒▓│┤╡╢╖╕╣║╗╝╜╛┐',
    ...'└┴┬├─┼╞╟╚╔╩╦╠═╬╧',
    ...'╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀',
    ...'αßΓπΣσµτΦΘΩδ∞φε∩',
    ...'≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ',
];
const GLYPH_ENTRY_BYTES = 4;
const CP437_UTF8 = new Uint8Array(CP437_GLYPHS.length * GLYPH_ENTRY_BYTES);
const encoder = new TextEncoder();
for (const [index, glyph] of CP437_GLYPHS.entries()) {
    CP437_UTF8.set(encoder.encode(glyph), index * GLYPH_ENTRY_BYTES);
}

export function assembleWiredVideo(com1Base) {
    const code = assembleRaw(`
        push ds
        push ax
        xor ax,ax
        mov ds,ax
        pop ax
        cmp ah,0
        jne check_page_selection
        jmp set_text_mode
    check_page_selection:
        cmp ax,0500h
        jne check_teletype
        jmp select_text_page
    check_teletype:
        cmp ah,0eh
        jne check_cursor_shape
        jmp teletype
    check_cursor_shape:
        cmp ah,13h
        jne check_font
        jmp write_string
    check_font:
        cmp ax,1104h
        jne check_shape_function
        ; The terminal uses the default glyphs for this fixed text mode.
        mov word ptr [${WIRED_TEXT_FONT_HEIGHT}],${TEXT_FONT_HEIGHT}
        jmp return_video
    check_shape_function:
        cmp ah,1
        je set_cursor_shape
        cmp ah,3
        je read_cursor
        cmp ah,8
        jne check_mode_query
        jmp read_cell
    check_mode_query:
        cmp ah,0fh
        jne check_cell_write
        jmp read_mode
    check_cell_write:
        cmp ah,9
        je cell_write
        cmp ah,0ah
        jne window_control
    cell_write:
        jmp write_cells

    window_control:
        push ax
        push cx
        push dx
        cmp ah,2
        je set_cursor
        jmp window_bounds
    set_cursor:
        mov [${WIRED_CURSOR_POSITION}],dx
        mov cx,dx
        call cursor
        jmp done

    read_cursor:
        mov cx,[${WIRED_CURSOR_SHAPE}]
        mov dx,[${WIRED_CURSOR_POSITION}]
        jmp return_video

    set_cursor_shape:
        mov [${WIRED_CURSOR_SHAPE}],cx
        push ax
        call mirror_cursor_shape
        pop ax
        jmp return_video

    mirror_cursor_shape:
        call csi
        mov al,'?'
        call serial_byte
        mov al,'2'
        call serial_byte
        mov al,'5'
        call serial_byte
        mov al,'h'
        test ch,60h
        jz cursor_visibility
        mov al,'l'
    cursor_visibility:
        jmp serial_byte

    read_cell:
        push es
        push di
        call text_cursor
        mov ax,es:[di]
        pop di
        pop es
        jmp return_video

    read_mode:
        mov al,[${WIRED_TEXT_CONTROL}]
        and al,80h
        mov ah,[${WIRED_TEXT_MODE}]
        or al,ah
        mov ah,[${WIRED_TEXT_COLUMNS}]
        mov bh,[${WIRED_TEXT_PAGE}]
        jmp return_video

    set_text_mode:
        push bx
        push cx
        ${TEXT_MODE_DATA}
        and al,80h
        or al,60h
        mov [${WIRED_TEXT_CONTROL}],al
        mov bh,al
        mov bl,7
        call text_attributes
        mov al,bh
        test al,80h
        jnz home_text_cursor
        push es
        push di
        call text_segment
        xor di,di
        mov cx,${WIRED_TEXT_PAGE_BYTES / 2}
        mov ax,0720h
        cld
        rep stosw
        pop di
        pop es
        call csi
        mov al,'2'
        call serial_byte
        mov al,'J'
        call serial_byte
    home_text_cursor:
        xor cx,cx
        call cursor
        mov cx,${TEXT_CURSOR_SHAPE}
        call mirror_cursor_shape
        pop cx
        pop bx
        mov ax,0030h
        jmp return_video

    select_text_page:
        mov byte ptr [${WIRED_TEXT_PAGE}],0
        mov word ptr [${WIRED_TEXT_PAGE_START}],0
        push ax
        push cx
        mov cx,[${WIRED_CURSOR_POSITION}]
        call cursor
        pop cx
        pop ax
        jmp return_video

    teletype:
        cmp al,7fh
        jb teletype_byte
        call encoded_glyph
        jmp teletype_cursor
    teletype_byte:
        call serial_byte
    teletype_cursor:
        push dx
        mov dx,[${WIRED_CURSOR_POSITION}]
        cmp al,13
        je carriage_return
        cmp al,10
        je line_feed
        cmp al,8
        je backspace
        cmp al,32
        jb store_cursor
        push es
        push di
        call text_cursor
        mov es:[di],al
        pop di
        pop es
        inc dl
        cmp dl,${TEXT_COLUMNS}
        jb store_cursor
        mov dl,0
    line_feed:
        cmp dh,${TEXT_ROWS - 1}
        jb advance_row
        push ax
        push bx
        mov al,1
        mov bh,7
        call scroll_text_page
        pop bx
        pop ax
        jmp store_cursor
    advance_row:
        inc dh
        jmp store_cursor
    carriage_return:
        mov dl,0
        jmp store_cursor
    backspace:
        cmp dl,0
        je store_cursor
        dec dl
    store_cursor:
        mov [${WIRED_CURSOR_POSITION}],dx
        pop dx
        jmp return_video

    write_string:
        or cx,cx
        jnz prepare_string
        test al,1
        jnz set_string_cursor
        jmp return_video
    set_string_cursor:
        push ax
        push cx
        push dx
        jmp set_cursor

    prepare_string:
        push ax
        push bx
        push cx
        push dx
        push es
        push si
        push di
        push bp
        push ds
        push es
        pop ds
        mov si,bp
        mov bp,ax
        call text_segment
        cld
        call save_terminal
        call position_string
        call read_string_cell
        jmp string_attributes
    next_string_cell:
        call read_string_cell
        cmp bl,bh
        je handle_string_cell
    string_attributes:
        mov bh,bl
        push ax
        call text_attributes
        pop ax
    handle_string_cell:
        cmp al,7
        je string_bell
        cmp al,8
        je string_backspace
        cmp al,10
        je string_line_feed
        cmp al,13
        je string_carriage_return
        mov ah,bl
        mov es:[di],ax
        call write_glyph
        inc di
        inc di
        inc dl
        cmp dl,${TEXT_COLUMNS}
        jb string_cell_done
        mov dl,0
    string_line_feed:
        cmp dh,${TEXT_ROWS - 1}
        jb advance_string_row
        call scroll_string_page
        jmp reposition_string
    advance_string_row:
        inc dh
        jmp reposition_string
    string_carriage_return:
        mov dl,0
        jmp reposition_string
    string_backspace:
        cmp dl,0
        je string_cell_done
        dec dl
    reposition_string:
        call position_string
        jmp string_cell_done
    string_bell:
        call serial_byte
    string_cell_done:
        dec cx
        jz finish_string
        jmp next_string_cell
    finish_string:
        call restore_terminal
        pop ds
        test bp,1
        jz restore_string_registers
        mov [${WIRED_CURSOR_POSITION}],dx
        call mirror_string_cursor
    restore_string_registers:
        pop bp
        pop di
        pop si
        pop es
        pop dx
        pop cx
        pop bx
        pop ax
        jmp return_video

    read_string_cell:
        lodsb
        test bp,2
        jz read_string_done
        mov ah,al
        lodsb
        mov bl,al
        mov al,ah
    read_string_done:
        ret

    position_string:
        call text_offset
    mirror_string_cursor:
        push cx
        mov cx,dx
        call cursor
        pop cx
        ret

    scroll_string_page:
        push bx
        mov bx,0707h
        mov al,1
        call scroll_text_page
        call text_attributes
        call csi
        mov al,1
        call decimal
        mov al,'S'
        call serial_byte
        pop bx
        call text_attributes
        ret

    write_cells:
        or cx,cx
        jnz prepare_cells
        jmp return_video
    prepare_cells:
        push cx
        push es
        push di
        push dx
        call text_cursor
        mov dx,${WIRED_TEXT_BYTES}
        sub dx,di
        ja count_remaining_cells
        jmp end_cells
    count_remaining_cells:
        shr dx,1
        cmp cx,dx
        jbe cell_count_ready
        mov cx,dx
    cell_count_ready:
        cmp ah,0ah
        je write_characters
        push ax
        push cx
        mov ah,bl
        cld
        rep stosw
        pop cx
        pop ax
        pop dx
        pop di
        pop es
        push ax
        call save_terminal
        call text_attributes
        pop ax
        push ax
    print_cells:
        call write_glyph
        loop print_cells
        call restore_terminal
        pop ax
        pop cx
        jmp return_video

    write_characters:
        push ax
        push bx
        mov dh,al
        call save_terminal
        mov ax,es:[di]
    character_attributes:
        mov bl,ah
        call text_attributes
    next_character:
        mov al,dh
        mov es:[di],al
        call write_glyph
        inc di
        inc di
        dec cx
        jz finish_characters
        mov ax,es:[di]
        cmp ah,bl
        je next_character
        jmp character_attributes
    finish_characters:
        call restore_terminal
        pop bx
        pop ax
        jmp end_cells

    save_fill_attributes:
        call save_terminal
        push bx
        mov bl,bh
        call text_attributes
        pop bx
        ret

    text_attributes:
        push cx
        push si
        call csi
        mov al,'0'
        call serial_byte
        mov al,';'
        call serial_byte
        mov al,'3'
        test bl,8
        jz foreground
        mov al,'9'
    foreground:
        call serial_byte
        mov al,bl
        call color_digit
        mov al,';'
        call serial_byte
        mov al,'4'
        call serial_byte
        mov al,bl
        mov cl,4
        shr al,cl
        call color_digit
        test bl,80h
        jz end_attributes
        mov al,';'
        call serial_byte
        mov al,'5'
        call serial_byte
    end_attributes:
        mov al,'m'
        call serial_byte
        pop si
        pop cx
        ret

    end_cells:
        pop dx
        pop di
        pop es
        pop cx
        jmp return_video

    write_glyph:
        cmp al,20h
        jb encoded_glyph
        cmp al,7fh
        jb direct_glyph
    encoded_glyph:
        push ax
        push si
        xor ah,ah
        mov si,ax
        shl si,1
        shl si,1
        mov al,cs:[si+glyph_bytes]
        call serial_byte
        mov al,cs:[si+glyph_bytes+1]
        test al,al
        jz glyph_done
        call serial_byte
        mov al,cs:[si+glyph_bytes+2]
        test al,al
        jz glyph_done
        call serial_byte
    glyph_done:
        pop si
        pop ax
        ret
    direct_glyph:
        jmp serial_byte

    color_digit:
        and ax,7
        mov si,ax
        mov al,cs:[si+color_order]
        jmp serial_byte
    color_order:
        ; VGA orders the color bits as blue, green, red.
        db '0','4','2','6','1','5','3','7'

    window_bounds:
        cmp dh,${TEXT_ROWS - 1}
        jbe clip_column
        mov dh,${TEXT_ROWS - 1}
    clip_column:
        cmp dl,${TEXT_COLUMNS - 1}
        jbe window_clipped
        mov dl,${TEXT_COLUMNS - 1}
    window_clipped:
        test al,al
        jz clear_window

        cmp ah,6
        jne scroll_rectangle
        cmp cx,0
        jne scroll_rectangle
        cmp dx,${((TEXT_ROWS - 1) << 8) | (TEXT_COLUMNS - 1)}
        jne scroll_rectangle
        cmp al,${TEXT_ROWS}
        jbe scroll_page
        mov al,${TEXT_ROWS}
    scroll_page:
        call scroll_text_page
        jmp mirror_page_scroll

    scroll_rectangle:
        push ax
        push bx
        mov bl,al
        mov al,dh
        sub al,ch
        inc al
        cmp bl,al
        pop bx
        pop ax
        jb shift_rectangle
        jmp clear_window
    shift_rectangle:
        call scroll_text_window
        call fill_scrolled_rows
        cmp cx,0
        jne mirror_rectangle
        cmp dx,${((TEXT_ROWS - 1) << 8) | (TEXT_COLUMNS - 1)}
        jne mirror_rectangle
    mirror_page_scroll:
        mov dl,al
        mov dh,ah
        call save_fill_attributes
        call csi
        mov al,dl
        call decimal
        mov al,'S'
        cmp dh,7
        jne emit_page_scroll
        mov al,'T'
    emit_page_scroll:
        call serial_byte
        call restore_terminal
        jmp done
    mirror_rectangle:
        call repaint_text_window
        jmp done

    clear_window:
        call clear_text_window
        call save_fill_attributes
        cmp cx,0
        jne clear_rows
        cmp dx,${((TEXT_ROWS - 1) << 8) | (TEXT_COLUMNS - 1)}
        jne clear_rows
        call csi
        mov al,'2'
        call serial_byte
        mov al,'J'
        call serial_byte
        jmp finish_clear

    clear_rows:
        call cursor
        call csi
        mov al,dl
        sub al,cl
        inc al
        call decimal
        mov al,'X'
        call serial_byte
        cmp ch,dh
        je finish_clear
        inc ch
        jmp clear_rows

    finish_clear:
        call restore_terminal
    done:
        pop dx
        pop cx
        pop ax
    return_video:
        pop ds
        iret

    ; The BDA holds row:column in DX. The aperture stores character:attribute pairs.
    text_cursor:
        push dx
        mov dx,[${WIRED_CURSOR_POSITION}]
        call text_offset
        pop dx
    text_segment:
        push ax
        mov ax,${TEXT_SEGMENT}
        mov es,ax
        pop ax
        ret

    text_offset:
        push ax
        push dx
        mov al,${TEXT_COLUMNS}
        mul dh
        xor dh,dh
        add ax,dx
        shl ax,1
        mov di,ax
        pop dx
        pop ax
        ret

    clear_text_window:
        push ax
        push cx
        push dx
        push di
        push es
        call text_segment
        cld
    clear_text_row:
        push dx
        mov dx,cx
        call text_offset
        pop dx
        push cx
        mov al,dl
        sub al,cl
        inc al
        xor ah,ah
        mov cx,ax
        mov al,' '
        mov ah,bh
        rep stosw
        pop cx
        cmp ch,dh
        je clear_text_done
        inc ch
        jmp clear_text_row
    clear_text_done:
        pop es
        pop di
        pop dx
        pop cx
        pop ax
        ret

    ; The row order keeps overlapping source rows intact. BL is the signed
    ; source-row displacement, CH the destination row, and DH its limit.
    scroll_text_window:
        push ax
        push bx
        push cx
        push dx
        push si
        push di
        push ds
        push es
        mov bl,al
        cmp ah,7
        jne scroll_rows_ready
        xchg ch,dh
        xor al,al
        sub al,bl
        mov bl,al
    scroll_rows_ready:
        mov al,dh
        sub al,bl
        mov dh,al
        call text_segment
        push es
        pop ds
        cld
    copy_scroll_row:
        push cx
        push dx
        mov dx,cx
        call text_offset
        push di
        add dh,bl
        call text_offset
        mov si,di
        pop di
        pop dx
        call window_width
        mov cx,ax
        rep movsw
        pop cx
        cmp ch,dh
        je copy_scroll_done
        test bl,80h
        jnz previous_scroll_row
        inc ch
        jmp copy_scroll_row
    previous_scroll_row:
        dec ch
        jmp copy_scroll_row
    copy_scroll_done:
        pop es
        pop ds
        pop di
        pop si
        pop dx
        pop cx
        pop bx
        pop ax
        ret

    window_width:
        mov al,dl
        sub al,cl
        inc al
        xor ah,ah
        ret

    fill_scrolled_rows:
        push ax
        push bx
        push cx
        push dx
        mov bl,al
        cmp ah,7
        je fill_top_rows
        mov al,dh
        sub al,bl
        inc al
        mov ch,al
        jmp fill_rows
    fill_top_rows:
        mov al,ch
        add al,bl
        dec al
        mov dh,al
    fill_rows:
        call clear_text_window
        pop dx
        pop cx
        pop bx
        pop ax
        ret

    repaint_text_window:
        push bx
        push di
        push es
        call text_segment
        call save_terminal
    paint_scroll_row:
        call cursor
        push dx
        mov dx,cx
        call text_offset
        pop dx
        push cx
        call window_width
        mov cx,ax
        mov ax,es:[di]
    paint_scroll_color:
        mov bl,ah
        push ax
        call text_attributes
        pop ax
    paint_scroll_cell:
        call write_glyph
        inc di
        inc di
        dec cx
        jz paint_scroll_row_done
        mov ax,es:[di]
        cmp ah,bl
        je paint_scroll_cell
        jmp paint_scroll_color
    paint_scroll_row_done:
        pop cx
        cmp ch,dh
        je repaint_done
        inc ch
        jmp paint_scroll_row
    repaint_done:
        call restore_terminal
        pop es
        pop di
        pop bx
        ret

    scroll_text_page:
        push ax
        push cx
        push dx
        push si
        push di
        push ds
        push es
        mov dh,al
        mov al,${TEXT_COLUMNS}
        mul dh
        mov dx,ax
        mov cx,${TEXT_COLUMNS * TEXT_ROWS}
        sub cx,ax
        mov si,ax
        shl si,1
        mov ax,${TEXT_SEGMENT}
        mov ds,ax
        mov es,ax
        cld
        xor di,di
        rep movsw
        mov cx,dx
        mov al,' '
        mov ah,bh
        rep stosw
        pop es
        pop ds
        pop di
        pop si
        pop dx
        pop cx
        pop ax
        ret

    save_terminal:
        mov al,27
        call serial_byte
        mov al,'7'
        jmp serial_byte

    restore_terminal:
        mov al,27
        call serial_byte
        mov al,'8'
        jmp serial_byte

    cursor:
        call csi
        mov al,ch
        inc al
        call decimal
        mov al,';'
        call serial_byte
        mov al,cl
        inc al
        call decimal
        mov al,'H'
        jmp serial_byte

    csi:
        mov al,27
        call serial_byte
        mov al,'['
        jmp serial_byte

    decimal:
        db 0d4h,10           ; AAM splits the value into tens and units.
        add ax,3030h
        push ax
        mov al,ah
        call serial_byte
        pop ax
        jmp serial_byte

    serial_byte:
        push dx
        push ax
        mov dx,${com1Base + 5}
    wait_tx:
        in al,dx
        test al,20h
        jz wait_tx
        pop ax
        mov dx,${com1Base}
        out dx,al
        pop dx
        ret
    glyph_bytes:
    `, WIRED_VIDEO_ENTRY);
    return Uint8Array.of(...code, ...CP437_UTF8);
}
