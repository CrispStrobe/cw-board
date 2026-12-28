import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {ATA_CONTROL_REGISTER, Wired386DXATA} from '../src/experimental/i80386dx-ata.js';
import {createI80386DXCircuitBoard} from '../src/experimental/i80386dx-circuit.js';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';
import {draw386Board} from './helpers/draw-i80386dx.mjs';

const GEOMETRY = {cylinders: 20, heads: 4, sectors: 17};
const SECTORS = 20 * 4 * 17;
const lba = (cylinder, head, sector) => (cylinder * 4 + head) * 17 + sector - 1;
const byteAt = (sector, index) => (sector * 31 + index * 7 + (index >> 8)) & 0xff;

function diskImage(boot) {
    const image = new Uint8Array(SECTORS * 512);
    for (let i = 0; i < image.length; i++) image[i] = byteAt(i >> 9, i & 511);
    if (boot) {
        image.set(assembleRaw(boot, 0x7c00));
        image.set([0x55, 0xaa], 0x1fe);
    }
    return image;
}

const ending = `
    mov al,0a5h
    out 80h,al
    hlt
failed:
    mov al,0ffh
    out 80h,al
    hlt`;
const HARDWARE = {
    enabled: true, cpuPackage: 'pga132', floppy: true, atDMA: true, pic: true, interrupts: true, atPIC: true, rtc: true
};

function boot(netBackend, program, {hardDisk, signed = true, ...options} = {}) {
    const floppyImage = new Uint8Array(512);
    if (program) floppyImage.set(assembleRaw(program + ending, 0x7c00, {longJumps: true}));
    if (signed) floppyImage.set([0x55, 0xaa], 0x1fe);
    const board = createI80386DXMemoryBoard({
        ...HARDWARE, netBackend, floppyBIOS: true, systemServices: true, floppyImage,
        floppyGeometry: {cylinders: 1, heads: 1, sectors: 1, bytesPerSector: 512},
        hardDisk: {image: diskImage(), ...GEOMETRY, ...hardDisk}, ...options
    });
    if (!options.checkpoint) board.stepPhase({reset: true});
    return board;
}

/** Run a program at F000:0100 without the BIOS. */
function start(netBackend, program, options) {
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw(program, 0x100, {longJumps: true}), 0x100);
    const board = createI80386DXMemoryBoard({
        enabled: true, cpuPackage: 'pga132', netBackend, pic: true, interrupts: true, atPIC: true, rom,
        hardDisk: {image: diskImage(), ...GEOMETRY}, ...options
    });
    if (!options?.checkpoint) board.stepPhase({reset: true});
    return board;
}

function run(board, budget = 4099, limit = 3e7) {
    let state = board.snapshot();
    const end = state.phases + limit;
    while (state.postByte === null || state.cpu.status !== 'halted') {
        assert.ok(state.phases < end, 'the program did not end');
        state = board.runPhases(budget);
    }
    return state;
}

const status = (value, carry) => `
    ${carry ? 'jnc' : 'jc'} failed
    cmp ah,${value}
    jne failed`;
const editDisk = change => wires => wires.map(link =>
    link.to === 'ide' && change[link.toTerminal] ? change[link.toTerminal](link) : link);

