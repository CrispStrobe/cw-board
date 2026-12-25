import {assembleRaw} from '../i8086-asm.js';
import {WIRED_KEYBOARD_ENTRY} from './i80386dx-keyboard-rom.js';
import {TEXT_COLUMNS, TEXT_ROWS, WIRED_VIDEO_ENTRY} from './i80386dx-video-rom.js';

export const WIRED_SYSTEM_ENTRY = 0x1b00;
export const WIRED_SYSTEM_KEYBOARD_ENTRY = 0x1b40;
export const WIRED_SYSTEM_CLOCK_ENTRY = 0x1b70;
export const WIRED_RESTART_ENTRY = 0x1c00;
export const WIRED_SYSTEM_VIDEO_ENTRY = 0x1d80;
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
 * RESET and INT 19h arrive here. A running system leaves segments, floppy controller and head
 * where it used them last, and the bootstrap expects them as after power-on. The controller
 * is reset, drive A goes back to track 0, and the bootstrap then resets the controller again.
 */
const restart = bootstrap => `
        org ${WIRED_RESTART_ENTRY}
        cli
        cld
        xor ax,ax
        mov ds,ax
        mov es,ax
        mov ss,ax
        mov sp,8000h
        mov word ptr [64h],${WIRED_RESTART_ENTRY}
        mov word ptr [66h],0f000h
        mov word ptr [5ch],offset no_printer
        mov word ptr [5eh],0f000h
        mov dx,3f2h
        xor al,al
        out dx,al
        mov al,1ch
        out dx,al
        mov dx,3f5h
        mov cx,4                    ; One reply for each drive.
    reset_reply:
        mov al,8
        out dx,al
        in al,dx
        in al,dx
        loop reset_reply
        mov cx,4                    ; One command steps up to 77 tracks.
    recalibrate:
        mov al,7
        out dx,al
        xor al,al
        out dx,al
    wait_track:
        mov al,8
        out dx,al
        in al,dx
        cmp al,80h                  ; The drive is still moving.
        je wait_track
        mov ah,al
        in al,dx
        test ah,10h                 ; Track 0 is still further out.
        loopnz recalibrate
        mov dx,3f2h
        xor al,al
        out dx,al
        db 0eah
        dw ${bootstrap}, 0f000h

    no_printer:                     ; INT 17h: time-out, I/O error and no paper.
        mov ah,29h
        iret
`;

/**
 * Answers for functions the BIOS lacks. INT 15h finds no memory above 1 MiB in AH=88h and
 * waits in AH=86h if there is a timer. INT 16h leaves the registers alone, and INT 1Ah sets carry. Known functions go on to their own handlers.
 */
export function assembleWiredSystemServices({clockEntry, clockFunctions, pit, bootstrap}) {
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
        ${restart(bootstrap)}
    `, WIRED_SYSTEM_ENTRY);
}

/**
 * INT 10h on a text screen with one page. The video handler takes any call as one it knows and
 * any argument as valid, so this passes on only those that are. The rest leave the screen and the
 * registers alone, except that AH=04h reports no light pen. A cursor position off the
 * screen, which programs use to hide the cursor, becomes the start of the line below it.
 */
export function assembleWiredSystemVideo() {
    return assembleRaw(`
        cmp ah,0eh
        je video
        cmp ah,0fh
        je video
        cmp ax,1104h
        je default_font
        cmp ah,13h
        je string
        cmp ah,0ah
        ja ignore
        cmp ah,1
        je video
        jb mode
        cmp ah,4
        je light_pen
        jb first_page
        cmp ah,5
        je select_page
        cmp ah,7
        jbe window
    first_page:
        cmp bh,0
        jne ignore
        cmp ah,2
        jne video
        cmp dl,${TEXT_COLUMNS}
        jae off_screen
        cmp dh,${TEXT_ROWS}
        jbe video
    off_screen:
        push dx
        mov dx,${TEXT_ROWS << 8}
        pushf
        db 9ah
        dw ${WIRED_VIDEO_ENTRY}, 0f000h
        pop dx
        iret
    mode:
        push ax
        and al,7eh                  ; Modes 2 and 3 differ only in color burst.
        cmp al,2
        pop ax
        je video
        iret
    light_pen:
        mov ah,0
        iret
    select_page:
        cmp al,0
        je video
        iret
    default_font:
        cmp bl,0
        je video
        iret
    string:
        cmp al,3
        ja ignore
        cmp bh,0
        jne ignore
        cmp dh,${TEXT_ROWS}
        jae ignore
        cmp dl,${TEXT_COLUMNS}
        jae ignore
    video: ${jumpTo(WIRED_VIDEO_ENTRY)}
    window:
        cmp ch,${TEXT_ROWS}
        jae ignore
        cmp cl,${TEXT_COLUMNS}
        jae ignore
        cmp ch,dh
        ja ignore
        cmp cl,dl
        jbe video
    ignore:
        iret
    `, WIRED_SYSTEM_VIDEO_ENTRY);
}
