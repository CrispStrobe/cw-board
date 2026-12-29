import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assembleRaw} from '../src/i8086-asm.js';
import {createI80386DXBootROM, createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

// Load code into the four text SRAMs, then execute it in a 16-bit protected
// segment. The second pass through MOV must see the byte written by the first.
function textROM(offset) {
    const rom = createI80386DXBootROM();
    const code = assembleRaw(`
    again:
        mov al,11h
        mov byte ptr [${offset + 1}],5ah
        loop again
        out 80h,al
        hlt
    `, offset);
    rom.set(assembleRaw(`
        cli
        mov ax,0b800h
        mov ds,ax
        ${Array.from(code, (byte, i) => `mov byte ptr [${offset + i}],${byte}`).join('\n')}
        mov cx,2
        db 2eh, 0fh, 01h, 16h           ; LGDT CS:[gdt_pointer]
        dw offset gdt_pointer
        db 66h, 0b8h, 1, 0, 0, 0
        db 0fh, 22h, 0c0h               ; MOV CR0,EAX
        db 0eah
        dw ${offset}, 8
    gdt:
        dw 0, 0, 0, 0
        dw 0ffffh, 8000h, 9b0bh, 0      ; code at B8000h, accessed
    gdt_pointer:
        dw 15
        dw offset gdt, 0fh
    `, 0x100), 0x100);
    return rom;
}

// Permute the data lines of the chip holding the modified byte. Software
// still sees 5Ah, but the physical byte now has D0 and D1 interchanged.
const swapBits = wires => wires.map(link => link.to === 'text0' && ['d0', 'd1'].includes(link.toTerminal) ?
    {...link, toTerminal: link.toTerminal === 'd0' ? 'd1' : 'd0'} : link);

for (const [offset, editWires] of [[0, undefined], [15, swapBits]]) {
    test(`direct protected instruction fetch sees a rewrite in CGA text RAM at offset ${offset}`, () => {
        const rom = textROM(offset);
        const run = (netBackend, budget) => {
            const board = createI80386DXMemoryBoard({
                enabled: true, cpuPackage: 'pga132', netBackend, cga: true, rom, editWires
            });
            board.stepPhase({reset: true});
            let state;
            do {
                state = board.runPhases(budget);
            } while (state.cpu.status !== 'halted' && state.phases < 1500);
            assert.equal(state.cpu.status, 'halted');
            assert.equal(state.postByte, 0x5a, netBackend);
            const address = 0x8000 + offset + 1;
            const physical = board.inspectMemory('text' + (address & 3)).bytes[address >>> 2];
            assert.equal(physical, editWires ? 0x59 : 0x5a);
            return state;
        };
        const reference = run('reference', 1500);
        assert.deepEqual(run('compiled', 1500), reference);
        assert.deepEqual(run('compiled', 97), reference);
    });
}