const services = `
    mov ah,8
    mov dl,80h
    int 13h
    ${status(0, false)}
    cmp cx,1311h
    jne failed
    cmp dx,301h
    jne failed

    mov ah,15h
    mov dl,80h
    int 13h
    ${status(3, false)}
    cmp cx,0
    jne failed
    cmp dx,${SECTORS}
    jne failed

    mov ax,0
    mov es,ax
    mov ax,204h                     ; Four sectors, across the end of a track
    mov bx,8000h
    mov cx,310h
    mov dx,180h
    int 13h
    ${status(0, false)}
    cmp al,4
    jne failed
    cmp bx,8000h
    jne failed
    cmp cx,310h
    jne failed
    mov al,[8000h]
    cmp al,${byteAt(lba(3, 1, 16), 0)}
    jne failed
    mov al,[87ffh]
    cmp al,${byteAt(lba(3, 2, 2), 511)}
    jne failed

    mov ax,302h                     ; Write two of them elsewhere
    mov bx,8200h
    mov cx,1301h
    mov dx,380h
    int 13h
    ${status(0, false)}
    mov ax,402h
    int 13h
    ${status(0, false)}
    mov ah,0ch
    int 13h
    ${status(0, false)}

    mov ax,201h                     ; No such cylinder
    mov cx,1401h
    int 13h
    ${status(4, true)}
    mov ah,1
    mov dl,80h
    int 13h
    ${status(4, true)}
    mov ax,200h
    int 13h
    ${status(1, true)}
    mov ah,41h
    int 13h
    ${status(1, true)}
    mov ah,8
    mov dl,81h
    int 13h
    ${status(7, true)}
    mov ah,15h
    int 13h
    ${status(0, false)}

    mov ax,280h                     ; 64 KiB fit only at the start of a paragraph
    mov bx,1
    mov cx,1
    mov dx,80h
    int 13h
    ${status(9, true)}
    ${[0, 9, 0x0d, 0x10, 0x11, 0x14].map(name => `
    mov ah,${name}
    mov dl,80h
    int 13h
    ${status(0, false)}`).join('')}

    mov ax,0                        ; Diskette calls still arrive
    mov dl,0
    int 13h
    ${status(0, false)}
    mov ax,201h
    mov bx,8000h
    mov cx,1
    mov dx,0
    int 40h
    ${status(0, false)}
    mov ax,[81feh]
    cmp ax,0aa55h
    jne failed`;

const packet = (count, block, buffer = 0x8000) => `
    mov word ptr [7002h],${count}
    mov word ptr [7004h],${buffer}
    mov word ptr [7008h],${block & 0xffff}
    mov word ptr [700ah],${block >>> 16}`;
const service = (ax, value, carry) => `
    mov ax,${ax}
    mov dl,80h
    int 13h
    ${status(value, carry)}`;
const packets = `
    mov ax,0
    mov ds,ax
    mov es,ax
    mov di,7000h
    mov cx,40
    cld
    rep stosw
    mov byte ptr [7000h],10h
    mov si,7000h`;

// Each program fits a boot sector.
const blockServices = {
    'reading and describing': `${packets}
        mov bx,55aah
        ${service(0x4100, 1, false)}
        cmp bx,0aa55h
        jne failed
        cmp cx,1
        jne failed

        ${packet(3, lba(3, 1, 16))}
        ${service(0x4200, 0, false)}
        cmp word ptr [7002h],3
        jne failed
        cmp byte ptr [8000h],${byteAt(lba(3, 1, 16), 0)}
        jne failed
        cmp byte ptr [85ffh],${byteAt(lba(3, 2, 1), 511)}
        jne failed

        mov si,7020h
        mov word ptr [si],19h
        ${service(0x4800, 1, true)}
        mov word ptr [si],42h
        ${service(0x4800, 0, false)}
        cmp word ptr [7020h],1ah
        jne failed
        cmp word ptr [7022h],0ah
        jne failed
        cmp word ptr [7024h],20
        jne failed
        cmp word ptr [7028h],4
        jne failed
        cmp word ptr [702ch],17
        jne failed
        cmp word ptr [7030h],${SECTORS}
        jne failed
        cmp word ptr [7038h],512
        jne failed
        cmp word ptr [703ah],0
        jne failed`,
    'writing and refusing': `${packets}
        ${packet(2, 5)}
        ${service(0x4200, 0, false)}
        ${packet(2, 1000)}
        ${service(0x4301, 0, false)}
        ${service(0x4400, 0, false)}
        ${service(0x4700, 0, false)}
        ${service(0x4302, 1, true)}
        ${[0x4200, 0x4300, 0x4400].map(ax => `
        ${packet(4, SECTORS - 2, 0x9000)}
        ${service(ax, 4, true)}
        cmp word ptr [7002h],2
        jne failed`).join('')}
        ${packet(0x80, 0)}
        ${service(0x4200, 1, true)}
        cmp word ptr [7002h],0
        jne failed
        ${packet(1, 0x10000000)}
        ${service(0x4200, 4, true)}
        mov byte ptr [7000h],0fh
        ${service(0x4700, 1, true)}`
};

