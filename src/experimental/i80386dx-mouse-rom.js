import {assembleRaw} from '../i8086-asm.js';

/** Far-called by the bootstrap after the keyboard's setup. */
export const WIRED_MOUSE_SETUP_ENTRY = 0x3000;

// This BIOS keeps its state in a part of the data area which it does not use otherwise.
const HANDLER = 0xd0, HANDLER_SET = 0xd4, INDEX = 0xd5, PACKET_BYTES = 0xd6, PACKET = 0xd7;
// Command bytes: both interrupts and translation, and the same without the keyboard and IRQ12.
const RUNNING = 0x47, TALKING = 0x55;

/**
 * INT 15h AH=C2h for a PS/2 mouse, and INT 74h on IRQ12, which hands each packet to the program's
 * handler. `next` is the handler of INT 15h for the other functions.
 */
export function assembleWiredMouse(next) {
    const refuse = (label, code) => `
    ${label}:
        mov ah,${code}
        jmp near ptr failed`;
    return assembleRaw(`
        push ds
        push ax
        push bx
        push cx
        push dx
        mov ax,40h
        mov ds,ax
        xor ax,ax
        mov [${HANDLER_SET}],ax
        mov byte ptr [${PACKET_BYTES}],3
        call open_line
        mov al,0ffh
        call ask
        jc no_mouse
        call answer
        jc no_mouse
        call answer
        jc no_mouse
        or byte ptr [10h],4
    no_mouse:
        call close_line
        xor ax,ax
        mov ds,ax
        mov ax,offset services
        mov [54h],ax
        mov ax,offset packet_byte
        mov [1d0h],ax
        mov ax,0f000h
        mov [56h],ax
        mov [1d2h],ax
        in al,0a1h                  ; Unmask IRQ12 on the secondary PIC.
        and al,0efh
        out 0a1h,al
        pop dx
        pop cx
        pop bx
        pop ax
        pop ds
        retf

    services:
        cmp ah,0c2h
        je pointing
        db 0eah
        dw ${next}, 0f000h
    pointing:
        push bp
        mov bp,sp
        push ds
        push cx
        push dx
        mov cx,40h
        mov ds,cx
        cmp al,7
        ja bad_function
        je set_handler
        cmp al,6
        je near_state
        cmp al,4
        je near_identify
        ja near_initialize
        cmp al,2
        je near_rate
        ja near_resolution
        cmp al,1
        je near_reset
        cmp bh,1
        ja bad_input
        mov al,0f5h
        jb simple
        cmp byte ptr [${HANDLER_SET}],0
        je no_handler
        mov al,0f4h
        jmp simple
    near_state: jmp near ptr state
    near_identify: jmp near ptr identify
    near_initialize: jmp near ptr initialize
    near_rate: jmp near ptr rate
    near_resolution: jmp near ptr resolution
    near_reset: jmp near ptr reset
${refuse('bad_function', 1)}
${refuse('bad_input', 2)}
${refuse('no_handler', 5)}

    simple:
        call open_line
        call ask
    finish:
        call close_line
        mov ah,3
        jc failed
    done:
        mov ah,0
        and byte ptr [bp+6],0feh
        jmp leave_service
    failed:
        or byte ptr [bp+6],1
    leave_service:
        pop dx
        pop cx
        pop ds
        pop bp
        iret

    set_handler:
        mov [${HANDLER}],bx
        mov cx,es
        mov [${HANDLER + 2}],cx
        or cx,bx
        mov al,0
        jz handler_known
        mov al,1
    handler_known:
        mov [${HANDLER_SET}],al
        mov al,7
        jmp done

    reset:
        call open_line
        mov al,0ffh
        call ask
        jc finish
        call answer
        jc finish
        mov bl,al
        call answer
        mov bh,al
        jmp finish

    initialize:
        mov ch,bh
        dec ch
        cmp ch,7
        ja bad_input
        mov [${PACKET_BYTES}],bh
        call open_line
        mov al,0ffh
        call ask
        jc finish
        call answer
        jc finish
        call answer
        jmp finish

    rate:
        cmp bh,6
        ja far_bad_input
        call open_line
        mov al,0f3h
        call ask
        jc finish
        push bx
        mov bl,bh
        xor bh,bh
        mov al,cs:[bx+rates]
        pop bx
        call ask
        jmp near ptr finish
    resolution:
        cmp bh,3
        ja far_bad_input
        call open_line
        mov al,0e8h
        call ask
        jc far_finish
        mov al,bh
        call ask
    far_finish: jmp near ptr finish
    far_bad_input: jmp near ptr bad_input
    identify:
        call open_line
        mov al,0f2h
        call ask
        jc far_finish
        call answer
        mov bh,al
        jmp near ptr finish

    state:
        cmp bh,2
        ja far_bad_input
        mov al,0e5h                 ; E6h and E7h set the scaling.
        add al,bh
        cmp bh,0
        je status
        jmp near ptr simple
    status:
        call open_line
        mov al,0e9h
        call ask
        jc far_finish
        call answer
        jc far_finish
        mov bl,al
        call answer
        jc far_finish
        xor ah,ah
        push ax
        call answer
        pop cx
        jc far_finish
        xor ah,ah
        push ax
        call close_line
        pop ax
        mov [bp-6],ax               ; The caller's DX and CX.
        mov [bp-4],cx
        jmp near ptr done

    rates: db 10, 20, 40, 60, 80, 100, 200

        ; Take the line to the mouse, once interrupts have collected what is in the buffer.
    open_line:
        push ax
        push cx
        mov cx,1000
    collect:
        cli
        in al,64h
        test al,1
        jz collected
        sti
        nop
        loop collect
        cli
        in al,60h
    collected:
        mov al,60h
        out 64h,al
        mov al,${TALKING}
        out 60h,al
        pop cx
        pop ax
        ret

        ; The flags survive. IRET gives the caller's interrupt flag back.
    close_line:
        push ax
        pushf
        mov al,60h
        out 64h,al
        mov al,${RUNNING}
        out 60h,al
        mov byte ptr [${INDEX}],0
        popf
        pop ax
        ret

        ; Send AL and wait for FAh; carry without it. A byte of a packet may still come first.
    ask:
        push ax
        mov al,0d4h
        out 64h,al
        pop ax
        out 60h,al
        mov dl,4
    acknowledged:
        call answer
        jc asked
        cmp al,0fah
        je asked
        dec dl
        jnz acknowledged
        stc
    asked:
        ret

    answer:
        push cx
        xor cx,cx
    not_yet:
        in al,64h
        and al,21h
        cmp al,21h
        je arrived
        loop not_yet
        stc
        pop cx
        ret
    arrived:
        in al,60h
        clc
        pop cx
        ret

    packet_byte:
        push ax
        push bx
        push cx
        push dx
        push si
        push di
        push bp
        push ds
        push es
        mov ax,40h
        mov ds,ax
        in al,60h
        mov bl,[${INDEX}]
        xor bh,bh
        cmp bl,0
        jne in_packet
        test al,8                   ; Always set in the first byte.
        jz packet_done
    in_packet:
        mov [bx+${PACKET}],al
        inc bx
        mov [${INDEX}],bl
        cmp bl,[${PACKET_BYTES}]
        jb packet_done
        mov byte ptr [${INDEX}],0
        cmp byte ptr [${HANDLER_SET}],0
        je packet_done
        xor ah,ah
        mov al,[${PACKET}]
        push ax
        mov al,[${PACKET + 1}]
        push ax
        mov al,[${PACKET + 2}]
        push ax
        xor ax,ax
        push ax
        db 0ffh, 1eh
        dw ${HANDLER}
        add sp,8
    packet_done:
        mov al,20h
        out 0a0h,al
        out 20h,al
        pop es
        pop ds
        pop bp
        pop di
        pop si
        pop dx
        pop cx
        pop bx
        pop ax
        iret
    `, WIRED_MOUSE_SETUP_ENTRY, {longJumps: true});
}
