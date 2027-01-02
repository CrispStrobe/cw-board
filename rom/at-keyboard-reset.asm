; SPDX-License-Identifier: MIT
; Assembled before the cw-board BIOS reset vector by build-bios.mjs.
    ORG 0FFC0h
at_keyboard_reset:
    cli
    mov  al, 60h                ; Write the 8042 command byte.
    out  64h, al
    mov  al, 01h                ; Enable IRQ1. The emulator supplies Set 1.
    out  60h, al
    db   0EAh                   ; Far jump to the original POST routine.
    dw   offset post
    dw   ROM_SEG
