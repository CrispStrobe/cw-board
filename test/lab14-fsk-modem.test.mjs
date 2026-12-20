// LAB-14: FSK modem. Synthesize an alternating mark/space pattern, trace
// both symbol frequencies from the audio windows, recover the pattern, and
// prove receiver detuning outside the tested bandwidth gives measurable
// errors rather than silent aliasing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    DEFAULT_FSK,
    modulateFsk,
    demodulateFsk,
    FskReceiver,
    measureToneFrequency,
} from '../src/fsk-modem.js';

const SPS = Math.round(DEFAULT_FSK.sampleRate / DEFAULT_FSK.baud);

function symbolFrequency(samples, index) {
    return measureToneFrequency(
        samples.subarray(index * SPS, (index + 1) * SPS),
        DEFAULT_FSK.sampleRate,
    );
}

test('LAB-14: trace both symbol frequencies and recover an alternating pattern', () => {
    const bits = [0, 1, 0, 1, 0, 1, 0, 1];
    const samples = modulateFsk(bits);
    assert.equal(samples.length, bits.length * SPS);

    const markFrequencies = [];
    const spaceFrequencies = [];
    for (let i = 0; i < bits.length; i++) {
        const f = symbolFrequency(samples, i);
        assert.ok(f !== null, `symbol ${i} has measurable tone`);
        if (bits[i]) {
            assert.ok(Math.abs(f - DEFAULT_FSK.markHz) / DEFAULT_FSK.markHz < 0.01,
                `mark symbol ${i}: ${f}`);
            markFrequencies.push(f);
        } else {
            assert.ok(Math.abs(f - DEFAULT_FSK.spaceHz) / DEFAULT_FSK.spaceHz < 0.01,
                `space symbol ${i}: ${f}`);
            spaceFrequencies.push(f);
        }
    }
    const meanMark = markFrequencies.reduce((a, b) => a + b, 0) / markFrequencies.length;
    const meanSpace = spaceFrequencies.reduce((a, b) => a + b, 0) / spaceFrequencies.length;
    assert.ok(Math.abs(meanMark - 1200) < 5, `mean mark ${meanMark}`);
    assert.ok(Math.abs(meanSpace - 2200) < 5, `mean space ${meanSpace}`);
    assert.ok(meanSpace - meanMark > 900, 'both symbol frequencies are distinct');

    const receiver = new FskReceiver();
    const result = receiver.receive(samples);
    assert.equal(result.errors, 0);
    assert.equal(result.symbolCount, bits.length);
    assert.deepEqual(result.bits, bits, 'alternating pattern recovered');
    assert.equal(receiver.lastResult, result);
    for (let i = 0; i < bits.length; i++) {
        const sym = result.symbols[i];
        assert.equal(sym.index, i);
        assert.equal(sym.bit, bits[i]);
        assert.equal(sym.tone, bits[i] ? 'mark' : 'space');
        assert.equal(sym.error, false);
        assert.equal(sym.nearestErrorHz, null);
        assert.ok(Math.abs(sym.frequencyHz - symbolFrequency(samples, i)) < 0.01);
        const expectedError = Math.abs(sym.frequencyHz - (bits[i] ? 1200 : 2200));
        assert.ok((bits[i] ? sym.markErrorHz : sym.spaceErrorHz) <= expectedError + 1e-9);
    }
});

test('LAB-14: detuning the receiver outside the tested bandwidth gives measurable errors', () => {
    const bits = [0, 1, 0, 1, 0, 1, 0, 1];
    const samples = modulateFsk(bits);

    const matched = demodulateFsk(samples, { bandwidthHz: 250 });
    assert.equal(matched.errors, 0);
    assert.deepEqual(matched.bits, bits);

    // A receiver offset by 150 Hz is still inside the ±250 Hz passband.
    const inside = demodulateFsk(samples, { markHz: 1350, spaceHz: 2350, bandwidthHz: 250 });
    assert.equal(inside.errors, 0, '150 Hz offset stays inside the tested bandwidth');
    assert.deepEqual(inside.bits, bits);

    // A receiver offset by 400 Hz puts both symbols outside ±250 Hz.
    const detuned = new FskReceiver({ markHz: 1600, spaceHz: 2600, bandwidthHz: 250 }).receive(samples);
    assert.equal(detuned.errors, bits.length);
    assert.ok(detuned.errors > matched.errors, 'detuned receiver reports measurable symbol errors');
    assert.deepEqual(detuned.bits, bits.map(() => null), 'out-of-band symbols are not silently aliased');
    for (let i = 0; i < bits.length; i++) {
        const sym = detuned.symbols[i];
        assert.equal(sym.error, true);
        assert.equal(sym.bit, null);
        assert.equal(sym.tone, null);
        assert.ok(sym.frequencyHz !== null);
        // Actual frequency is still ~1200/2200; the nearest tuned tone is ~400 Hz away.
        const expected = bits[i] ? 1200 : 2200;
        assert.ok(Math.abs(sym.frequencyHz - expected) < expected * 0.01);
        assert.ok(sym.nearestErrorHz > 350, `symbol ${i} nearest error ${sym.nearestErrorHz}`);
    }
    assert.equal(measureToneFrequency(new Float64Array(480), 48_000), null, 'silence has no tone');
    assert.throws(() => modulateFsk([2]), /0 or 1/);
    assert.throws(() => new FskReceiver({ bandwidthHz: -1 }), /bandwidthHz/);
    assert.throws(() => new FskReceiver({ markHz: 0 }), /markHz/);
});
