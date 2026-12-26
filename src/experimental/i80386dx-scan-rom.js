import {assembleRaw} from '../i8086-asm.js';
import {SCAN_CODES, WIRED_KEYBOARD_BUFFER_END, WIRED_KEYBOARD_BUFFER_START} from './i80386dx-keyboard-rom.js';

/** Far-called by the bootstrap. */
export const WIRED_SCAN_SETUP_ENTRY = 0x2a00;
export const WIRED_SCAN_IRQ_ENTRY = 0x2a03;

const NONE = 0xffff;
const KEYS = 0x59;
const PLAIN = 0, SHIFT = 2, CTRL = 4, ALT = 6;

/** Queue words by scan code: alone, then with Shift, Ctrl and Alt. */
function keyTable() {
    const table = Array.from({length: KEYS}, () => [NONE, NONE, NONE, NONE]);
    const set = (scan, ...words) => words.forEach((word, column) => { if (word !== null) table[scan][column] = word; });
    // In each pair of characters on a key the shifted one is the letter in upper case or listed here.
    const shifted = new Set('~!@#$%^&*()_+{}|:"<>?ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    for (let code = 0x21; code < 0x7f; code++) {
        const scan = SCAN_CODES[code], letter = /[a-z]/i.test(String.fromCharCode(code));
        table[scan][shifted.has(String.fromCharCode(code)) ? 1 : 0] = scan << 8 | code;
        if (letter) table[scan][2] = scan << 8 | (code & 0x1f);
        table[scan][3] = (scan >= 0x02 && scan <= 0x0d ? scan + 0x76 : scan) << 8;
    }
    set(0x03, null, null, 0x0300);
    set(0x07, null, null, 0x071e);
    set(0x0c, null, null, 0x0c1f);
    for (const [scan, code] of [[0x1a, 0x1b], [0x1b, 0x1d], [0x2b, 0x1c]]) table[scan][2] = scan << 8 | code;
    set(0x01, 0x011b, 0x011b, 0x011b, 0x0100);
    set(0x0e, 0x0e08, 0x0e08, 0x0e7f, 0x0e00);
    set(0x0f, 0x0f09, 0x0f00, 0x9400, 0xa500);
    set(0x1c, 0x1c0d, 0x1c0d, 0x1c0a, 0x1c00);
    set(0x37, 0x372a, 0x372a, 0x9600, 0x3700);
    set(0x39, 0x3920, 0x3920, 0x3920, 0x3920);
    set(0x56, 0x565c, 0x567c);
    for (let key = 0; key < 10; key++) set(0x3b + key, ...[0x3b, 0x54, 0x5e, 0x68].map(first => first + key << 8));
    set(0x57, 0x8500, 0x8700, 0x8900, 0x8b00);
    set(0x58, 0x8600, 0x8800, 0x8a00, 0x8c00);
    // The number pad, where Shift and Num Lock pick the digits. Alt with a digit collects a character code.
    const withCtrl = [0x77, 0x8d, 0x84, 0x8e, 0x73, 0x8f, 0x74, 0x90, 0x75, 0x91, 0x76, 0x92, 0x93];
    for (const [index, character] of [...'789-456+1230.'].entries()) {
        const scan = 0x47 + index, word = scan << 8 | character.charCodeAt(0), sign = '-+'.includes(character);
        set(scan, sign ? word : scan << 8, word, withCtrl[index] << 8, sign ? scan << 8 : null);
    }
    return table;
}

/**
 * INT 9 on IRQ1: scan codes from port 60h become words in the queue of INT 16h, and the shift state
 * goes to 40:17h, 40:18h and 40:96h. INT 15h AH=4Fh may change or drop each code first. Ctrl-Alt-Del
 * restarts through the controller, Ctrl-Break calls INT 1Bh and Pause waits for the next key. Print
 * Screen and SysRq have no service here. Without room in the queue a key is lost.
 */
