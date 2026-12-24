import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {GEOMETRIES, imageSize} from '../src/upd765.js';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const custom = {cylinders: 2, heads: 1, sectors: 2, bytesPerSector: 512};
const baseOptions = {enabled: true, cpuPackage: 'pga132', floppy: true, floppyBIOS: true, pic: true, interrupts: true};

function imageWithBootSector(geometry, source) {
    const floppyImage = new Uint8Array(imageSize(geometry)).fill(0xc3);
    floppyImage.set(assembleRaw(source, 0x7c00));
    floppyImage.set([0x55, 0xaa], 510);
    return floppyImage;
}

function run(image, options) {
    const board = createI80386DXMemoryBoard({...baseOptions, ...options, floppyImage: image});
    board.stepPhase({reset: true});
    return {board, result: board.runPhases(24000)};
}

for (const [netBackend, floppyGeometry, atDMA] of [
    ['reference', '1.44m', true],
    ['compiled', undefined, false]
]) {
    test(`${netBackend}: built-in BIOS reports the controller's ${floppyGeometry ? 'named' : 'inferred'} layout`, () => {
        const image = imageWithBootSector(GEOMETRIES['1.44m'], `
            mov ax,0800h
            mov dx,0
            int 13h
            jc failed
            mov ax,cx
            cmp ax,4f12h
            jne failed
            mov ax,dx
            cmp ax,0101h
            jne failed
            mov ax,bx
            cmp ax,4
            jne failed
            mov ax,es
            mov ds,ax
            mov al,[0704h]
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const {board, result} = run(image, {netBackend, floppyGeometry, atDMA});
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 18);
        assert.equal(result.cpu.interruptCount, 1);
        assert.equal(result.isa8237.transferred, 512);
        assert.deepEqual(board.exportFloppyImage(), image);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: writes that extend past the configured track leave the entire disk unchanged`, () => {
        const image = imageWithBootSector(custom, `
            mov ax,0b17eh
            mov [8000h],ax
            mov ax,0302h
            mov bx,8000h
            mov cx,2
            mov dx,0
            int 13h
            jnc failed
            cmp ax,0400h
            jne failed
            mov ax,0100h
            int 13h
            jnc failed
            cmp ax,0400h
            jne failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const {board, result} = run(image, {netBackend, floppyGeometry: custom, floppyWritable: true, atDMA: true});
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
        assert.equal(result.cpu.interruptCount, 1);
        assert.equal(result.isa8237.transferred, 512);
        assert.deepEqual(board.exportFloppyImage(), image);
    });

    test(`${netBackend}: invalid cylinder, head and start sector leave the read buffer intact`, () => {
        const image = imageWithBootSector(custom, `
            mov ax,0b17eh
            mov [8000h],ax
            mov ax,0201h
            mov bx,8000h
            mov cx,0201h
            mov dx,0
            int 13h
            jnc failed
            cmp ax,4000h
            jne failed

            mov ax,0201h
            mov cx,1
            mov dx,0100h
            int 13h
            jnc failed
            cmp ax,0400h
            jne failed

            mov ax,0201h
            mov cx,3
            mov dx,0
            int 13h
            jnc failed
            cmp ax,0400h
            jne failed
            mov ax,[8000h]
            cmp ax,0b17eh
            jne failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const {result} = run(image, {netBackend, floppyGeometry: custom, atDMA: true});
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
        assert.equal(result.cpu.interruptCount, 1);
        assert.equal(result.isa8237.transferred, 512);
    });

    test(`${netBackend}: a valid BIOS write can end on the final sector of the final cylinder`, () => {
        const image = imageWithBootSector(custom, `
            mov ax,0b17eh
            mov [8000h],ax
            mov ax,0302h
            mov bx,8000h
            mov cx,0101h
            mov dx,0
            int 13h
            jc failed
            cmp ax,2
            jne failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const {board, result} = run(image, {netBackend, floppyGeometry: custom, floppyWritable: true, atDMA: true});
        const expected = image.slice();
        expected.fill(0, 1024);
        expected.set([0x7e, 0xb1], 1024);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
        assert.equal(result.cpu.interruptCount, 3);
        assert.equal(result.isa8237.transferred, 1536);
        assert.deepEqual(board.exportFloppyImage(), expected);
    });
}

const mounted = {...baseOptions, floppyGeometry: custom, floppyImage: new Uint8Array(imageSize(custom))};
for (const [name, options, error] of [
    ['no image', {floppyImage: undefined}, /requires mounted media/],
    ['interrupts disabled', {interrupts: false}, /requires mounted media/],
    ['the ROM alias disabled', {romLowAlias: false}, /low ROM alias/],
    ['a conflicting explicit ROM', {rom: createI80386DXBootROM()}, /supplies the ROM/],
    ['a truncated disk image', {floppyImage: new Uint8Array(512)}, /image size must match/],
    ['an unsupported sector numbering scheme', {floppyGeometry: {...custom, sectorBase: 0}}, /wired BIOS requires/]
]) {
    test(`built-in disk BIOS rejects ${name}`, () => {
        assert.throws(() => createI80386DXMemoryBoard({...mounted, ...options}), error);
    });
}

const doubleSided = {...custom, heads: 2, sectors: 3};
const multitrackOptions = {floppyGeometry: doubleSided, atDMA: true};

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: a BIOS read continues onto the second head in one DMA transfer`, () => {
        const image = imageWithBootSector(doubleSided, `
            mov ax,0203h
            mov bx,8000h
            mov cx,3
            xor dx,dx
            stc
            int 13h
            mov [0860h],ax
            mov al,ah
            out 80h,al
            hlt
        `);
        for (let lba = 2; lba < 6; lba++) {
            image.fill(0x20 + lba, lba * 512, (lba + 1) * 512);
        }
        const {board, result} = run(image, {...multitrackOptions, netBackend});
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0);
        assert.equal(result.cpu.eflags & 1, 0);
        assert.equal(result.cpu.interruptCount, 3);
        assert.equal(result.isa8237.transferred, 4 * 512);
        assert.equal(result.isa8237.terminalCounts, 2);
        const banks = [0, 1, 2, 3].map(lane => board.inspectMemory(`ram${lane}`).bytes);
        const received = Uint8Array.from({length: 1536}, (_, i) => banks[i & 3][(0x8000 + i) >>> 2]);
        assert.deepEqual(received, image.subarray(2 * 512, 5 * 512));
        assert.equal(banks[0][0x0860 >>> 2], 3);
        assert.equal(banks[0][0x8600 >>> 2], 0);
        assert.deepEqual(board.exportFloppyImage(), image);
    });

    test(`${netBackend}: a BIOS write crosses heads and stops at terminal count mid-track`, () => {
        const image = imageWithBootSector(doubleSided, `
            mov word ptr [8000h],1122h
            mov word ptr [8200h],3344h
            mov word ptr [8400h],5566h
            mov ax,0303h
            mov bx,8000h
            mov cx,0103h
            xor dx,dx
            stc
            int 13h
            jc failed
            cmp ax,3
            jne failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const {board, result} = run(image, {...multitrackOptions, netBackend, floppyWritable: true});
        const expected = image.slice();
        expected.fill(0, 8 * 512, 11 * 512);
        expected.set([0x22, 0x11], 8 * 512);
        expected.set([0x44, 0x33], 9 * 512);
        expected.set([0x66, 0x55], 10 * 512);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
        assert.equal(result.cpu.interruptCount, 3);
        assert.equal(result.isa8237.transferred, 4 * 512);
        assert.equal(result.isa8237.terminalCounts, 2);
        assert.deepEqual(board.exportFloppyImage(), expected);
    });
}

for (const {name, count, head, offset, writable, status, interrupts} of [
    {name: 'past both heads', count: 5, head: 0, offset: 0x8000, writable: true, status: 4, interrupts: 1},
    {name: 'past the second head', count: 2, head: 1, offset: 0x8000, writable: true, status: 4, interrupts: 1},
    {name: 'across a DMA page', count: 2, head: 0, offset: 0xfc01, writable: true, status: 9, interrupts: 1},
    {name: 'onto protected media', count: 2, head: 0, offset: 0x8000, writable: false, status: 3, interrupts: 3}
]) {
    test(`compiled: a BIOS write ${name} leaves the image unchanged`, () => {
        const image = imageWithBootSector(doubleSided, `
            mov ax,${0x300 | count}
            mov bx,${offset}
            mov cx,3
            mov dx,${head << 8}
            clc
            int 13h
            mov al,ah
            out 80h,al
            hlt
        `);
        const {board, result} = run(image, {...multitrackOptions, netBackend: 'compiled', floppyWritable: writable});
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, status);
        assert.equal(result.cpu.eflags & 1, 1);
        assert.equal(result.cpu.interruptCount, interrupts);
        assert.equal(result.isa8237.transferred, 512);
        assert.deepEqual(board.exportFloppyImage(), image);
    });
}

function advanceTo(board, budget, stop, breakpoint) {
    const end = board.snapshot().phases + budget;
    let state = board.snapshot();
    while (state.phases < end) {
        const event = board.runUntilEvent(end - state.phases, {stopOnBus: false, breakpoint});
        if (stop(event)) return event.state;
        if (event.reason === 'halted') break;
        state = event.state;
    }
    assert.fail('Guest did not reach the requested disk operation');
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: drive A signals disk replacement and reads the new image`, () => {
        const image = imageWithBootSector(custom, `
            mov dx,03f7h
            in al,dx
            cmp al,0ffh
            jne failed
            mov al,0
            out dx,al
            mov ax,0201h
            mov bx,8000h
            mov cx,0101h
            xor dx,dx
            int 13h
            jc failed
            mov dx,03f7h
            in al,dx
            cmp al,7fh
            jne failed
            jmp far 0000h:7d00h
        failed:
            mov al,0f1h
            out 80h,al
            hlt
        `);
        image.set(assembleRaw(`
            mov ax,0201h
            mov bx,8000h
            mov cx,1
            xor dx,dx
            int 13h
            jnc failed
            cmp ax,8000h
            jne failed
            mov ax,0100h
            int 13h
            jnc failed
            cmp ax,8000h
            jne failed
            mov dx,03f7h
            in al,dx
            cmp al,0ffh
            jne failed
            jmp far 0000h:7d40h
        failed:
            mov al,0f2h
            out 80h,al
            hlt
        `, 0x7d00), 0x100);
        image.set(assembleRaw(`
            mov dx,03f7h
            in al,dx
            cmp al,0ffh
            jne failed
            mov ax,0201h
            mov bx,8000h
            mov cx,0101h
            xor dx,dx
            int 13h
            jc failed
            mov dx,03f7h
            in al,dx
            cmp al,7fh
            jne failed
            mov al,[8000h]
            out 80h,al
            hlt
        failed:
            mov al,0f3h
            out 80h,al
            hlt
        `, 0x7d40), 0x140);
        const board = createI80386DXMemoryBoard({
            ...baseOptions, netBackend, floppyImage: image, floppyGeometry: custom, atDMA: true
        });
        board.stepPhase({reset: true});

        const replacement = new Uint8Array(image.length).fill(0x76);
        advanceTo(board, 16000, event => event.state.floppy.phase === 'exec');
        assert.equal(board.ejectFloppy(), false);
        assert.equal(board.replaceFloppy(replacement), false);
        assert.deepEqual(board.exportFloppyImage(), image);

        advanceTo(board, 26000, event => event.reason === 'breakpoint', {cs: 0, eip: 0x7d00});
        assert.throws(() => board.replaceFloppy(new Uint8Array(512)), /size must match/);
        assert.deepEqual(board.exportFloppyImage(), image);
        assert.equal(board.ejectFloppy(), true);
        assert.equal(board.exportFloppyImage(), null);
        assert.equal(board.ejectFloppy(), false);

        advanceTo(board, 12000, event => event.reason === 'breakpoint', {cs: 0, eip: 0x7d40});
        assert.equal(board.replaceFloppy(replacement, {writable: true}), true);
        replacement.fill(0x19);
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x76);
        assert.equal(result.isa8237.transferred, 3 * 512);
        assert.equal(result.floppy.writeProtected, false);
        assert.deepEqual(board.exportFloppyImage(), new Uint8Array(image.length).fill(0x76));
    });
}

function checkDiskBIOS(call, status, failed = false) {
    return `
        mov ax,${call << 8}
        ${failed ? 'clc' : 'stc'}
        int 13h
        ${failed ? 'jnc' : 'jc'} unexpected_status
        cmp ax,${status << 8}
        jne unexpected_status
    `;
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: BIOS reports a mounted disk change once and an empty drive as not ready`, () => {
        const image = imageWithBootSector(custom, `
            xor dx,dx
            ${checkDiskBIOS(0x15, 2)}
            ${checkDiskBIOS(0x16, 6, true)}
            ${checkDiskBIOS(1, 6, true)}
            ${checkDiskBIOS(0x16, 0)}
            ${checkDiskBIOS(1, 0)}
            jmp far 0000h:7d00h
        unexpected_status:
            mov al,0e1h
            out 80h,al
            hlt
        `);
        image.set(assembleRaw(`
            ${checkDiskBIOS(0x16, 0x80, true)}
            ${checkDiskBIOS(0x15, 2)}
            mov dx,1
            ${checkDiskBIOS(0x16, 0x80, true)}
            xor dx,dx
            jmp far 0000h:7d40h
        unexpected_status:
            mov al,0e2h
            out 80h,al
            hlt
        `, 0x7d00), 0x100);
        image.set(assembleRaw(`
            ${checkDiskBIOS(0x16, 6, true)}
            ${checkDiskBIOS(0x16, 0)}
            ${checkDiskBIOS(1, 0)}
            mov ax,0201h
            mov bx,8000h
            mov cx,2
            int 13h
            jc unexpected_status
            mov al,[8000h]
            out 80h,al
            hlt
        unexpected_status:
            mov al,0e3h
            out 80h,al
            hlt
        `, 0x7d40), 0x140);
        const board = createI80386DXMemoryBoard({
            ...baseOptions, netBackend, floppyImage: image, floppyGeometry: custom, atDMA: true
        });
        board.stepPhase({reset: true});

        const initial = advanceTo(board, 22000, event => event.reason === 'breakpoint', {cs: 0, eip: 0x7d00});
        assert.equal(initial.cpu.interruptCount, 2);
        assert.equal(initial.isa8237.transferred, 512);
        assert.equal(initial.floppy.resultRemaining, 0);
        assert.equal(board.ejectFloppy(), true);

        const empty = advanceTo(board, 10000, event => event.reason === 'breakpoint', {cs: 0, eip: 0x7d40});
        assert.equal(empty.cpu.interruptCount, initial.cpu.interruptCount);
        assert.equal(empty.isa8237.transferred, 512);
        assert.equal(board.replaceFloppy(new Uint8Array(image.length).fill(0x8e)), true);

        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x8e);
        assert.equal(result.cpu.interruptCount, 5);
        assert.equal(result.isa8237.transferred, 1024);
        assert.equal(result.floppy.resultRemaining, 0);
    });
}

test('compiled: the BIOS reports the compatibility type for a single-cylinder drive', () => {
    const geometry = {...custom, cylinders: 1};
    const image = imageWithBootSector(geometry, `
        xor dx,dx
        ${checkDiskBIOS(0x15, 1)}
        ${checkDiskBIOS(0x16, 6, true)}
        mov al,59h
        out 80h,al
        hlt
    unexpected_status:
        mov al,0ffh
        out 80h,al
        hlt
    `);
    const {result} = run(image, {netBackend: 'compiled', floppyGeometry: geometry, atDMA: true});
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.postByte, 0x59);
    assert.equal(result.cpu.interruptCount, 1);
    assert.equal(result.isa8237.transferred, 512);
});

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: BIOS verifies sectors across both heads without a memory transfer`, () => {
        const image = imageWithBootSector(doubleSided, `
            mov ax,0ffffh
            mov es,ax
            mov bx,ax
            mov ax,0403h
            mov cx,0103h
            xor dx,dx
            stc
            int 13h
            jc failed
            cmp ax,3
            jne failed
            mov ax,es
            cmp ax,0ffffh
            jne failed
            cmp ax,bx
            jne failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,ah
            out 80h,al
            hlt
        `);
        const board = createI80386DXMemoryBoard({
            ...baseOptions, ...multitrackOptions, netBackend, floppyImage: image
        });
        board.stepPhase({reset: true});
        advanceTo(board, 16000, event => event.reason === 'breakpoint', {cs: 0, eip: 0x7c00});
        let verified = 0;
        function checkVerifyUnit(transfer, state) {
            assert.equal(transfer.kind, 'verify');
            assert.equal(transfer.address, verified++);
            assert.equal(transfer.value, undefined);
            assert.equal(state.signals.writingRam, false);
            const {dack2_n, tc} = state.isa8237.handshake;
            assert.equal(dack2_n, 0);
            assert.equal(tc, Number(verified === 1536));
        }

        advanceTo(board, 8000, event => event.state.dma.kind === 'verify' && event.state.hlda === 1);
        let first;
        for (let phase = 0; phase < 4 && !first; phase++) first = board.stepPhase({holdReady: true});
        assert.ok(first, 'the verify transfer finishes with READY# deasserted');
        checkVerifyUnit(first, board.snapshot());

        const result = advanceTo(board, 30000, event => {
            if (event.transfer?.master === 'dma') checkVerifyUnit(event.transfer, event.state);
            return event.reason === 'halted';
        });
        assert.equal(result.postByte, 0x5a);
        assert.equal(result.cpu.interruptCount, 3);
        assert.equal(verified, 1536);
        assert.equal(result.isa8237.transferred, 4 * 512);
        assert.equal(result.isa8237.terminalCounts, 2);
        assert.deepEqual(board.exportFloppyImage(), image);
    });
}

test('compiled: BIOS verify rejects an out-of-range request before moving the head', () => {
    const image = imageWithBootSector(doubleSided, `
        mov ax,0402h
        mov cx,3
        mov dx,0100h
        int 13h
        jnc failed
        cmp ax,0400h
        jne failed
        xor dx,dx
        ${checkDiskBIOS(1, 4, true)}
        ${checkDiskBIOS(4, 1, true)}
        mov al,5ah
        out 80h,al
        hlt
    failed:
    unexpected_status:
        mov al,0ffh
        out 80h,al
        hlt
    `);
    const {board, result} = run(image, {...multitrackOptions, netBackend: 'compiled'});
    assert.equal(result.postByte, 0x5a);
    assert.equal(result.cpu.interruptCount, 1);
    assert.equal(result.isa8237.transferred, 512);
    assert.deepEqual(board.exportFloppyImage(), image);
});

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: a format utility selects mounted media and formats a track`, () => {
        const geometry = GEOMETRIES['720k'];
        const image = imageWithBootSector(geometry, `
            xor dx,dx
            mov ax,1704h
            stc
            int 13h
            jc failed
            cmp ax,0
            jne failed

            mov word ptr [0078h],1234h
            mov word ptr [007ah],5678h
            mov bx,0a5a5h
            mov dx,0100h
            mov cx,4f09h
            mov ax,1800h
            stc
            int 13h
            jc failed
            cmp ax,0
            jne failed
            mov ax,bx
            cmp ax,0a5a5h
            jne failed
            mov ax,cx
            cmp ax,4f09h
            jne failed
            mov ax,dx
            cmp ax,0100h
            jne failed
            mov ax,es:[di+3]
            cmp ax,0902h
            jne failed
            mov ax,[0078h]
            cmp ax,1234h
            jne failed
            mov ax,[007ah]
            cmp ax,5678h
            jne failed
            mov [0078h],di
            mov ax,es
            mov [007ah],ax

            jmp build_ids
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        build_ids:
            xor ax,ax
            mov es,ax
            mov bx,0600h
            mov ax,0201h
            mov cx,9
        next_id:
            mov word ptr [bx],0101h
            mov [bx+2],ax
            add bx,4
            inc ax
            loop next_id
            mov bx,0600h
            mov cx,0100h
            mov ax,0509h
            int 13h
            jc failed
            cmp ax,9
            jne failed
            mov al,5ah
            out 80h,al
            hlt
        `);
        const {board, result} = run(image, {
            netBackend, floppyGeometry: '720k', floppyWritable: true, atDMA: true
        });
        const expected = image.slice();
        expected.fill(0xf6, 27 * 512, 36 * 512);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
        assert.equal(result.cpu.interruptCount, 3);
        assert.equal(result.isa8237.transferred, 512 + 4 * geometry.sectors);
        assert.deepEqual(board.exportFloppyImage(), expected);
    });
}

for (const [floppyGeometry, type, wrongType] of [['360k', 1, 2], ['1.2m', 3, 1], ['1.44m', 0, 4]]) {
    test(`compiled: legacy format selection matches the mounted ${floppyGeometry} profile`, () => {
        const {cylinders, sectors} = GEOMETRIES[floppyGeometry];
        const image = imageWithBootSector(GEOMETRIES[floppyGeometry], `
            xor dx,dx
            ${type ? `
            mov ax,${0x1700 | type}
            stc
            int 13h
            jc unexpected_status
            cmp ax,0
            jne unexpected_status` : ''}
            mov ax,${0x1700 | wrongType}
            clc
            int 13h
            jnc unexpected_status
            cmp ax,0c00h
            jne unexpected_status
            ${checkDiskBIOS(1, 0x0c, true)}
            mov cx,${((cylinders - 1) << 8) | sectors}
            ${checkDiskBIOS(0x18, 0)}
            mov al,es:[di+4]
            cmp al,${sectors}
            jne unexpected_status
            mov al,5ah
            out 80h,al
            hlt
        unexpected_status:
            mov al,0ffh
            out 80h,al
            hlt
        `);
        const {result} = run(image, {netBackend: 'compiled', floppyGeometry, atDMA: true});
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.postByte, 0x5a);
        assert.equal(result.cpu.interruptCount, 1);
        assert.equal(result.isa8237.transferred, 512);
    });
}

test('compiled: media selection rejects incompatible geometry and an empty drive', () => {
    const geometry = GEOMETRIES['720k'];
    const image = imageWithBootSector(geometry, `
        xor dx,dx
        mov cx,4f12h
        ${checkDiskBIOS(0x18, 0x0c, true)}
        mov cx,4f49h
        ${checkDiskBIOS(0x18, 0x0c, true)}
        mov dx,1
        mov cx,4f09h
        ${checkDiskBIOS(0x18, 0x80, true)}
        jmp far 0000h:7d00h
    unexpected_status:
        mov al,0f1h
        out 80h,al
        hlt
    `);
    image.set(assembleRaw(`
        xor dx,dx
        mov cx,4f09h
        ${checkDiskBIOS(0x18, 0x80, true)}
        mov ax,1704h
        clc
        int 13h
        jnc unexpected_status
        cmp ax,8000h
        jne unexpected_status
        ${checkDiskBIOS(1, 0x80, true)}
        mov al,5ah
        out 80h,al
        hlt
    unexpected_status:
        mov al,0f2h
        out 80h,al
        hlt
    `, 0x7d00), 0x100);
    const board = createI80386DXMemoryBoard({
        ...baseOptions, netBackend: 'compiled', floppyImage: image, floppyGeometry: '720k', atDMA: true
    });
    board.stepPhase({reset: true});
    advanceTo(board, 16000, event => event.reason === 'breakpoint', {cs: 0, eip: 0x7d00});
    assert.equal(board.ejectFloppy(), true);
    const result = board.runPhases(8000);
    assert.equal(result.cpu.status, 'halted');
    assert.equal(result.postByte, 0x5a);
    assert.equal(result.cpu.interruptCount, 1);
    assert.equal(result.isa8237.transferred, 512);
});
