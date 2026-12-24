import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {runToException} from './i80386dx-fault-entry.mjs';
import {
    createI80386DXBootROM,
    createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

function fixture({postByte = 0xa5, noAlias = false, disconnect, opcode = 0xfa,
    program, disconnectRam, netBackend, phaseBudget = 512} = {}) {
    const rom = createI80386DXBootROM();
    rom.set(program ?? [opcode, 0xb0, postByte, 0xe6, 0x80, 0xf4], 0x100); // CLI / MOV / OUT / HLT
    const board = createI80386DXMemoryBoard({
        enabled: true, rom, romLowAlias: !noAlias, netBackend,
        editWires: wires => wires.filter(wire => !(wire.from === 'cpu' &&
            ((wire.to.startsWith('rom') && wire.fromTerminal === disconnect) ||
             (wire.to.startsWith('ram') && wire.fromTerminal === disconnectRam))))
    });
    const completed = [];
    const output = [];

    function phase({reset = false, stallPost = false, stallRam = false} = {}) {
        const {signals} = board.snapshot();
        const holdReady = (stallPost && signals.posting) || (stallRam && signals.writingRam);
        const result = board.stepPhase({reset: Boolean(reset), holdReady});
        if (!result) return null;
        completed.push(result);
        if (result.kind === 'io-write') output.push(board.snapshot().postByte);
        return result;
    }

    function runUntil(predicate, options) {
        for (let i = 0; i < phaseBudget; i++) {
            phase(options);
            if (predicate()) return;
        }
        assert.fail('wired reset ROM exceeded the test phase budget');
    }

    phase({reset: true});
    return {
        snapshot: () => board.snapshot().cpu,
        completed, output, phase, runUntil,
        get posting() { return board.snapshot().signals.posting; },
        get writingRam() { return board.snapshot().signals.writingRam; },
        readRam: address => board.inspectMemory(`ram${address & 3}`).bytes[address >>> 2],
        writesByLane: () => [0, 1, 2, 3].map(lane => board.inspectMemory(`ram${lane}`).writes),
        run() { runUntil(() => board.snapshot().cpu.status === 'halted'); }
    };
}

test('the 386 core fetches from reset, far-jumps to the wired alias and emits the ROM-selected POST byte', () => {
    for (const byte of [0xa5, 0x3c]) {
        const f = fixture({postByte: byte});
        assert.equal(f.snapshot().csBase, 0xffff0000);
        f.run();
        assert.deepEqual(f.output, [byte]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'code-read').map(cycle => cycle.address), [
            0xfffffff0, 0xfffffff1, 0xfffffff2, 0xfffffff3, 0xfffffff4,
            0xf0100, 0xf0101, 0xf0102, 0xf0103, 0xf0104, 0xf0105
        ]);
        assert.deepEqual(f.snapshot(), {
            cs: 0xf000, csBase: 0xf0000, eip: 0x106, eax: byte, edx: 0x300,
            eflags: 2, retired: 5, status: 'halted'
        });
    }
});

test('READY# stalls the POST instruction without publishing retirement or repeating the write', () => {
    const f = fixture();
    f.runUntil(() => f.posting, {stallPost: true});
    assert.equal(f.snapshot().retired, 3);
    assert.equal(f.snapshot().eip, 0x103);
    for (let i = 0; i < 12; i++) f.phase({stallPost: true});
    assert.equal(f.snapshot().retired, 3);
    assert.deepEqual(f.output, []);
    f.run();
    assert.deepEqual(f.output, [0xa5]);
    const writes = f.completed.filter(cycle => cycle.kind === 'io-write');
    assert.equal(writes.length, 1);
    assert.ok(writes[0].waits > 0);
});

test('asserting reset during a stalled POST cancels the write and allows a clean reboot', () => {
    const f = fixture();
    f.runUntil(() => f.posting, {stallPost: true});
    f.phase({reset: 1});
    assert.equal(f.snapshot().eip, 0xfff0);
    assert.equal(f.snapshot().retired, 0);
    assert.deepEqual(f.output, []);
    f.run();
    assert.deepEqual(f.output, [0xa5]);
    assert.equal(f.completed.filter(cycle => cycle.kind === 'io-write').length, 1);
});

test('a disconnected ROM lane faults on reset and removing the alias faults after the far jump', () => {
    const disconnected = fixture({disconnect: 'd0'});
    assert.throws(() => disconnected.run(), /FLOATING: cpu\.d0/);
    assert.equal(disconnected.snapshot().retired, 0);
    assert.deepEqual(disconnected.output, []);
    const alias = fixture({noAlias: true});
    assert.throws(() => alias.run(), /FLOATING: cpu\.d0/);
    assert.equal(alias.snapshot().retired, 1);
    assert.equal(alias.snapshot().eip, 0x100);
    assert.deepEqual(alias.output, []);
});

test('an opcode outside the planned forms retires with its operand bytes', () => {
    const f = fixture({opcode: 0x66}); // An operand-size prefix before MOV AL
    f.run();
    assert.equal(f.snapshot().retired, 4);
    assert.deepEqual(f.output, [0xa5]);
});

test('the unmodeled 386 test registers are refused before they can have a bus effect', () => {
    const f = fixture({program: [0x0f, 0x24, 0xf0, 0xe6, 0x80]});
    assert.throws(() => f.run(), {code: 'UNSUPPORTED_CPU_STATE'});
    assert.equal(f.snapshot().retired, 1);
    assert.equal(f.snapshot().status, 'faulted');
    assert.deepEqual(f.output, []);
});

const SRAM_PROGRAM = createI80386DXBootROM().slice(0x100, 0x117);

test('the 386 writes four wired SRAM banks and reloads an unaligned dword after clearing EAX', () => {
    const f = fixture({program: SRAM_PROGRAM});
    f.run();
    assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-write' || cycle.kind === 'memory-read')
        .map(({kind, address, width}) => [kind, address, width]), [
        ['memory-write', 0x503, 1], ['memory-write', 0x504, 3],
        ['memory-read', 0x503, 1], ['memory-read', 0x504, 3]
    ]);
    assert.deepEqual([0x503, 0x504, 0x505, 0x506].map(f.readRam), [0x5a, 0xc3, 0x96, 0x17]);
    assert.deepEqual(f.writesByLane(), [1, 1, 1, 1]);
    assert.equal(f.snapshot().eax, 0x1796c35a);
    assert.deepEqual(f.output, [0x5a]);
});

test('a stalled second SRAM write stays unretired and RESET preserves only the acknowledged first write', () => {
    const f = fixture({program: SRAM_PROGRAM});
    f.runUntil(() => f.completed.some(cycle => cycle.kind === 'memory-write'));
    assert.equal(f.snapshot().retired, 2);
    assert.deepEqual(f.writesByLane(), [0, 0, 0, 1]);
    for (let i = 0; i < 12; i++) f.phase({stallRam: true});
    assert.equal(f.writingRam, true);
    assert.equal(f.snapshot().retired, 2);
    assert.deepEqual(f.writesByLane(), [0, 0, 0, 1]);
    f.phase({reset: 1});
    assert.equal(f.snapshot().retired, 0);
    assert.equal(f.readRam(0x503), 0x5a);
    assert.deepEqual(f.writesByLane(), [0, 0, 0, 1]);
});

test('an unwired SRAM data pin faults the load and preserves the published accumulator', () => {
    const f = fixture({
        program: [0xb0, 0x7e, 0xa0, 0x03, 0x05, 0xf4], disconnectRam: 'd24'
    });
    assert.throws(() => f.run(), /FLOATING: cpu\.d24/);
    assert.equal(f.snapshot().eax, 0x7e);
    assert.equal(f.snapshot().retired, 2);
    assert.deepEqual(f.writesByLane(), [0, 0, 0, 0]);
});

test('byte and word moves preserve the accumulator bits outside the operand', () => {
    const f = fixture({program: [
        0x66, 0xb8, 0xcd, 0xab, 0x34, 0x12, // MOV EAX,0x1234abcd
        0xa3, 0x00, 0x05,                   // MOV [0x0500],AX
        0xb8, 0x66, 0x55,                   // MOV AX,0x5566
        0xa0, 0x01, 0x05,                   // MOV AL,[0x0501]
        0xa2, 0x02, 0x05,                   // MOV [0x0502],AL
        0xa1, 0x01, 0x05,                   // MOV AX,[0x0501]
        0xf4
    ]});
    f.run();
    assert.deepEqual([0x500, 0x501, 0x502].map(f.readRam), [0xcd, 0xab, 0xab]);
    assert.deepEqual(f.writesByLane(), [1, 1, 1, 0]);
    assert.equal(f.snapshot().eax, 0x1234abab);
});

test('a direct memory operand that exceeds the DS limit issues no data cycle', () => {
    const f = fixture({program: [0xa1, 0xff, 0xff, 0xf4]});
    assert.deepEqual(runToException(f.phase), {vector: 13, before: []});
    assert.equal(f.snapshot().retired, 1);
});

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: a BP-relative ADD retires after both split SRAM writes`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov ds,ax
            mov ax,0ffffh
            mov [0603h],ax
            xor ax,ax
            mov ds,ax
            mov ax,1
            mov bp,0703h
            db 1,86h,0,0ffh
            hlt
        `, 0x100)});
        f.runUntil(() => f.completed.filter(cycle => cycle.kind === 'memory-write').length === 3);
        const unretired = f.snapshot();
        assert.equal(unretired.eflags & 1, 0);
        assert.deepEqual([0x1603, 0x1604].map(f.readRam), [0, 0xff]);
        for (let i = 0; i < 12; i++) f.phase({stallRam: true});
        assert.deepEqual(f.snapshot(), unretired);
        assert.equal(f.writingRam, true);

        f.run();
        assert.equal(f.snapshot().eflags & 1, 1);
        assert.deepEqual([0x1603, 0x1604].map(f.readRam), [0, 0]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind.startsWith('memory-'))
            .slice(2).map(({kind, address, width}) => [kind, address, width]), [
            ['memory-read', 0x1603, 1], ['memory-read', 0x1604, 1],
            ['memory-write', 0x1603, 1], ['memory-write', 0x1604, 1]
        ]);
    });

    test(`${netBackend}: consecutive BP-relative ADD and ADC carry into the next word`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov bp,0606h
            mov word ptr [bp-3],0ffffh
            mov word ptr [bp-1],1234h
            db 83h,46h,0fdh,1
            db 83h,56h,0ffh,0
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual([0x603, 0x604, 0x605, 0x606].map(f.readRam), [0, 0, 0x35, 0x12]);
        assert.equal(f.snapshot().eflags & 1, 0);
    });
}

test('a BP-relative read-modify-write past the segment limit raises exception 12 without a data cycle', () => {
    const f = fixture({program: assembleRaw('mov bp,0ffffh\ndb 83h,46h,0,1\nhlt', 0x100)});
    assert.deepEqual(runToException(f.phase), {vector: 12, before: []});
});

for (const netBackend of ['reference', 'compiled']) {
    for (const [description, word, count, destination, zf, carry, remaining, addresses] of [
        ['stops at a mismatch', false, 3, 0x1234, 0, 0, 1, [0x603, 0x1603, 0x604, 0x1604]],
        ['finishes on a match', false, 2, 0x5634, 0x40, 0, 0, [0x603, 0x1603, 0x604, 0x1604]],
        ['compares backward across a lane boundary', true, 2, 0x5634, 0x40, 0, 0,
            [0x605, 0x1605, 0x603, 0x604, 0x1603, 0x1604]]
    ]) {
        test(`${netBackend}: repeated comparison ${description}`, () => {
            const offset = word ? 0x605 : 0x603;
            const f = fixture({netBackend, program: assembleRaw(`
                mov ax,5634h
                mov [0603h],ax
                mov ax,7878h
                mov [0605h],ax
                mov ax,0100h
                mov es,ax
                mov ds,ax
                mov ax,${destination}
                mov [0603h],ax
                mov ax,7878h
                mov [0605h],ax
                xor ax,ax
                mov ds,ax
                mov si,${offset}
                mov di,${offset}
                mov cx,${count}
                cmp ax,1
                ${word ? 'std\ndb 0f3h,0a7h' : 'cld\ndb 0f3h,0a6h'}
                mov ax,cx
                out 80h,al
                hlt
            `, 0x100)});
            f.run();
            assert.deepEqual(f.output, [remaining]);
            assert.equal(f.snapshot().eflags & 0x41, zf | carry);
            assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read').map(cycle => cycle.address), addresses);
        });
    }

    test(`${netBackend}: zero-count REPE CMPSB leaves unmapped pointers and flags untouched`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0ffffh
            mov ds,ax
            mov es,ax
            mov si,0ffffh
            mov di,0ffffh
            mov cx,0
            stc
            db 0f3h,0a6h
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eflags & 1, 1);
        assert.ok(f.completed.every(cycle => cycle.kind === 'code-read'));
    });

    test(`${netBackend}: a word compare reads its source before the destination limit raises exception 13`, () => {
        const f = fixture({netBackend, program: assembleRaw('mov si,0600h\nmov di,0ffffh\ndb 0a7h\nhlt', 0x100)});
        assert.deepEqual(runToException(f.phase), {vector: 13, before: [['memory-read', 0x600, 2]]});
    });

    test(`${netBackend}: directory entry loads and sentinel checks use the ES override`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov ds,ax
            mov es,ax
            mov ax,0
            mov [0620h],ax
            mov ax,1234h
            mov [061ah],ax
            mov ax,0ffffh
            mov ds,ax
            mov di,0600h
            db 26h,8bh,45h,1ah
            out 80h,al
            db 83h,0c7h,20h
            db 26h,80h,3dh,0
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x34]);
        assert.equal(f.snapshot().eflags & 0x40, 0x40);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read').map(cycle => cycle.address), [0x161a, 0x1620]);
    });
}

