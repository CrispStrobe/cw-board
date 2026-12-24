import {assembleRaw} from '../i8086-asm.js';

export const WIRED_CLOCK_ENTRY = 0xc00;
export const WIRED_TIMER_IRQ_ENTRY = 0xc80;
export const WIRED_TIMER_HOOK_ENTRY = 0xcf0;
export const BIOS_TICKS = 0x46c;
export const BIOS_MIDNIGHT = 0x470;

const TICKS_PER_DAY = 0x1800b0;

export function assembleWiredClock() {
    return assembleRaw(`
        cmp ah,0
        je read_ticks
        cmp ah,1
        je write_ticks

        ; The AT date and time services require a real-time clock.
        push bp
        mov bp,sp
        or byte ptr [bp+6],1
        cmp ah,3
        je leave_rtc
        cmp ah,5
        je leave_rtc
        xor cx,cx
        xor dx,dx
    leave_rtc:
        pop bp
        iret

    read_ticks:
        push ds
        push ax
        xor ax,ax
        mov ds,ax
        pop ax
        mov dx,[${BIOS_TICKS}]
        mov cx,[${BIOS_TICKS + 2}]
        mov al,[${BIOS_MIDNIGHT}]
        mov byte ptr [${BIOS_MIDNIGHT}],0
        pop ds
        iret

    write_ticks:
        push ds
        push ax
        xor ax,ax
        mov ds,ax
        pop ax
        mov [${BIOS_TICKS}],dx
        mov [${BIOS_TICKS + 2}],cx
        mov byte ptr [${BIOS_MIDNIGHT}],0
        pop ds
        iret
    `, WIRED_CLOCK_ENTRY);
}

export function assembleWiredTimerIRQ() {
    return assembleRaw(`
        push ax
        push cx
        push dx
        push ds
        xor ax,ax
        mov ds,ax
        mov dx,[${BIOS_TICKS}]
        mov cx,[${BIOS_TICKS + 2}]
        add dx,1
        adc cx,0
        cmp cx,${TICKS_PER_DAY >>> 16}
        jb store_ticks
        jne midnight
        cmp dx,${TICKS_PER_DAY & 0xffff}
        jb store_ticks
    midnight:
        xor cx,cx
        xor dx,dx
        inc byte ptr [${BIOS_MIDNIGHT}]
    store_ticks:
        mov [${BIOS_TICKS}],dx
        mov [${BIOS_TICKS + 2}],cx
        int 1ch
        mov al,20h
        out 20h,al
        pop ds
        pop dx
        pop cx
        pop ax
        iret
    `, WIRED_TIMER_IRQ_ENTRY);
}
