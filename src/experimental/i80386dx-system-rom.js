import {assembleRaw} from '../i8086-asm.js';
import {WIRED_KEYBOARD_ENTRY} from './i80386dx-keyboard-rom.js';
import {TEXT_COLUMNS, TEXT_ROWS, WIRED_VIDEO_ENTRY} from './i80386dx-video-rom.js';

export const WIRED_SYSTEM_ENTRY = 0x1b00;
export const WIRED_SYSTEM_KEYBOARD_ENTRY = 0x1b40;
export const WIRED_SYSTEM_CLOCK_ENTRY = 0x1b70;
export const WIRED_RESTART_ENTRY = 0x1c00;
export const WIRED_SYSTEM_VIDEO_ENTRY = 0x1d80;
export const WIRED_EXTENDED_ENTRY = 0x2100;
const WAIT_ENTRY = 0x1b80;
/** The model byte of an AT and where a program finds it in the ROM. */
export const WIRED_MODEL = 0xfc;
export const WIRED_MODEL_ADDRESS = 0xfffe;
/** The date of this ROM as MM/DD/YY, which a program finds after the reset jump. */
export const WIRED_BIOS_DATE = '12/27/26';
export const WIRED_BIOS_DATE_ADDRESS = 0xfff5;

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

/** AH=C0h: the length of the table behind it, model, submodel, revision and five feature bytes. */
const configuration = keyboard => `
    configuration:
        push cs
        pop es
        mov bx,offset machine
        mov ah,0
        jmp succeed
    machine:
        dw 8
        db ${WIRED_MODEL}, 1, 0
        db ${keyboard ? '70h                      ; A second 8259, a real-time clock and INT 15h AH=4Fh.' :
        '60h                      ; A second 8259 and a real-time clock.'}
        db 0, 0, 0, 0
`;

const fill = (first, last) => `
        mov di,${first * 4}
        mov cx,${last - first + 1}
        db 66h
        rep stosw`;
/**
 * A program may call an interrupt nobody serves to see whether a driver answers, as with a
 * debugger's INT 68h, so on an AT these return. User vectors 60h to 66h and vector 79h are
 * zero, and so are the processor's exceptions and the lines without a device, which stop the board.
 */
const VECTORS = `
        db 66h
        xor ax,ax
        ${fill(0, 0xff)}
        db 66h, 0b8h                ; MOV EAX with the far pointer.
        dw offset unused_vector, 0f000h
        mov [14h],ax
        mov word ptr [16h],0f000h
        ${fill(0x0f, 0x5f)}
        ${fill(0x67, 0x78)}
        ${fill(0x7a, 0xff)}
        xor ax,ax`;

/**
 * RESET and INT 19h arrive here. A running system leaves segments, floppy controller and head
 * where it used them last, and the bootstrap expects them as after power-on. The controller
 * is reset, drive A goes back to track 0, and the bootstrap then resets the controller again.
 */
const restart = (bootstrap, at) => `
        org ${WIRED_RESTART_ENTRY}
        cli
        cld
        xor ax,ax
        mov ds,ax
        mov es,ax
        mov ss,ax
        mov sp,8000h
        ${at ? VECTORS : ''}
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
    unused_vector:
        iret
`;

/**
 * Answers for functions the BIOS lacks. INT 15h finds no memory above 1 MiB in AH=88h and
 * waits in AH=86h if there is a timer. A board with the interrupt controllers and clock of an
 * AT describes itself in AH=C0h. INT 16h leaves the registers alone, and INT 1Ah sets carry. Known functions go on to their own handlers.
 */
