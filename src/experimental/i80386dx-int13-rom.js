import {assembleRaw} from '../i8086-asm.js';
import {GEOMETRIES, resolveGeometry} from '../upd765.js';

export const WIRED_INT13_ENTRY = 0x280;
export const WIRED_DISKETTE_PARAMETERS = 0x700;
const FLOPPY_IRQ_PENDING = 0x54a;
const BIOS_RESERVED_END = 0x552; // IVT, BIOS data, disk scratch and reserved space

// With the system services, the disk scratch sits where a PC keeps it, below
// 0500h. Boot loaders read a directory or a kernel to 0500h.
const BIOS_DATA_END = 0x500;
const SEEK_STATUS = 0x43e;         // Bit 7: IRQ6 arrived
const CONTROLLER_STATUS = 0x442;   // The seven result bytes, formerly at 0520h
const SCRATCH = 0x4b0;             // Formerly at 0530h
const biosDataScratch = source => source.replace(/\[05([2-4])([0-9a-f])h\]/g, (_, page, digit) => {
    const offset = parseInt(page + digit, 16) - 0x20;
    return `[${offset < 0x10 ? CONTROLLER_STATUS + offset : SCRATCH + offset - 0x10}]`;
});

const LEGACY_FORMAT_TYPES = {'320k': 1, '360k': 1, '1.2m': 3, '720k': 4};
const BIOS_DISKETTE_TYPES = {'160k': 1, '180k': 1, '320k': 1, '360k': 1, '720k': 3, '1.2m': 2, '1.44m': 4, '2.88m': 6};

export function wiredDisketteParameters(spec) {
    if (spec === undefined) return null;
    const geometry = resolveGeometry(spec);
    const {cylinders, heads, sectors, bytesPerSector} = geometry;
    if (cylinders > 256 || heads > 2 || sectors > 63 || bytesPerSector !== 512 || geometry.sectorBase === 0) {
        throw new RangeError('wired BIOS requires 1–256 cylinders, 1–2 heads and 1–63 one-based 512-byte sectors');
    }
    const format = Object.keys(GEOMETRIES).find(name => {
        const candidate = GEOMETRIES[name];
        return candidate.cylinders === cylinders && candidate.heads === heads && candidate.sectors === sectors;
    });
    return {
        type: BIOS_DISKETTE_TYPES[format] ?? 0,
        formatType: LEGACY_FORMAT_TYPES[format] ?? 0,
        cx: ((cylinders - 1) << 8) | sectors,
        dx: ((heads - 1) << 8) | 1,
        table: Uint8Array.of(0xdf, 2, 0x25, 2, sectors, 0x1b, 0xff, 0x6c, 0xf6, 0x0f, 8)
    };
}

export function assembleWiredFloppyIRQ(entry, {biosData = false} = {}) {
    return assembleRaw(`
        push ax
        push ds
        xor ax,ax
        mov ds,ax
        ${biosData ? `or byte ptr [${SEEK_STATUS}],80h` : `mov byte ptr [${FLOPPY_IRQ_PENDING}],1`}
        mov al,20h
        out 20h,al
        pop ds
        pop ax
        iret
    `, entry);
}

