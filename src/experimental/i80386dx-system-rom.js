import {assembleRaw} from '../i8086-asm.js';

export const WIRED_SYSTEM_ENTRY = 0x1b00;

/** INT 15h: AH=88h finds no memory above 1 MiB, and other functions report that they are missing. */
export function assembleWiredSystemServices() {
    return assembleRaw(`
        push bp
        mov bp,sp
        cmp ah,88h
        je extended_memory
        mov ah,86h
        or byte ptr [bp+6],1
        pop bp
        iret
    extended_memory:
        xor ax,ax
        and byte ptr [bp+6],0feh
        pop bp
        iret
    `, WIRED_SYSTEM_ENTRY);
}
