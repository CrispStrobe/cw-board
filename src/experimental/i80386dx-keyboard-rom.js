import {assembleRaw} from '../i8086-asm.js';

export const WIRED_KEYBOARD_ENTRY = 0xa00;
export const WIRED_KEYBOARD_IRQ_ENTRY = 0x1e80;
export const WIRED_KEYBOARD_RECEIVE_ENTRY = 0x1ea0;
export const WIRED_KEYBOARD_BUFFER_START = 0x1e;
export const WIRED_KEYBOARD_BUFFER_END = 0x3e;

const BUFFER_HEAD = 0x1a;
const BUFFER_TAIL = 0x1c;
const BUFFER_START = 0x80;
const BUFFER_END = 0x82;
// LSR polls after ESC, about 20 ms, before it counts as the Esc key.
const ESCAPE_POLLS = 4000;

// Leaves BX on the next word of the queue.
const ADVANCE = `
    advance:
        add bx,2
        cmp bx,[${BUFFER_END}]
        jb next
        mov bx,[${BUFFER_START}]
    next:
        ret
`;

// Scan codes of a US keyboard by character, unshifted and shifted. Bytes above 7Fh have none.
export const SCAN_CODES = new Uint8Array(128);
for (const [first, ...rows] of [
    [0x02, '1234567890-=', '!@#$%^&*()_+'], [0x10, 'qwertyuiop[]', 'QWERTYUIOP{}'],
    [0x1e, "asdfghjkl;'`", 'ASDFGHJKL:"~'], [0x2b, '\\zxcvbnm,./', '|ZXCVBNM<>?'], [0x39, ' ']
]) {
    for (const row of rows) for (const [index, key] of [...row].entries()) SCAN_CODES[key.charCodeAt(0)] = first + index;
}
// Ctrl with @ A to Z [ \ ] ^ and _, where four of the codes have keys of their own.
for (let code = 0; code < 32; code++) SCAN_CODES[code] = SCAN_CODES[code + 0x40];
for (const [code, scan] of [[0x08, 0x0e], [0x09, 0x0f], [0x0a, 0x1c], [0x0d, 0x1c], [0x1b, 0x01]]) SCAN_CODES[code] = scan;

/**
 * Keys which a terminal sends as ESC [ or ESC O sequences. Each entry has the final letter, or the
 * number before a final ~, and the scan codes alone and with Shift, Ctrl and Alt.
 */
export const TERMINAL_KEYS = [
    ['A', 0x48, 0x48, 0x8d, 0x98], ['B', 0x50, 0x50, 0x91, 0xa0], ['C', 0x4d, 0x4d, 0x74, 0x9d], ['D', 0x4b, 0x4b, 0x73, 0x9b],
    ...['H', 1, 7].map(key => [key, 0x47, 0x47, 0x77, 0x97]), ...['F', 4, 8].map(key => [key, 0x4f, 0x4f, 0x75, 0x9f]),
    [2, 0x52, 0x52, 0x92, 0xa2], [3, 0x53, 0x53, 0x93, 0xa3], [5, 0x49, 0x49, 0x84, 0x99], [6, 0x51, 0x51, 0x76, 0xa1],
    ['Z', 0x0f, 0x0f, 0x0f, 0x0f],
    ...['P', 'Q', 'R', 'S', 11, 12, 13, 14, 15, 17, 18, 19, 20, 21].map((key, index) => {
        const number = index < 4 ? index : index - 4;
        return [key, 0x3b + number, 0x54 + number, 0x5e + number, 0x68 + number];
    }),
    [23, 0x85, 0x87, 0x89, 0x8b], [24, 0x86, 0x88, 0x8a, 0x8c]
].map(([key, ...scans]) => [typeof key === 'string' ? key.charCodeAt(0) : key, ...scans]);

