import {assembleRaw} from '../i8086-asm.js';
import {PRINTER_PORT_BASE} from './i80386dx-printer-port.js';

export const WIRED_PRINTER_SETUP_ENTRY = 0x6000;
const TIMEOUT = 20;

/**
 * INT 17h for one printer, and the setup which the bootstrap calls. AH=00h waits
 * for BUSY to fall, for at most the BIOS data area's count of 65,536 looks, and then
 * strobes the byte. AH=01h pulses INIT#, and AH=02h reads the status. A port which
 * is not there, or another function, gets time-out, I/O error and no paper.
 */
export function assembleWiredPrinter() {
    return assembleRaw(`
        push ax
        push dx
        mov word ptr [5ch],offset printer
        mov word ptr [5eh],0f000h
        mov word ptr [408h],${PRINTER_PORT_BASE}
        mov byte ptr [478h],${TIMEOUT}
        and byte ptr [411h],3fh
        or byte ptr [411h],40h      ; One printer.
        mov ah,1
        xor dx,dx
        int 17h
        pop dx
        pop ax
        retf

    printer:
        sti
        push dx
        push bx
        push si
        push ds
        cmp dx,3
        jae refuse
        mov bh,al
        xor si,si
        mov ds,si
        mov si,dx
        mov bl,[si+478h]
        shl si,1
        mov dx,[si+408h]
        or dx,dx
        jz refuse
        or ah,ah
        jz print
        dec ah
        jz initialize
        dec ah
        jz status
    refuse:
        mov ah,29h
    leave:
        pop ds
        pop si
        pop bx
        pop dx
        iret

    print:
        out dx,al
        inc dx
        in al,dx
        test al,80h
        jnz strobe
        mov ax,90feh                ; A multitasking program may run others now.
        int 15h
        push cx
    look_longer:
        xor cx,cx
    look:
        in al,dx
        test al,80h
        loopz look
        jnz ready
        dec bl
        jnz look_longer
        pop cx
        mov ah,al
        and ah,0f8h
        or ah,1
        jmp flip
    ready:
        pop cx
    strobe:
        inc dx
        mov al,0dh
        cli
        out dx,al
        jmp strobe_end
    strobe_end:
        mov al,0ch
        out dx,al
        sti
        dec dx
        dec dx
    status:
        inc dx
        in al,dx
        and al,0f8h
        mov ah,al
    flip:
        mov al,bh
        xor ah,48h
        jmp leave

    initialize:
        inc dx
        inc dx
        mov al,8
        out dx,al
        mov ax,1000
    initializing:
        dec ax
        jnz initializing
        mov al,0ch
        out dx,al
        dec dx
        dec dx
        jmp status
`, WIRED_PRINTER_SETUP_ENTRY, {longJumps: true});
}