for (const backend of ['reference', 'compiled']) {
    for (const [name, program] of Object.entries(blockServices)) test(`${backend}: INT 13h with sector numbers, ${name}`, () => {
        const board = boot(backend, program);
        assert.equal(run(board).postByte, 0xa5);
        const expected = diskImage();
        if (name.startsWith('writing')) expected.copyWithin(1000 * 512, 5 * 512, 7 * 512);
        // Two ordinary writes and two committed sectors before the end-of-disk error.
        assert.equal(board.hardDiskRevision(), name.startsWith('writing') ? 4 : 0);
        assert.deepEqual(board.exportHardDiskImage(), expected);
    });

    test(`${backend}: INT 13h reads, writes and describes drive 80h`, () => {
        const board = boot(backend, services);
        assert.equal(run(board).postByte, 0xa5);
        const expected = diskImage();
        expected.set(expected.slice(lba(3, 1, 17) * 512, lba(3, 2, 2) * 512), lba(19, 3, 1) * 512);
        assert.deepEqual(board.exportHardDiskImage(), expected);
    });

    test(`${backend}: the data port takes whole words and follows its data wires`, () => {
        const read = `
            mov dx,1f7h
            mov al,20h
            out dx,al
            mov dx,1f0h`;
        const word = byteAt(0, 0) | byteAt(0, 1) << 8;
        assert.equal(run(start(backend, `${read}
            in ax,dx
            mov al,ah
            out 80h,al
            hlt`)).postByte, word >>> 8);
        // Swapped wires of the part itself, which a read and a later write both cross.
        const swapped = editDisk({d8: link => ({...link, toTerminal: 'd9'}), d9: link => ({...link, toTerminal: 'd8'})});
        assert.equal(run(start(backend, `${read}
            in ax,dx
            mov al,ah
            out 80h,al
            hlt`, {editWires: swapped})).postByte,
        (word >>> 8 & ~3) | (word >>> 8 & 1) << 1 | (word >>> 9 & 1));
        assert.throws(() => run(start(backend, `${read}
            in al,dx
            out 80h,al
            hlt`)), /UNSUPPORTED_ATA_ACCESS/);
    });

    test(`${backend}: a doubleword at 1F0h is a word and two registers`, () => {
        const board = start(backend, `
            mov dx,1f3h
            mov al,5
            out dx,al
            mov dx,1f7h
            mov al,20h
            out dx,al
            mov dx,1f0h
            db 66h
            in ax,dx                    ; IN EAX,DX
            out 80h,al
            hlt`);
        assert.equal(run(board).postByte, byteAt(4, 0));
        assert.equal(board.snapshot().cpu.eax >>> 0,
            (byteAt(4, 0) | byteAt(4, 1) << 8 | 1 << 16 | 5 << 24) >>> 0);
    });
}

test('the hard disk boots with DL=80h after an unsigned diskette or by request', () => {
    const program = `
        cmp dl,80h
        jne failed
        mov ax,[475h]
        cmp al,1
        jne failed
        ${ending}`;
    for (const [signed, request] of [[false, false], [true, true]]) {
        const board = boot('compiled', '', {signed, hardDisk: {image: diskImage(program), boot: request}});
        assert.equal(run(board).postByte, 0xa5);
    }
    assert.equal(run(boot('compiled', '', {signed: false})).postByte, 0xe1);
    assert.equal(run(boot('compiled', '', {hardDisk: {image: diskImage('int 18h'), boot: true}})).postByte, 0xe1);
});

test('without IRQ14 the BIOS finds no drive', () => {
    const editWires = wires => wires.map(link => link.from === 'ide' && link.fromTerminal === 'irq14' ?
        {...link, from: 'inputs', fromTerminal: 'gnd'} : link);
    assert.equal(run(boot('compiled', `
        cmp byte ptr [475h],0
        jne failed
        mov ax,201h
        mov dx,80h
        int 13h
        ${status(1, true)}`, {editWires})).postByte, 0xa5);
});