// The bootstrap has initialized drive A, the DMA cascade and IRQ6.
// Use segment zero for BIOS data and keep the interrupt frame on the guest stack.
export function assembleWiredInt13(diskette = null, sramBytes = 0x10000, {biosData = false} = {}) {
    const dmaPages = sramBytes >>> 16;
    const lastSector = diskette ? diskette.cx & 0x3f : 63;
    const supportsDiskChange = diskette !== null && (diskette.cx >>> 8) > 0;
    const lastHead = diskette ? diskette.dx >>> 8 : 0;
    const formatGap = diskette?.table[7] ?? 0x6c;
    const formatFill = diskette?.table[8] ?? 0xf6;
    const reservedEnd = biosData ? BIOS_DATA_END : BIOS_RESERVED_END;
    const clearFloppyIRQ = biosData ? `and byte ptr [${SEEK_STATUS}],7fh` : `mov byte ptr [${FLOPPY_IRQ_PENDING}],0`;
    // A timer interrupt can wake HLT while the controller is still busy.
    const waitForFloppyIRQ = label => `
    ${label}:
        sti
        hlt
        cli
        ${biosData ? `test byte ptr [${SEEK_STATUS}],80h` : `cmp byte ptr [${FLOPPY_IRQ_PENDING}],0`}
        je ${label}
    `;
    // A controller reset queues one SENSE INTERRUPT reply per drive.
    const drainResetCompletions = Array(4).fill(`
        mov al,8
        out dx,al
        in al,dx
        in al,dx
    `).join('');
    const source = `
        push ds
        push ax
        xor ax,ax
        mov ds,ax
        pop ax
        mov [0534h],dx
        mov [0536h],bp
        cmp ax,0100h
        jae check_status_function
        jmp reset_disk
    check_status_function:
        cmp ax,01ffh
        ja check_geometry_call
        jmp get_status
    check_geometry_call:
        cmp ax,0800h
        jb check_transfer
        cmp ax,08ffh
        ja check_disk_type
        jmp get_geometry
    check_disk_type:
        cmp ah,15h
        jne check_disk_change
        jmp get_disk_type
    check_disk_change:
        cmp ah,16h
        jne check_format_setup
        jmp get_disk_change
    check_format_setup:
        ${diskette ? `
        cmp ah,18h
        jne check_legacy_format
        jmp get_format_media
    check_legacy_format:
        cmp ah,17h
        jne check_transfer
        jmp get_format_type` : ''}
    check_transfer:
        mov [0538h],al
        cmp ax,0201h
        jb invalid_function
        cmp ax,023fh
        jbe read_command
        cmp ax,0301h
        jb invalid_function
        cmp ax,033fh
        ja check_verify
        mov ax,454ah                ; AH is WRITE DATA, AL is channel 2 memory-to-FDC
        jmp check_drive
    check_verify:
        cmp ax,0401h
        jb invalid_function
        cmp ax,043fh
        ja check_format
        mov ax,4642h                ; READ DATA with channel 2 in verify mode
        jmp check_drive
    check_format:
        cmp ax,0501h
        jb invalid_function
        cmp ax,${0x500 | lastSector}
        ja invalid_function
        mov ax,4d4ah                ; AH is FORMAT TRACK, AL is channel 2 memory-to-FDC
        jmp check_drive
    invalid_function:
        jmp bad_function
    read_command:
        mov ax,4646h                ; AH is READ DATA, AL is channel 2 FDC-to-memory
    check_drive:
        mov [0546h],ax
        mov ax,dx
        cmp ax,0
        jz check_sector
        cmp ax,0100h
        jz check_sector
        jmp bad_sector
    check_sector:
        mov al,ah
        ${diskette ? `
        cmp al,${lastHead}
        jbe valid_head
        jmp bad_sector
    valid_head:` : ''}
        mov [0539h],al
        mov ax,cx
        mov al,ah
        ${diskette ? `
        cmp al,${diskette.cx >>> 8}
        jbe valid_cylinder
        jmp bad_seek
    valid_cylinder:` : ''}
        mov [053eh],al
        cmp byte ptr [0547h],4dh
        jne check_sector_start
        call load_format_table
        jnc buffer_address
        jmp bad_function
    check_sector_start:
        mov al,cl
        cmp al,1
        jae check_start
        jmp bad_sector
    check_start:
        cmp al,${lastSector}
        jbe check_track
        jmp bad_sector
    check_track:
        mov [0530h],al
        mov al,[0538h]
        add al,cl
        dec al
        cmp al,${lastSector}
        jbe check_buffer
        ${lastHead === 1 ? `
        ; MT advances from head 0 to head 1 at EOT. DMA TC stops at the requested count.
        cmp byte ptr [0539h],0
        jne invalid_track
        cmp al,${lastSector * 2}
        ja invalid_track
        mov al,[0547h]
        or al,80h
        mov [0547h],al
        mov al,${lastSector}
        jmp check_buffer
    invalid_track:` : ''}
        jmp bad_sector
    check_buffer:
        mov [053ah],al
        cmp byte ptr [0546h],42h
        jne buffer_address
        xor ax,ax                   ; Verify uses no guest DMA buffer
        mov [0544h],ax
        mov [0548h],al
        jmp check_end
    buffer_address:
        mov ax,es
        shr ax,12
        mov [0548h],al
        mov ax,es
        shl ax,4
        add ax,bx
        mov [0544h],ax
        mov al,[0548h]
        adc al,0
        cmp al,${dmaPages}
        jb valid_page
        jmp bad_buffer
    valid_page:
        mov [0548h],al
        cmp al,0
        jne check_end
        mov ax,[0544h]
        cmp ax,${reservedEnd}
        jae check_end
        jmp bad_buffer
    check_end:
        mov al,[0538h]
        xor ah,ah
        cmp byte ptr [0547h],4dh
        jne sector_byte_count
        shl ax,2                    ; One four-byte CHRN record per sector
        jmp check_dma_end
    sector_byte_count:
        shl ax,9
    check_dma_end:
        dec ax
        mov [053ch],ax
        cmp byte ptr [0546h],42h
        je seek_cylinder
        add ax,[0544h]
        jc invalid_dma_buffer
        call check_stack_buffer
        jnc seek_cylinder
    invalid_dma_buffer:
        jmp bad_buffer

    seek_cylinder:
        ${clearFloppyIRQ}
        mov dx,03f5h
        mov al,0fh
        out dx,al
        mov al,[0539h]
        shl al,2
        out dx,al
        mov al,[053eh]
        out dx,al
        ${waitForFloppyIRQ('wait_seek')}
        mov al,8
        out dx,al
        in al,dx
        mov [0542h],al
        cmp al,80h
        jne read_pcn
        jmp bad_seek
    read_pcn:
        in al,dx
        mov [0543h],al
        cmp al,[053eh]
        je check_seek_status
        jmp bad_seek
    check_seek_status:
        mov al,[0542h]
        and al,0fbh
        cmp al,20h
        je seek_complete
        jmp bad_seek
    seek_complete:
        ${supportsDiskChange ? `
        cmp byte ptr [0546h],0      ; A change-line seek has no DMA mode
        jne transfer_sectors
        jmp report_disk_change` : ''}

    transfer_sectors:
        ${clearFloppyIRQ}
        mov al,[0548h]
        out 81h,al
        out 0ch,al
        mov ax,[0544h]
        out 04h,al
        mov al,ah
        out 04h,al
        mov ax,[053ch]
        out 05h,al
        mov al,ah
        out 05h,al
        mov al,[0546h]
        out 0bh,al
        mov al,2
        out 0ah,al

        mov dx,03f5h
        mov al,[0547h]
        out dx,al
        mov al,[0539h]
        shl al,2
        out dx,al
        cmp byte ptr [0547h],4dh
        je send_format_parameters
        mov al,[053eh]
        out dx,al
        mov al,[0539h]
        out dx,al
        mov al,[0530h]
        out dx,al
        mov al,2
        out dx,al
        mov al,[053ah]
        out dx,al
        mov al,1bh
        out dx,al
        mov al,0ffh
        out dx,al
        jmp wait_data
    send_format_parameters:
        mov al,2
        out dx,al
        mov al,[0538h]
        out dx,al
        mov al,[054bh]
        out dx,al
        mov al,[054ch]
        out dx,al
        ${waitForFloppyIRQ('wait_data')}

        in al,dx
        mov [0520h],al
        in al,dx
        mov [0521h],al
        in al,dx
        mov [0522h],al
        in al,dx
        mov [0523h],al
        in al,dx
        mov [0524h],al
        in al,dx
        mov [0525h],al
        in al,dx
        mov [0526h],al
        mov al,[0520h]
        test al,0c0h
        jz check_terminal_count
        test al,8                   ; ST0.NR
        jz check_data_error
        jmp drive_not_ready
    check_data_error:
        mov al,[0521h]
        test al,2                   ; ST1.NW
        jnz write_protected
        jmp bad_sector
    check_terminal_count:
        in al,08h
        test al,4
        jz bad_buffer
        mov al,[0538h]
    success:
        xor ah,ah
        mov [0532h],ax
        mov al,0
        mov [0441h],al
        jmp clear_carry

    get_geometry:
        ${diskette ? `
        mov ax,dx
        cmp al,0
        jne bad_geometry
        mov bx,${diskette.type}
        mov cx,${diskette.cx}
        mov ax,${diskette.dx}
        mov [0534h],ax
    return_diskette_table:
        mov ax,0f000h
        mov es,ax
        mov di,${WIRED_DISKETTE_PARAMETERS}
        mov ax,0
        jmp success` : 'jmp bad_geometry'}
    bad_geometry:
        mov ax,0700h
        jmp fail

    get_status:
        mov ax,dx
        cmp al,0
        jne bad_function
        mov al,[0441h]
        mov ah,al
        mov al,0
        mov [0532h],ax
        cmp ax,0
        jnz set_carry
    clear_carry:
        mov bp,sp
        mov ax,[bp+6]
        and al,0feh
        mov [bp+6],ax
        jmp done

    bad_function:
        mov ax,0100h
        jmp fail
    write_protected:
        mov ax,0300h
        jmp fail
    bad_sector:
        mov ax,0400h
        jmp fail
    bad_buffer:
        mov ax,0900h
        jmp fail
    bad_seek:
        mov ax,4000h
    fail:
        mov [0532h],ax
        mov al,ah
        mov [0441h],al
    set_carry:
        mov bp,sp
        mov ax,[bp+6]
        or al,1
        mov [bp+6],ax
    done:
        mov ax,[0532h]
        mov dx,[0534h]
        mov bp,[0536h]
        pop ds
        iret

    reset_disk:
        mov ax,dx
        cmp al,0
        je reset_drive_a
        jmp bad_function
    reset_drive_a:
        ${clearFloppyIRQ}
        mov al,6                   ; Mask DMA channel 2 during reset
        out 0ah,al
        mov dx,03f2h
        mov al,18h                 ; Hold FDC in reset, leave motor A on
        out dx,al
        mov al,1ch                 ; Release reset with DMA and IRQ6 enabled
        out dx,al
        ${waitForFloppyIRQ('wait_reset')}
        mov dx,03f5h
        ${drainResetCompletions}
        mov al,3                   ; SPECIFY, same timing and DMA mode as bootstrap
        out dx,al
        mov al,0dfh
        out dx,al
        mov al,2
        out dx,al
        mov al,4                   ; Up to four recalibrations of 77 steps
        mov [0538h],al
    recalibrate:
        ${clearFloppyIRQ}
        mov al,7
        out dx,al
        mov al,0
        out dx,al
        ${waitForFloppyIRQ('wait_recalibrate')}
        mov al,8
        out dx,al
        in al,dx
        cmp al,80h
        je reset_failed
        mov [0542h],al
        in al,dx
        mov [0543h],al
        mov al,[0542h]
        cmp al,70h                 ; Abnormal seek end with equipment check
        jne check_recalibrated
        mov al,[0538h]
        dec al
        mov [0538h],al
        jnz recalibrate
        jmp reset_failed
    check_recalibrated:
        cmp al,20h
        jne reset_failed
        mov al,[0543h]
        cmp al,0
        jne reset_failed
        jmp success
    reset_failed:
        jmp bad_seek

    check_stack_buffer:
        ; AX is the inclusive DMA end in the selected page.
        mov dx,ax
        push bx
        push cx
        mov bx,sp
        ; CALL and our two saved words use six bytes below the INT 13h SP.
        ; A nested wired IRQ0 can use fourteen bytes below that SP.
        ; Refuse frames that would wrap within the 16-bit stack segment.
        cmp bx,8
        jb stack_overlap
        cmp bx,0fff2h
        ja stack_overlap
        add bx,-8
        mov ax,ss
        mov cx,ax
        shr cx,12
        shl ax,4
        add ax,bx
        adc cx,0                    ; CX:AX is the bottom of the protected range
        mov bl,[0548h]
        xor bh,bh
        cmp bx,cx
        jb stack_clear
        jne check_stack_top
        cmp ax,dx
        ja stack_clear
    check_stack_top:
        add ax,21                   ; Inclusive end after saved DS and the interrupt frame
        adc cx,0
        cmp bx,cx
        ja stack_clear
        jb stack_overlap
        cmp ax,[0544h]
        jb stack_clear
    stack_overlap:
        stc
        jmp stack_checked
    stack_clear:
        clc
    stack_checked:
        pop cx
        pop bx
        ret

    get_disk_type:
        cmp dl,0
        mov ax,0
        jne save_disk_type
        mov ax,${supportsDiskChange ? '0200h' : '0100h'}
    save_disk_type:
        mov [0532h],ax
        jmp clear_carry

    get_disk_change:
        cmp dl,0
        jne drive_not_ready
        ${supportsDiskChange ? `
        mov dx,03f2h
        mov al,1ch                  ; Enable the motor and select drive A
        out dx,al
        mov dx,03f7h
        in al,dx
        test al,80h                 ; DIR.DISK_CHANGE
        jnz sense_changed_drive
        xor ax,ax
        jmp success

    sense_changed_drive:
        call sense_drive_a
        test al,20h                ; ST3.RDY
        jz drive_not_ready
        test al,10h                ; ST3.T0
        mov al,0
        jz change_seek
        mov al,1                   ; A step away from track zero clears the latch
    change_seek:
        mov [053eh],al
        mov byte ptr [0539h],0
        mov byte ptr [0546h],0
        jmp seek_cylinder` : ''}
    report_disk_change:
        mov ax,0600h
        jmp fail
    drive_not_ready:
        mov ax,8000h                ; Drive not ready or absent
        jmp fail

        ${diskette ? `
        ; Preserve the published table offset and use the space before bootstrap.
        org ${WIRED_DISKETTE_PARAMETERS}
        db ${[...diskette.table].join(',')}

    get_format_type:
        cmp dl,0
        jne format_drive_not_ready
        ${diskette.formatType ? `
        cmp al,${diskette.formatType}
        jne unsupported_format
        call sense_drive_a
        test al,20h
        jz format_drive_not_ready
        xor ax,ax
        jmp success` : 'jmp unsupported_format'}

    get_format_media:
        cmp dl,0
        jne format_drive_not_ready
        mov ax,cx
        cmp ax,${diskette.cx}
        jne unsupported_format
        call sense_drive_a
        test al,20h
        jz format_drive_not_ready
        jmp return_diskette_table
    unsupported_format:
        mov ax,0c00h
        jmp fail
    format_drive_not_ready:
        jmp drive_not_ready

    sense_drive_a:
        mov dx,03f5h
        mov al,4                   ; SENSE DRIVE STATUS
        out dx,al
        xor al,al
        out dx,al
        in al,dx
        ret` : ''}

    load_format_table:
        push bx
        push es
        mov bx,[0078h]             ; INT 1Eh table offset and segment
        mov dx,[007ah]
        mov ax,bx
        or ax,dx
        jz default_format_table
        cmp bx,0fff7h              ; Last needed byte is at table offset eight
        ja invalid_format_table

        ; Form the physical address in AX:DX before touching guest memory.
        mov ax,dx
        shr ax,12
        shl dx,4
        add dx,bx
        adc ax,0
        cmp ax,0fh
        je format_table_in_rom
        add dx,8
        adc ax,0
        cmp ax,${dmaPages}
        jb read_format_table
        jmp invalid_format_table
    format_table_in_rom:
        cmp dx,0fff7h
        ja invalid_format_table

    read_format_table:
        mov ax,[007ah]
        mov es,ax
        cmp byte ptr es:[bx+3],2   ; The mounted image uses 512-byte sectors
        jne invalid_format_table
        mov al,[0538h]
        cmp al,es:[bx+4]
        ja invalid_format_table
        mov ax,es:[bx+7]
        jmp save_format_table
    default_format_table:
        mov ax,${(formatFill << 8) | formatGap}
    save_format_table:
        mov [054bh],ax             ; Format gap and fill bytes
        clc
        jmp done_format_table
    invalid_format_table:
        stc
    done_format_table:
        pop es
        pop bx
        ret
    `;
    return assembleRaw(biosData ? biosDataScratch(source) : source, WIRED_INT13_ENTRY);
}

