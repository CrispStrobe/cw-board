import {assembleRaw} from '../i8086-asm.js';
import {WIRED_INT13_ENTRY} from './i80386dx-int13-rom.js';

/** Far-called by the bootstrap once the interrupt controllers are ready. */
export const WIRED_DISK_SETUP_ENTRY = 0x2300;
/** The far jump which starts the system on the hard disk. */
export const WIRED_DISK_BOOT_ENTRY = 0x2303;
const DISK_ENTRY = 0x2306;

const install = (vector, label) => `
        mov word ptr [${vector * 4}],${label}
        mov word ptr [${vector * 4 + 2}],0f000h`;

/**
 * INT 13h for hard disk 80h, polled data with an interrupt for each sector. Diskette
 * calls go on to the diskette service, which INT 40h also reaches. The functions are
 * 00h to 04h, 08h, 09h, 0Ch, 0Dh, 10h, 11h, 14h and 15h. Others, such as those with
 * sector numbers instead of cylinders, end with status 01h.
 */
export function assembleWiredDisk({cylinders, heads, sectors}) {
    const last = cylinders - 1;
    const total = cylinders * heads * sectors;
    return assembleRaw(`
        jmp near ptr setup
        jmp near ptr boot

        cmp dl,80h                  ; INT 13h arrives here.
        jae fixed_disk
        db 0eah
        dw ${WIRED_INT13_ENTRY}, 0f000h
    fixed_disk:
        sti
        cld
        push bp
        mov bp,sp
        push ax                     ; [bp-2]
        push bx                     ; [bp-4]
        push cx                     ; [bp-6]
        push dx                     ; [bp-8]
        push si
        push di
        push ds
        push es
        mov bx,40h
        mov ds,bx
        mov bx,[bp-4]
        sub dl,80h
        cmp dl,[75h]
        jae no_drive
        cmp ah,2
        je read_sectors
        cmp ah,3
        je write_sectors
        cmp ah,4
        je verify_sectors
        cmp ah,8
        je drive_parameters
        cmp ah,15h
        je drive_type
        cmp ah,1
        je last_status
        cmp ah,0
        je reset_disk
        cmp ah,0dh
        je reset_disk
        cmp ah,9
        je initialize_disk
        cmp ah,0ch
        je seek
        cmp ah,10h
        je test_ready
        cmp ah,11h
        je recalibrate
        cmp ah,14h
        je diagnose
    refuse:
        mov ah,1
    finish:                         ; The status is in AH.
        mov [74h],ah
    answer:
        mov [bp-1],ah
        and byte ptr [bp+6],0feh
        cmp ah,0
        je return
        or byte ptr [bp+6],1
    return:
        pop es
        pop ds
        pop di
        pop si
        pop dx
        pop cx
        pop bx
        pop ax
        pop bp
        iret

    no_drive:
        cmp ah,15h
        jne no_parameters
        mov ah,0                    ; Success, and there is no such drive.
        jmp answer
    no_parameters:
        cmp ah,8
        jne refuse
        mov ah,7
        jmp finish

    last_status:
        mov ah,[74h]
        jmp answer

    drive_parameters:
        mov word ptr [bp-2],0
        mov word ptr [bp-6],${((last & 0xff) << 8) | ((last >>> 8) << 6) | sectors}
        mov dh,${heads - 1}
        mov dl,[75h]
        mov [bp-8],dx
        mov ah,0
        jmp finish

    drive_type:
        mov byte ptr [74h],0
        mov byte ptr [bp-1],3
        mov word ptr [bp-6],${total >>> 16}
        mov word ptr [bp-8],${total & 0xffff}
        and byte ptr [bp+6],0feh
        jmp return

    reset_disk:
        call reset
        mov ah,0
        jnc finish
        mov ah,5
        jmp finish

    initialize_disk:
        call set_geometry
        jmp finish

    recalibrate:
        mov al,10h
        jmp simple
    seek:
        xor bx,bx                   ; CL has no sector number here.
        mov al,70h
        jmp send
    diagnose:
        mov al,90h
    simple:
        mov bh,3fh
        jmp send
    verify_sectors:
        call check_sectors
        mov al,40h
    send:
        call issue
        jc time_out
        call wait_interrupt
        jc time_out
        test al,21h
        jnz disk_error
        mov ah,0
        jmp finish

    test_ready:
        mov dx,3f6h
        in al,dx
        and al,0c0h
        cmp al,40h
        mov ah,0
        je finish
        mov ah,0aah
        jmp finish

    read_sectors:
        call check_sectors
        call place_buffer
        mov al,20h
        call issue
        jc time_out
        mov bl,[bp-2]
    read_sector:
        call wait_interrupt
        jc time_out
        test al,21h
        jnz disk_error
        mov dx,1f0h
        mov cx,256
        db 0f3h, 6dh                ; REP INSW
        dec bl
        jnz read_sector
        mov ah,0
        jmp finish

    write_sectors:
        call check_sectors
        call place_buffer
        mov si,di
        mov al,30h
        call issue
        jc time_out
        mov bl,[bp-2]
    write_sector:
        call wait_idle
        jc time_out
        test al,8
        jz disk_error
        push ds
        mov ax,es
        mov ds,ax
        mov dx,1f0h
        mov cx,256
        db 0f3h, 6fh                ; REP OUTSW
        pop ds
        call wait_interrupt
        jc time_out
        test al,21h
        jnz disk_error
        dec bl
        jnz write_sector
        mov ah,0
        jmp finish

    time_out:
        call reset
        mov ah,80h
        jmp finish

    disk_error:
        mov dx,1f7h                 ; Release the interrupt line.
        in al,dx
        mov dx,1f1h
        in al,dx
        mov ah,4
        test al,10h                 ; There is no such sector.
        jnz finish
        mov ah,10h
        test al,40h
        jnz finish
        mov ah,20h
        jmp finish

    check_sectors:                  ; A bad count, sector or head does not return here.
        mov bh,3fh
        test byte ptr [bp-6],3fh
        jz bad_sectors
        test byte ptr [bp-7],0f0h
        jnz bad_sectors
        mov al,[bp-2]
        dec al
        cmp al,80h
        jae bad_sectors
        ret
    bad_sectors:
        pop ax
        jmp refuse

    place_buffer:                   ; ES:DI, moved to a new segment only if this one ends too soon.
        mov di,[bp-4]
        mov ah,[bp-2]
        xor al,al
        add ax,ax
        dec ax
        add ax,di
        jnc buffer_placed
        mov ax,di
        shr ax,4
        mov dx,es
        add dx,ax
        mov es,dx
        and di,15
        jz buffer_placed
        cmp byte ptr [bp-2],80h
        jne buffer_placed
        pop ax
        mov ah,9
        jmp finish
    buffer_placed:
        ret

    issue:                          ; Command AL for the caller's sectors, with BH as the mask of the first.
        push ax
        call wait_idle
        jc not_issued
        mov dx,1f2h
        mov al,[bp-2]
        out dx,al
        inc dx
        mov al,[bp-6]
        and al,bh
        jnz sector_known
        inc al
    sector_known:
        out dx,al
        inc dx
        mov al,[bp-5]
        out dx,al
        inc dx
        mov al,[bp-6]
        shr al,6
        out dx,al
        inc dx
        mov al,[bp-7]
        and al,0fh
        or al,0a0h
        out dx,al
        inc dx
        pop ax
    command:
        mov byte ptr [8eh],0
        out dx,al
        clc
        ret
    not_issued:
        pop ax
        ret

    wait_idle:                      ; Carry after a time-out, otherwise the status in AL.
        mov dx,3f6h
        xor cx,cx
    still_busy:
        in al,dx
        test al,80h
        jz idle
        loop still_busy
        stc
    idle:
        ret

    wait_interrupt:                 ; Carry after a time-out, otherwise the status in AL.
        xor cx,cx
    no_interrupt:
        test byte ptr [8eh],80h
        jnz interrupted
        loop no_interrupt
        stc
        ret
    interrupted:
        mov byte ptr [8eh],0
        mov dx,1f7h
        in al,dx
        clc
        ret

    reset:
        mov dx,3f6h
        mov al,4
        out dx,al
        mov cx,16
    reset_pulse:
        loop reset_pulse
        mov al,0
        out dx,al
        call wait_idle
        jc reset_done
        call set_geometry
        cmp ah,1
        cmc
    reset_done:
        ret

    set_geometry:                   ; The status in AH.
        mov dx,1f2h
        mov al,${sectors}
        out dx,al
        mov dx,1f6h
        mov al,${0xa0 | (heads - 1)}
        out dx,al
        inc dx
        mov al,91h
        call command
        call wait_interrupt
        mov ah,80h
        jc geometry_set
        mov ah,7
        test al,21h
        jnz geometry_set
        mov ah,0
    geometry_set:
        ret

    disk_irq:
        push ax
        push ds
        mov ax,40h
        mov ds,ax
        mov byte ptr [8eh],0ffh
        mov al,20h
        out 0a0h,al
        out 20h,al
        pop ds
        pop ax
        iret

    setup:
        pushf
        push ax
        push cx
        push dx
        push ds
        xor ax,ax
        mov ds,ax
        ${install(0x13, DISK_ENTRY)}
        ${install(0x18, 'offset not_bootable')}
        ${install(0x40, WIRED_INT13_ENTRY)}
        ${install(0x41, 'offset parameters')}
        ${install(0x76, 'offset disk_irq')}
        in al,0a1h
        and al,0bfh
        out 0a1h,al
        mov ax,40h
        mov ds,ax
        mov word ptr [74h],0
        sti
        call reset
        jc no_disk
        mov byte ptr [75h],1
    no_disk:
        pop ds
        pop dx
        pop cx
        pop ax
        popf
        retf

    boot:
        xor ax,ax
        mov ds,ax
        mov es,ax
        mov ax,0201h
        mov bx,7c00h
        mov cx,1
        mov dx,80h
        int 13h
        jc not_bootable
        cmp word ptr [7dfeh],0aa55h
        jne not_bootable
        db 0eah
        dw 7c00h, 0
    not_bootable:                   ; INT 18h of a boot sector with nothing to start ends here too.
        mov al,0e1h
        out 80h,al
        cli
        hlt

    parameters:
        dw ${cylinders}
        db ${heads}
        dw 0, 0
        db 0, ${heads > 8 ? 8 : 0}, 0, 0, 0
        dw ${last}
        db ${sectors}, 0
    `, WIRED_DISK_SETUP_ENTRY, {longJumps: true});
}
