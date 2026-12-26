import {assembleRaw} from '../../src/i8086-asm.js';
import {createI80386DXBootROM} from '../../src/experimental/i80386dx-memory-board.js';

/** Physical addresses which the program leaves its results at. */
export const PROTECTED = Object.freeze({
    ticks: 0x500, syscalls: 0x502, emulated: 0x504, faultAddress: 0x508, locked: 0x50c, sum: 0x50e,
    unmappedFrame: 0x8000, mappedFrame: 0x9000, marker: 0x1234, exitPost: 0xc5
});

/**
 * A program for paged protected mode with a ring 3 task. The task touches an
 * absent page, writes to a port it may not use, makes system calls and waits
 * for three timer interrupts. Its segments are 16-bit, for the assembler.
 * `timerWork` runs in the ring 0 timer handler, which keeps AX and DS for it.
 */
export function createProtectedModeROM({timerWork = ''} = {}) {
    const gates = {
        0x0d: ['general_protection', 0x8e00], 0x0e: ['page_fault', 0x8e00],
        0x20: ['timer', 0x8600], 0x30: ['system_call', 0xe600]
    };
    const idt = Array.from({length: 0x31}, (_, vector) => {
        const [handler, access] = gates[vector] ?? ['unexpected', 0x8e00];
        return `dw offset ${handler}\ndw 8\ndw ${access}\ndw 0`;
    }).join('\n');
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(`
        cli
        xor ax,ax
        mov ds,ax
        mov ss,ax
        mov sp,7000h
        mov si,offset gdt
        mov di,1800h
        mov cx,24
    copy_gdt:
        mov ax,cs:[si]
        mov [di],ax
        add si,2
        add di,2
        loop copy_gdt
        mov word ptr [1a04h],6f00h      ; ESP0 and SS0 of the TSS
        mov word ptr [1a08h],10h
        mov word ptr [1a66h],68h        ; No I/O bitmap
        mov word ptr [2000h],3007h      ; Page directory
        xor ax,ax
        mov di,3000h
        mov dx,7
        mov cx,256
    identity:
        mov [di],dx
        mov [di+2],ax
        add di,4
        add dx,1000h
        adc ax,0
        loop identity
        mov word ptr [3020h],0          ; Page 8000h is absent
        db 2eh, 0fh, 01h, 16h           ; LGDT CS:[gdt_pointer]
        dw offset gdt_pointer
        db 2eh, 0fh, 01h, 1eh           ; LIDT CS:[idt_pointer]
        dw offset idt_pointer
        db 66h, 0b8h, 0, 20h, 0, 0      ; MOV EAX,2000h
        db 0fh, 22h, 0d8h               ; MOV CR3,EAX
        db 66h, 0b8h, 1, 0, 0, 80h      ; MOV EAX,80000001h
        db 0fh, 22h, 0c0h               ; MOV CR0,EAX
        db 0eah                         ; JMP 08h:protected
        dw offset protected
        dw 8

    protected:
        mov ax,10h
        mov ds,ax
        mov es,ax
        mov ss,ax
        mov sp,6f00h
        mov ax,28h
        db 0fh, 00h, 0d8h               ; LTR AX
        mov al,13h
        out 20h,al
        mov al,20h
        out 21h,al
        mov al,1
        out 21h,al
        mov al,34h                      ; Counter 0, mode 2
        out 43h,al
        mov al,0
        out 40h,al
        mov al,8
        out 40h,al
        mov ax,23h
        push ax
        mov ax,6800h
        push ax
        mov ax,202h                     ; IF, with IOPL 0
        push ax
        mov ax,1bh
        push ax
        mov ax,offset user
        push ax
        iret

    user:
        mov ax,23h
        mov ds,ax
        mov bx,8000h
        mov word ptr [bx],${PROTECTED.marker}
        mov al,5ah
        out 80h,al
        mov cx,40
    work:
        db 0f0h                         ; LOCK
        inc word ptr [${PROTECTED.locked}]
        mov ax,cx
        add [${PROTECTED.sum}],ax
        loop work
        mov ax,1
        int 30h
    wait_ticks:
        cmp word ptr [${PROTECTED.ticks}],3
        jb wait_ticks
        mov ax,[bx]
        cmp ax,${PROTECTED.marker}
        jne wait_ticks
        mov ax,2
        int 30h

    timer:
        push ax
        push ds
        mov ax,10h
        mov ds,ax
        inc word ptr [${PROTECTED.ticks}]
        mov al,20h
        out 20h,al
        ${timerWork}
        pop ds
        pop ax
        iret

    system_call:
        push ds
        push ax
        mov ax,10h
        mov ds,ax
        inc word ptr [${PROTECTED.syscalls}]
        pop ax
        cmp ax,2
        je leave
        pop ds
        iret
    leave:
        mov al,${PROTECTED.exitPost}
        out 80h,al
        hlt

    page_fault:
        db 66h
        push ax
        push ds
        mov ax,10h
        mov ds,ax
        db 0fh, 20h, 0d0h               ; MOV EAX,CR2
        db 66h
        mov [${PROTECTED.faultAddress}],ax
        mov word ptr [3020h],9007h
        db 0fh, 20h, 0d8h               ; MOV EAX,CR3
        db 0fh, 22h, 0d8h               ; MOV CR3,EAX
        pop ds
        db 66h
        pop ax
        add sp,4                        ; Error code
        db 66h
        iret

    general_protection:                 ; Perform OUT imm8,AL for the task
        push bp
        mov bp,sp
        push ax
        push bx
        push ds
        mov bx,10h
        mov ds,bx
        mov bx,[bp+6]
        cmp byte ptr cs:[bx],0e6h
        jne unexpected
        cmp byte ptr cs:[bx+1],80h
        jne unexpected
        out 80h,al
        inc word ptr [${PROTECTED.emulated}]
        add word ptr [bp+6],2
        pop ds
        pop bx
        pop ax
        pop bp
        add sp,4
        db 66h
        iret

    unexpected:
        mov al,0eeh
        out 80h,al
        hlt

    gdt:
        dw 0, 0, 0, 0
        dw 0ffffh, 0, 9a0fh, 0          ; 08h: kernel code at F0000h
        dw 0ffffh, 0, 9200h, 0          ; 10h: kernel data
        dw 0ffffh, 0, 0fa0fh, 0         ; 18h: user code
        dw 0ffffh, 0, 0f200h, 0         ; 20h: user data
        dw 67h, 1a00h, 8900h, 0         ; 28h: TSS
    gdt_pointer:
        dw 47
        dw 1800h, 0
    idt_pointer:
        dw 187h
        dw offset idt, 0fh
    idt:
        ${idt}
    `, 0x100), 0x100);
    return rom;
}