const transfer = `
    mov ax,0
    mov es,ax
    mov ax,208h
    mov bx,8000h
    mov cx,205h
    mov dx,280h
    int 13h
    ${status(0, false)}
    mov ax,308h
    mov cx,0c05h
    int 13h
    ${status(0, false)}`;

test('batches match single phases during transfers', () => {
    const batched = boot('compiled', transfer), single = boot('compiled', transfer);
    let state;
    do {
        state = batched.runPhases(1999);
        for (let i = 0; i < 1999 && single.snapshot().phases < state.phases; i++) single.stepPhase();
        assert.deepEqual(single.snapshot(), state);
    } while (state.postByte === null || state.cpu.status !== 'halted');
    assert.equal(state.postByte, 0xa5);
    assert.deepEqual(single.exportHardDiskImage(), batched.exportHardDiskImage());
});

test('a checkpoint continues inside a transfer and carries the changed disk', () => {
    const expected = boot('compiled', transfer), end = run(expected);
    const board = boot('compiled', transfer);
    let between = 0;
    while (board.snapshot().phases < end.phases - 4000) {
        board.runPhases(20011);
        while (!board.canCheckpoint()) board.stepPhase();
        const saved = board.saveCheckpoint();
        if (saved.hardDisk.disk.direction === null) continue;
        between++;
        const later = boot('compiled', transfer, {checkpoint: saved});
        // The programs halt at the same phase, whatever the budgets were.
        assert.deepEqual(run(later).cpu, end.cpu);
        assert.deepEqual(later.exportHardDiskImage(), expected.exportHardDiskImage());
    }
    assert.ok(between > 0);
    assert.throws(() => boot('compiled', transfer, {checkpoint: board.saveCheckpoint(), hardDisk: {cylinders: 40, heads: 2}}),
        /CHECKPOINT_MISMATCH/);
});

const SMALL = {cylinders: 9, heads: 2, sectors: 11};
const secondImage = () => Uint8Array.from({length: 9 * 2 * 11 * 512}, (_, i) => byteAt((i >> 9) + 100, i & 511));
const pair = () => ({second: {image: secondImage(), ...SMALL}});
// Sector 2/1/5 of drive 81h to 19/3/1 of drive 80h, then 3/1/2 of drive 80h to 8/1/11 of drive 81h.
const smallLBA = (cylinder, head, sector) => (cylinder * 2 + head) * 11 + sector - 1;
const between = `
    mov ax,0
    mov es,ax
    mov bx,8000h
    ${[[0x201, 0x205, 0x181], [0x301, 0x1301, 0x380], [0x201, 0x302, 0x180], [0x301, 0x80b, 0x181]].map(([ax, cx, dx]) => `
    mov ax,${ax}
    mov cx,${cx}
    mov dx,${dx}
    int 13h
    ${status(0, false)}`).join('')}`;
const betweenDisks = () => {
    const first = diskImage(), second = secondImage();
    const sector = (image, at) => image.slice(at * 512, at * 512 + 512);
    first.set(sector(second, smallLBA(2, 1, 5)), lba(19, 3, 1) * 512);
    second.set(sector(first, lba(3, 1, 2)), smallLBA(8, 1, 11) * 512);
    return [first, second];
};
const imagesOf = board => [board.exportHardDiskImage(), board.exportHardDiskImage(1)];

