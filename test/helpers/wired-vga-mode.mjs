// Register values of the modes, from index 0 on.
const PLANAR = {
    misc: 0xe3, seq: [3, 1, 15, 0, 6], attr: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 1, 0, 15, 0],
    crtc: [0x5f, 0x4f, 0x50, 0x82, 0x54, 0x80, 0x0b, 0x3e, 0, 0x40, 0, 0, 0, 0, 0, 0, 0xea, 0x0c, 0xdf, 0x28, 0, 0xe7, 4, 0xe3, 0xff],
    gc: [0, 0, 0, 0, 0, 0, 5, 15, 0xff]
};
const TEXT = {
    misc: 0x67, seq: [3, 0, 3, 0, 2], attr: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 12, 0, 15, 8],
    crtc: [0x5f, 0x4f, 0x50, 0x82, 0x55, 0x81, 0xbf, 0x1f, 0, 0x4f, 0x0d, 0x0e, 0, 0, 0, 0, 0x9c, 0x8e, 0x8f, 0x28, 0x1f, 0x96, 0xb9, 0xa3, 0xff],
    gc: [0, 0, 0, 0, 0, 0x10, 14, 0, 0xff]
};

const LINEAR = {
    misc: 0x63, seq: [3, 1, 15, 0, 14], attr: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 0x41, 0, 15, 0],
    crtc: [0x5f, 0x4f, 0x50, 0x82, 0x54, 0x80, 0xbf, 0x1f, 0, 0x41, 0, 0, 0, 0, 0, 0, 0x9c, 0x0e, 0x8f, 0x28, 0x40, 0x96, 0xb9, 0xa3, 0xff],
    gc: [0, 0, 0, 0, 0, 0x40, 5, 15, 0xff]
};
const out = (port, ...values) => `mov dx,${port}\n` + values.map(value => `mov al,${value}\n out dx,al\n`).join('');
const indexed = (port, pairs) => `mov dx,${port}\n` + pairs.map(([index, value]) => `mov ax,${value << 8 | index}\n out dx,ax\n`).join('');
/** The registers of a mode, with a palette of its own: red from the low bits, blue from the high ones. */
const enter = ({misc, seq, attr, crtc, gc}) => `
    ${out(0x3c2, misc)}
    ${indexed(0x3c4, [...seq.entries()])}
    ${indexed(0x3d4, [[0x11, 0], ...crtc.entries()])}
    ${indexed(0x3ce, [...gc.entries()])}
    mov dx,3dah
    in al,dx
    ${out(0x3c0, ...attr.flatMap((value, index) => [index, value]), 0x20)}
    ${out(0x3c8, 0)}
    inc dx
    xor cx,cx
colors:
    mov al,cl
    out dx,al
    mov al,0
    out dx,al
    mov al,cl
    shr al,1
    shr al,1
    out dx,al
    inc cl
    jnz colors`;

export {LINEAR, PLANAR, TEXT, out, indexed, enter};