export function assembleWiredSystemServices({clockEntry, clockFunctions, pit, bootstrap, at, keyboard = false}) {
    return assembleRaw(`
        push bp
        mov bp,sp
        cmp ah,88h
        je extended_memory
        ${pit ? 'cmp ah,86h\n        je wait_time' : ''}
        ${at ? 'cmp ah,0c0h\n        je configuration' : ''}
        mov ah,86h
    refuse:
        or byte ptr [bp+6],1
        pop bp
        iret
    extended_memory:
        xor ax,ax
    succeed:
        and byte ptr [bp+6],0feh
        pop bp
        iret
        ${at ? configuration(keyboard) : ''}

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
        ${restart(bootstrap, at)}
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

/**
 * INT 15h on a board with memory above 1 MiB: its size in AH=88h and AX=E801h, the block move
 * in AH=87h and the A20 gate in AX=2400h to 2403h. Other functions go on to the handler above.
 *
 * AH=87h takes CX words and a table of six descriptors at ES:SI, of which the caller fills in the
 * source and the destination. The move runs in protected mode with interrupts off. It opens the
 * A20 gate and leaves it as it was.
 */
export function assembleWiredExtendedServices(extendedBytes, {keyboard = false} = {}) {
    return assembleRaw(`
        cmp ah,88h
        je memory_size
        cmp ah,87h
        je block_move
        cmp ax,2400h
        jb other
        cmp ax,2403h
        jbe a20_gate
        cmp ax,0e801h
        je memory_sizes
    other: ${jumpTo(WIRED_SYSTEM_ENTRY)}

    memory_sizes:                   ; KiB below 16 MiB, then 64 KiB blocks above.
        xor bx,bx
        xor dx,dx
        mov cx,${extendedBytes >>> 10}
    memory_size:
        mov ax,${extendedBytes >>> 10}
    succeed:
        push bp
        mov bp,sp
        and byte ptr [bp+6],0feh
        pop bp
        iret

    a20_gate:
        cmp al,2
        je a20_state
        ja a20_support
        add al,al
        out 92h,al
        shr al,1
${keyboard ? `        jnz a20_opened              ; Closing takes both lines to the gate.
        mov al,0d1h
        out 64h,al
        mov al,0ddh
        out 60h,al
        mov al,0
    a20_opened:
` : ''}        mov ah,0
        jmp succeed
    a20_state:
${keyboard ? `        mov al,0d0h                 ; Either line opens the gate.
        out 64h,al
        in al,60h
        mov ah,al
        in al,92h
        or al,ah
        and al,2
` : `        in al,92h
`}        shr al,1
        mov ah,0
        jmp succeed
    a20_support:
        mov bx,${keyboard ? '3                    ; The keyboard controller and port 92h.' : '2                    ; Port 92h, no keyboard controller.'}
        mov ah,0
        jmp succeed

    block_move:
        push bp
        mov bp,sp
        and byte ptr [bp+6],0feh
        push ax
        push cx
        push dx
        push si
        push di
        push ds
        push es
        cld
        mov byte ptr [bp-1],0
        jcxz moved
        cmp cx,8000h
        ja refuse_move
        mov di,cx                   ; The last offset each segment must reach.
        add di,di
        dec di
        cmp es:[si+10h],di
        jae source_fits
        test byte ptr es:[si+16h],8fh
        jz refuse_move
    source_fits:
        cmp es:[si+18h],di
        jae destination_fits
        test byte ptr es:[si+1eh],8fh
        jz refuse_move
    destination_fits:
        mov byte ptr es:[si+15h],93h
        mov byte ptr es:[si+1dh],93h
        mov ax,es
        mov dx,16
        mul dx
        add ax,si
        adc dx,0
        mov word ptr es:[si+8],2fh  ; The table itself, which LGDT reads here.
        mov es:[si+0ah],ax
        mov dh,93h
        mov es:[si+0ch],dx
        mov word ptr es:[si+0eh],0
        mov word ptr es:[si+20h],0ffffh
        mov word ptr es:[si+22h],0
        mov word ptr es:[si+24h],9b0fh
        mov word ptr es:[si+26h],0
        mov ax,ss
        mov dx,16
        mul dx
        mov word ptr es:[si+28h],0ffffh
        mov es:[si+2ah],ax
        mov dh,93h
        mov es:[si+2ch],dx
        mov word ptr es:[si+2eh],0
        cli
        in al,92h
        mov dl,al
        mov al,2
        out 92h,al
        db 66h,50h                  ; push eax
        db 26h,0fh,01h,54h,08h      ; lgdt es:[si+8]
        db 0fh,20h,0c0h             ; mov eax,cr0
        or al,1
        db 0fh,22h,0c0h             ; mov cr0,eax
        db 0eah
        dw offset protected, 20h
    protected:
        mov ax,10h
        mov ds,ax
        mov ax,18h
        mov es,ax
        xor si,si
        xor di,di
        shr cx,1
        db 0f3h,66h,0a5h            ; rep movsd
        adc cx,cx
        rep movsw
        mov ax,28h                  ; Real mode needs segments of 64 KiB again.
        mov ds,ax
        mov es,ax
        db 0fh,20h,0c0h
        and al,0feh
        db 0fh,22h,0c0h
        db 0eah
        dw offset real, 0f000h
    real:
        db 66h,58h                  ; pop eax
        mov al,dl
        out 92h,al
    moved:
        pop es
        pop ds
        pop di
        pop si
        pop dx
        pop cx
        pop ax
        pop bp
        iret
    refuse_move:
        mov byte ptr [bp-1],2
        or byte ptr [bp+6],1
        jmp moved
    `, WIRED_EXTENDED_ENTRY, {longJumps: true});
}