for (const backend of ['reference', 'compiled']) {
    test(`${backend}: INT 13h copies between two disks of different sizes`, () => {
        const board = boot(backend, between, {hardDisk: pair()});
        assert.equal(run(board).postByte, 0xa5);
        assert.deepEqual(imagesOf(board), betweenDisks());
    });

    test(`${backend}: INT 13h describes and checks drive 81h`, () => {
        const board = boot(backend, `
            cmp byte ptr [475h],2
            jne failed
            les bx,[118h]               ; INT 46h
            cmp word ptr es:[bx],9
            jne failed
            cmp byte ptr es:[bx+14],11
            jne failed
            mov ah,8
            mov dl,81h
            int 13h
            ${status(0, false)}
            cmp cx,80bh
            jne failed
            cmp dx,102h
            jne failed
            mov ah,8
            mov dl,80h
            int 13h
            cmp cx,1311h
            jne failed
            cmp dx,302h
            jne failed
            mov ah,15h
            mov dl,81h
            int 13h
            ${status(3, false)}
            cmp dx,${9 * 2 * 11}
            jne failed
            mov si,7020h
            mov word ptr [si],1ah
            mov ah,48h
            mov dl,81h
            int 13h
            ${status(0, false)}
            cmp word ptr [7030h],${9 * 2 * 11}
            jne failed
            ${[0x00, 0x09, 0x0d, 0x10, 0x11, 0x14, 0x10].map(name => `
            mov ah,${name}h
            mov dl,81h
            int 13h
            ${status(0, false)}`.replace(`${name}h`, `${name}`)).join('')}
            mov ah,8
            mov dl,82h
            int 13h
            ${status(7, true)}`, {hardDisk: pair()});
        assert.equal(run(board).postByte, 0xa5);
        assert.deepEqual(imagesOf(board), [diskImage(), secondImage()]);
    });

    test(`${backend}: the sector-number calls reach both disks`, () => {
        const other = (ax, value, carry) => service(ax, value, carry).replace('dl,80h', 'dl,81h');
        const board = boot(backend, `${packets}
            ${packet(2, 7)}
            ${other(0x4200, 0, false)}
            ${packet(2, 1000)}
            ${service(0x4300, 0, false)}
            ${packet(2, 9 * 2 * 11 - 1)}
            ${other(0x4200, 4, true)}
            cmp word ptr [7002h],1
            jne failed
            ${packet(1, 2)}
            ${service(0x4200, 0, false)}
            ${packet(1, 3)}
            ${other(0x4301, 0, false)}`, {hardDisk: pair()});
        assert.equal(run(board).postByte, 0xa5);
        const first = diskImage(), second = secondImage();
        first.set(second.slice(7 * 512, 9 * 512), 1000 * 512);
        second.set(first.slice(2 * 512, 3 * 512), 3 * 512);
        assert.deepEqual(imagesOf(board), [first, second]);
    });
}

test('two disks give the same in batches, single phases and after checkpoints', () => {
    const options = () => ({hardDisk: pair()});
    const batched = boot('compiled', between, options()), single = boot('compiled', between, options());
    let state;
    do {
        state = batched.runPhases(1999);
        while (single.snapshot().phases < state.phases) single.stepPhase();
        assert.deepEqual(single.snapshot(), state);
    } while (state.postByte === null || state.cpu.status !== 'halted');
    assert.equal(state.postByte, 0xa5);
    const board = boot('compiled', between, options());
    const directions = new Set();
    while (board.snapshot().phases < state.phases - 4000) {
        board.runPhases(1009);
        while (!board.canCheckpoint()) board.stepPhase();
        const checkpoint = board.saveCheckpoint(), {direction} = checkpoint.hardDisk.second.disk;
        if (direction === null || directions.has(direction)) continue;
        directions.add(direction);
        const later = boot('compiled', between, {...options(), checkpoint});
        assert.deepEqual(run(later).cpu, state.cpu);
        assert.deepEqual(imagesOf(later), betweenDisks());
    }
    assert.equal(directions.size, 2);
    assert.throws(() => boot('compiled', between, {checkpoint: board.saveCheckpoint()}), /CHECKPOINT_MISMATCH/);
});

