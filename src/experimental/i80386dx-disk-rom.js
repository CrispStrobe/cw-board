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

const described = ({cylinders, heads, sectors}) =>
    ({cylinders, heads, sectors, last: cylinders - 1, total: cylinders * heads * sectors});

const parameterTable = ({cylinders, heads, sectors, last}) => `dw ${cylinders}
        db ${heads}
        dw 0, 0
        db 0, ${heads > 8 ? 8 : 0}, 0, 0, 0
        dw ${last}
        db ${sectors}, 0`;

/**
 * INT 13h for hard disk 80h, and 81h with `second`, polled data with an interrupt for each sector. Diskette
 * calls go on to the diskette service, which INT 40h also reaches. The functions are
 * 00h to 04h, 08h, 09h, 0Ch, 0Dh, 10h, 11h, 14h and 15h, and with sector numbers
 * instead of cylinders 41h to 44h, 47h and 48h. Others end with status 01h.
 */
export function assembleWiredDisk({second = null, ...first}) {
    let pairs = 0;
    // Code which depends on the geometry. With two disks the caller's DL picks one of the variants.
    const perDrive = code => {
        if (!second) return code(described(first));
        const label = `drive_pair${pairs++}`;
        return `
        test byte ptr [bp-8],1
        jnz ${label}
        ${code(described(first))}
        jmp ${label}_end
    ${label}:
        ${code(described(second))}
    ${label}_end:`;
    };
    // The drive bit for the register at 1F6h, in the given half of AX.
    const pickDrive = half => second ? `
        test byte ptr [bp-8],1
        jz ${half}_picked
        or ${half},10h
    ${half}_picked:` : '';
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
        sub sp,6                    ; [bp-22] on: registers 1F2h to 1F6h for the command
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
        cmp ah,41h
        je extensions
        cmp ah,42h
        je read_blocks
        cmp ah,43h
        je write_blocks
        cmp ah,44h
        je verify_blocks
        cmp ah,47h
        je seek_block
        cmp ah,48h
        je extended_parameters
    refuse:
        xor bx,bx
        mov ah,1
    finish:                         ; The status is in AH, and the sectors done before an error in BX.
        mov [74h],ah
        cmp ah,0
        je answer
        mov al,[bp-1]
        sub al,42h
        cmp al,2
        ja answer
        mov es,[bp-14]
        mov si,[bp-10]
        mov es:[si+2],bx
    answer:
        mov [bp-1],ah
        and byte ptr [bp+6],0feh
        cmp ah,0
        je return
        or byte ptr [bp+6],1
    return:
        add sp,6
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
        ${perDrive(({last, heads, sectors}) => `mov word ptr [bp-6],${((last & 0xff) << 8) | ((last >>> 8) << 6) | sectors}
        mov dh,${heads - 1}`)}
        mov dl,[75h]
        mov [bp-8],dx
        mov ah,0
        jmp finish

    extensions:
        cmp word ptr [bp-4],55aah
        jne refuse
        mov byte ptr [bp-1],1       ; Version 1.x
        mov word ptr [bp-4],0aa55h
        mov word ptr [bp-6],1
        jmp ${second ? 'near ptr ' : ''}described

    extended_parameters:
        mov es,[bp-14]
        cmp word ptr es:[si],1ah
        jb refuse
        mov di,si
        cld
        ${perDrive(({cylinders, heads, sectors, total}) =>
        [0x1a, 0x0a, cylinders, 0, heads, 0, sectors, 0, total & 0xffff, total >>> 16, 0, 0, 512].map(word => `
        mov ax,${word}
        stosw`).join(''))}
        mov ah,0
        jmp finish

    drive_type:
        mov byte ptr [bp-1],3
        ${perDrive(({total}) => `mov word ptr [bp-6],${total >>> 16}
        mov word ptr [bp-8],${total & 0xffff}`)}
    described:
        mov byte ptr [74h],0
        and byte ptr [bp+6],0feh
        jmp return

    reset_disk:
        call reset
        mov ah,0
        jnc finish
        mov ah,5
        jmp finish

    initialize_disk:
        ${second ? `test byte ptr [bp-8],1
        jz initialize_first
        call set_second_geometry
        jmp finish
    initialize_first:` : ''}
        call set_geometry
        jmp finish

    recalibrate:
        mov al,10h
        jmp simple
    seek:
        xor bx,bx                   ; CL has no sector number here.
        call take_address
        mov al,70h
        jmp send
    seek_block:
        call take_packet
        mov al,70h
        jmp send
    diagnose:
        mov al,90h
    simple:
        mov bh,3fh
        push ax
        call take_address
        pop ax
        jmp send
    verify_blocks:
        call take_blocks
        jmp verify
    verify_sectors:
        call check_sectors
    verify:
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
        ${second ? `mov al,0a0h
        ${pickDrive('al').replaceAll('al_picked', 'ready_picked')}
        mov dx,1f6h
        out dx,al` : ''}
        mov dx,3f6h
        in al,dx
        and al,0c0h
        cmp al,40h
        mov ah,0
        je finish
        mov ah,0aah
        jmp finish

    read_blocks:
        call take_blocks
        jmp read
    read_sectors:
        call check_sectors
        mov di,[bp-4]
    read:
        call place_buffer
        mov al,20h
        call issue
        jc time_out
        mov bl,[bp-22]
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

    write_blocks:
        cmp al,1                    ; Bit 0 asks for a verification.
        ja refuse
        call take_blocks
        jmp write
    write_sectors:
        call check_sectors
        mov di,[bp-4]
    write:
        call place_buffer
        mov al,30h
        call issue
        jc time_out
        mov si,di
        mov bl,[bp-22]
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
        cmp byte ptr [bp-1],43h
        jne written
        test byte ptr [bp-2],1
        jnz verify
    written:
        mov ah,0
        jmp finish

    time_out:
        call reset
        xor bx,bx
        mov ah,80h
        jmp finish

    disk_error:
        mov dx,1f7h                 ; Release the interrupt line.
        in al,dx
        mov dx,1f2h                 ; The sectors left
        in al,dx
        mov bl,[bp-22]
        sub bl,al
        mov bh,0
        dec dx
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
    take_address:                   ; The caller's registers, with BH as the mask of the sector.
        mov al,[bp-2]
        mov [bp-22],al
        mov al,[bp-6]
        and al,bh
        jnz sector_known
        inc al
    sector_known:
        mov [bp-21],al
        mov al,[bp-5]
        mov [bp-20],al
        mov al,[bp-6]
        shr al,6
        mov [bp-19],al
        mov al,[bp-7]
        and al,0fh
        or al,0a0h
        ${pickDrive('al')}
        mov [bp-18],al
        ret
    bad_sectors:
        pop ax
        jmp refuse

    take_blocks:                    ; The packet at the caller's DS:SI. Its buffer goes to ES:DI.
        mov es,[bp-14]
        mov ax,es:[si+2]
        dec ax
        cmp ax,7fh
        jae bad_sectors
    take_packet:
        mov es,[bp-14]
        cmp byte ptr es:[si],10h
        jb bad_sectors
        mov ax,es:[si+0ch]
        or ax,es:[si+0eh]
        jnz no_block
        mov ax,es:[si+0ah]
        cmp ah,10h
        jae no_block
        or ah,0e0h
        ${pickDrive('ah')}
        mov [bp-19],ax
        mov ax,es:[si+8]
        mov [bp-21],ax
        mov al,es:[si+2]
        mov [bp-22],al
        les di,es:[si+4]
        ret
    no_block:
        pop ax
        xor bx,bx
        mov ah,4
        jmp finish

    place_buffer:                   ; ES:DI, moved to a new segment only if this one ends too soon.
        mov ah,[bp-22]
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
        cmp byte ptr [bp-22],80h
        jne buffer_placed
        pop ax
        mov ah,9
        jmp finish
    buffer_placed:
        ret

    issue:                          ; Command AL with the registers at [bp-22].
        push ax
        call wait_idle
        jc not_issued
        mov dx,1f2h
        mov si,-22
    next_register:
        mov al,[bp+si]
        out dx,al
        inc si
        inc dx
        cmp dx,1f7h
        jne next_register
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
        ${second ? `jc reset_done
        call set_second_geometry
        cmp ah,1
        cmc` : ''}
    reset_done:
        ret

    ${second ? `set_second_geometry:
        mov dx,1f2h
        mov al,${second.sectors}
        out dx,al
        mov al,${0xb0 | (second.heads - 1)}
        jmp send_geometry
` : ''}
    set_geometry:                   ; The status in AH.
        mov dx,1f2h
        mov al,${first.sectors}
        out dx,al
        ${second ? `mov al,${0xa0 | (first.heads - 1)}
    send_geometry:
        mov dx,1f6h` : `mov dx,1f6h
        mov al,${0xa0 | (first.heads - 1)}`}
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
        ${second ? install(0x46, 'offset second_parameters') : ''}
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
        mov byte ptr [75h],${second ? 2 : 1}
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
        sti                         ; A boot sector may wait for a key or the clock at once.
        db 0eah
        dw 7c00h, 0
    not_bootable:                   ; INT 18h of a boot sector with nothing to start ends here too.
        mov al,0e1h
        out 80h,al
        cli
        hlt

    parameters:
        ${parameterTable(described(first))}
        ${second ? `
    second_parameters:
        ${parameterTable(described(second))}` : ''}
    `, WIRED_DISK_SETUP_ENTRY, {longJumps: true});
}
