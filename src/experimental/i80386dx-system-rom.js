import {assembleRaw} from '../i8086-asm.js';
import {WIRED_KEYBOARD_ENTRY} from './i80386dx-keyboard-rom.js';
import {WIRED_VIDEO_ENTRY} from './i80386dx-video-rom.js';

export const WIRED_SYSTEM_ENTRY = 0x1b00;
export const WIRED_SYSTEM_VIDEO_ENTRY = 0x1b20;
export const WIRED_SYSTEM_KEYBOARD_ENTRY = 0x1b40;
export const WIRED_SYSTEM_CLOCK_ENTRY = 0x1b70;
const WAIT_ENTRY = 0x1b80;

const jumpTo = entry => `
        db 0eah
        dw ${entry}, 0f000h`;

/**
 * AH=86h waits CX:DX microseconds on PIT counter 0, which has 1.193182 clocks in each.
 * The guest may have changed its mode or divisor, so a wrap counts only the clocks down
 * to zero. The wait can then run a little long but never short.
 */
const WAIT = `
        org ${WAIT_ENTRY}
    wait_time:
        push ax
        push bx
        push cx
        push dx
        push si
        mov si,dx
        mov ax,12661                ; 0.193182 * 65536, rounded up
        mul dx
        mov bx,dx
        mov ax,12661
        mul cx
        add ax,bx
        adc dx,0
        add ax,1
        adc dx,0
        add si,ax
        adc cx,dx
        jc wait_too_long
        cli
        call read_counter
        mov bx,ax
    wait_clocks:
        sti
        nop
        cli
        call read_counter
        xchg ax,bx
        cmp ax,bx
        jb counter_wrapped
        sub ax,bx
    counter_wrapped:
        and dl,6
        cmp dl,6
        jne count_down
        shr ax,1                    ; Mode 3 counts by two.
    count_down:
        sub si,ax
        sbb cx,0
        jnc wait_clocks
        and byte ptr [bp+6],0feh
        jmp leave_wait
    wait_too_long:
        or byte ptr [bp+6],1
    leave_wait:
        pop si
        pop dx
        pop cx
        pop bx
        pop ax
        pop bp
        iret

    read_counter:
        mov al,0c2h                 ; Latch the status and count of counter 0.
        out 43h,al
        in al,40h
        mov dl,al
        in al,40h
        mov ah,al
        in al,40h
        xchg al,ah
        ret
`;

/**
 * Answers for functions the BIOS lacks. INT 15h finds no memory above 1 MiB in AH=88h and
 * waits in AH=86h if there is a timer. INT 10h from AH=10h and INT 16h leave the registers alone, and
 * INT 1Ah sets carry. Known functions go on to their own handlers.
 */
export function assembleWiredSystemServices({clockEntry, clockFunctions, pit}) {
    return assembleRaw(`
        push bp
        mov bp,sp
        cmp ah,88h
        je extended_memory
        ${pit ? 'cmp ah,86h\n        je wait_time' : ''}
        mov ah,86h
    refuse:
        or byte ptr [bp+6],1
        pop bp
        iret
    extended_memory:
        xor ax,ax
        and byte ptr [bp+6],0feh
        pop bp
        iret

        org ${WIRED_SYSTEM_VIDEO_ENTRY}
        cmp ah,10h
        jb video
        cmp ah,13h
        je video
        cmp ax,1104h
        je video
        iret
    video: ${jumpTo(WIRED_VIDEO_ENTRY)}

        org ${WIRED_SYSTEM_KEYBOARD_ENTRY}
        cmp ah,2
        jbe keyboard
        cmp ah,5
        je keyboard
        cmp ah,10h
        jb no_keyboard
        cmp ah,12h
        jbe keyboard
    no_keyboard:
        iret
    keyboard: ${jumpTo(WIRED_KEYBOARD_ENTRY)}

        org ${WIRED_SYSTEM_CLOCK_ENTRY}
        cmp ah,${clockFunctions}
        jb clock
        push bp
        mov bp,sp
        jmp refuse
    clock: ${jumpTo(clockEntry)}
        ${pit ? WAIT : ''}
    `, WIRED_SYSTEM_ENTRY);
}
