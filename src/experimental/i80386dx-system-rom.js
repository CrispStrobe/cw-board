import {assembleRaw} from '../i8086-asm.js';
import {WIRED_KEYBOARD_ENTRY} from './i80386dx-keyboard-rom.js';
import {WIRED_VIDEO_ENTRY} from './i80386dx-video-rom.js';

export const WIRED_SYSTEM_ENTRY = 0x1b00;
export const WIRED_SYSTEM_VIDEO_ENTRY = 0x1b20;
export const WIRED_SYSTEM_KEYBOARD_ENTRY = 0x1b40;
export const WIRED_SYSTEM_CLOCK_ENTRY = 0x1b70;

const jumpTo = entry => `
        db 0eah
        dw ${entry}, 0f000h`;

/**
 * Answers for functions the BIOS lacks. INT 15h finds no memory above 1 MiB in AH=88h and
 * has nothing else. INT 10h from AH=10h and INT 16h leave the registers alone, and
 * INT 1Ah sets carry. Known functions go on to their own handlers.
 */
export function assembleWiredSystemServices({clockEntry, clockFunctions}) {
    return assembleRaw(`
        push bp
        mov bp,sp
        cmp ah,88h
        je extended_memory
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
    `, WIRED_SYSTEM_ENTRY);
}