test('a disconnected SRAM write lane cannot commit the store or advance the visible CPU', () => {
    const f = fixture({program: SRAM_PROGRAM, disconnectRam: 'd24'});
    assert.throws(() => f.run(), /FLOATING: ram3\.d0/);
    assert.deepEqual(f.writesByLane(), [0, 0, 0, 0]);
    assert.equal(f.snapshot().retired, 2);
    assert.equal(f.snapshot().eip, 0x106);
    assert.equal(f.completed.some(cycle => cycle.kind === 'memory-write'), false);
});

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: the FAT12 loop decodes even and odd links into an unaligned cluster list`, () => {
        const f = fixture({netBackend, phaseBudget: 1500, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov sp,0701h
            mov ds,ax
            mov bp,0606h
            mov word ptr [bp-3],0300h
            mov ax,0200h
            mov ds,ax
            push ds
            pop es
            mov ax,0300h
            mov ds,ax
            mov ax,0f003h
            mov [0003h],ax
            mov al,0ffh
            mov [0005h],al
            mov ax,0200h
            mov ds,ax
            db 8eh,5eh,0fdh
            mov ax,2
            mov di,0603h
            cld
        link:
            stosw
            mov si,ax
            add si,si
            add si,ax
            shr si,1
            lodsw
            jnc even
            mov cl,4
            shr ax,cl
        even:
            and ah,0fh
            cmp ax,0ff8h
            jb link
            xor ax,ax
            stosw
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual([0x2603, 0x2604, 0x2605, 0x2606, 0x2607, 0x2608].map(f.readRam), [2, 0, 3, 0, 0, 0]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read').map(cycle => cycle.address),
            [0x16ff, 0x1700, 0x1603, 0x1604, 0x3003, 0x3004, 0x3004]);
    });

    test(`${netBackend}: LODSW and STOSW step backward using distinct data segments`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov ds,ax
            mov ax,1234h
            mov [0603h],ax
            mov ax,5678h
            mov [0605h],ax
            mov ax,0200h
            mov es,ax
            mov si,0605h
            mov di,0605h
            std
            lodsw
            stosw
            lodsw
            stosw
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual([0x2603, 0x2604, 0x2605, 0x2606].map(f.readRam), [0x34, 0x12, 0x78, 0x56]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read').map(cycle => cycle.address),
            [0x1605, 0x1603, 0x1604]);
    });

    test(`${netBackend}: the kernel sector calculation carries across two guest stack words`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov bp,0601h
            mov word ptr [bp+0dh],0102h
            mov word ptr [bp-26h],0ffffh
            mov word ptr [bp-24h],1234h
            mov ax,3
            mov di,[bp+0dh]
            and di,0ffh
            mul di
            add ax,[bp-26h]
            adc dx,[bp-24h]
            mov [0703h],ax
            mov [0705h],dx
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual([0x703, 0x704, 0x705, 0x706].map(f.readRam), [5, 0, 0x35, 0x12]);
    });

    test(`${netBackend}: a far handoff reads a split pointer on the guest stack`, () => {
        const program = new Uint8Array(0x49).fill(0xf4);
        program.set(assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov sp,0701h
            mov bp,0607h
            mov word ptr [bp-4],40h
            mov word ptr [bp-2],0f010h
            db 0ffh,6eh,0fch
            hlt
        `, 0x100));
        program.set(assembleRaw(`
            push cs
            pop ds
            mov al,[0048h]
            out 80h,al
            hlt
            db 5ah
        `, 0x40), 0x40);
        const f = fixture({netBackend, program});
        f.run();
        assert.equal(f.snapshot().cs, 0xf010);
        assert.deepEqual(f.output, [0x5a]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read').slice(0, 2)
            .map(({address, width}) => [address, width]), [[0x1603, 1], [0x1604, 3]]);
    });

    test(`${netBackend}: a far CALL publishes the new CS after both return words are written`, () => {
        const program = new Uint8Array(0x45).fill(0xf4);
        program.set(assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov sp,0701h
            mov bp,0607h
            mov word ptr [bp-4],40h
            mov word ptr [bp-2],0f010h
            db 0ffh,5eh,0fch
            hlt
        `, 0x100));
        program.set(assembleRaw('mov al,5ah\nout 80h,al\nretf', 0x40), 0x40);
        const f = fixture({netBackend, program});
        f.runUntil(() => f.completed.some(cycle => cycle.kind === 'memory-write' && cycle.address === 0x16ff));
        const pending = f.snapshot();
        assert.equal(pending.cs, 0xf000);
        for (let i = 0; i < 12; i++) f.phase({stallRam: true});
        assert.deepEqual(f.snapshot(), pending);
        assert.equal(f.writingRam, true);
        assert.equal(f.readRam(0x1700), 0);

        f.run();
        assert.deepEqual(f.output, [0x5a]);
        assert.equal(f.snapshot().cs, 0xf000);
        assert.deepEqual([0x16fd, 0x16fe, 0x16ff, 0x1700].map(f.readRam),
            [(pending.eip + 3) & 255, (pending.eip + 3) >>> 8, 0, 0xf0]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind.startsWith('memory-'))
            .slice(3).map(({kind, address, width}) => [kind, address, width]), [
            ['memory-read', 0x1603, 1], ['memory-read', 0x1604, 3],
            ['memory-write', 0x16ff, 1], ['memory-write', 0x1700, 1], ['memory-write', 0x16fd, 2],
            ['memory-read', 0x16fd, 2], ['memory-read', 0x16ff, 1], ['memory-read', 0x1700, 1]
        ]);
    });

    test(`${netBackend}: DOS driver dispatch reads CS pointers and returns from indirect calls`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov sp,0701h
            db 0bbh
            dw farPointer-2
            db 2eh,0ffh,36h
            dw savedWord
            pop ax
            out 80h,al
            db 2eh,0ffh,5fh,2
            mov di,2
            db 2eh,0ffh,95h
            dw nearPointer-2
            hlt
        farEntry:
            mov al,43h
            out 80h,al
            retf
        nearEntry:
            mov al,4eh
            out 80h,al
            ret
        savedWord:
            dw 0050h
        farPointer:
            dw farEntry,0f000h
        nearPointer:
            dw nearEntry
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x50, 0x43, 0x4e]);
    });

    test(`${netBackend}: DEC CL preserves carry and the high byte of CX`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov cx,1200h
            stc
            db 0feh,0c9h
            jnc failed
            db 81h,0f9h,0ffh,12h
            jne failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x5a]);
        assert.equal(f.completed.some(cycle => cycle.kind.startsWith('memory-')), false);
    });

    test(`${netBackend}: floppy records address ES with signed offsets and leave LEA on the code bus`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov si,0600h
            db 26h,0c7h,84h,84h,0,34h,12h
            db 8dh,44h,6
            mov bx,0703h
            mov dx,4567h
            db 26h,89h,9fh,78h,0ffh
            db 26h,89h,97h,7ah,0ffh
            db 26h,0c6h,47h,0abh,2
            db 26h,80h,4fh,0abh,30h
            db 26h,80h,7ch,5,0
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0x606);
        assert.equal(f.snapshot().eflags & 0x40, 0x40);
        assert.deepEqual([0x1684, 0x1685, 0x167b, 0x167c, 0x167d, 0x167e, 0x16ae].map(f.readRam),
            [0x34, 0x12, 3, 7, 0x67, 0x45, 0x32]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read').map(cycle => cycle.address),
            [0x16ae, 0x1605]);
    });

    test(`${netBackend}: the drive allocator adds an ES word in both directions`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            db 26h,0c7h,06h,3,6,0ffh,0ffh
            mov cx,0
            mov bx,1
            db 26h,03h,0eh,3,6
            db 26h,01h,1eh,3,6
            jnc failed
            db 81h,0f9h,0ffh,0ffh
            jne failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x5a]);
        assert.deepEqual([0x1603, 0x1604].map(f.readRam), [0, 0]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read').map(cycle => cycle.address),
            [0x1603, 0x1604, 0x1603, 0x1604]);
    });

    test(`${netBackend}: DOS record stores honor ES and a split word`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov si,0603h
            mov cx,5a34h
            mov di,0789h
            db 26h,89h,4ch,0
            db 26h,8ch,44h,2
            db 26h,88h,4ch,5
            db 26h,0c6h,44h,6,0a1h
            db 26h,89h,7ch,7
            db 8dh,9ch,3,0fdh
            db 26h,89h,1ch
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual([0x1603, 0x1604, 0x1605, 0x1606, 0x1608, 0x1609, 0x160a, 0x160b].map(f.readRam),
            [6, 3, 0, 1, 0x34, 0xa1, 0x89, 7]);
        assert.equal(f.completed.some(cycle => cycle.kind === 'memory-read'), false);
    });

    test(`${netBackend}: DOS byte updates use ES and leave carry set across INC`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov bx,0603h
            db 26h,0c6h,06h,3,6,0ffh
            db 26h,0c6h,06h,4,6,0ffh
            mov cl,1
            db 26h,0,0fh
            db 26h,0feh,47h,1
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual([0x1603, 0x1604].map(f.readRam), [0, 0]);
        assert.equal(f.snapshot().eflags & 0x41, 0x41);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind.startsWith('memory-')).slice(2)
            .map(({kind, address, width}) => [kind, address, width]), [
            ['memory-read', 0x1603, 1], ['memory-write', 0x1603, 1],
            ['memory-read', 0x1604, 1], ['memory-write', 0x1604, 1]
        ]);
    });

    test(`${netBackend}: DOS masks an ES flag byte and loads a split DS:SI record pointer`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov si,0600h
            db 26h,0c6h,06h,1,6,0ffh
            db 26h,80h,64h,1,0feh
            db 26h,0c6h,06h,0,7,0a5h
            mov ax,0700h
            mov [0603h],ax
            mov ax,0100h
            mov [0605h],ax
            mov bx,0603h
            db 0c5h,37h
            mov al,[0700h]
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.readRam(0x1601), 0xfe);
        assert.deepEqual(f.output, [0xa5]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x1601, 1], [0x603, 1], [0x604, 3], [0x1700, 1]]);
    });

    test(`${netBackend}: DOS loads a split ES:DI pointer before reading fields in the pointed segment`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0700h
            mov [0603h],ax
            mov ax,0100h
            mov [0605h],ax
            db 0c4h,3eh,3,6
            db 26h,0c6h,06h,0ah,7,5ah
            db 26h,8ah,45h,0ah
            out 80h,al
            mov dx,9900h
            db 26h,8ah,16h,0ah,7
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x5a]);
        assert.equal(f.snapshot().edx & 0xffff, 0x995a);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x603, 1], [0x604, 3], [0x170a, 1], [0x170a, 1]]);
    });

    test(`${netBackend}: DOS path flags and cursor words use the relocated stack segment`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov bp,0607h
            mov word ptr [bp-4],0ffffh
            mov word ptr [bp-2],12ffh
            mov dx,0ffffh
            db 3bh,56h,0fch
            jne failed
            db 80h,66h,0feh,0bfh
            stc
            db 0ffh,46h,0fch
            jnc failed
            mov ax,12bfh
            db 3bh,46h,0feh
            jne failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x5a]);
        assert.deepEqual([0x1603, 0x1604, 0x1605, 0x1606].map(f.readRam), [0, 0, 0xbf, 0x12]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read').map(cycle => cycle.address),
            [0x1603, 0x1604, 0x1605, 0x1603, 0x1604, 0x1605]);
    });

    test(`${netBackend}: indexed far-pointer loads supply DOS record offsets and segment values`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov sp,0701h
            mov bp,0667h
            mov ax,0700h
            mov [0603h],ax
            mov ax,0200h
            mov [0605h],ax
            mov bx,0600h
            db 0c4h,47h,3
            cmp ax,0700h
            jne failed
            db 8ch,46h,0fch
            db 0c4h,57h,3
            db 81h,0fah,0,7
            jne failed
            db 26h,0c6h,06h,3,7,5ah
            mov si,0
            db 26h,0ffh,0b4h,3,7
            pop ax
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x5a]);
        assert.deepEqual([0x1663, 0x1664, 0x16ff, 0x1700].map(f.readRam), [0, 2, 0x5a, 0]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
            [0x603, 1], [0x604, 3], [0x603, 1], [0x604, 3],
            [0x2703, 1], [0x2704, 1], [0x16ff, 1], [0x1700, 1]
        ]);
    });

    test(`${netBackend}: DOS converts sector numbers with wired word operands and calls the selected routine`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov sp,0701h
            mov si,0600h
            mov ax,9
            mov [0603h],ax
            mov ax,18
            mov [0605h],ax
            mov ax,0103h
            db 0f7h,64h,3
            db 0f7h,74h,5
            mov di,0620h
            db 89h,45h,3
            db 89h,55h,7
            db 0b8h
            dw handler
            db 0ffh,0d0h
            hlt
        handler:
            mov al,5ah
            out 80h,al
            ret
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x5a]);
        assert.deepEqual([0x623, 0x624, 0x627, 0x628].map(f.readRam), [129, 0, 9, 0]);
    });

    test(`${netBackend}: DOS file offsets combine stack and indexed words through their own segments`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov bp,0607h
            mov word ptr [bp-4],0f000h
            mov ax,00f0h
            mov [0603h],ax
            mov ax,5
            mov dx,3
            db 0bh,56h,0fch
            mov si,0600h
            db 0bh,44h,3
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0x00f5);
        assert.equal(f.snapshot().edx & 0xffff, 0xf003);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read').map(cycle => cycle.address),
            [0x1603, 0x1604, 0x603, 0x604]);
    });

    test(`${netBackend}: DOS preserves carry when incrementing a split FAT record`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov si,0600h
            mov ax,0ffffh
            db 26h,0a3h,3,6
            stc
            db 26h,0ffh,44h,3
            jnc failed
            mov si,0603h
            db 26h,81h,24h,0bfh,0bfh
            db 26h,80h,0ch,40h
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x5a]);
        assert.deepEqual([0x1603, 0x1604].map(f.readRam), [0x40, 0]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
            [0x1603, 1], [0x1604, 1], [0x1603, 1], [0x1604, 1], [0x1603, 1]
        ]);
    });

    test(`${netBackend}: DOS disk offsets propagate carry through split stack-local words`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov bp,0607h
            mov word ptr [bp-4],0ffffh
            mov word ptr [bp-2],1234h
            xor ax,ax
            mov bx,1
            db 01h,5eh,0fch
            db 11h,46h,0feh
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual([0x1603, 0x1604, 0x1605, 0x1606].map(f.readRam), [0, 0, 0x35, 0x12]);
        assert.equal(f.snapshot().eflags & 1, 0);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind.startsWith('memory-')).slice(3)
            .map(({kind, address, width}) => [kind, address, width]), [
            ['memory-read', 0x1603, 1], ['memory-read', 0x1604, 1],
            ['memory-write', 0x1603, 1], ['memory-write', 0x1604, 1],
            ['memory-read', 0x1605, 2], ['memory-write', 0x1605, 2]
        ]);
    });

    test(`${netBackend}: DOS sector-structure pointers retain their segment across split SRAM cycles`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov si,0600h
            mov ax,0700h
            mov [0603h],ax
            mov ax,0100h
            mov [0605h],ax
            db 0c4h,5ch,3
            db 26h,8ch,5ch,0bh
            db 26h,89h,5ch,0dh
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual([0x160b, 0x160c, 0x160d, 0x160e].map(f.readRam), [0, 0, 0, 7]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x603, 1], [0x604, 3]]);
    });

    test(`${netBackend}: DOS disk geometry multiplication and division use wired word operands`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,9
            mov [0603h],ax
            mov bx,0600h
            mov ax,0103h
            db 0f7h,67h,3
            mov di,18
            db 0f7h,0f7h
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 129);
        assert.equal(f.snapshot().edx & 0xffff, 9);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x603, 1], [0x604, 1]]);
    });

    test(`${netBackend}: DOS menu parsing calls a table handler and advances a split counter`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov sp,0701h
            mov bx,0600h
            db 0b8h
            dw handler
            mov [0603h],ax
            mov ax,0ffffh
            mov [0607h],ax
            mov word ptr [060bh],0
            stc
            db 0ffh,57h,3
            jnc failed
            mov al,5ah
            out 80h,al
            hlt
        handler:
            db 0ffh,06h,7,6
            db 0ffh,0eh,0bh,6
            ret
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x5a]);
        assert.deepEqual([0x607, 0x608, 0x60b, 0x60c].map(f.readRam), [0, 0, 0xff, 0xff]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x603, 1], [0x604, 1],
            [0x607, 1], [0x608, 1], [0x60b, 1], [0x60c, 1], [0x6ff, 1], [0x700, 1]]);
    });

    test(`${netBackend}: DOS tick arithmetic propagates carry across split SRAM words`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0ffffh
            mov [0603h],ax
            mov ax,1234h
            mov [0605h],ax
            mov ax,1
            db 01h,06h,3,6
            db 83h,16h,5,6,0
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual([0x603, 0x604, 0x605, 0x606].map(f.readRam), [0, 0, 0x35, 0x12]);
        assert.equal(f.snapshot().eflags & 1, 0);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind.startsWith('memory-')).slice(3)
            .map(({kind, address, width}) => [kind, address, width]), [
            ['memory-read', 0x603, 1], ['memory-read', 0x604, 1],
            ['memory-write', 0x603, 1], ['memory-write', 0x604, 1],
            ['memory-read', 0x605, 2], ['memory-write', 0x605, 2]
        ]);
    });

    test(`${netBackend}: DOS device flags are tested and decremented in the selected segment`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov al,80h
            mov [0503h],al
            db 26h,0c6h,06h,3,5,0
            stc
            db 26h,0feh,0eh,3,5
            jnc failed
            db 0f6h,06h,3,5,1
            jnz failed
            db 26h,0f6h,06h,3,5,80h
            jz failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x5a]);
        assert.deepEqual([0x503, 0x1503].map(f.readRam), [0x80, 0xff]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read').map(cycle => cycle.address),
            [0x1503, 0x503, 0x1503]);
    });

    test(`${netBackend}: DOS drive dispatch jumps through a CS-relative pointer`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov cl,3
            db 80h,0f9h,3
            jne failed
            mov ax,3842h
            mov dx,3842h
            db 39h,0c2h
            jne failed
            mov bx,20h
            db 2eh,0ffh,0a7h
            dw dispatch-20h
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        handler:
            mov al,42h
            out 80h,al
            hlt
        dispatch:
            dw handler
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x42]);
        assert.ok(f.completed.some(cycle => cycle.kind === 'memory-read' && cycle.address >= 0xf0000));
    });

    test(`${netBackend}: DOS drive records use indexed ES fields and a relocated stack`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov si,0100h
            db 8eh,0d6h
            mov sp,0701h
            mov ax,0200h
            mov es,ax
            mov ax,125ah
            mov cx,1200h
            db 31h,0c8h
            push ax
            mov si,0600h
            db 26h,89h,44h,0eh
            mov bx,0608h
            db 26h,89h,5fh,8
            db 26h,0c6h,47h,5,9ah
            db 26h,8ah,0b4h,0dh,0
            db 26h,8ah,94h,0eh,0
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual([0x260d, 0x260e, 0x260f, 0x2610, 0x2611].map(f.readRam),
            [0x9a, 0x5a, 0, 8, 6]);
        assert.deepEqual([0x16ff, 0x1700].map(f.readRam), [0x5a, 0]);
        assert.equal(f.snapshot().edx & 0xffff, 0x9a5a);
    });

    test(`${netBackend}: an indexed PUSH reads DS and retires after both SS writes`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov sp,0701h
            mov ax,1234h
            mov [0603h],ax
            mov bx,0600h
            db 0ffh,77h,3
            pop ax
            out 80h,al
            hlt
        `, 0x100)});
        f.runUntil(() => f.completed.filter(cycle => cycle.kind === 'memory-write').length === 3);
        const unretired = f.snapshot();
        for (let i = 0; i < 12; i++) f.phase({stallRam: true});
        assert.deepEqual(f.snapshot(), unretired);
        assert.equal(f.writingRam, true);
        assert.deepEqual([0x16ff, 0x1700].map(f.readRam), [0x34, 0]);

        f.run();
        assert.deepEqual(f.output, [0x34]);
        assert.deepEqual([0x16ff, 0x1700].map(f.readRam), [0x34, 0x12]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind.startsWith('memory-'))
            .slice(2).map(({kind, address}) => [kind, address]), [
            ['memory-read', 0x603], ['memory-read', 0x604],
            ['memory-write', 0x16ff], ['memory-write', 0x1700],
            ['memory-read', 0x16ff], ['memory-read', 0x1700]
        ]);
    });

    test(`${netBackend}: an indexed POP copies flags from SS to DS`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov sp,0701h
            mov bx,0601h
            stc
            pushf
            db 8fh,47h,2
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual([0x603, 0x604].map(f.readRam), [3, 0]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind.startsWith('memory-'))
            .slice(2).map(({kind, address}) => [kind, address]), [
            ['memory-read', 0x16ff], ['memory-read', 0x1700],
            ['memory-write', 0x603], ['memory-write', 0x604]
        ]);
    });

    test(`${netBackend}: the register thunk loads DS through SS and discards two call arguments`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov sp,0701h
            mov ax,0200h
            mov bp,0607h
            mov word ptr [bp-1],0200h
            mov bx,0600h
            push ax
            push ax
            call thunk
            db 89h,0e3h
            db 89h,0d8h
            mov [0503h],ax
            hlt
        thunk:
            db 36h,8eh,5fh,6
            db 0c2h,4,0
        `, 0x100)});
        f.run();
        assert.deepEqual([0x2503, 0x2504].map(f.readRam), [1, 7]);
    });

    test(`${netBackend}: formatter workspace uses BP for stack and ES for output`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov ax,0200h
            mov es,ax
            mov bp,0607h
            mov bx,0040h
            db 89h,5eh,0fch
            db 8dh,46h,0fch
            db 26h,0c6h,87h,93h,0,7
            db 26h,88h,87h,91h,0
            db 0c7h,06h,3,5,34h,12h
            mov si,0
            db 26h,3bh,77h,3
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual([0x1603, 0x1604, 0x20d3, 0x20d1, 0x503, 0x504].map(f.readRam),
            [0x40, 0, 7, 3, 0x34, 0x12]);
        assert.equal(f.snapshot().eflags & 0x40, 0x40);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read').map(cycle => cycle.address),
            [0x2043, 0x2044]);
    });

    for (const [instruction, vector, source, before = []] of [
        ['a word load', 13, 'mov si,0ffffh\nlodsw'],
        ['a word store', 13, 'mov di,0ffffh\nstosw'],
        ['a far pointer', 12, 'mov bp,0fffdh\ndb 0ffh,6eh,0'],
        ['a far CALL pointer', 12, 'mov sp,0700h\nmov bp,0fffdh\ndb 0ffh,5eh,0'],
        ['an indexed POP destination', 13, 'mov sp,0700h\nmov bx,0fffdh\ndb 8fh,47h,2', [['memory-read', 0x700, 2]]],
        ['an indexed POP source', 12, 'mov sp,0ffffh\nmov bx,0600h\ndb 8fh,47h,2']
    ]) {
        test(`${netBackend}: ${instruction} crossing the segment limit raises exception ${vector}`, () => {
            const f = fixture({netBackend, program: assembleRaw(`${source}\nhlt`, 0x100)});
            assert.deepEqual(runToException(f.phase), {vector, before});
        });
    }

    for (const [instruction, source] of [
        ['a PUSH', 'mov bx,0600h\nmov sp,1\ndb 0ffh,77h,3'],
        ['a far CALL', 'mov sp,1\ndb 9ah\ndw 0100h,0f000h'],
        ['a dword PUSH', 'mov sp,1\ndb 66h,50h']
    ]) {
        test(`${netBackend}: ${instruction} with SP=1 shuts the CPU down without a write`, () => {
            const f = fixture({netBackend, program: assembleRaw(`${source}\nhlt`, 0x100)});
            f.runUntil(() => f.snapshot().status === 'shutdown');
            assert.deepEqual(f.writesByLane(), [0, 0, 0, 0]);
            f.phase({reset: true});
            assert.equal(f.snapshot().status, 'reset');
        });
    }
}

test('both net solvers produce identical phase receipts, SRAM writes and POST output', () => {
    const execute = netBackend => {
        const f = fixture({program: SRAM_PROGRAM, netBackend});
        f.run();
        return {
            cycles: f.completed, cpu: f.snapshot(), writes: f.writesByLane(), output: f.output,
            ram: [0x503, 0x504, 0x505, 0x506].map(f.readRam)
        };
    };
    assert.deepEqual(execute('compiled'), execute('reference'));
    const f = fixture({program: SRAM_PROGRAM, disconnectRam: 'd24', netBackend: 'compiled'});
    assert.throws(() => f.run(), /FLOATING: ram3\.d0/);
    assert.deepEqual(f.writesByLane(), [0, 0, 0, 0]);
});

test('a floating decoder address prevents reset-ROM fetch on both net solvers', () => {
    const execute = netBackend => {
        const board = createI80386DXMemoryBoard({
            enabled: true, netBackend,
            editWires: wires => wires.filter(wire => !(wire.to === 'decode' && wire.toTerminal === 'a31'))
        });
        board.stepPhase({reset: true});
        assert.throws(() => board.runPhases(64), {code: 'FLOATING'});
        assert.equal(board.snapshot().cpu.retired, 0);
        return board.snapshot().fault;
    };
    assert.deepEqual(execute('compiled'), execute('reference'));
});

test('a bounded board run resumes at the same phase and returns defensive chip snapshots', () => {
    const board = createI80386DXMemoryBoard({enabled: true});
    board.stepPhase({reset: true});
    assert.equal(board.runPhases(7).cpu.status, 'running');
    assert.equal(board.snapshot().phases, 8);
    assert.equal(board.runPhases(512).cpu.status, 'halted');
    const before = board.snapshot();
    assert.deepEqual(board.runPhases(1), before);
    const chip = board.inspectMemory('ram3');
    chip.bytes[0x503 >>> 2] = 0;
    assert.equal(board.inspectMemory('ram3').bytes[0x503 >>> 2], 0x5a);
});

test('disconnecting the CPU READY# input prevents a hidden memory write', () => {
    const board = createI80386DXMemoryBoard({
        enabled: true,
        editWires: wires => wires.filter(wire => !(wire.to === 'cpu' && wire.toTerminal === 'ready_n'))
    });
    assert.throws(() => board.stepPhase({reset: true}), /FLOATING: cpu\.ready_n/);
    assert.equal(board.inspectMemory('ram3').writes, 0);
    assert.equal(board.snapshot().fault.code, 'FLOATING');
    assert.throws(() => board.stepPhase(), /BOARD_FAULTED/);
});

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: far CALL through SS waits for the split return frame`, () => {
        const f = fixture({netBackend, phaseBudget: 1440, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov sp,0705h
            mov bp,0603h
            db 0b8h
            dw callee-0100h
            mov [bp],ax
            mov ax,0f010h
            mov [bp+2],ax
            mov ax,0300h
            mov ds,ax
            db 0ffh,5eh,0        ; CALL FAR [BP]
            mov al,73h
            out 80h,al
            hlt
        callee:
            mov al,52h
            out 80h,al
            retf
        `, 0x100)});
        f.runUntil(() => f.completed.some(cycle => cycle.kind === 'memory-write' && cycle.address === 0x1703));
        const pending = f.snapshot();
        assert.equal(pending.cs, 0xf000);
        for (let i = 0; i < 12; i++) f.phase({stallRam: true});
        assert.deepEqual(f.snapshot(), pending);
        assert.equal(f.writingRam, true);
        assert.deepEqual(f.output, []);

        f.run();
        assert.deepEqual(f.output, [0x52, 0x73]);
        assert.equal(f.snapshot().cs, 0xf000);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind.startsWith('memory-')).slice(3)
            .map(({kind, address, width}) => [kind, address, width]), [
            ['memory-read', 0x1603, 1],
            ['memory-read', 0x1604, 3],
            ['memory-write', 0x1703, 1], // Return CS, then return IP.
            ['memory-write', 0x1704, 1],
            ['memory-write', 0x1701, 2],
            ['memory-read', 0x1701, 2],
            ['memory-read', 0x1703, 1],
            ['memory-read', 0x1704, 1]
        ]);
        assert.equal(f.readRam(0x1704), 0xf0);
        const returnIP = f.readRam(0x1701) | (f.readRam(0x1702) << 8);
        assert.equal(returnIP, pending.eip + 3);
    });

    test(`${netBackend}: a far CALL immediate can return and discard its arguments`, () => {
        const f = fixture({netBackend, phaseBudget: 1440, program: assembleRaw(`
            mov sp,0705h
            mov ax,3344h
            push ax
            push ax
            db 9ah
            dw callee-0100h,0f010h
            mov ax,sp
            cmp ax,0705h
            jne failed
            mov al,64h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        callee:
            mov al,35h
            out 80h,al
            db 0cah,4,0          ; RETF 4
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x35, 0x64]);
        assert.equal(f.snapshot().cs, 0xf000);
    });

    test(`${netBackend}: a far CALL through a direct pointer keeps half of a split stack word after RESET`, () => {
        const f = fixture({netBackend, phaseBudget: 1440, program: assembleRaw(`
            db 0eah
            dw start-0100h,0f010h
        start:
            mov sp,0705h
            db 0b8h
            dw callee
            mov [0603h],ax
            mov ax,0f000h
            mov [0605h],ax
            db 0ffh,1eh,3,6      ; CALL FAR [0603h]
            hlt
        callee:
            mov al,91h
            out 80h,al
            retf
        `, 0x100)});
        f.runUntil(() => f.completed.some(cycle => cycle.kind === 'memory-write' && cycle.address === 0x703));
        f.runUntil(() => f.writingRam, {stallRam: true});
        f.phase({reset: true});
        assert.equal(f.snapshot().csBase, 0xffff0000);
        assert.equal(f.snapshot().retired, 0);
        assert.deepEqual([f.readRam(0x703), f.readRam(0x704)], [0x10, 0]);
        assert.deepEqual(f.output, []);
        f.run();
        assert.deepEqual(f.output, [0x91]);
    });

    test(`${netBackend}: an immediate far CALL wraps SP between its two words`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov sp,2
            db 9ah
            dw 0108h,0f000h
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-write')
            .map(({address, width}) => [address, width]), [[0, 2], [0xfffe, 2]]);
        assert.deepEqual([0, 1, 0xfffe, 0xffff].map(f.readRam), [0, 0xf0, 8, 1]);
    });

    test(`${netBackend}: a driver link can push a CS-relative absolute word onto SS`, () => {
        const f = fixture({netBackend, phaseBudget: 820, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov sp,0705h
            mov ax,0200h
            mov ds,ax
            db 2eh,0ffh,36h      ; PUSH word CS:[target]
            dw target
            pop ax
            cmp ax,1234h
            jne failed
            mov al,65h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        target:
            dw 1234h
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x65]);
        assert.deepEqual([f.readRam(0x1703), f.readRam(0x1704)], [0x34, 0x12]);
    });

    test(`${netBackend}: CALL FAR [BX] reads an unaligned pointer from DS and returns to the caller`, () => {
        const f = fixture({netBackend, phaseBudget: 820, program: assembleRaw(`
            mov sp,0705h
            mov ax,0100h
            mov ds,ax
            mov bx,0603h
            db 0b8h
            dw callee-0100h
            mov [bx],ax
            mov ax,0f010h
            mov [bx+2],ax
            db 0ffh,1fh       ; CALL FAR [BX]
            mov al,66h
            out 80h,al
            hlt
        callee:
            mov al,51h
            out 80h,al
            retf
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x51, 0x66]);
        assert.equal(f.snapshot().cs, 0xf000);
        assert.deepEqual([f.readRam(0x703), f.readRam(0x704)], [0x00, 0xf0]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read' &&
            cycle.address >= 0x1603 && cycle.address < 0x1607).map(({address, width}) => [address, width]),
        [[0x1603, 1], [0x1604, 3]]);
    });

    test(`${netBackend}: a CS override selects the far CALL pointer in the driver code segment`, () => {
        const f = fixture({netBackend, phaseBudget: 820, program: assembleRaw(`
            mov sp,0705h
            mov ax,0200h
            mov ds,ax
            db 0bbh
            dw target-2
            db 2eh,0ffh,5fh,2  ; CALL FAR CS:[BX+2]
            mov al,66h
            out 80h,al
            hlt
        callee:
            mov al,51h
            out 80h,al
            retf
        target:
            dw callee-0100h,0f010h
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x51, 0x66]);
        assert.equal(f.snapshot().cs, 0xf000);
    });

    test(`${netBackend}: a driver near CALL reads a DI-indexed target before pushing IP`, () => {
        const f = fixture({netBackend, phaseBudget: 820, program: assembleRaw(`
            mov sp,0705h
            mov di,0100h
            db 0b8h
            dw callee
            mov [0603h],ax
            db 0ffh,95h,03h,05h ; CALL [DI+0503h]
            mov al,67h
            out 80h,al
            hlt
        callee:
            mov al,50h
            out 80h,al
            ret
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x50, 0x67]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind.startsWith('memory-')).slice(2)
            .map(({kind, address, width}) => [kind, address, width]), [
            ['memory-read', 0x603, 1],
            ['memory-read', 0x604, 1],
            ['memory-write', 0x703, 1],
            ['memory-write', 0x704, 1],
            ['memory-read', 0x703, 1],
            ['memory-read', 0x704, 1]
        ]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: DOS configuration reads BIOS data and builds a stack frame through wired SRAM`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov ds,ax
            mov bx,0503h
            mov ax,1234h
            mov [0503h],ax
            mov dx,[bx]
            cmp dx,1234h
            jne failed

            mov ax,0200h
            mov es,ax
            mov ax,5678h
            mov es:[0503h],ax
            mov ax,0300h
            mov ss,ax
            mov sp,0807h
            sub sp,009eh
            mov si,0503h
            push word ptr es:[si]
            pop ax
            cmp ax,5678h
            jne failed

            mov bp,0040h
            lea ax,[bp-009eh]
            cmp ax,0ffa2h
            jne failed
            mov al,68h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x68]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
            [0x1503, 1], [0x1504, 1],
            [0x2503, 1], [0x2504, 1],
            [0x3767, 1], [0x3768, 1]
        ]);
        assert.deepEqual([f.readRam(0x3767), f.readRam(0x3768)], [0x78, 0x56]);
    });

    test(`${netBackend}: DOS configuration writes a split record with SI-relative fields`, () => {
        const f = fixture({netBackend, phaseBudget: 880, program: assembleRaw(`
            mov si,0503h
            mov word ptr [si],0ffffh
            mov word ptr [si+2],0123h
            mov dx,0045h
            mov bx,0067h
            mov [si+5],dl
            mov [si+4],bl
            mov cx,0ab00h
            mov cl,[0508h]
            cmp cx,0ab45h
            jne failed
            lea dx,[si+37h]
            cmp dx,053ah
            jne failed
            mov al,69h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x69]);
        assert.deepEqual(f.completed.filter(cycle => cycle.kind === 'memory-write')
            .map(({address, width}) => [address, width]), [
            [0x503, 1], [0x504, 1], [0x505, 2], [0x508, 1], [0x507, 1]
        ]);
        assert.deepEqual([0x503, 0x504, 0x505, 0x506, 0x507, 0x508].map(f.readRam),
            [0xff, 0xff, 0x23, 0x01, 0x67, 0x45]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: drive-count arithmetic preserves the high byte and propagates carry`, () => {
        const f = fixture({netBackend, phaseBudget: 880, program: assembleRaw(`
            mov cx,1201h
            stc
            dec cl
            jnz failed
            jnc failed
            mov ax,cx
            cmp ax,1200h
            jne failed

            mov cl,9
            xor cl,cl
            jnz failed
            mov ax,cx
            cmp ax,1200h
            jne failed
            mov ax,0234h
            db 09h,0c8h          ; OR AX,CX
            cmp ax,1234h
            jne failed

            mov si,0ffffh
            xor si,si
            mov ax,1234h
            mov bx,1
            mov cx,0ffffh
            db 01h,0d9h          ; ADD CX,BX
            db 11h,0f0h          ; ADC AX,SI
            cmp ax,1235h
            jne failed
            mov ax,cx
            cmp ax,0
            jne failed
            mov al,6ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x6a]);
        assert.ok(f.completed.every(({kind}) => !kind.startsWith('memory-')));
    });

    test(`${netBackend}: drive records use the selected segment for reads and writeback`, () => {
        const f = fixture({netBackend, phaseBudget: 1280, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov si,0400h
            mov word ptr [si+0103h],1234h
            mov al,7
            mov [si+5],al
            cmp byte ptr [si+5],7
            jne failed
            lea ax,[si-1]
            cmp ax,03ffh
            jne failed

            mov ax,0002h
            mov es:[0603h],ax
            mov bx,0503h
            mov cx,3
            db 26h,03h,0eh,03h,06h ; ADD CX,ES:[0603h]
            cmp cx,5
            jne failed
            db 26h,01h,1eh,03h,06h ; ADD ES:[0603h],BX
            mov dx,4567h
            mov es:[bx+0200h],bx
            mov es:[bx+0204h],dx
            or byte ptr es:[bx+4],30h
            mov al,6bh
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x6b]);
        assert.deepEqual([0x503, 0x504, 0x405].map(f.readRam), [0x34, 0x12, 7]);
        assert.deepEqual([0x1603, 0x1604, 0x1703, 0x1704, 0x1707, 0x1708, 0x1507].map(f.readRam),
            [5, 5, 3, 5, 0x67, 0x45, 0x30]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
            [0x405, 1], [0x1603, 1], [0x1604, 1],
            [0x1603, 1], [0x1604, 1], [0x1507, 1]
        ]);
        assert.deepEqual(f.completed.filter(({kind, address}) => kind === 'memory-write' && address >= 0x1500)
            .map(({address, width}) => [address, width]), [
            [0x1603, 1], [0x1604, 1], [0x1603, 1], [0x1604, 1],
            [0x1703, 1], [0x1704, 1], [0x1707, 1], [0x1708, 1], [0x1507, 1]
        ]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: DOS file setup compares registers and reads a byte from the selected segment`, () => {
        const f = fixture({netBackend, phaseBudget: 820, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov al,42h
            mov es:[0503h],al
            mov dx,12ffh
            mov dl,es:[0503h]
            cmp dx,1242h
            jne failed

            mov cx,12h
            mov si,11h
            db 39h,0ceh      ; CMP SI,CX
            jae failed
            mov bx,12h
            db 39h,0cbh      ; CMP BX,CX
            jne failed
            mov al,6ch
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x6c]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x1503, 1]]);
    });

    test(`${netBackend}: DOS file setup writes table fields and computes the paragraph allocation`, () => {
        const f = fixture({netBackend, phaseBudget: 1020, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov si,0500h
            mov cx,0ffffh
            mov es:[si+3],cx
            mov [si+7],es
            mov bx,0504h
            db 26h,83h,7fh,0ffh,0ffh ; CMP word ES:[BX-1],-1
            jne failed

            mov di,0201h
            lea si,[di+0fh]
            mov cl,4
            shr si,cl
            mov dx,21h
            db 29h,0f2h      ; SUB DX,SI
            jne failed

            mov si,0500h
            lea bx,[si+0104h]
            mov es:[si],bx
            db 89h,0deh      ; MOV SI,BX
            db 89h,0f2h      ; MOV DX,SI
            cmp dx,0604h
            jne failed
            mov ax,4
            db 01h,0f0h      ; ADD AX,SI
            cmp ax,0608h
            jne failed
            mov al,6dh
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x6d]);
        assert.deepEqual([0x507, 0x508, 0x1500, 0x1501, 0x1503, 0x1504].map(f.readRam), [0, 1, 4, 6, 0xff, 0xff]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x1503, 1], [0x1504, 1]]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: DOS path lookup compares and updates a split stack local through SS`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov bp,0519h
            mov ax,1234h
            mov [bp-22],ax
            mov dx,1234h
            cmp dx,[bp-22]
            jne failed
            cmp ax,[bp-22]
            jne failed

            and byte ptr [bp-22],0fh
            stc
            inc word ptr [bp-22]
            jnc failed
            mov dx,1205h
            cmp dx,[bp-22]
            jne failed
            mov al,6eh
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x6e]);
        assert.deepEqual([0x1503, 0x1504].map(f.readRam), [5, 0x12]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
            [0x1503, 1], [0x1504, 1], [0x1503, 1], [0x1504, 1],
            [0x1503, 1], [0x1503, 1], [0x1504, 1], [0x1503, 1], [0x1504, 1]
        ]);
    });

    test(`${netBackend}: DOS path lookup checks an ES record and copies a character through DS`, () => {
        const f = fixture({netBackend, phaseBudget: 1150, program: assembleRaw(`
            mov ax,0200h
            mov es,ax
            mov cx,es
            cmp cx,0200h
            jne failed
            mov ax,0ffffh
            mov es:[0503h],ax
            mov bx,04fdh
            lea si,[bx+6]
            db 26h,83h,3ch,0ffh ; CMP word ES:[SI],-1
            jne failed

            mov ax,0100h
            mov ds,ax
            mov di,0507h
            mov [di],ax
            mov dx,ds
            cmp dx,0100h
            jne failed

            mov cx,0500h
            db 89h,0ceh      ; MOV SI,CX
            lea bx,[si-1]
            lea ax,[si+0100h]
            db 39h,0c3h      ; CMP BX,AX
            jae failed

            mov dl,41h
            mov [si],dl
            mov di,0500h
            mov cl,41h
            mov al,41h
            db 38h,0c8h      ; CMP AL,CL
            jne failed
            cmp al,[di]
            jne failed
            mov al,6fh
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x6f]);
        assert.deepEqual([0x1500, 0x1507, 0x1508].map(f.readRam), [0x41, 0, 1]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x2503, 1], [0x2504, 1], [0x1500, 1]]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: DOS handle setup updates ES records and computes offsets without extra reads`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov ax,0ffffh
            mov es:[0503h],ax
            mov si,0503h
            stc
            inc word ptr es:[si]
            jnz failed
            jnc failed

            mov bx,0507h
            lea ax,[bx+4]
            cmp ax,050bh
            jne failed
            mov al,20h
            mov es:[bx+4],al
            mov di,0504h
            lea ax,[di-1]
            db 89h,0f3h     ; MOV BX,SI
            db 39h,0c3h     ; CMP BX,AX
            jne failed
            mov al,70h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x70]);
        assert.deepEqual([0x1503, 0x1504, 0x150b].map(f.readRam), [0, 0, 0x20]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x1503, 1], [0x1504, 1]]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-write')
            .map(({address, width}) => [address, width]), [
            [0x1503, 1], [0x1504, 1], [0x1503, 1], [0x1504, 1], [0x150b, 1]
        ]);
    });

    test(`${netBackend}: DOS handle lookup loads a split ES pointer before writing through its segment`, () => {
        const f = fixture({netBackend, phaseBudget: 860, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov ax,0567h
            mov es:[0503h],ax
            mov ax,0200h
            mov es:[0505h],ax
            mov bx,04ffh
            les ax,es:[bx+4]
            cmp ax,0567h
            jne failed
            mov si,1
            db 01h,0f3h     ; ADD BX,SI
            mov cl,9
            mov es:[bx],cl
            mov al,72h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x72]);
        assert.deepEqual([0x1500, 0x2500].map(f.readRam), [0, 9]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x1503, 1], [0x1504, 3]]);
    });

    test(`${netBackend}: DOS handle fields use the correct widths and signed flag results`, () => {
        const f = fixture({netBackend, phaseBudget: 1150, program: assembleRaw(`
            mov di,0501h
            mov si,1
            shl si,1
            db 01h,0feh     ; ADD SI,DI
            mov ax,1234h
            mov [0503h],ax
            mov cx,1234h
            cmp cx,[si]
            jne failed
            mov ax,8011h
            sub al,[si+1]
            inc al
            jnz failed
            jnc failed
            cmp ax,8000h
            jne failed

            mov dx,1
            mov cl,5
            shl dx,cl
            mov ax,3
            db 09h,0c2h     ; OR DX,AX
            cmp dx,23h
            jne failed
            mov ax,8001h
            sar ax,1
            jnc failed
            cmp ax,0c000h
            jne failed
            cmp ax,1
            jg failed
            mov ax,1
            cmp ax,8000h
            jg passed
            jmp failed
        passed:
            mov al,71h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x71]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x503, 1], [0x504, 1], [0x504, 1]]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: DOS compares register values in both ModR/M directions`, () => {
        const f = fixture({netBackend, phaseBudget: 830, program: assembleRaw(`
            mov ax,8001h
            mov cx,0201h
            db 39h,0c8h          ; CMP AX,CX
            jbe failed
            jge failed
            db 3bh,0c1h          ; CMP AX,CX with the register destination encoding
            jbe failed
            jge failed
            db 38h,0c8h          ; CMP AL,CL
            jne failed
            db 3ah,0c1h          ; CMP AL,CL with the register destination encoding
            jne failed
            db 38h,0e5h          ; CMP CH,AH
            jae failed
            jle failed
            mov al,73h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x73]);
        assert.ok(f.completed.every(({kind}) => !kind.startsWith('memory-')));
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: DOS file reads update split counters through DS and SS`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov bp,04ffh
            mov ax,0ffffh
            mov [0503h],ax
            mov [bp+4],ax
            mov [bp+8],ax
            mov ax,1
            mov [bp+12],ax
            mov bx,0503h
            add [bx],ax
            jnc failed
            adc [bp+4],ax
            jnc failed
            mov bx,3
            add [bp+8],bx
            sub [bp+12],bx
            jnc failed
            mov di,0507h
            db 36h,8bh,15h       ; MOV DX,SS:[DI]
            cmp dx,2
            jne failed
            mov si,0503h
            mov [si+4],dx
            lea dx,[di-1]
            cmp dx,0506h
            jne failed
            mov ax,ds
            cmp ax,0
            jne failed
            mov al,74h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x74]);
        assert.deepEqual([0x503, 0x504, 0x507, 0x508, 0x1503, 0x1504, 0x1507, 0x1508, 0x150b, 0x150c].map(f.readRam),
            [0, 0, 2, 0, 1, 0, 2, 0, 0xfe, 0xff]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
            [0x503, 1], [0x504, 1], [0x1503, 1], [0x1504, 1],
            [0x1507, 1], [0x1508, 1], [0x150b, 1], [0x150c, 1],
            [0x1507, 1], [0x1508, 1]
        ]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: register MOV handles either encoding and preserves flags and untouched bytes`, () => {
        const f = fixture({netBackend, phaseBudget: 830, program: assembleRaw(`
            xor cx,cx
            stc
            mov ax,8001h
            mov bx,4412h
            db 88h,0fch          ; MOV AH,BH
            db 8ah,0ebh          ; MOV CH,BL
            db 8bh,0f3h          ; MOV SI,BX
            db 89h,0f7h          ; MOV DI,SI
            jnz failed
            jnc failed
            cmp ax,4401h
            jne failed
            mov ax,cx
            cmp ax,1200h
            jne failed
            db 8bh,0c7h          ; MOV AX,DI
            cmp ax,4412h
            jne failed
            mov al,75h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x75]);
        assert.ok(f.completed.every(({kind}) => !kind.startsWith('memory-')));
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: DOS configuration dispatches an indexed handler through a split return frame`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov bx,0500h
            mov ax,4401h
            mov [0500h],ax
            mov si,[bx]
            cmp si,4401h
            jne failed
            db 0b8h
            dw handler
            mov [0503h],ax
            mov ax,0ffffh
            mov [0507h],ax
            mov sp,0705h
            call word ptr [bx+3]
            jnz failed
            jnc failed
            mov al,76h
            out 80h,al
            hlt
        handler:
            stc
            inc word ptr [0507h]
            ret
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x76]);
        assert.deepEqual([0x507, 0x508].map(f.readRam), [0, 0]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
            [0x500, 2], [0x503, 1], [0x504, 1],
            [0x507, 1], [0x508, 1], [0x703, 1], [0x704, 1]
        ]);
    });

    test(`${netBackend}: DOS configuration evaluates signed products and byte fields from SS`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov bp,0505h
            mov ax,0fffeh
            mov [bp-2],ax
            mov ax,3
            imul word ptr [bp-2]
            jc failed
            cmp ax,0fffah
            jne failed
            cmp dx,0ffffh
            jne failed

            mov di,0fffeh
            mov ax,3
            imul di
            cmp ax,0fffah
            jne failed
            mov ax,1000h
            mov bx,1
            db 29h,0d8h          ; SUB AX,BX
            cmp ax,0fffh
            jne failed

            mov cx,0274h
            sub cx,0271h
            mov al,5
            mov [bp-1],al
            mov ax,0103h
            shl al,cl
            or al,[bp-1]
            cmp ax,011dh
            jne failed
            mov al,77h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x77]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x1503, 1], [0x1504, 1], [0x1504, 1]]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: DOS configuration arithmetic updates split stack and data words`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov bp,0505h
            mov ax,2
            mov [bp-2],ax
            neg word ptr [bp-2]
            jnc failed

            mov si,0503h
            mov ax,0507h
            mov [si],ax
            mov bx,[si]
            mov ax,0ffffh
            mov [0507h],ax
            mov di,2
            add [si+4],di
            jnc failed
            mov ax,1
            cmp ax,[bx]
            jne failed

            mov dx,3
            db 29h,0fah          ; SUB DX,DI
            cmp dx,1
            jne failed
            mov cx,2
            db 01h,0f9h          ; ADD CX,DI
            cmp cx,4
            jne failed
            mov al,78h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x78]);
        assert.deepEqual([0x1503, 0x1504, 0x503, 0x504, 0x507, 0x508].map(f.readRam), [0xfe, 0xff, 7, 5, 1, 0]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
            [0x1503, 1], [0x1504, 1], [0x503, 1], [0x504, 1],
            [0x507, 1], [0x508, 1], [0x507, 1], [0x508, 1]
        ]);
    });

    test(`${netBackend}: DOS configuration compares an ES byte without changing AH`, () => {
        const f = fixture({netBackend, phaseBudget: 620, program: assembleRaw(`
            mov ax,0200h
            mov es,ax
            mov al,1
            mov es:[0503h],al
            mov di,0502h
            mov ax,1241h
            sub al,40h
            cmp al,es:[di+1]
            jne failed
            cmp ax,1201h
            jne failed
            mov al,79h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x79]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x2503, 1]]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: DOS loader uses ES overrides and split directory fields`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov bx,0503h
            mov di,bx
            mov ax,2211h
            mov es:[bx],ax
            mov ax,0022h
            cmp al,es:[di+1]
            jne failed
            mov ah,es:[bx]
            cmp ax,1122h
            jne failed
            mov [bx],es
            mov di,[di]
            cmp di,0100h
            jne failed
            mov ax,0ffffh
            mov [050dh],ax
            stc
            inc word ptr [bx+10]
            jnz failed
            jnc failed
            mov al,78h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x78]);
        assert.deepEqual([0x503, 0x504, 0x50d, 0x50e, 0x1503, 0x1504].map(f.readRam), [0, 1, 0, 0, 0x11, 0x22]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
                [0x1504, 1], [0x1503, 1], [0x503, 1], [0x504, 1], [0x50d, 2]
            ]);
    });

    test(`${netBackend}: DOS loader propagates carry through a split 32-bit file offset`, () => {
        const f = fixture({netBackend, phaseBudget: 1650, program: assembleRaw(`
            mov si,0500h
            mov ax,0ffffh
            mov [si+1],ax
            mov ax,3
            mov [si+3],ax
            add word ptr [si+1],1
            adc word ptr [si+3],0
            mov ax,0ffffh
            add [si+1],ax
            mov dx,1
            adc [si+3],dx
            mov ax,1
            add ax,es:[si+1]
            jnz failed
            jnc failed
            mov dx,3
            db 11h,0c2h          ; ADC DX, AX
            cmp dx,4
            jne failed
            mov [si],dx
            mov dx,[si]
            cmp dx,4
            jne failed
            mov cx,2
            mov dx,08000h
            clc
        rotate:
            rcl dx,1
            loop rotate
            jc failed
            cmp dx,1
            jne failed
            cmp cx,0
            jne failed
            mov di,08000h
            stc
            rcl di,1
            jnc failed
            cmp di,1
            jne failed
            mov al,79h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x79]);
        assert.deepEqual([0x500, 0x501, 0x502, 0x503, 0x504].map(f.readRam), [4, 0, 0xff, 5, 0]);
        assert.deepEqual(f.completed.filter(({kind, address}) => kind === 'memory-write' && address >= 0x500 && address <= 0x504)
            .map(({address, width}) => [address, width]), [
                [0x501, 2], [0x503, 1], [0x504, 1], [0x501, 2], [0x503, 1], [0x504, 1],
                [0x501, 2], [0x503, 1], [0x504, 1], [0x500, 2]
            ]);
    });

    test(`${netBackend}: DOS loader updates the arena using SS-relative words and DS scratch values`, () => {
        const f = fixture({netBackend, phaseBudget: 1850, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov bp,0605h
            mov ax,0c000h
            mov [bp-6],ax
            mov ax,0ffffh
            mov [bp-4],ax
            mov dx,0
            shl word ptr [bp-6],1
            adc [bp-4],dx
            jnc failed
            shr word ptr [bp-6],1
            add word ptr [bp-4],07e0h
            mov ax,04000h
            sub ax,[bp-6]
            jnz failed
            mov di,07e1h
            sub di,[bp-4]
            mov cx,1
            stc
            adc cx,[bp-4]
            cmp cx,07e2h
            jne failed
            mov ax,040h
            mov [0446h],ax
            mov [0448h],ax
            mov [044ah],ax
            sub ax,[0446h]
            or ax,[044ah]
            or dx,[044ah]
            add di,[0448h]
            and di,ax
            db 01h,0fah          ; ADD DX, DI
            db 31h,0d0h          ; XOR AX, DX
            cmp ax,0c0h
            jne failed
            db 83h,0efh,10h      ; SUB DI, imm8
            db 81h,0efh,0e0h,07h ; SUB DI, imm16
            cmp di,0f850h
            jne failed
            mov al,7ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x7a]);
        assert.deepEqual([0x15ff, 0x1600, 0x1601, 0x1602].map(f.readRam), [0, 0x40, 0xe0, 7]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: DOS EXEC relocates a word and loads the environment pointer through ES`, () => {
        const f = fixture({netBackend, phaseBudget: 1400, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov di,0503h
            mov ax,0fff0h
            mov es:[di],ax
            mov ax,20h
            add es:[di],ax
            jnc failed
            mov bx,di
            inc word ptr es:[bx]
            jnc failed
            mov dx,11h
            db 26h,3bh,57h,00h   ; CMP DX, ES:[BX+disp8]
            jne failed

            mov ax,0701h
            mov es:[di+1],ax
            mov ax,0200h
            mov es:[di+3],ax
            les cx,es:[di+1]
            cmp cx,0701h
            jne failed

            mov si,0483h
            mov byte ptr es:[si+80h],2fh
            mov bx,0502h
            mov bl,es:[bx]
            test bl,bl
            jnz failed
            mov bx,0503h
            mov bl,es:[bx]
            cmp bl,2fh
            jne failed
            mov byte ptr es:[di+1],0
            mov al,7bh
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x7b]);
        assert.deepEqual([0x1503, 0x1504, 0x1505, 0x1506, 0x1507, 0x2503, 0x2504].map(f.readRam),
            [0x11, 1, 7, 0, 2, 0x2f, 0]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
                [0x1503, 1], [0x1504, 1], [0x1503, 1], [0x1504, 1], [0x1503, 1], [0x1504, 1],
                [0x1504, 4], [0x2502, 1], [0x2503, 1]
            ]);
    });

    test(`${netBackend}: FreeCOM saves its startup frame across the stack and data segments`, () => {
        const f = fixture({netBackend, phaseBudget: 1500, program: assembleRaw(`
            mov cx,0100h
            mov ss,cx
            mov sp,0705h
            mov si,0500h
            mov ax,1042h
            push ax
            pop word ptr [si+3]
            mov [si+7],sp
            mov [si+9],cs
            mov [si+11],ss
            mov bp,0707h
            mov [si+13],bp
            db 0b8h
            dw handler
            mov [bp-2],ax
            call word ptr [bp-2]
            jnc failed
            mov ax,1050h
            mov [si+1],ax
            mov si,[si+1]
            cmp si,1050h
            jne failed
            mov al,7ch
            out 80h,al
            hlt
        handler:
            mov ah,3
            sahf
            ret
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x7c]);
        assert.deepEqual([0x503, 0x504, 0x507, 0x508, 0x509, 0x50a, 0x50b, 0x50c, 0x50d, 0x50e].map(f.readRam),
            [0x42, 0x10, 5, 7, 0, 0xf0, 0, 1, 7, 7]);
        assert.deepEqual(f.completed.filter(({kind, address}) => kind === 'memory-read' && address >= 0x1700)
            .map(({address, width}) => [address, width]), [
                [0x1703, 1], [0x1704, 1], [0x1705, 2], [0x1703, 1], [0x1704, 1]
            ]);
    });

    test(`${netBackend}: FreeCOM aligns its stack and initializes the startup flags and fields`, () => {
        const f = fixture({netBackend, phaseBudget: 1550, program: assembleRaw(`
            mov ax,0f0f0h
            mov [0501h],ax
            mov ax,0f00h
            and [0501h],ah
            mov dh,[0502h]
            db 30h,0d2h          ; XOR DL, DL
            cmp dx,0f000h
            jne failed
            mov ax,4040h
            or ax,2020h
            cmp ax,6060h
            jne failed
            mov [0503h],cs
            mov di,[0503h]
            cmp di,0f000h
            jne failed
            mov bx,0503h
            and bl,0f0h
            cmp bx,0500h
            jne failed
            mov cx,0100h
            mov ss,cx
            mov sp,0705h
            db 03h,0dch          ; ADD BX, SP
            mov ax,005h
            db 2bh,0d8h          ; SUB BX, AX
            cmp bx,0c00h
            jne failed
            mov si,0503h
            mov es,[si]
            mov ax,es
            cmp ax,0f000h
            jne failed
            or cx,-1
            not cx
            db 09h,0c9h          ; OR CX, CX
            jnz failed
            mov al,7dh
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x7d]);
        assert.deepEqual([0x501, 0x502, 0x503, 0x504].map(f.readRam), [0, 0xf0, 0, 0xf0]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: FreeCOM reads BP plus SI through SS and honors a segment override`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov ax,0200h
            mov es,ax
            mov ax,0511h
            mov [0511h],al
            mov byte ptr es:[0511h],33h
            mov bp,0512h
            mov byte ptr [bp-1],22h
            mov bp,0fff0h
            mov si,0531h
            db 8ah,52h,0f0h     ; MOV DL, [BP+SI-16]
            db 80h,0fah,22h      ; CMP DL, 22h
            jne failed
            db 26h,8ah,52h,0f0h ; MOV DL, ES:[BP+SI-16]
            db 80h,0fah,33h      ; CMP DL, 33h
            jne failed
            mov al,7eh
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x7e]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x1511, 1], [0x2511, 1]]);
    });

    test(`${netBackend}: FreeCOM updates heap words and preserves adjacent bytes`, () => {
        const f = fixture({netBackend, phaseBudget: 1400, program: assembleRaw(`
            mov di,0500h
            mov bx,0507h
            mov ax,0ffffh
            mov [0503h],ax
            mov [050bh],ax
            mov ax,0ff00h
            mov [0500h],ax
            mov [0507h],ax
            or byte ptr [di],1
            cmp byte ptr [di+1],0ffh
            jne failed
            stc
            inc word ptr [di+3]
            jnz failed
            jnc failed
            dec word ptr [bx+4]
            jnc failed
            mov si,0703h
            sub si,2
            mov [di+5],si
            cmp si,[0505h]
            jne failed
            db 83h,0e7h,0feh     ; AND DI, -2
            mov [bx],di
            or byte ptr [bx],1
            mov al,1
            cmp al,[bx]
            jne failed
            mov al,7fh
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x7f]);
        assert.deepEqual([0x500, 0x501, 0x503, 0x504, 0x505, 0x506, 0x507, 0x508, 0x50b, 0x50c].map(f.readRam),
            [1, 0xff, 0, 0, 1, 7, 1, 5, 0xfe, 0xff]);
        assert.deepEqual(f.completed.filter(({kind, address}) => kind === 'memory-read' && address >= 0x500)
            .map(({address, width}) => [address, width]), [
                [0x500, 1], [0x501, 1], [0x503, 1], [0x504, 1], [0x50b, 1], [0x50c, 1],
                [0x505, 2], [0x507, 1], [0x507, 1]
            ]);
    });

    test(`${netBackend}: FreeCOM computes signed offsets and console flags`, () => {
        const f = fixture({netBackend, phaseBudget: 1500, program: assembleRaw(`
            mov bp,0504h
            lea di,[bp-4]
            lea si,[bp-2]
            mov bx,0500h
            mov ax,4040h
            mov [0500h],ax
            mov [0502h],ax
            mov al,1
            db 08h,07h          ; OR [BX], AL
            xor al,1
            jnz failed
            mov dl,[si]
            test dl,40h
            jz failed
            mov dx,1
            ror dx,1
            jnc failed
            adc si,-1
            cmp si,0502h
            jne failed
            mov bx,0fffeh
            mov si,0fffeh
            mov cx,1
            sar bx,cl
            sar si,cl
            cmp bx,0ffffh
            jne failed
            cmp si,0ffffh
            jne failed
            mov al,81h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x81]);
        assert.deepEqual([0x500, 0x501, 0x502, 0x503].map(f.readRam), [0x41, 0x40, 0x40, 0x40]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: FreeCOM follows the split localization pointer and updates resource fields`, () => {
        const f = fixture({netBackend, phaseBudget: 1400, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov bp,0605h
            mov ax,0401h
            mov [0503h],ax
            mov ax,0200h
            mov [0505h],ax
            mov bx,0503h
            les dx,[bx]
            sub dx,0080h
            mov es:[bx],dl
            cmp dl,es:[bx]
            jne failed
            mov ax,0381h
            mov [0503h],ax
            lea cx,[bp-4]
            db 29h,0d1h         ; SUB CX, DX
            cmp cx,0280h
            jne failed
            mov ax,0280h
            mov [050bh],ax
            mov bx,050bh
            cmp cx,[bx]
            jne failed
            mov di,bx
            mov cx,[di]
            cmp cx,[di]
            jne failed
            mov [di],dl
            mov byte ptr [di],0
            mov dx,0285h
            sub dx,[di]
            add [bp-2],dx
            mov si,050bh
            mov ax,5
            add es:[si],ax
            test si,1
            jz failed
            mov al,82h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x82]);
        assert.deepEqual([0x50b, 0x50c, 0x1603, 0x1604, 0x2503, 0x250b, 0x250c].map(f.readRam),
            [0, 2, 0x85, 0, 0x81, 5, 0]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read').slice(0, 5)
            .map(({address, width}) => [address, width]), [
                [0x503, 1], [0x504, 3], [0x2503, 1], [0x50b, 1], [0x50c, 1]
            ]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: FreeCOM tests resource flags and touches only the selected byte`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov di,0100h
            mov ax,5510h
            mov [0503h],ax
            test byte ptr [di+0403h],8
            jnz failed
            or byte ptr [0503h],8
            test byte ptr [di+0403h],8
            jz failed
            mov ax,[0503h]
            cmp ax,5518h
            jne failed
            mov bx,0500h
            lea cx,[bx+3]
            cmp cx,0503h
            jne failed
            mov al,83h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x83]);
        assert.deepEqual([0x503, 0x504].map(f.readRam), [0x18, 0x55]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-write')
            .map(({address, width}) => [address, width]), [[0x503, 1], [0x504, 1], [0x503, 1]]);
    });

    test(`${netBackend}: FreeCOM updates split stream offsets through ES and stores the result through DS`, () => {
        const f = fixture({netBackend, phaseBudget: 1300, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov bx,0500h
            mov ax,4
            mov es:[bx+3],ax
            mov ax,5
            sub es:[bx+3],ax
            jnc failed
            mov dx,2
            add dx,es:[bx+3]
            jnc failed
            cmp dx,1
            jne failed

            mov si,0500h
            mov ax,0533h
            mov es:[si],ax
            mov si,es:[si]
            mov ax,0ffffh
            mov es:[si],ax
            add dx,es:[si]
            jnc failed
            jnz failed
            mov dx,1234h
            mov di,0503h
            mov [di],dx
            mov al,84h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x84]);
        assert.deepEqual([0x503, 0x504, 0x1503, 0x1504].map(f.readRam), [0x34, 0x12, 0xff, 0xff]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
                [0x1503, 1], [0x1504, 1], [0x1503, 1], [0x1504, 1], [0x1500, 2], [0x1533, 1], [0x1534, 1]
            ]);
    });

    test(`${netBackend}: FreeCOM computes resource table offsets and preserves carry during record updates`, () => {
        const f = fixture({netBackend, phaseBudget: 1500, program: assembleRaw(`
            mov bx,2
            mov si,3
            mov di,4
            mov cx,1
            shl bx,cl
            shl si,cl
            shl di,cl
            mov ax,6
            mov [0503h],ax
            db 3bh,0b7h,0ffh,04h ; CMP SI, [BX+04FFh]
            jne failed
            db 3bh,0b5h,0fbh,04h ; CMP SI, [DI+04FBh]
            jne failed
            mov ax,0fffah
            db 01h,84h,0fdh,04h  ; ADD [SI+04FDh], AX
            jnc failed
            jnz failed
            db 0bh,0c9h          ; OR CX, CX
            jz failed
            stc
            db 19h,0c9h          ; SBB CX, CX
            mov bp,0505h
            mov ax,4
            or [bp-2],ax
            mov si,0500h
            stc
            dec word ptr [si+3]
            jnc failed
            mov ax,[0503h]
            cmp ax,3
            jne failed
            cmp cx,0ffffh
            jne failed
            mov di,0503h
            mov bx,[di]
            sub bx,[0503h]
            jnz failed
            mov ax,[di]
            mov bx,di
            db 29h,07h          ; SUB [BX], AX
            jnz failed
            mov al,85h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x85]);
        assert.deepEqual([0x503, 0x504].map(f.readRam), [0, 0]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: DOS buffered output updates its byte count and advances the column`, () => {
        const f = fixture({netBackend, phaseBudget: 1250, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov bp,0505h
            mov ax,5affh
            mov [bp-2],ax
            stc
            inc byte ptr [bp-2]
            jnz failed
            jnc failed
            dec byte ptr [bp-2]
            jnc failed
            mov ax,3c01h
            mov dx,2
            db 00h,0d0h         ; ADD AL, DL
            cmp ax,3c03h
            jne failed
            mov [bp-2],ah
            mov ax,0701h
            mov [0503h],ax
            mov ax,0200h
            mov [0505h],ax
            mov si,0503h
            les bx,[si]
            cmp bx,0701h
            jne failed
            mov ax,es
            cmp ax,0200h
            jne failed
            mov al,86h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x86]);
        assert.deepEqual([0x1503, 0x1504].map(f.readRam), [0x3c, 0x5a]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x1503, 1], [0x1503, 1], [0x503, 1], [0x504, 3]]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: FreeCOM propagates the batch file offset across split words`, () => {
        const f = fixture({netBackend, phaseBudget: 1200, program: assembleRaw(`
            mov bx,0500h
            mov ax,0ffffh
            mov [0503h],ax
            mov ax,3
            mov [0507h],ax
            add word ptr [bx+3],1
            adc word ptr [bx+7],0
            jc failed
            mov dx,2
            adc [bx+7],dx
            mov di,bx
            mov si,[di]
            mov ax,1
            mov [0500h],ax
            add si,[0500h]
            cmp si,1
            jne failed
            mov al,87h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x87]);
        assert.deepEqual([0x503, 0x504, 0x507, 0x508].map(f.readRam), [0, 0, 6, 0]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
                [0x503, 1], [0x504, 1], [0x507, 1], [0x508, 1],
                [0x507, 1], [0x508, 1], [0x500, 2], [0x500, 2]
            ]);
    });

    test(`${netBackend}: FreeCOM parses batch path bytes using word displacements and SS locals`, () => {
        const f = fixture({netBackend, phaseBudget: 1450, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov bp,0605h
            mov word ptr [bp-102h],5c3ah
            mov al,41h
            mov [bp-103h],al
            cmp byte ptr [bp-103h],41h
            jne failed
            lea dx,[bp-103h]
            cmp dx,0502h
            jne failed
            mov dx,[bp-102h]
            cmp dx,5c3ah
            jne failed
            mov ax,0
            mov [0503h],ax
            mov [0507h],ax
            mov ax,0241h
            mov [0505h],ax
            mov [0605h],ax
            mov si,0400h
            mov al,[si+0105h]
            cmp al,41h
            jne failed
            cmp byte ptr [si+0103h],0
            jne failed
            test byte ptr [si+0106h],2
            jz failed
            mov di,0401h
            lea bx,[di+0100h]
            cmp byte ptr [bx+0104h],41h
            jne failed
            test byte ptr [bx+0105h],2
            jz failed
            mov al,88h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x88]);
        assert.deepEqual([0x1502, 0x1503, 0x1504].map(f.readRam), [0x41, 0x3a, 0x5c]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
                [0x1502, 1], [0x1503, 1], [0x1504, 1],
                [0x505, 1], [0x503, 1], [0x506, 1], [0x605, 1], [0x606, 1]
            ]);
    });

    test(`${netBackend}: FreeCOM calls an indexed command handler and leaves its split return frame intact`, () => {
        const f = fixture({netBackend, phaseBudget: 1200, program: assembleRaw(`
            mov di,0500h
            db 0b8h
            dw handler
            mov [0503h],ax
            mov sp,0705h
            call word ptr [di+3]
            jnc failed
            mov cx,3
            mov al,42h
            mov si,0
        search:
            inc si
            cmp al,42h
            loopne search
            cmp cx,2
            jne failed
            mov bx,0507h
            mov [di],si
            mov [bx],bx
            cmp bx,[bx]
            jne failed
            mov al,89h
            out 80h,al
            hlt
        handler:
            stc
            ret
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x89]);
        assert.deepEqual([0x500, 0x501].map(f.readRam), [1, 0]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
                [0x503, 1], [0x504, 1], [0x703, 1], [0x704, 1], [0x507, 1], [0x508, 1]
            ]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: FreeCOM tests a register after loading through ES`, () => {
        const f = fixture({netBackend, phaseBudget: 850, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov ax,0
            mov es:[0511h],ax
            mov ax,es:[0511h]
            db 26h,85h,0c0h      ; ES prefix on TEST AX, AX
            jnz failed
            mov ax,08000h
            mov es:[0511h],ax
            mov ax,es:[0511h]
            stc
            db 26h,85h,0c0h
            jnc finished
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        finished:
            jz failed
            lahf
            mov al,ah
            test al,80h
            jz failed
            mov al,8ah
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x8a]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x1511, 2], [0x1511, 2]]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: batch expansion follows a split far pointer through ES`, () => {
        const f = fixture({netBackend, phaseBudget: 1300, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov ax,0200h
            mov es,ax
            mov bp,0505h
            mov ax,0503h
            mov [bp-2],ax
            mov bp,0635h
            mov bx,[bp-0132h]
            mov ax,0703h
            mov es:[bx],ax
            mov ax,0300h
            mov es:[bx+2],ax
            les bx,es:[bx]
            mov ax,55ffh
            mov es:[bx],ax
            mov ah,22h
            mov es:[bx],ah
            mov di,0700h
            mov ax,00deh
            add es:[di+3],ax
            mov ax,es:[di+3]
            cmp ax,5600h
            jne failed
            mov al,8bh
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x8b]);
        assert.deepEqual([0x2503, 0x2504, 0x2505, 0x2506, 0x3703, 0x3704].map(f.readRam),
            [3, 7, 0, 3, 0, 0x56]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
                [0x1503, 1], [0x1504, 1], [0x2503, 1], [0x2504, 3],
                [0x3703, 1], [0x3704, 1], [0x3703, 1], [0x3704, 1]
            ]);
    });

    test(`${netBackend}: batch expansion adjusts destination offsets and tests DOS file attributes`, () => {
        const f = fixture({netBackend, phaseBudget: 1000, program: assembleRaw(`
            mov dx,39h
            db 83h,0eah,30h      ; SUB DX, imm8
            db 83h,0e2h,1eh      ; AND DX, imm8
            cmp dx,8
            jne failed
            mov ax,8
            db 85h,0c2h          ; TEST DX, AX
            jz failed
            mov bx,0508h
            db 31h,0d3h          ; XOR BX, DX
            db 81h,0c3h,0ffh,00h ; ADD BX, imm16
            mov si,bx
            mov cx,5c41h
            mov [si],cx
            mov al,8ch
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x8c]);
        assert.deepEqual([0x5ff, 0x600].map(f.readRam), [0x41, 0x5c]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-write')
            .map(({address, width}) => [address, width]), [[0x5ff, 1], [0x600, 1]]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: DOS COM allocation adjusts and shifts split stack words`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov bp,0513h
            mov ax,0015h
            mov [bp-10h],ax
            db 83h,6eh,0f0h,11h ; SUB word [BP-10h], 11h
            jc failed
            mov cx,5
            sub cx,[bp-10h]
            cmp cx,1
            jne failed
            shl word ptr [bp-10h],cl
            mov ax,[bp-10h]
            cmp ax,8
            jne failed
            mov al,8dh
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x8d]);
        assert.deepEqual([0x1503, 0x1504].map(f.readRam), [8, 0]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-write')
            .map(({address, width}) => [address, width]), [
                [0x1503, 1], [0x1504, 1], [0x1503, 1], [0x1504, 1], [0x1503, 1], [0x1504, 1]
            ]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: VFONT computes cursor offsets and returns through an indirect call`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov dx,0402h
            mov cx,0203h
            db 28h,0cah         ; SUB DL, CL
            jnc failed
            db 28h,0eeh         ; SUB DH, CH
            cmp dx,02ffh
            jne failed
            mov bx,1234h
            db 86h,0dfh         ; XCHG BH, BL
            cmp bx,3412h
            jne failed
            mov ax,0503h
            mov [0503h],ax
            mov di,0500h
            mov si,[di+3]
            cmp si,0503h
            jne failed
            db 0bbh
            dw handler
            mov sp,0705h
            db 0ffh,0d3h        ; CALL BX
            jnz failed
            mov al,8eh
            out 80h,al
            hlt
        handler:
            mov ax,0ffffh
            db 83h,0f8h,0ffh    ; CMP AX, imm8
            ret
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x8e]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x503, 1], [0x504, 1], [0x703, 1], [0x704, 1]]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: VINFO startup checks and aligns SP and carries across the arithmetic pair`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov sp,0707h
            db 81h,0fch,08h,07h ; CMP SP, 0708h
            jnc failed
            db 19h,0edh         ; SBB BP, BP
            db 95h              ; XCHG AX, BP
            cmp ax,0ffffh
            jne failed
            db 83h,0e4h,0fch    ; AND SP, -4
            db 54h              ; PUSH SP
            pop dx
            cmp dx,0704h
            jne failed
            mov ax,0123h
            mov bx,8001h
            db 01h,0dbh         ; ADD BX, BX
            db 11h,0c0h         ; ADC AX, AX
            cmp ax,0247h
            jne failed
            cmp bx,2
            jne failed
            mov bp,0fff0h
            mov di,0310h
            db 8dh,03h          ; LEA AX, [BP+DI]
            db 83h,0e8h,40h     ; SUB AX, 40h
            cmp ax,02c0h
            jne failed
            mov al,8fh
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x8f]);
        assert.deepEqual([f.readRam(0x702), f.readRam(0x703)], [4, 7]);
    });

    test(`${netBackend}: VINFO reads bytes across BX offset wrap and ES segment override`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0010h
            mov es,ax
            mov al,5bh
            mov [0500h],al
            mov al,0a6h
            mov [0601h],al
            mov bx,0ff00h
            mov si,0600h
            mov di,0601h
            db 8ah,10h          ; MOV DL, [BX+SI]
            db 26h,8ah,31h      ; MOV DH, ES:[BX+DI]
            cmp dx,0a65bh
            jne failed
            db 8ch,0c6h         ; MOV SI, ES
            cmp si,0010h
            jne failed
            mov al,90h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x90]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read').map(({address}) => address),
            [0x500, 0x601]);
    });

    test(`${netBackend}: setup batch loads far pointers and updates an unaligned SS word`, () => {
        const f = fixture({netBackend, phaseBudget: 1500, program: assembleRaw(`
            mov ax,0010h
            mov ss,ax
            mov bp,0409h
            mov ax,0555h
            mov [0503h],ax
            mov ax,0020h
            mov [0505h],ax
            db 0c5h,56h,0fah    ; LDS DX, [BP-6]
            cmp dx,0555h
            jne failed
            db 0c4h,56h,0fah    ; LES DX, [BP-6]
            db 8ch,0c6h         ; MOV SI, ES
            cmp si,0020h
            jne failed
            mov ax,0002h
            db 0bh,46h,0fah     ; OR AX, [BP-6]
            cmp ax,0557h
            jne failed
            stc
            db 0ffh,4eh,0fah    ; DEC word [BP-6]
            jnc failed
            mov sp,0703h
            db 89h,26h,13h,05h  ; MOV [0513h], SP
            mov di,0513h
            db 0f6h,05h,01h     ; TEST byte [DI], 1
            jz failed
            mov bx,0ff00h
            db 0feh,0c7h        ; INC BH
            jnz failed
            mov al,91h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x91]);
        assert.deepEqual([0x503, 0x504, 0x713, 0x714].map(f.readRam), [0x54, 5, 3, 7]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [
                [0x503, 1], [0x504, 3], [0x503, 1], [0x504, 3],
                [0x503, 1], [0x504, 1], [0x503, 1], [0x504, 1], [0x713, 1]
            ]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: VINFO's CPU probe sees the 386 alignment-check flag stay clear`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov sp,0707h
            stc
            db 66h,9ch          ; PUSHFD (original FLAGS)
            db 66h,9ch          ; PUSHFD (candidate FLAGS)
            db 66h,58h          ; POP EAX
            db 66h,0dh,0,0,4,0  ; OR EAX, 40000h
            db 66h,50h          ; PUSH EAX
            db 66h,9dh          ; POPFD
            jnc failed
            db 66h,9ch          ; PUSHFD (observed FLAGS)
            db 66h,58h          ; POP EAX
            db 66h,0a9h,0,0,4,0 ; TEST EAX, 40000h
            jnz failed
            db 66h,9dh          ; POPFD (restore original FLAGS)
            jnc failed
            cmp sp,0707h
            jne failed
            mov al,3
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.runUntil(() => f.completed.filter(({kind}) => kind === 'memory-write').length === 6);
        assert.deepEqual([0x6ff, 0x700, 0x701, 0x702].map(f.readRam), [3, 0, 4, 0]);
        f.run();
        assert.deepEqual(f.output, [3]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-write')
            .map(({address, width}) => [address, width]), [
                [0x703, 1], [0x704, 3], [0x6ff, 1], [0x700, 3],
                [0x6ff, 1], [0x700, 3], [0x6ff, 1], [0x700, 3]
            ]);
    });

    test(`${netBackend}: POP ESP restores all 32 bits and PUSH ESP uses the old pointer`, () => {
        const f = fixture({netBackend, phaseBudget: 900, program: assembleRaw(`
            mov sp,0700h
            db 66h,0b8h,09h,07h,0b2h,0a1h ; MOV EAX, A1B20709h
            db 66h,50h          ; PUSH EAX
            db 66h,5ch          ; POP ESP
            db 66h,54h          ; PUSH ESP
            db 66h,5bh          ; POP EBX
            db 66h,53h          ; PUSH EBX
            db 66h,58h          ; POP EAX
            cmp sp,0709h
            jne failed
            hlt
        failed:
            mov ax,0ffffh
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax, 0xa1b20709);
        assert.deepEqual([0x705, 0x706, 0x707, 0x708].map(f.readRam), [0x09, 0x07, 0xb2, 0xa1]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x6fc, 4], [0x705, 3], [0x708, 1], [0x705, 3], [0x708, 1]]);
    });

    test(`${netBackend}: a split dword push retires only after both bus cycles`, () => {
        const f = fixture({netBackend, phaseBudget: 900, program: assembleRaw(`
            mov sp,0707h
            db 66h,0b8h,78h,56h,34h,12h ; MOV EAX, 12345678h
            db 66h,50h          ; PUSH EAX
            hlt
        `, 0x100)});
        f.runUntil(() => f.completed.some(({kind}) => kind === 'memory-write'));
        const before = f.snapshot();
        assert.equal(before.eip, 0x109);
        assert.deepEqual(f.writesByLane(), [0, 0, 0, 1]);
        for (let i = 0; i < 12; i++) f.phase({stallRam: true});
        assert.deepEqual(f.snapshot(), before);
        assert.deepEqual(f.writesByLane(), [0, 0, 0, 1]);
        f.run();
        assert.deepEqual([0x703, 0x704, 0x705, 0x706].map(f.readRam), [0x78, 0x56, 0x34, 0x12]);
        assert.deepEqual(f.writesByLane(), [1, 1, 1, 1]);
        assert.equal(f.snapshot().retired, before.retired + 2);
    });

    test(`${netBackend}: a dword push that crosses the SS limit raises exception 12`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov sp,2
            db 66h,50h          ; PUSH EAX
            hlt
        `, 0x100)});
        assert.deepEqual(runToException(f.phase), {vector: 12, before: []});
        assert.deepEqual(f.writesByLane(), [0, 0, 0, 0]);
        assert.equal(f.snapshot().eip, 0x103);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: VECHO computes a decorated line's cursor and width`, () => {
        const f = fixture({netBackend, phaseBudget: 1300, program: assembleRaw(`
            mov dx,1245h
            db 88h,36h,03h,05h  ; MOV [0503h], DH
            mov al,45h
            mov [0504h],al
            db 3ah,36h,03h,05h  ; CMP DH, [0503h]
            jne failed
            db 3ah,16h,04h,05h  ; CMP DL, [0504h]
            jne failed
            mov ax,2f02h
            db 0feh,0c4h        ; INC AH
            db 80h,0ech,20h     ; SUB AH, 20h
            db 08h,0c4h         ; OR AH, AL
            cmp ax,1202h
            jne failed
            mov di,0503h
            mov bx,5000h
            db 8ah,1dh          ; MOV BL, [DI]
            db 28h,0dfh         ; SUB BH, BL
            db 2ah,1eh,03h,05h  ; SUB BL, [0503h]
            cmp bx,3e00h
            jne failed
            mov cx,50h
            db 2ah,0eh,03h,05h  ; SUB CL, [0503h]
            db 0feh,0c1h        ; INC CL
            mov dx,3d01h
            db 28h,0d1h         ; SUB CL, DL
            cmp cx,003eh
            jne failed
            db 0f7h,0e1h        ; MUL CX
            cmp dx,4
            jne failed
            cmp ax,5c7ch
            jne failed
            mov dx,12ffh
            mov cx,0201h
            db 00h,0eeh         ; ADD DH, CH
            db 00h,0cah         ; ADD DL, CL
            jnc failed
            cmp dx,1400h
            jne failed
            mov al,92h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x92]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read').map(({address}) => address),
            [0x503, 0x504, 0x503, 0x503, 0x503]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: VASK calculates prompt offsets and reads the selected byte`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov bx,03feh
            mov dx,0503h
            db 00h,0f7h         ; ADD BH, DH
            db 00h,0d3h         ; ADD BL, DL
            jnc failed
            cmp bx,0801h
            jne failed
            stc
            db 0feh,0ceh        ; DEC DH
            jnc failed
            cmp dx,0403h
            jne failed
            mov ax,0
            db 28h,0d8h         ; SUB AL, BL
            jnc failed
            cmp ax,00ffh
            jne failed
            mov di,0503h
            mov al,'Y'
            mov [0503h],al
            db 8ah,15h          ; MOV DL, [DI]
            cmp dx,0459h
            jne failed
            mov al,93h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x93]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read').map(({address}) => address),
            [0x503]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: the language menu uses SS locals and an ES-relative key comparison`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov es,ax
            mov bp,0430h
            mov al,0ffh
            mov [141eh],al
            mov al,2
            db 00h,46h,0eeh     ; ADD [BP-12h], AL
            jnc failed
            mov al,'1'
            mov [1646h],al
            mov si,0600h
            db 26h,3ah,44h,46h ; CMP AL, ES:[SI+46h]
            jne failed
            mov si,0200h
            mov al,0dh
            mov [16afh],al
            db 80h,7ah,7fh,0dh ; CMP byte [BP+SI+7Fh], 0Dh
            jne failed
            mov al,94h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x94]);
        assert.equal(f.readRam(0x141e), 1);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read').map(({address}) => address),
            [0x141e, 0x1646, 0x16af]);
    });

    test(`${netBackend}: FreeCOM startup computes lengths and updates a split counter word`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0ffffh
            mov [0603h],ax
            mov si,0603h
            db 83h,04h,2       ; ADD word [SI], 2
            jnc failed
            mov ax,8001h
            mov [0501h],ax
            mov ax,3
            db 0f7h,26h,01h,05h ; MUL word [0501h]
            cmp ax,8003h
            jne failed
            cmp dx,1
            jne failed
            mov bp,0300h
            db 81h,0edh,0feh,00h ; SUB BP, 00FEh
            db 01h,0eah        ; ADD DX, BP
            cmp dx,0203h
            jne failed
            db 80h,0ceh,4ch    ; OR DH, 4Ch
            cmp dx,4e03h
            jne failed
            mov ax,0603h
            mov [01fah],ax
            db 3bh,76h,0f8h    ; CMP SI, [BP-8]
            jne failed
            mov di,0100h
            db 8dh,7bh,0fch    ; LEA DI, [BP+DI-4]
            cmp di,02feh
            jne failed
            mov al,95h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x95]);
        assert.deepEqual([f.readRam(0x603), f.readRam(0x604)], [1, 0]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x603, 1], [0x604, 1], [0x501, 2], [0x1fa, 2]]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: the console exchanges a byte at CS-relative offset 0129h`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov word ptr [0529h],5ah
            mov word ptr [0500h],862eh
            mov word ptr [0502h],2906h
            mov word ptr [0504h],0f401h
            mov al,0a6h
            stc
            db 0eah
            dw 0100h,0040h
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xff, 0x5a);
        assert.equal(f.snapshot().eflags & 1, 1);
        assert.equal(f.readRam(0x529), 0xa6);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read').map(({address}) => address),
            [0x529]);
    });

    test(`${netBackend}: XCHG uses SS for BP+SI without a displacement`, () => {
        const f = fixture({netBackend, phaseBudget: 900, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov bp,0302h
            mov si,0301h
            mov ax,1234h
            mov [1603h],ax
            mov ax,5678h
            db 87h,02h          ; XCHG AX, [BP+SI]
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0x1234);
        assert.deepEqual([f.readRam(0x1603), f.readRam(0x1604)], [0x78, 0x56]);
    });

    test(`${netBackend}: a word XCHG at FFFFh faults before accessing memory`, () => {
        const f = fixture({netBackend, program: assembleRaw('xchg ax,[0ffffh]\nhlt', 0x100)});
        assert.deepEqual(runToException(f.phase), {vector: 13, before: []});
        assert.deepEqual(f.writesByLane(), [0, 0, 0, 0]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: FreeCOM startup adds BX to a split word in ES`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov word ptr [0503h],1234h
            mov word ptr [1503h],0ffffh
            mov ax,0100h
            mov es,ax
            mov di,0503h
            mov bx,2
            db 26h,01h,1dh     ; ADD ES:[DI], BX
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eflags & 1, 1);
        assert.deepEqual([f.readRam(0x1503), f.readRam(0x1504)], [1, 0]);
        assert.deepEqual([f.readRam(0x503), f.readRam(0x504)], [0x34, 0x12]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x1503, 1], [0x1504, 1]]);
    });

    test(`${netBackend}: FreeCOM startup accepts redundant ES on TEST AL, AL`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0ab00h
            stc
            db 26h,84h,0c0h    ; TEST AL, AL with an unused ES prefix
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0xab00);
        assert.equal(f.snapshot().eflags & 0x8c1, 0x40);
        assert.ok(f.completed.every(({kind}) => kind === 'code-read'));
    });

    test(`${netBackend}: FreeCOM startup accepts the r/m destination encoding of XOR AX, BX`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0a55ah
            mov bx,05aa5h
            stc
            db 31h,0d8h        ; XOR AX, BX
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0xffff);
        assert.equal(f.snapshot().eflags & 0x8c5, 0x84);
        assert.ok(f.completed.every(({kind}) => kind === 'code-read'));
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: FreeCOM's command input reads a split pointer from a negative BP displacement`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov bp,0615h
            mov word ptr [0507h],4321h
            mov word ptr [1507h],0ffffh
            mov bx,2
            db 03h,9eh,0f2h,0feh ; ADD BX, [BP-270]
            mov ax,bx
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 1);
        assert.equal(f.snapshot().eflags & 1, 1);
        assert.deepEqual([f.readRam(0x1507), f.readRam(0x1508)], [0xff, 0xff]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x1507, 1], [0x1508, 1]]);
    });

    test(`${netBackend}: FreeCOM's command input reads its divisor through ES`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov word ptr [0503h],1
            mov word ptr [1503h],9
            mov ax,0100h
            mov es,ax
            mov bx,0503h
            mov ax,50
            xor dx,dx
            db 26h,0f7h,37h ; DIV word ES:[BX]
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 5);
        assert.equal(f.snapshot().edx & 0xffff, 5);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x1503, 1], [0x1504, 1]]);
    });

    test(`${netBackend}: FreeCOM's command input subtracts AX from a split memory word`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov word ptr [0503h],1
            mov ax,2
            db 29h,06h,03h,05h ; SUB [0503h], AX
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 2);
        assert.equal(f.snapshot().eflags & 0x8c1, 0x81);
        assert.deepEqual([f.readRam(0x503), f.readRam(0x504)], [0xff, 0xff]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x503, 1], [0x504, 1]]);
    });

    test(`${netBackend}: FreeCOM clears CX with the register-destination SUB encoding`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov cx,08100h
            stc
            db 2bh,0c9h ; SUB CX, CX
            mov ax,cx
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0);
        assert.equal(f.snapshot().eflags & 0x8c5, 0x44);
        assert.ok(f.completed.every(({kind}) => kind === 'code-read'));
    });

    test(`${netBackend}: FreeCOM saves SI at a split BX-relative command table entry`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov bx,060fh
            mov si,0ab12h
            db 89h,0b7h,54h,04h ; MOV [BX+0454h], SI
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual([f.readRam(0xa63), f.readRam(0xa64)], [0x12, 0xab]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-write')
            .map(({address, width}) => [address, width]), [[0xa63, 1], [0xa64, 1]]);
    });

    test(`${netBackend}: DOS restores an ES-relative word from an unaligned stack`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0200h
            mov ss,ax
            mov sp,0603h
            mov word ptr [2603h],0a55ah
            mov word ptr [0503h],1234h
            mov ax,0100h
            mov es,ax
            db 26h,8fh,06h,03h,05h ; POP word ES:[0503h]
            cmp sp,0605h
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eflags & 0x40, 0x40);
        assert.deepEqual([f.readRam(0x1503), f.readRam(0x1504)], [0x5a, 0xa5]);
        assert.deepEqual([f.readRam(0x503), f.readRam(0x504)], [0x34, 0x12]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x2603, 1], [0x2604, 1]]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: FreeCOM DIR combines and masks bytes before clearing its index`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov byte ptr [10d8h],03h
            mov ax,0ff01h
            mov cx,0040h
            mov dx,1220h
            mov di,0fe10h
            mov si,0200h
            mov bx,0a5h
            db 08h,0c8h          ; OR AL, CL
            db 88h,85h,0f6h,10h  ; MOV [DI+10F6h], AL, wrapping the offset
            db 08h,0c2h          ; OR DL, AL
            db 22h,06h,0d8h,10h  ; AND AL, [10D8h]
            cmp ax,0ff01h
            jne failed
            cmp dx,1261h
            jne failed
            db 31h,0d6h          ; XOR SI, DX
            cmp si,1061h
            jne failed
            stc
            db 2bh,0dbh          ; SUB BX, BX
            jnz failed
            jc failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x5a]);
        assert.equal(f.readRam(0xf06), 0x41);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x10d8, 1]]);
    });

    test(`${netBackend}: FreeCOM DIR updates split counters in ES, SS and DS`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov ax,0200h
            mov ss,ax
            mov si,0503h
            mov bp,0605h
            mov bx,0703h
            mov word ptr [1503h],0fffeh
            mov word ptr [2603h],0ffffh
            mov word ptr [0703h],1
            mov cx,3
            db 26h,01h,0ch  ; ADD ES:[SI], CX
            db 01h,4eh,0feh ; ADD [BP-2], CX
            db 29h,0fh      ; SUB [BX], CX
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eflags & 1, 1);
        assert.deepEqual([0x1503, 0x1504, 0x2603, 0x2604, 0x703, 0x704].map(f.readRam),
            [1, 0, 2, 0, 0xfe, 0xff]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]),
            [[0x1503, 1], [0x1504, 1], [0x2603, 1], [0x2604, 1], [0x703, 1], [0x704, 1]]);
    });

    test(`${netBackend}: FreeCOM DIR propagates carry into stack and data counters`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0200h
            mov ss,ax
            mov bp,050fh
            mov bx,0601h
            mov si,2
            mov ax,0fffch
            mov word ptr [2503h],0ffffh
            mov word ptr [0603h],0100h
            stc
            db 11h,76h,0f4h ; ADC [BP-12], SI
            db 11h,77h,02h  ; ADC [BX+2], SI
            db 11h,47h,02h  ; ADC [BX+2], AX
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eflags & 1, 1);
        assert.deepEqual([0x2503, 0x2504, 0x603, 0x604].map(f.readRam), [2, 0, 0xff, 0]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]),
            [[0x2503, 1], [0x2504, 1], [0x603, 1], [0x604, 1], [0x603, 1], [0x604, 1]]);
    });

    test(`${netBackend}: FreeCOM DIR reads signed displacements from its stack frame`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0200h
            mov ss,ax
            mov bp,060fh
            mov word ptr [2563h],9001h
            mov word ptr [25fdh],10h
            mov byte ptr [25f6h],0abh
            mov ax,9004h
            mov bx,18h
            db 2bh,86h,54h,0ffh ; SUB AX, [BP-172]
            db 0f7h,0a6h,54h,0ffh ; MUL word [BP-172]
            jnc failed
            db 8ah,66h,0e7h     ; MOV AH, [BP-25]
            db 2bh,5eh,0eeh     ; SUB BX, [BP-18]
            cmp bx,8
            jne failed
            hlt
        failed:
            mov ax,0ffffh
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0xab03);
        assert.equal(f.snapshot().edx & 0xffff, 1);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]),
            [[0x2563, 1], [0x2564, 1], [0x2563, 1], [0x2564, 1], [0x25f6, 1], [0x25fd, 2]]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: formatted DIR checks directory flags in the correct segment and byte lanes`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov es,ax
            mov di,04ffh
            mov si,0600h
            mov word ptr [1503h],8000h
            mov byte ptr [060fh],01h
            mov word ptr [150eh],0ffffh
            mov ax,8001h
            db 26h,85h,45h,04h ; TEST ES:[DI+4], AX
            jz failed
            db 84h,44h,0fh     ; TEST [SI+15], AL
            jz failed
            db 26h,83h,7dh,0fh,0ffh ; CMP word ES:[DI+15], -1
            jne failed
            mov al,5ah
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual(f.output, [0x5a]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x1503, 1], [0x1504, 1], [0x60f, 1], [0x150e, 2]]);
        assert.deepEqual([0x1503, 0x1504, 0x60f, 0x150e, 0x150f].map(f.readRam), [0, 0x80, 1, 0xff, 0xff]);
    });

    test(`${netBackend}: formatted DIR writes a digit to an indexed stack buffer`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0200h
            mov ss,ax
            mov bp,0026h
            mov di,04ffh
            mov al,'7'
            db 88h,43h,0dah ; MOV [BP+DI-38], AL
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.readRam(0x24ff), 0x37);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-write')
            .map(({address, width}) => [address, width]), [[0x24ff, 1]]);
    });

    test(`${netBackend}: formatted DIR processes size and free-space registers with the original encodings`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov si,1
            mov bx,0e200h
            mov cx,0f010h
            mov dx,1000h
            db 09h,0f0h ; OR AX, SI
            cmp ax,0101h
            jne failed
            db 31h,0c3h ; XOR BX, AX
            cmp bx,0e301h
            jne failed
            db 30h,0fdh ; XOR CH, BH
            db 03h,0d1h ; ADD DX, CX
            cmp dx,2310h
            jne failed
            db 2bh,0d2h ; SUB DX, DX
            jne failed
            xor ax,ax
            stc
            db 0bh,0c0h ; OR AX, AX
            jnz failed
            jc failed
            hlt
        failed:
            mov ax,0ffffh
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0);
        assert.equal(f.snapshot().edx & 0xffff, 0);
        assert.ok(f.completed.every(({kind}) => kind === 'code-read'));
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: FreeCOM TYPE classifies an open file handle without changing DX or AL`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0a541h
            mov dx,05a07h
            stc
            db 30h,0f4h ; XOR AH, DH
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0xff41);
        assert.equal(f.snapshot().edx & 0xffff, 0x5a07);
        assert.equal(f.snapshot().eflags & 0x8c5, 0x84);
        assert.ok(f.completed.every(({kind}) => kind === 'code-read'));
    });

    test(`${netBackend}: FreeCOM TYPE tests file attributes in CL without changing CX`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov cx,0ab10h
            stc
            db 0f6h,0c1h,20h ; TEST CL, 20h
            jnz failed
            jc failed
            db 0f6h,0c1h,10h ; TEST CL, 10h
            jz failed
            mov ax,cx
            hlt
        failed:
            mov ax,0ffffh
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0xab10);
        assert.ok(f.completed.every(({kind}) => kind === 'code-read'));
    });

    test(`${netBackend}: FreeCOM TYPE computes the read buffer offset without a stack access`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov ax,0200h
            mov ss,ax
            mov bp,0100h
            stc
            db 8dh,0b6h,0f8h,0feh ; LEA SI, [BP-264]
            mov ax,si
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0xfff8);
        assert.equal(f.snapshot().eflags & 1, 1);
        assert.ok(f.completed.every(({kind}) => kind === 'code-read'));
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: FreeCOM COPY shifts a signed index and checks the resulting stack byte`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0200h
            mov ss,ax
            mov bp,0560h
            mov di,0ffe0h
            mov cx,8001h
            mov byte ptr [252eh],80h
            mov ax,8000h
            db 0d3h,0ffh      ; SAR DI, CL
            db 8ah,43h,0deh  ; MOV AL, [BP+DI-34]
            stc
            db 85h,0c1h      ; TEST CX, AX
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0x8080);
        assert.equal(f.snapshot().eflags & 0x8c1, 0x80);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x252e, 1]]);
    });

    test(`${netBackend}: FreeCOM COPY initializes a split word and addresses two stack locals`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0200h
            mov ss,ax
            mov bp,0500h
            mov di,0603h
            mov byte ptr [23e6h],41h
            db 0c7h,05h,0a7h,5ch ; MOV word [DI], 5CA7h
            db 8dh,8eh,0f0h,0feh ; LEA CX, [BP-272]
            mov ax,cx
            cmp ax,03f0h
            jne failed
            db 8ah,86h,0e6h,0feh ; MOV AL, [BP-282]
            hlt
        failed:
            mov ax,0ffffh
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0x0341);
        assert.deepEqual([f.readRam(0x603), f.readRam(0x604)], [0xa7, 0x5c]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x23e6, 1]]);
    });

    test(`${netBackend}: FreeCOM COPY calls the handler in CX and returns through split stack lanes`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov ax,0100h
            mov ss,ax
            mov sp,0605h
            mov cx,offset handler
            db 0ffh,0d1h ; CALL CX
            cmp sp,0605h
            hlt
        handler:
            mov ax,1234h
            ret
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0x1234);
        assert.equal(f.snapshot().eflags & 0x40, 0x40);
        assert.deepEqual([f.readRam(0x1603), f.readRam(0x1604)], [0x0d, 0x01]);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-write' || kind === 'memory-read')
            .map(({kind, address, width}) => [kind, address, width]), [
            ['memory-write', 0x1603, 1], ['memory-write', 0x1604, 1],
            ['memory-read', 0x1603, 1], ['memory-read', 0x1604, 1]
        ]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: DOS COPY loads a split far pointer and reads allocation flags through DS`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov di,04dah
            mov word ptr [0503h],0613h
            mov word ptr [0505h],0100h
            mov word ptr [0633h],0080h
            mov bx,0001h
            db 0c4h,75h,29h ; LES SI, [DI+29h]
            mov ax,es
            cmp ax,0100h
            jne failed
            db 0bh,5ch,20h ; OR BX, [SI+20h]
            mov ax,bx
            hlt
        failed:
            mov ax,0ffffh
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0x81);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x503, 1], [0x504, 3], [0x633, 1], [0x634, 1]]);
    });

    test(`${netBackend}: DOS COPY masks a split allocation word and carries through accumulator arithmetic`, () => {
        const f = fixture({netBackend, phaseBudget: 1100, program: assembleRaw(`
            mov bx,0503h
            mov word ptr [0503h],0ffffh
            db 81h,27h,0bfh,0bfh ; AND word [BX], BFBFh
            mov di,2040h
            mov ax,0040h
            db 31h,0c7h ; XOR DI, AX
            mov ax,di
            cmp ax,2000h
            jne failed
            mov ax,0040h
            db 09h,0f8h ; OR AX, DI
            cmp ax,2040h
            jne failed
            xor ax,ax
            stc
            db 15h,0ffh,0ffh ; ADC AX, FFFFh
            hlt
        failed:
            mov ax,0ffffh
            hlt
        `, 0x100)});
        f.run();
        assert.deepEqual([f.readRam(0x503), f.readRam(0x504)], [0xbf, 0xbf]);
        assert.equal(f.snapshot().eax & 0xffff, 0);
        assert.equal(f.snapshot().eflags & 0x41, 0x41);
        assert.deepEqual(f.completed.filter(({kind}) => kind === 'memory-read')
            .map(({address, width}) => [address, width]), [[0x503, 1], [0x504, 1]]);
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: FreeCOM setup keeps overflow from its SI-relative length subtraction`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov si,8000h
            mov ax,1
            db 29h,0c6h ; SUB SI, AX
            mov ax,si
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().eax & 0xffff, 0x7fff);
        assert.equal(f.snapshot().eflags & 0x8c1, 0x800);
        assert.ok(f.completed.every(({kind}) => kind === 'code-read'));
    });

    test(`${netBackend}: the installer subtracts from DH and preserves DL`, () => {
        const f = fixture({netBackend, program: assembleRaw(`
            mov dx,10a5h
            db 80h,0eeh,20h ; SUB DH, 20h
            hlt
        `, 0x100)});
        f.run();
        assert.equal(f.snapshot().edx & 0xffff, 0xf0a5);
        assert.equal(f.snapshot().eflags & 0x8c5, 0x85);
        assert.ok(f.completed.every(({kind}) => kind === 'code-read'));
    });
}

test('reset between the decoded opcode and immediate bytes restarts instruction fetch', () => {
    const f = fixture({netBackend: 'compiled', program: [
        0x66, 0xb8, 0x5a, 0x43, 0x21, 0x00, // MOV EAX,0021435Ah
        0xe6, 0x80, 0xf4
    ]});
    f.runUntil(() => f.completed.at(-1)?.address === 0xf0101);
    f.phase({reset: true});
    f.run();
    assert.deepEqual(f.output, [0x5a]);
    assert.equal(f.snapshot().eax, 0x21435a);
});
