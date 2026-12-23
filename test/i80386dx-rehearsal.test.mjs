import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createI80386DXMemoryBoard} from '../src/experimental/i80386dx-memory-board.js';

const create = netBackend => createI80386DXMemoryBoard({
    enabled: true, netBackend, cpuPackage: 'pga132', interrupts: true, pic: true
});
const memories = board => ['ram', 'rom'].flatMap(kind => [0, 1, 2, 3].map(lane => board.inspectMemory(kind + lane)));

// This file must stay on its own: only the first board of a process rehearses.
test('rehearsing the instructions leaves the first board as it was built', () => {
    const first = create('compiled'), later = create('compiled'), reference = create('reference');
    assert.deepEqual(memories(first), memories(reference));
    assert.ok(memories(first).slice(0, 4).every(({writes, bytes}) => writes === 0 && bytes.every(byte => byte === 0)));
    assert.deepEqual(first.snapshot(), later.snapshot());
    for (const board of [first, later, reference]) {
        board.stepPhase({reset: true});
        board.runPhases(20_000);
    }
    assert.deepEqual(memories(first), memories(reference));
    assert.deepEqual(first.snapshot(), later.snapshot());
    assert.deepEqual(first.snapshot().cpu, reference.snapshot().cpu);
});
