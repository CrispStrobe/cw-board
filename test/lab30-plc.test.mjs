// LAB-30: programmable logic controller. Expose input sampling, program
// execution and output update per scan; test latched start, stop priority and
// a simultaneous conflicting request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlcController } from '../src/plc-controller.js';

const program = [
    { op: 'latch', coil: 'run', on: ['start'], off: ['stop'] },
    { op: 'coil', coil: 'lamp', on: ['run'], off: ['fault'] },
];

test('LAB-30: latched start holds across scans and stop turns it off', () => {
    const plc = new PlcController({ program, scanMs: 20 });
    let entry = plc.scan();
    assert.deepEqual(entry.outputs, { run: false, lamp: false });
    assert.equal(entry.scan, 1);
    assert.equal(entry.timeMs, 20);

    plc.setInput('start', true);
    entry = plc.scan();
    assert.deepEqual(entry.inputImage, { start: true });
    assert.deepEqual(entry.outputs, { run: true, lamp: true });
    assert.deepEqual(entry.changes, {
        run: { from: false, to: true }, lamp: { from: false, to: true },
    });

    plc.setInput('start', false);
    entry = plc.scan();
    assert.deepEqual(entry.outputs, { run: true, lamp: true }, 'latch seals the start pulse');
    assert.deepEqual(entry.changes, {});

    plc.setInput('stop', true);
    entry = plc.scan();
    assert.deepEqual(entry.outputs, { run: false, lamp: false }, 'stop breaks the latch');
    plc.setInput('stop', false);
    entry = plc.scan();
    assert.deepEqual(entry.outputs, { run: false, lamp: false }, 'releasing stop does not restart');
    assert.equal(plc.trace.length, 5);
    assert.equal(plc.scanCount, 5);
});

test('LAB-30: stop priority wins a simultaneous start/stop request', () => {
    const plc = new PlcController({ program });
    plc.setInputs({ start: true, stop: true });
    const conflict = plc.scan();
    assert.deepEqual(conflict.inputImage, { start: true, stop: true });
    assert.deepEqual(conflict.outputs, { run: false, lamp: false }, 'stop wins the same-scan conflict');

    plc.setInputs({ start: true, stop: false });
    assert.equal(plc.output('run'), false, 'outputs change only in updateOutputs');
    const started = plc.scan();
    assert.deepEqual(started.outputs, { run: true, lamp: true });

    // A stop and a fresh start in the same later scan still leave the machine off.
    plc.setInputs({ start: true, stop: true });
    assert.deepEqual(plc.scan().outputs, { run: false, lamp: false });

    // A combinational output fault also takes priority over its on input.
    plc.setInputs({ start: true, stop: false, fault: true });
    assert.deepEqual(plc.scan().outputs, { run: true, lamp: false });
});

test('LAB-30: each scan samples inputs once and exposes its three phases', () => {
    const plc = new PlcController({ program, scanMs: 5, inputs: { start: false, stop: false } });
    plc.setInput('start', true);
    const image = plc.sampleInputs();
    assert.deepEqual(image, { start: true, stop: false });
    assert.equal(plc.phase, 'sampled');
    assert.equal(plc.output('run'), false, 'sampling does not change the output');

    // Changes after sampling belong to the next scan, not this one.
    plc.setInputs({ start: false, stop: true });
    assert.equal(plc.input('stop'), true);
    assert.throws(() => plc.updateOutputs(), /cannot update outputs during phase "sampled"/);
    const pending = plc.executeProgram();
    assert.deepEqual(pending, { run: true, lamp: true });
    assert.equal(plc.phase, 'executed');
    assert.equal(plc.output('run'), false, 'execution does not publish outputs');
    assert.throws(() => plc.sampleInputs(), /cannot sample inputs during phase "executed"/);
    assert.throws(() => plc.executeProgram(), /cannot execute program during phase "executed"/);
    const entry = plc.updateOutputs();
    assert.deepEqual(entry.inputImage, { start: true, stop: false });
    assert.deepEqual(entry.outputs, { run: true, lamp: true });
    assert.equal(plc.timeMs, 5);

    // The next scan sees the stop that was written after the previous sample.
    const next = plc.scan();
    assert.deepEqual(next.inputImage, { start: false, stop: true });
    assert.deepEqual(next.outputs, { run: false, lamp: false });
    assert.ok(next.changes.run && next.changes.lamp);
});

test('LAB-30: reset clears images and state; invalid programs and values refuse', () => {
    const plc = new PlcController({ program, inputs: { start: true } });
    plc.scan();
    assert.equal(plc.output('run'), true);
    assert.equal(plc.trace.length, 1);
    plc.reset();
    assert.deepEqual(plc.outputs, { run: false, lamp: false });
    assert.deepEqual(plc.rawInputs, {});
    assert.equal(plc.inputImage, null);
    assert.equal(plc.phase, 'idle');
    assert.equal(plc.scanCount, 0);
    assert.equal(plc.timeMs, 0);
    assert.equal(plc.trace.length, 0);
    assert.deepEqual(plc.scan().outputs, { run: false, lamp: false });

    assert.throws(() => new PlcController({ program: [] }), /program must be a non-empty array/);
    assert.throws(() => new PlcController({ program: [{ op: 'bad', coil: 'x', on: ['a'] }] }), /op must be/);
    assert.throws(() => new PlcController({ program: [
        { op: 'latch', coil: 'x', on: ['a'] }, { op: 'coil', coil: 'x', on: ['b'] },
    ] }), /duplicate coil/);
    assert.throws(() => new PlcController({ program: [{ op: 'coil', coil: 'x', on: [] }] }), /must name at least one input/);
    assert.throws(() => new PlcController({ program, inputs: { start: 'yes' } }), /must be boolean/);
    assert.throws(() => plc.setInput('start', 1), /must be boolean/);
    assert.throws(() => plc.run(1.5), /non-negative integer/);
    assert.throws(() => new PlcController({ program, scanMs: 0 }), /scanMs must be positive/);
});