test('only the selected drive answers, and a reset selects the first', () => {
    const disk = new Wired386DXATA({image: diskImage(), ...GEOMETRY, ...pair()});
    let phase = 0;
    const later = () => disk.sync(phase += 100);
    const word = () => { later(); return disk.peek(0); };
    disk.write(3, 1);
    disk.write(6, 0xb0);
    assert.equal(disk.peek(6), 0xb0);
    disk.write(7, 0x20);
    later();
    assert.equal(disk.interruptLevel, 1);
    assert.equal(word(), byteAt(100, 0) | byteAt(100, 1) << 8);
    // The other drive took the address as well, but neither the command nor its interrupt.
    disk.write(6, 0xa0);
    assert.equal(disk.interruptLevel, 0);
    assert.equal(disk.peek(3), 1);
    assert.equal(disk.peek(7), 0x50);
    disk.write(7, 0x20);
    assert.equal(word(), byteAt(0, 0) | byteAt(0, 1) << 8);
    // Drive diagnostics and both kinds of reset end with the first drive.
    for (const restart of [() => disk.write(7, 0x90), () => disk.reset(phase),
        () => { disk.write(ATA_CONTROL_REGISTER, 4); assert.equal(disk.peek(7), 0x80); disk.write(ATA_CONTROL_REGISTER, 0); }]) {
        disk.write(6, 0xb0);
        assert.equal(disk.peek(6), 0xb0);
        restart();
        later();
        assert.equal(disk.peek(6) & 0x10, 0);
        assert.equal(disk.peek(1), 1);
        disk.write(6, 0xb0);
        assert.equal(disk.peek(6), 0xb0);
        assert.equal(disk.peek(7), 0x50);
        assert.equal(disk.interruptLevel, 0);
        disk.write(7, 0x20);
    }
});

test('each drive describes itself by name and size', () => {
    const disk = new Wired386DXATA({image: diskImage(), ...GEOMETRY, ...pair()});
    for (const [drive, serial, size] of [[0xa0, 'WIRED386-1', GEOMETRY], [0xb0, 'WIRED386-2', SMALL]]) {
        disk.write(6, drive);
        disk.write(7, 0xec);
        disk.sync(drive);
        const words = Array.from({length: 256}, () => { const word = disk.peek(0); disk.read(0); return word; });
        const text = (from, to) => words.slice(from, to).map(word => String.fromCharCode(word >> 8, word & 0xff)).join('');
        assert.equal(text(27, 47), 'WIRED 386DX ATA DISK'.padEnd(40));
        assert.equal(text(10, 20), serial.padEnd(20));
        assert.equal(text(23, 27), '1.0     ');
        assert.deepEqual({cylinders: words[1], heads: words[3], sectors: words[6]}, size);
        assert.equal(disk.peek(7), 0x50);
    }
});

test('a new command drops INTRQ long enough for another edge', () => {
    const disk = new Wired386DXATA({image: diskImage(), ...GEOMETRY});
    disk.sync(100);
    disk.write(7, 0x20);
    assert.equal(disk.interruptLevel, 0);
    assert.equal(disk.wakeAt, 108);
    disk.sync(108);
    assert.equal(disk.interruptLevel, 1);
    disk.sync(200);
    disk.write(7, 0x20);
    assert.equal(disk.interruptLevel, 0);
    disk.sync(disk.wakeAt);
    assert.equal(disk.interruptLevel, 1);
    assert.equal(disk.peek(7), 0x58);
    assert.equal(disk.interruptLevel, 1);
    disk.read(7);
    assert.equal(disk.interruptLevel, 0);
});

test('the option refuses other geometries and boards', () => {
    const image = diskImage();
    const make = (hardDisk, options) => () => createI80386DXMemoryBoard({
        ...HARDWARE, floppyImage: new Uint8Array(512), floppyGeometry: {cylinders: 1, heads: 1, sectors: 1, bytesPerSector: 512},
        hardDisk, ...options
    });
    assert.throws(make({image, ...GEOMETRY, heads: 5}), /does not match/);
    assert.throws(make({image, ...GEOMETRY, cylinders: 1025}), /cylinders/);
    assert.throws(make({image, ...GEOMETRY, sectors: 64}), /sectors/);
    assert.throws(make({image: [], ...GEOMETRY}), TypeError);
    assert.throws(make({image, ...GEOMETRY, second: {image, ...GEOMETRY, heads: 5}}), /hardDisk\.second\.image does not match/);
    assert.throws(make({image, ...GEOMETRY, second: image}), /hardDisk\.second/);
    assert.throws(make({image, ...GEOMETRY}, {atPIC: false}), /atPIC/);
    assert.throws(make({image, ...GEOMETRY, boot: true}), /floppyBIOS/);
    assert.throws(make({image, ...GEOMETRY}, {floppyBIOS: true}), /systemServices/);
});

