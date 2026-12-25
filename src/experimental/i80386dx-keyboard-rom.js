import {assembleRaw} from '../i8086-asm.js';

export const WIRED_KEYBOARD_ENTRY = 0xa00;
export const WIRED_KEYBOARD_IRQ_ENTRY = 0x1d00;
export const WIRED_KEYBOARD_BUFFER_START = 0x1e;
export const WIRED_KEYBOARD_BUFFER_END = 0x3e;

const BUFFER_HEAD = 0x1a;
const BUFFER_TAIL = 0x1c;
const BUFFER_START = 0x80;
const BUFFER_END = 0x82;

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

// The BIOS data area holds character and scan-code words. A UART byte
// enters the queue with scan code zero when a guest peeks at empty input.
export function assembleWiredKeyboard({irq = false} = {}) {
    return assembleRaw(`
        cmp ah,02h
        je shift_flags
        cmp ah,12h
        jne open_frame
    shift_flags:
        xor ax,ax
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
    check_buffer:
        mov bx,[${BUFFER_HEAD}]
        cmp bx,[${BUFFER_TAIL}]
        jne buffered
        mov dx,03fdh
        cmp ah,0
        jne poll_uart
        ; Keep servicing hardware IRQs while a caller with IF set waits.
        test byte ptr [bp+7],2
        jz poll_uart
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
        mov dx,03f8h
        in al,dx
        ${irq ? 'call receive_again' : ''}
        cmp ah,0
        je done
        xor ah,ah
        mov [bx],ax
        call advance
        mov [${BUFFER_TAIL}],bx
        mov bx,[${BUFFER_HEAD}]
        jmp peek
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
 * IRQ4 queues every COM1 byte as it arrives. When the queue is full, the byte stays in the UART
 * and the interrupt off until INT 16h takes a key, so a sender which waits for room loses nothing.
 */
export function assembleWiredKeyboardIRQ() {
    return assembleRaw(`
        push ax
        push bx
        push dx
        push ds
        mov ax,40h
        mov ds,ax
    next_byte:
        mov dx,03fdh
        in al,dx
        test al,1
        jz end_irq
        mov bx,[${BUFFER_TAIL}]
        call advance
        cmp bx,[${BUFFER_HEAD}]
        je queue_full
        mov dx,03f8h
        in al,dx
        xor ah,ah
        xchg bx,[${BUFFER_TAIL}]
        mov [bx],ax
        jmp next_byte
    queue_full:
        mov dx,03f9h
        xor al,al
        out dx,al
    end_irq:
        mov al,20h
        out 20h,al
        pop ds
        pop dx
        pop bx
        pop ax
        iret
${ADVANCE}
    `, WIRED_KEYBOARD_IRQ_ENTRY);
}
