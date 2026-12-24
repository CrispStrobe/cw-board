import {assembleRaw} from '../i8086-asm.js';

export const WIRED_CLOCK_ENTRY = 0xc00;
export const WIRED_RTC_ENTRY = 0x1800;
export const WIRED_TIMER_IRQ_ENTRY = 0xc80;
export const WIRED_TIMER_HOOK_ENTRY = 0xcf0;
export const BIOS_TICKS = 0x46c;
export const BIOS_MIDNIGHT = 0x470;

const TICKS_PER_DAY = 0x1800b0;

const ALARM_DISPATCH = `
        cmp ah,6
        jne not_set_alarm
        jmp set_alarm
    not_set_alarm:
        cmp ah,7
        jne not_alarm
        jmp cancel_alarm
    not_alarm:`;

const ALARM_SERVICES = `
    set_alarm:
        mov al,0bh
        call read_clock
        test al,20h
        jz alarm_free
        or byte ptr [bp+6],1        ; An alarm is already set.
        jmp leave_rtc
    alarm_free:
        mov al,5
        mov ah,ch
        call write_clock
        mov al,3
        mov ah,cl
        call write_clock
        mov al,1
        mov ah,dh
        call write_clock
        in al,0a1h                  ; Unmask IRQ8 on the secondary PIC.
        and al,0feh
        out 0a1h,al
        mov al,0ch                  ; Drop a match from before.
        call read_clock
        mov al,0bh
        call read_clock
        or al,20h
        jmp store_alarm
    cancel_alarm:
        mov al,0bh
        call read_clock
        and al,0dfh
    store_alarm:
        mov ah,al
        mov al,0bh
        call write_clock
        jmp leave_rtc
`;

// INT entered with interrupts off, so the registers read after UIP falls belong to one second.
const rtcServices = alarm => `
    date_services:
        push bp
        mov bp,sp
        and byte ptr [bp+6],0feh
        push ax
        ${alarm ? ALARM_DISPATCH : ''}
        cmp ah,2
        je read_time
        cmp ah,4
        je read_date
        push ax
        mov al,0bh
        call read_clock
        or al,80h
        mov ah,al
        mov al,0bh
        call write_clock
        pop ax
        cmp ah,5
        je write_date

        mov al,4
        mov ah,ch
        call write_clock
        mov al,2
        mov ah,cl
        call write_clock
        mov al,0
        mov ah,dh
        call write_clock
        jmp start_clock

    write_date:
        mov al,32h
        mov ah,ch
        call write_clock
        mov al,9
        mov ah,cl
        call write_clock
        mov al,8
        mov ah,dh
        call write_clock
        mov al,7
        mov ah,dl
        call write_clock

    start_clock:
        mov al,0bh
        call read_clock
        and al,7fh
        mov ah,al
        mov al,0bh
        call write_clock
        jmp leave_rtc

    read_time:
        call wait_update
        mov al,4
        call read_clock
        mov ch,al
        mov al,2
        call read_clock
        mov cl,al
        mov al,0
        call read_clock
        mov dh,al
        mov dl,0
        jmp leave_rtc

    read_date:
        call wait_update
        mov al,32h
        call read_clock
        mov ch,al
        mov al,9
        call read_clock
        mov cl,al
        mov al,8
        call read_clock
        mov dh,al
        mov al,7
        call read_clock
        mov dl,al

    leave_rtc:
        pop ax
        pop bp
        iret

    wait_update:
        mov al,0ah
        call read_clock
        test al,80h
        jnz wait_update
        ret

    read_clock:
        out 70h,al
        in al,71h
        ret

    write_clock:
        out 70h,al
        mov al,ah
        out 71h,al
        ret
        ${alarm ? ALARM_SERVICES : ''}
`;

const NO_RTC = `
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
`;

export function assembleWiredClock({rtc = false, alarm = false} = {}) {
    return assembleRaw(`
        cmp ah,0
        je read_ticks
        cmp ah,1
        je write_ticks

        ${rtc ? 'jmp date_services' : NO_RTC}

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
        ${rtc ? rtcServices(alarm) : ''}
    `, rtc ? WIRED_RTC_ENTRY : WIRED_CLOCK_ENTRY);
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
