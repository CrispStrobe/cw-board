import {assembleRaw} from '../i8086-asm.js';

export const WIRED_PIC_SETUP_ENTRY = 0x1a00;

const VECTOR = irq => (0x70 + irq - 8) * 4;
const install = (address, label) => `
        mov ax,offset ${label}
        mov [${address}],ax
        mov word ptr [${address + 2}],0f000h`;

/**
 * Set up both PICs of an AT: vectors 08h to 0Fh and 70h to 77h, with only the
 * floppy, the cascade and the coprocessor's IRQ13 unmasked. A far call reaches it once a stack exists.
 */
export function assembleWiredPICSetup({rtc = false, npx = false} = {}) {
    return assembleRaw(`
        push ax
        push ds
        mov al,11h
        out 20h,al
        out 0a0h,al
        mov al,8
        out 21h,al
        mov al,70h
        out 0a1h,al
        mov al,4                    ; The secondary is on IR2.
        out 21h,al
        mov al,2
        out 0a1h,al
        mov al,1
        out 21h,al
        out 0a1h,al
        mov al,0bbh
        out 21h,al
        mov al,${npx ? '0dfh' : '0ffh'}
        out 0a1h,al

        xor ax,ax
        mov ds,ax
        ${install(0x0a * 4, 'end_primary')}
        ${install(0x4a * 4, 'no_alarm')}
        ${install(VECTOR(8), rtc ? 'clock_irq' : 'end_secondary')}
        ${install(VECTOR(9), 'redirect_irq9')}
        ${[10, 11, 12, 13, 14, 15].map(irq => install(VECTOR(irq), npx && irq === 13 ? 'numeric_error' : 'end_secondary')).join('')}
        ${npx ? install(2 * 4, 'no_alarm') : ''}
        pop ds
        pop ax
        retf

    clock_irq:
        push ax
        mov al,0bh
        out 70h,al
        in al,71h
        mov ah,al
        mov al,0ch                  ; Reading register C releases IRQ8.
        out 70h,al
        in al,71h
        and al,ah
        test al,20h
        jz clock_done
        int 4ah
    clock_done:
        pop ax
        jmp end_secondary

${npx ? `    numeric_error:                  ; Programs handle a numeric error in INT 02h.
        push ax
        xor al,al
        out 0f0h,al
        mov al,20h
        out 0a0h,al
        out 20h,al
        pop ax
        int 2
        iret
` : ''}
    redirect_irq9:                  ; A card on the old IRQ2 line expects INT 0Ah.
        push ax
        mov al,20h
        out 0a0h,al
        pop ax
        int 0ah
        iret

    end_secondary:
        push ax
        mov al,20h
        out 0a0h,al
        out 20h,al
        pop ax
        iret

    end_primary:
        push ax
        mov al,20h
        out 20h,al
        pop ax
    no_alarm:
        iret
    `, WIRED_PIC_SETUP_ENTRY);
}