test('a drawn circuit has the disk, and its wires carry it', () => {
    const {enabled, cpuPackage, ...hardware} = HARDWARE;
    const contents = () => {
        const floppyImage = new Uint8Array(512);
        floppyImage.set(assembleRaw(transfer + ending, 0x7c00, {longJumps: true}));
        floppyImage.set([0x55, 0xaa], 0x1fe);
        return {floppyBIOS: true, systemServices: true, floppyImage,
            floppyGeometry: {cylinders: 1, heads: 1, sectors: 1, bytesPerSector: 512},
            hardDisk: {image: diskImage(), ...GEOMETRY}};
    };
    const {document} = draw386Board({...hardware, hardDisk: contents().hardDisk}, {chipsPerBoard: 3});
    // Only the IRQ14 terminal tells what this part is.
    const part = document.parts.find(({id, params}) => id === 'ide' || params?.role === 'ide');
    const drawnAs = name => {
        const copy = structuredClone(document);
        const rename = value => value === part.id ? name : value;
        for (const item of copy.parts) if (item.id === part.id) Object.assign(item, {id: name, params: {pins: item.params.pins}});
        for (const link of copy.wires) for (const side of ['from', 'to']) {
            if (typeof link[side] === 'string') link[side] = rename(link[side]);
            else if (link[side].part) link[side].part = rename(link[side].part);
        }
        return copy;
    };
    const {board, ids} = createI80386DXCircuitBoard(drawnAs('U9'), contents());
    assert.equal(ids.U9, 'ide');
    board.stepPhase({reset: true});
    const stock = boot('compiled', transfer);
    assert.deepEqual(run(board), run(stock));
    assert.deepEqual(board.exportHardDiskImage(), stock.exportHardDiskImage());

    const cut = drawnAs('U9');
    const at = (link, side) => typeof link[side] === 'string' ? `${link[side]}.${link[`${side}Terminal`]}` : `${link[side].part}.${link[side].terminal}`;
    const wires = cut.wires.length;
    cut.wires = cut.wires.filter(link => !['from', 'to'].some(side => at(link, side) === 'U9.irq14'));
    assert.equal(cut.wires.length, wires - 1);
    const {board: silent} = createI80386DXCircuitBoard(cut, contents());
    silent.stepPhase({reset: true});
    assert.throws(() => run(silent), /FLOATING: pic_secondary\.ir6/);

    const {hardDisk, ...empty} = contents();
    assert.throws(() => createI80386DXCircuitBoard(document, empty), {code: 'DRAWN_PART', message: /hardDisk option/});
    const {document: without} = draw386Board(hardware);
    assert.throws(() => createI80386DXCircuitBoard(without, contents()), {code: 'DRAWN_PART', message: /lacks the ide part/});
});

test('media revisions track committed sectors per drive and invalidate on restore', () => {
    const disk = new Wired386DXATA({image: diskImage(), ...GEOMETRY, ...pair()});
    const revisions = () => [disk.mediaRevision(), disk.mediaRevision(1)];
    assert.deepEqual(revisions(), [0, 0]);
    assert.equal(disk.mediaRevision(2), null);
    const original = structuredClone(disk.getState());
    disk.write(6, 0xb0);
    disk.write(3, 1);
    disk.write(2, 1);
    disk.write(7, 0x30);
    disk.sync(10000);
    for (let i = 0; i < 255; i++) disk.write(0, 0xabcd);
    assert.deepEqual(revisions(), [0, 0]);
    disk.write(0, 0x1234);
    assert.deepEqual(revisions(), [0, 1]);
    assert.deepEqual([...disk.exportImage(1).slice(510, 512)], [0x34, 0x12]);
    disk.reset(11000);
    assert.deepEqual(revisions(), [0, 1]);
    disk.setState(original);
    assert.deepEqual(revisions(), [1, 2]);
    assert.deepEqual(disk.exportImage(1), original.second.image);
});

test('wired board exposes a clean primary drive and distinguishes missing disks', () => {
    const board = boot('compiled');
    assert.equal(board.hardDiskRevision(), 0);
    assert.equal(board.hardDiskRevision(1), null);
    assert.equal(createI80386DXMemoryBoard({enabled: true}).hardDiskRevision(), null);
});