export function assembleWiredScan({systemServices = false} = {}) {
    const shifts = [[0x2a, 0x02, 0], [0x36, 0x01, 0], [0x1d, 0x04, 0x01], [0x38, 0x08, 0x02]];
    return assembleRaw(`
        jmp near ptr setup

        push ax
        push bx
        push cx
        push dx
        push ds
        mov ax,40h
        mov ds,ax
        in al,60h
        ${systemServices ? `mov ah,4fh
        stc
        int 15h
        jnc finish` : ''}
        mov ch,[96h]
        cmp al,0e0h
        jne not_extended
        or byte ptr [96h],2
        jmp near ptr finish
    not_extended:
        cmp al,0e1h
        jne not_pause
        or byte ptr [96h],1
        jmp near ptr finish
    not_pause:
        test ch,1
        jz not_in_pause
        ; Pause sends E1 1D 45 E1 9D C5, and nothing when it is let go.
        and al,7fh
        cmp al,45h
        jne finish
        and byte ptr [96h],0feh
        in al,60h                   ; The buffer keeps its last byte.
        test al,80h
        jnz finish
        or byte ptr [18h],8
        mov al,20h
        out 20h,al
        sti
    paused:
        test byte ptr [18h],8
        jnz paused
        jmp near ptr leave_handler
    not_in_pause:
        and byte ptr [96h],0fdh     ; CH still has the E0 bit.
        mov ah,al
        and ah,7fh
        ${shifts.map(([scan, mask, extra], index) => `
        cmp ah,${scan}
        jne not_shift${index}
        ${extra ? '' : `test ch,2                   ; E0 2A and E0 36 only frame the gray keys.
        jnz finish`}
        mov bx,${mask}
        ${extra ? `mov dx,${extra}
        test ch,2
        jz left${index}
        mov dx,${extra << 10}
    left${index}:` : 'mov dx,0'}
        jmp near ptr shift_key
    not_shift${index}:`).join('')}
        ${[[0x46, 0x10], [0x45, 0x20], [0x3a, 0x40]].map(([scan, mask]) => `
        cmp ah,${scan}
        jne not_lock${scan}
        ${scan === 0x46 ? `test ch,2
        jnz break_key` : ''}
        mov bl,${mask}
        jmp near ptr lock_key
    not_lock${scan}:`).join('')}
        test al,80h
        jnz finish
        test byte ptr [18h],8
        jz pressed
        and byte ptr [18h],0f7h     ; This key only ends a pause.
        jmp near ptr finish
    pressed:
        cmp ah,${KEYS}
        jae finish
        mov cl,[17h]
        cmp ah,53h
        jne no_restart
        mov dl,cl
        and dl,0ch
        cmp dl,0ch
        jne no_restart
        mov word ptr [72h],1234h
        mov al,0feh
        out 64h,al
        hlt
    no_restart:
        cmp ah,52h
        jne no_insert
        test cl,0ch
        jnz no_insert
        xor byte ptr [17h],80h
    no_insert:
        ; BX is the row of the table and DX the column.
        mov bl,ah
        xor bh,bh
        shl bx,1
        shl bx,1
        shl bx,1
        mov dx,${ALT}
        test cl,8
        jnz with_alt
        mov dx,${CTRL}
        test cl,4
        jnz with_ctrl
        mov dx,${PLAIN}
        test ch,2
        jnz gray_key
        test cl,3
        jz no_shift
        mov dx,${SHIFT}
    no_shift:
        ; Num Lock turns the pad over and Caps Lock the letters.
        cmp ah,47h
        jb not_pad
        cmp ah,53h
        ja look_up
        cmp ah,4ah
        je look_up
        cmp ah,4eh
        je look_up
        test cl,20h
        jz look_up
        xor dx,${SHIFT}
        jmp near ptr look_up
    not_pad:
        test cl,40h
        jz look_up
        mov al,cs:[bx+key_table]
        cmp al,'a'
        jb look_up
        cmp al,'z'
        ja look_up
        xor dx,${SHIFT}
    look_up:
        add bx,dx
        mov ax,cs:[bx+key_table]
        jmp near ptr store
    with_ctrl:
        test ch,2
        jz look_up
        cmp ah,35h
        jne look_up
        mov ax,9500h
        jmp near ptr store
    with_alt:
        test ch,2
        jnz gray_alt
        cmp ah,47h
        jb look_up
        cmp ah,52h
        ja look_up
        mov al,cs:[bx+key_table+${SHIFT}]
        sub al,'0'
        jb look_up                  ; The minus and plus keys.
        mov ah,[19h]
        mov dl,al
        mov al,10
        mul ah
        add al,dl
        mov [19h],al
        jmp near ptr finish
    gray_alt:
        cmp ah,35h
        mov al,0a4h
        je gray_word
        cmp ah,1ch
        mov al,0a6h
        je gray_word
        cmp ah,47h
        jb finish
        mov al,ah
        add al,50h
    gray_word:
        mov ah,al
        xor al,al
        jmp near ptr store
    gray_key:
        cmp ah,1ch
        je look_up
        cmp ah,35h
        je look_up
        cmp ah,47h
        jb finish
        cmp ah,54h
        jb look_up
        jmp near ptr finish

    shift_key:
        test al,80h
        jnz shift_up
        or [17h],bl
        or [18h],dl
        or [96h],dh
        jmp near ptr finish
    shift_up:
        not dx
        and [18h],dl
        and [96h],dh
        ; Ctrl and Alt stay down while the other one of the pair is.
        test bl,0ch
        jz pair_up
        mov cl,bl
        shr cl,1
        shr cl,1
        test [18h],cl
        jnz finish
        shl cl,1
        shl cl,1
        test [96h],cl
        jnz finish
    pair_up:
        not bl
        and [17h],bl
        cmp bl,0f7h
        jne finish
        xor ax,ax
        xchg al,[19h]
        cmp al,0
        je finish
        jmp near ptr store

    lock_key:
        test al,80h
        jnz lock_up
        test [18h],bl               ; The keyboard repeats a key which stays down.
        jnz finish
        or [18h],bl
        xor [17h],bl
        jmp near ptr finish
    lock_up:
        not bl
        and [18h],bl
        jmp near ptr finish

    break_key:
        test al,80h
        jnz finish
        mov byte ptr [71h],80h
        mov bx,[80h]
        mov [1ah],bx
        mov [1ch],bx
        int 1bh
        xor ax,ax

    store:
        cmp ax,${NONE}
        je finish
        mov bx,[1ch]
        mov dx,bx
        add bx,2
        cmp bx,[82h]
        jb no_wrap
        mov bx,[80h]
    no_wrap:
        cmp bx,[1ah]
        je finish
        xchg bx,dx
        mov [bx],ax
        mov [1ch],dx
    finish:
        mov al,20h
        out 20h,al
    leave_handler:
        pop ds
        pop dx
        pop cx
        pop bx
        pop ax
        iret

    no_action:
        iret

    setup:
        push ds
        xor ax,ax
        mov ds,ax
        mov word ptr [24h],${WIRED_SCAN_IRQ_ENTRY}
        mov word ptr [26h],0f000h
        mov ax,offset no_action
        mov [6ch],ax
        mov word ptr [6eh],0f000h
        xor ax,ax
        mov [417h],ax
        mov [419h],al
        mov [471h],al
        mov ax,10h                  ; An enhanced keyboard with 101 or 102 keys.
        mov [496h],ax
        mov ax,${WIRED_KEYBOARD_BUFFER_START}
        mov [41ah],ax
        mov [41ch],ax
        mov [480h],ax
        mov ax,${WIRED_KEYBOARD_BUFFER_END}
        mov [482h],ax
        ; Interrupts and translation on, and nothing left over from before a restart.
        mov al,60h
        out 64h,al
        mov al,45h
        out 60h,al
        in al,60h
        pop ds
        retf

    key_table:
        dw ${keyTable().flat().join(',')}
    `, WIRED_SCAN_SETUP_ENTRY, {longJumps: true});
}
