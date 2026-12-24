import {assembleRaw} from '../i8086-asm.js';

export const WIRED_SERIAL_INIT_ENTRY = 0xb00;

// 115200 Hz divisor base. The 110-baud entry rounds to the nearest divisor.
const BAUD_DIVISORS = [1047, 768, 384, 192, 96, 48, 24, 12];
// Bound polled I/O even when the board is configured without a PIT.
const SERIAL_POLL_LIMIT = 128;

export function assembleWiredSerialInit(com1Base) {
    return assembleRaw(`
        push bx
        push cx
        push dx
        push ds
        cmp dx,0
        jne unavailable
        cmp ah,0
        je initialize
        cmp ah,1
        je transmit
        cmp ah,2
        je receive
        cmp ah,3
        je status
    unavailable:
        mov ax,8000h
    finish:
        pop ds
        pop dx
        pop cx
        pop bx
        iret

    initialize:
        push ax
        mov cl,5
        shr al,cl
        xor ah,ah
        shl ax,1
        db 89h,0c3h              ; MOV BX,AX
        push cs
        pop ds
        db 8bh,87h              ; MOV AX,[BX+divisors]
        dw divisors
        db 89h,0c3h              ; MOV BX,AX
        pop ax
        and al,1fh
        mov cl,al
        or al,80h
        mov dx,${com1Base + 3}
        out dx,al
        mov dx,${com1Base}
        mov al,bl
        out dx,al
        inc dx
        mov al,bh
        out dx,al
        mov dx,${com1Base + 3}
        mov al,cl
        out dx,al
        mov dx,${com1Base + 1}
        xor al,al
        out dx,al
        mov dx,${com1Base + 4}
        mov al,3
        out dx,al
    status:
        mov dx,${com1Base + 5}
        in al,dx
        mov ah,al
        inc dx
        in al,dx
        jmp finish

    transmit:
        db 89h,0c3h              ; MOV BX,AX
        mov cx,${SERIAL_POLL_LIMIT}
        mov dx,${com1Base + 5}
    wait_tx:
        in al,dx
        test al,20h
        jnz send_byte
        loop wait_tx
        jmp timeout
    send_byte:
        mov ah,al
        mov al,bl
        mov dx,${com1Base}
        out dx,al
        jmp finish

    receive:
        mov cx,${SERIAL_POLL_LIMIT}
        mov dx,${com1Base + 5}
    wait_rx:
        in al,dx
        test al,1
        jnz read_byte
        loop wait_rx
    timeout:
        or al,80h
        mov ah,al
        xor al,al
        jmp finish
    read_byte:
        mov ah,al
        mov dx,${com1Base}
        in al,dx
        jmp finish

    divisors:
        dw ${BAUD_DIVISORS.join(', ')}
    `, WIRED_SERIAL_INIT_ENTRY);
}