// The BIOS data area holds character and scan-code words. A UART byte
// enters the queue with scan code zero when a guest peeks at empty input.
// With `scanCodes`, an AT keyboard keeps the shift state in the data area.
// With IRQ, the receiver of the interrupt handler puts every key in the queue.
export function assembleWiredKeyboard({irq = false, scanCodes = false} = {}) {
    return assembleRaw(`
        cmp ah,02h
        je shift_flags
        cmp ah,12h
        jne open_frame
    shift_flags:
        ${scanCodes ? `push ds
        push bx
        mov bx,40h
        mov ds,bx
        mov al,[17h]
        cmp ah,02h
        je flags_read
        mov ah,[18h]                ; Left Ctrl and Alt and the locks held down,
        and ah,73h
        mov bl,[96h]                ; with right Ctrl and Alt.
        and bl,0ch
        or ah,bl
    flags_read:
        pop bx
        pop ds` : 'xor ax,ax'}
        iret
    open_frame:
        push bp
        mov bp,sp
        push bx
        push dx
        push ds
        push ax
        mov ax,40h
        mov ds,ax
        pop ax
        cmp ah,05h
        jne read_key
        jmp store_key
    read_key:
        and ah,1
        ${scanCodes ? `sti                         ; Keys only arrive by IRQ1, whatever IF the caller has.
        nop
        cli` : ''}
    check_buffer:
        mov bx,[${BUFFER_HEAD}]
        cmp bx,[${BUFFER_TAIL}]
        jne buffered
        mov dx,03fdh
        cmp ah,0
        jne poll_uart
        ${scanCodes ? '' : `; Keep servicing hardware IRQs while a caller with IF set waits.
        test byte ptr [bp+7],2
        jz poll_uart`}
        sti
    poll_uart:
        in al,dx
        test al,1
        jnz synchronize
        cmp ah,0
        jne empty_status
        mov bx,[${BUFFER_HEAD}]
        cmp bx,[${BUFFER_TAIL}]
        je poll_uart
    synchronize:
        ; Recheck both sources before consuming, in case a timer callback
        ; queued a key or read COM1 while interrupts were enabled.
        cli
        mov bx,[${BUFFER_HEAD}]
        cmp bx,[${BUFFER_TAIL}]
        jne buffered
        in al,dx
        test al,1
        jz check_buffer
        ${irq ? `call ${WIRED_KEYBOARD_RECEIVE_ENTRY}
        call receive_again
        jmp check_buffer` : `mov dx,03f8h
        in al,dx
        cmp ah,0
        je done
        xor ah,ah
        mov [bx],ax
        call advance
        mov [${BUFFER_TAIL}],bx
        mov bx,[${BUFFER_HEAD}]
        jmp peek`}
    buffered:
        cmp ah,0
        jne peek
        ${irq ? `mov dx,bx
        mov bx,[${BUFFER_TAIL}]
        call advance
        xchg bx,dx
        cmp bx,dx                   ; IRQ4 may have stopped at a full queue.
        jne take_word
        call receive_again
    take_word:` : ''}
        mov ax,[bx]
        call advance
        mov [${BUFFER_HEAD}],bx
        jmp done
    peek:
        mov ax,[bp+6]
        and al,0bfh
        mov [bp+6],ax
        mov ax,[bx]
        jmp done
    empty_status:
        mov ax,[bp+6]
        or al,40h
        mov [bp+6],ax
        xor ax,ax
    done:
        pop ds
        pop dx
        pop bx
        pop bp
        iret

    store_key:
        mov bx,[${BUFFER_TAIL}]
        mov dx,bx
        call advance
        cmp bx,[${BUFFER_HEAD}]
        je full
        xchg bx,dx
        mov [bx],cx
        mov [${BUFFER_TAIL}],dx
        xor ax,ax
        jmp done
    full:
        mov ax,1
        jmp done
        ${irq ? `
    receive_again:
        push ax
        mov dx,03f9h
        mov al,1
        out dx,al
        pop ax
        ret` : ''}
${ADVANCE}
    `, WIRED_KEYBOARD_ENTRY);
}

/**
 * IRQ4 queues every key from COM1 as it arrives, with the scan code of a US keyboard. When the queue
 * is full, the next byte stays in the UART and the interrupt off until INT 16h takes a key, so a
 * sender which waits for room loses nothing. ESC and a character together are that key with Alt.
 */
