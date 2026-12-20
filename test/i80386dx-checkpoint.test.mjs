import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deserialize, serialize} from 'node:v8';
import {
    createI80386DXFloppyDemoImage, createI80386DXFloppyROM, createI80386DXMemoryBoard
} from '../src/experimental/i80386dx-memory-board.js';

function options(netBackend) {
    return {
        enabled: true, cpuPackage: 'pga132', netBackend,
        floppy: true, atDMA: true, pit: true, pic: true, com1: true,
        rom: createI80386DXFloppyROM({pic: true, count: 4}), ...createI80386DXFloppyDemoImage()
    };
}

for (const netBackend of ['reference', 'compiled']) test(`${netBackend} resumes a wired checkpoint with deferred IRQ, DMA and memory intact`, () => {
    const config = options(netBackend);
    const original = createI80386DXMemoryBoard(config);
    assert.throws(() => original.saveCheckpoint(), {code: 'CHECKPOINT_BUSY'});
    original.stepPhase({reset: true});
    for (let n = 0; n < 1800; n++) {
        original.stepPhase();
        if (original.snapshot().isa8237.transferred === 4 && original.canCheckpoint()) break;
    }
    const before = original.snapshot();
    assert.equal(before.isa8237.transferred, 4);
    assert.equal(original.canCheckpoint(), true);

    original.serialIn(0x56);
    const checkpoint = deserialize(serialize(original.saveCheckpoint()));
    const restored = createI80386DXMemoryBoard({...config, checkpoint});
    assert.deepEqual(restored.snapshot(), before);

    for (let phase = 0; phase < 240; phase++) {
        const input = {holdReady: phase % 17 === 2};
        assert.deepEqual(restored.stepPhase(input), original.stepPhase(input));
        assert.deepEqual(restored.snapshot(), original.snapshot());
    }
    for (let lane = 0; lane < 4; lane++)
        assert.deepEqual(restored.inspectMemory(`ram${lane}`), original.inspectMemory(`ram${lane}`));
    assert.deepEqual(restored.exportFloppyImage(), original.exportFloppyImage());

    const edited = links => links.filter(link => link.to !== 'pit_probe');
    assert.throws(() => createI80386DXMemoryBoard({...config, editWires: edited, checkpoint}),
        {code: 'CHECKPOINT_MISMATCH'});
    const changedFloppy = config.floppyImage.slice();
    changedFloppy[0] ^= 0xff;
    assert.throws(() => createI80386DXMemoryBoard({...config, floppyImage: changedFloppy, checkpoint}),
        {code: 'CHECKPOINT_MISMATCH'});
    const changedROM = config.rom.slice();
    changedROM[0] ^= 0xff;
    assert.throws(() => createI80386DXMemoryBoard({...config, rom: changedROM, checkpoint}),
        {code: 'CHECKPOINT_MISMATCH'});
});

test('checkpoint replay releases an acknowledged READY# before a held phase', () => {
    const config = {
        ...options('compiled'),
        editWires: links => [
            ...links.filter(link => link.to !== 'pit_probe'),
            {from: 'control', fromTerminal: 'ready_n', to: 'pit_probe', toTerminal: 'in'}
        ]
    };
    const board = createI80386DXMemoryBoard(config);
    board.stepPhase({reset: true});
    let checkpoint;
    for (let phase = 0; phase < 120; phase++) {
        const receipt = board.stepPhase();
        if (receipt && board.canCheckpoint()) {
            checkpoint = board.saveCheckpoint();
            break;
        }
    }
    assert.ok(checkpoint);
    assert.equal(board.snapshot().pit.out, 0);

    const restored = createI80386DXMemoryBoard({...config, checkpoint});
    assert.equal(restored.snapshot().pit.out, 0);
    assert.equal(restored.stepPhase({holdReady: true}), null);
    assert.equal(restored.snapshot().pit.out, 1);
    assert.equal(restored.stepPhase({holdReady: true}), null);
    assert.equal(restored.snapshot().pit.out, 1);
});
