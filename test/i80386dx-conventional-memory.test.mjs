import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const conventionalBytes = 0xa0000;

function read(board, start, length) {
    const data = new Map();
    return Uint8Array.from({length}, (_, index) => {
        const address = start + index;
        const chip = (address >>> 17) * 4 + (address & 3);
        if (!data.has(chip)) data.set(chip, board.inspectMemory(`ram${chip}`).bytes);
        return data.get(chip)[(address & 0x1ffff) >>> 2];
    });
}

for (const netBackend of ['reference', 'compiled']) {
    test(`${netBackend}: BIOS reports 640 KiB and DMA reaches the last conventional sector`, () => {
        const floppyGeometry = {cylinders: 1, heads: 1, sectors: 2, bytesPerSector: 512};
        const floppyImage = new Uint8Array(1024);
        floppyImage.set(assembleRaw(`
            mov ax,0200h
            mov ss,ax
            mov ds,ax
            mov sp,0705h
            mov al,0a5h
            mov [0300h],al
            stc
            int 12h
            jnc failed
            cmp ax,640
            jne failed
            mov al,[0300h]
            cmp al,0a5h
            jne failed
            mov ax,9000h
            mov es,ax
            mov bx,0fe00h
            mov cx,2
            mov dx,0
            mov ax,0201h
            int 13h
            jc failed
            mov al,0d6h
            out 80h,al
            hlt
        failed:
            mov al,0ffh
            out 80h,al
            hlt
        `, 0x7c00));
        floppyImage.set([0x55, 0xaa], 0x1fe);
        for (let index = 512; index < floppyImage.length; index++) floppyImage[index] = (index * 37 + 5) & 255;
        const board = createI80386DXMemoryBoard({
            enabled: true, cpuPackage: 'pga132', netBackend, sramBytes: conventionalBytes, floppy: true,
            floppyBIOS: true, atDMA: true, pic: true, interrupts: true, floppyImage, floppyGeometry
        });
        board.stepPhase({reset: true});
        const result = board.runPhases(24000);
        assert.equal(result.cpu.status, 'halted');
        assert.equal(result.cpu.sp, 0x0705);
        assert.equal(result.cpu.softwareInterruptCount, 2);
        assert.equal(result.isa8237.transferred, 1024);
        assert.equal(result.postByte, 0xd6);
        assert.deepEqual([...read(board, 0x413, 2)], [0x80, 2]);
        assert.deepEqual(read(board, 0x9fe00, 512), floppyImage.subarray(512));
        assert.equal(read(board, 0x7ffff, 1)[0], 0);
    });
}

test('both solvers agree on split writes and reads when reselecting the five SRAM banks', () => {
    const rom = createI80386DXBootROM();
    const segments = [0, 0x2000, 0x4000, 0x6000, 0x8000];
    const writes = segments.map((segment, i) => `
        mov ax,${segment}
        mov ds,ax
        mov ax,${0x6700 + i}
        mov [0603h],ax
    `).join('\n');
    const reads = [4, 0, 3, 1, 2, 4].map(bank => `
        mov ax,${segments[bank]}
        mov ds,ax
        mov ax,[0603h]
        out 80h,al
    `).join('\n');
    rom.set(assembleRaw(`${writes}\n${reads}\nhlt`, 0x100), 0x100);
    const execute = (netBackend, editWires) => {
        const board = createI80386DXMemoryBoard({enabled: true, netBackend, rom, sramBytes: conventionalBytes, editWires});
        board.stepPhase({reset: true});
        const dataCycles = [];
        const output = [];
        for (let phase = 0; phase < 1500; phase++) {
            const receipt = board.stepPhase();
            if (receipt?.kind.startsWith('memory-')) dataCycles.push(receipt);
            if (receipt?.kind === 'io-write') output.push(board.snapshot().postByte);
            if (board.snapshot().cpu.status === 'halted') break;
        }
        assert.equal(board.snapshot().cpu.status, 'halted');
        for (let bank = 0; bank < 5; bank++) assert.deepEqual([...read(board, bank * 0x20000 + 0x603, 2)], [bank, 0x67]);
        assert.equal(board.describeTopology().parts.filter(({id}) => /^ram\d+$/.test(id)).length, 20);
        assert.deepEqual(output, [4, 0, 3, 1, 2, 4]);
        return {dataCycles, state: board.snapshot()};
    };
    const stock = execute('compiled');
    assert.deepEqual(stock, execute('reference'));
    // Swap two physical data pins on one chip. Its writes and reads cross
    // the same swap, so software agrees while the stored byte does not.
    const swapped = wires => wires.map(wire => {
        for (const [part, terminal] of [['from', 'fromTerminal'], ['to', 'toTerminal']]) {
            if (wire[part] === 'ram3' && /^d[01]$/.test(wire[terminal])) {
                return {...wire, [terminal]: wire[terminal] === 'd0' ? 'd1' : 'd0'};
            }
        }
        return wire;
    });
    const edited = execute('compiled', swapped);
    assert.deepEqual(edited, execute('reference', swapped));
    assert.deepEqual(edited.dataCycles, stock.dataCycles);
});

test('compiled: the video aperture at A0000h has no SRAM write target', () => {
    const rom = createI80386DXBootROM();
    rom.set(assembleRaw('mov ax,0a000h\nmov ds,ax\nmov [0],ax\nhlt', 0x100), 0x100);
    const board = createI80386DXMemoryBoard({enabled: true, netBackend: 'compiled', rom, sramBytes: conventionalBytes});
    board.stepPhase({reset: true});
    assert.throws(() => board.runPhases(900), {code: 'UNMAPPED_CYCLE'});
    assert.equal(read(board, 0x80000, 1)[0], 0);
});