export function assembleWiredKeyboardIRQ() {
    return assembleRaw(`
        push ax
        push ds
        mov ax,40h
        mov ds,ax
        call receive
        mov al,20h
        out 20h,al
        pop ds
        pop ax
        iret

        org ${WIRED_KEYBOARD_RECEIVE_ENTRY}
    receive:
        push ax
        push bx
        push cx
        push dx
        push si
    next_key:
        mov dx,03fdh
        in al,dx
        test al,1
        jz received
        mov bx,[${BUFFER_TAIL}]
        call advance
        cmp bx,[${BUFFER_HEAD}]
        je queue_full
        call read_byte
        call translate
        cmp ax,0
        je next_key
        mov bx,[${BUFFER_TAIL}]
        mov [bx],ax
        call advance
        mov [${BUFFER_TAIL}],bx
        jmp next_key
    queue_full:
        mov dx,03f9h
        xor al,al
        out dx,al
    received:
        pop si
        pop dx
        pop cx
        pop bx
        pop ax
        ret

    ; Returns the queue word for the key which starts with AL, or zero for none.
    translate:
        cmp al,1bh
        je escape
        cmp al,7fh
        jne plain_key
        mov al,8                    ; The Backspace key of most terminals.
    plain_key:
        xor ah,ah
        test al,80h
        jnz translated
        mov bx,ax
        mov ah,cs:[bx+scan_codes]
    translated:
        ret

    escape:
        call wait_byte
        jc escape_key
        cmp al,1bh
        je escape_key
        cmp al,'['
        je sequence
        cmp al,'O'
        je sequence
    alt_key:
        call translate
        cmp ah,39h                  ; Alt and the space bar still give a space.
        je translated
        mov al,0
        cmp ah,2
        jb translated
        cmp ah,0dh
        ja translated
        add ah,76h                  ; The top row has codes of its own with Alt.
        ret
    escape_key:
        mov ax,011bh
        ret

    ; BL collects a number, and BH keeps the one before the semicolon.
    sequence:
        mov si,ax
        xor bx,bx
        call wait_byte
        jnc sequence_byte
        mov ax,si
        jmp alt_key
    next_byte:
        call wait_byte
        jc no_key
    sequence_byte:
        cmp al,';'
        je next_number
        cmp al,'0'
        jb next_byte
        cmp al,'9'
        ja final_byte
        sub al,'0'
        xchg al,bl
        mov ah,10
        mul ah
        add bl,al
        jmp next_byte
    next_number:
        mov bh,bl
        xor bl,bl
        jmp next_byte
    final_byte:
        cmp al,40h
        jb next_byte
        cmp bh,0
        jne modified
        mov bh,bl
        mov bl,1
    modified:
        cmp al,7eh
        jne find_key
        mov al,bh
    find_key:
        mov si,offset terminal_keys
    compare_key:
        cmp al,cs:[si]
        je found_key
        add si,5
        cmp si,offset scan_codes
        jb compare_key
    no_key:
        xor ax,ax
        ret
    found_key:
        dec bl                      ; One more than Shift, Alt and Ctrl in bits 0 to 2.
        test bl,2
        jnz with_alt
        test bl,4
        jnz with_ctrl
        test bl,1
        jz scan_code
        jmp with_shift
    with_alt:
        inc si
    with_ctrl:
        inc si
    with_shift:
        inc si
    scan_code:
        mov ah,cs:[si+1]
        mov al,0
        ret

    wait_byte:
        mov cx,${ESCAPE_POLLS}
        mov dx,03fdh
    poll_byte:
        in al,dx
        test al,1
        loopz poll_byte
        stc
        jz byte_read
    read_byte:
        mov dx,03f8h
        in al,dx
        clc
    byte_read:
        ret
${ADVANCE}
    terminal_keys:
        db ${TERMINAL_KEYS.flat().join(',')}
    scan_codes:
        db ${SCAN_CODES.join(',')}
    `, WIRED_KEYBOARD_IRQ_ENTRY);
}
