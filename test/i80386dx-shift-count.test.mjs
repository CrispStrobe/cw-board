import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const word = (board, address) => [0, 1].map(i => board.inspectMemory('ram' + ((address + i) & 3)).bytes[(address + i) >>> 2])
    .reduce((low, high) => low | high << 8);
const writes = board => [0, 1, 2, 3].map(lane => board.inspectMemory('ram' + lane).writes);

for (const address of [0x600, 0x603]) {
    test(`SHL [BP+disp8],CL writes nothing for a count of zero modulo 32, at ${address.toString(16)}h`, () => {
        for (const [cl, expected, flags] of [[0, 0x8123, 1], [32, 0x8123, 1], [64, 0x8123, 1], [1, 0x0246, 1], [33, 0x0246, 1], [4, 0x1230, 0]]) {
            const boards = [['reference', false], ['compiled', false], ['compiled', true]].map(([netBackend, batched]) => {
                const rom = new Uint8Array(0x10000).fill(0xf4);
                rom.set([
                    0xbd, (address - 0x10) & 0xff, address - 0x10 >> 8, // MOV BP,address-10h
                    0xb8, 0x23, 0x81,       // MOV AX,8123h
                    0x89, 0x46, 0x10,       // MOV [BP+10h],AX
                    0xb1, cl,               // MOV CL,cl
                    0xf9,                   // STC
                    0xd3, 0x66, 0x10,       // SHL word [BP+10h],CL
                    0xf4
                ], 0x100);
                rom.set([0xea, 0x00, 0x01, 0x00, 0xf0], 0xfff0);
                const board = createI80386DXMemoryBoard({enabled: true, netBackend, cpuPackage: 'pga132', rom});
                board.stepPhase({reset: true});
                if (batched) board.runPhases(600);
                else for (let i = 0; i < 600; i++) board.stepPhase();
                return board;
            });
            const [reference, ...others] = boards;
            assert.equal(reference.snapshot().cpu.status, 'halted');
            assert.equal(word(reference, address), expected, `CL ${cl}`);
            assert.equal(reference.snapshot().cpu.eflags & 1, flags);
            const cycles = (cl & 31) === 0 ? 1 : 2;
            assert.equal(writes(reference).reduce((sum, count) => sum + count), 2 * cycles);
            for (const board of others) {
                assert.deepEqual(board.snapshot().cpu, reference.snapshot().cpu);
                assert.deepEqual(writes(board), writes(reference));
                assert.equal(word(board, address), expected);
            }
        }
    });
}