export function assembleInt13BootSector({count = 1, cylinder = 0, head = 0, segment = 0, offset = 0x8000} = {}) {
    return assembleRaw(`
        mov al,0b7h
        out 80h,al
        ${segment ? `mov ax,${segment}
        mov es,ax` : ''}
        mov ax,${0x200 | count}
        mov bx,${offset}
        mov cx,${(cylinder << 8) | 2}
        mov dx,${head << 8}
        stc
        int 13h
        jnc check_signature
        mov al,ah
        out 80h,al
        hlt
    check_signature:
        mov ax,[81feh]
        cmp ax,0aa55h
        jne bad_signature
        mov dx,0
        jmp far 0000h:8000h
    bad_signature:
        mov al,0e1h
        out 80h,al
        hlt
    `, 0x7c00);
}

export function assembleInt13WriteBootSector() {
    return assembleRaw(`
        mov ax,0201h
        mov bx,8000h
        mov cx,2
        mov dx,0
        int 13h
        jc report_error

        mov ax,6bd6h
        mov [8000h],ax
        mov ax,2134h
        mov [8002h],ax
        mov ax,0dcfeh
        mov [81fch],ax
        mov ax,98bah
        mov [81feh],ax
        mov ax,0301h
        stc
        int 13h
        jc report_error

        mov ax,0201h
        mov bx,8200h
        int 13h
        jc report_error
        mov al,[8200h]
        out 80h,al
        hlt

    report_error:
        mov ax,0100h
        int 13h
        mov al,ah
        out 80h,al
        hlt
    `, 0x7c00);
}
