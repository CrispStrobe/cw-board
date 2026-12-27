import {test} from 'node:test';
import assert from 'node:assert/strict';
import {OPL2Synthesizer} from '../src/experimental/opl2-synthesizer.js';

// Yamaha's manual rounds the sample rate to 50 kHz.
const MANUAL_RATE = 50, FULL = 4080, WINDOW = 32, ABSOLUTE_SINE = 2;
const decibels = (level, reference = FULL) => 20 * Math.log10(level / reference);
const near = (actual, expected, tolerance, label) => assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, not ${expected}`);

/** One operator alone: the carrier of channel 0, with the modulator quiet. */
function tone({multiple = 4, level = 0, attack = 15, decay = 0, sustain = 0, release = 0, wave = 0, flags = 0x20, frequency = 0x133, block = 4, depth = 0, split = 0} = {}) {
    const synthesizer = new OPL2Synthesizer(), high = block << 2 | frequency >> 8;
    for (const [register, value] of [[0x01, 0x20], [0x08, split], [0xbd, depth], [0x40, 0x3f], [0xc0, 1], [0x23, flags | multiple], [0x43, level],
        [0x63, attack << 4 | decay], [0x83, sustain << 4 | release], [0xe3, wave], [0xa0, frequency & 255], [0xb0, 0x20 | high]]) synthesizer.write(register, value);
    return {synthesizer, keyOff: () => synthesizer.write(0xb0, high)};
}

const samples = (synthesizer, count) => Array.from({length: count}, () => synthesizer.sample());
const peak = values => values.reduce((most, value) => Math.max(most, Math.abs(value)), 0);

/** The samples until the peaks of the absolute sine pass `level`, upwards or downwards. */
function until(synthesizer, passes, limit) {
    for (let count = 0; count < limit; count += WINDOW) if (passes(peak(samples(synthesizer, WINDOW)))) return count;
    assert.fail('the level was not reached');
}

test('the four waves have their shapes', () => {
    const cycle = wave => {
        // F-number 512 in block 1 takes one step of the 1,024 for each sample.
        const {synthesizer} = tone({wave, multiple: 1, frequency: 512, block: 1, attack: 15, flags: 0x30});
        samples(synthesizer, 1023);
        return samples(synthesizer, 1024);
    };
    const sine = cycle(0), quarters = values => [0, 1, 2, 3].map(index => Math.sign(values[index * 256 + 128]));
    for (const [index, value] of sine.entries()) near(value, 4084 * Math.sin((index + 0.5) * Math.PI / 512), 16, `sample ${index}`);
    assert.deepEqual([0, 1, 2, 3].map(wave => quarters(cycle(wave))), [[1, 1, -1, -1], [1, 1, 0, 0], [1, 1, 1, 1], [1, 0, 1, 0]]);
    // Without its bit in register 1 the wave select does nothing.
    const {synthesizer} = tone({wave: 1});
    synthesizer.write(0x01, 0);
    assert.ok(samples(synthesizer, 200).some(value => value < -4000));
});

test('attack and decay take the times of table 3-6', () => {
    // Milliseconds by the rate after key scaling, which adds 2 in block 4 with a high F-number:
    // the attack over 96 dB, and the decay from 90 to 10 percent.
    const TIMES = {6: [1884.16, 5509.12], 14: [471.04, 1377.28], 22: [117.76, 344.32], 30: [29.44, 86.08], 38: [7.36, 21.52], 46: [1.84, 5.38]};
    for (const [rate, [attackTime, decayTime]] of Object.entries(TIMES)) {
        const setting = Number(rate) >> 2, rising = tone({attack: setting, wave: ABSOLUTE_SINE, frequency: 0x233}).synthesizer;
        near(until(rising, level => level >= FULL - 8, 2e5) / MANUAL_RATE, attackTime, attackTime / 50 + 1, `attack at ${rate}`);
        const falling = tone({decay: setting, sustain: 15, wave: ABSOLUTE_SINE, frequency: 0x233}).synthesizer;
        until(falling, level => level <= 0.9 * FULL, 1e6);
        near(until(falling, level => level <= 0.1 * FULL, 1e6) / MANUAL_RATE, decayTime, decayTime / 50 + 1, `decay at ${rate}`);
    }
});

test('the envelope holds at the sustain level or goes on with the release', () => {
    const held = tone({decay: 13, sustain: 4, release: 9, wave: ABSOLUTE_SINE});
    samples(held.synthesizer, 3000);
    near(decibels(peak(samples(held.synthesizer, 500))), -12, 0.3, 'sustain level');
    held.keyOff();
    samples(held.synthesizer, 3000);
    assert.ok(decibels(peak(samples(held.synthesizer, 500))) < -20);
    const percussive = tone({decay: 13, sustain: 4, release: 9, wave: ABSOLUTE_SINE, flags: 0}).synthesizer;
    samples(percussive, 6000);
    assert.ok(decibels(peak(samples(percussive, 500))) < -20);
    // A rate of 0 stands still, whatever key scaling adds.
    const still = tone({release: 0, flags: 0x30});
    still.keyOff();
    samples(still.synthesizer, 20000);
    assert.ok(peak(samples(still.synthesizer, 500)) >= FULL);
});

test('levels fall by the total level and by key scaling as in table 3-5', () => {
    const at = options => decibels(peak(samples(tone({wave: ABSOLUTE_SINE, multiple: 1, ...options}).synthesizer, 8000)));
    for (const level of [1, 8, 20, 32]) near(at({level}), -0.75 * level, 0.15, `level ${level}`);
    // F-number by its top four bits, octave, and the attenuation at 3 dB per octave.
    for (const [top, block, expected] of [[15, 7, 21], [8, 7, 18], [2, 7, 12], [1, 7, 9], [0, 7, 0], [15, 4, 12], [9, 4, 9.75], [3, 4, 4.875], [2, 4, 3], [1, 4, 0], [12, 1, 1.875], [15, 0, 0]]) {
        for (const [bits, factor] of [[1, 1], [2, 0.5], [3, 2], [0, 0]]) {
            const frequency = top << 6 | 21;
            near(at({level: bits << 6, frequency, block}), -expected * factor, 0.5, `F-number ${top}, octave ${block}, setting ${bits}`);
        }
    }
});

test('tremolo and vibrato have their two depths', () => {
    for (const [depth, expected] of [[0, 1], [0x80, 4.8]]) {
        const {synthesizer} = tone({wave: ABSOLUTE_SINE, flags: 0xa0, depth}), peaks = Array.from({length: 210}, () => peak(samples(synthesizer, 64)));
        near(decibels(Math.max(...peaks), Math.min(...peaks)), expected, 0.2, 'tremolo');
        // 3.7 Hz.
        assert.deepEqual(Array.from({length: 210}, () => peak(samples(synthesizer, 64))).map(level => level > 3900), peaks.map(level => level > 3900));
    }
    // The pitch changes every 1,024 samples; count whole cycles there.
    const pitch = depth => {
        const {synthesizer} = tone({flags: 0x60, multiple: 15, frequency: 0x380, block: 5, depth});
        return Array.from({length: 8}, () => {
            let turns = 0, before = 0, first = null, last = 0;
            for (const [index, value] of samples(synthesizer, 1024).entries()) {
                if (before < 0 && value >= 0) {
                    last = index - value / (value - before);
                    if (first === null) first = last;
                    else turns++;
                }
                before = value;
            }
            return turns / (last - first);
        });
    };
    for (const [depth, cents] of [[0, 7], [0x40, 14]]) {
        const steps = pitch(depth), middle = steps[0];
        near(1200 * Math.log2(Math.max(...steps) / middle), cents, 1.5, 'vibrato up');
        near(1200 * Math.log2(Math.min(...steps) / middle), -cents, 1.5, 'vibrato down');
        assert.ok(steps[2] > steps[1] && steps[1] > steps[0] && steps[6] < steps[5] && steps[5] < steps[4], steps.join(' '));
    }
});

test('the modulator bends the carrier or sounds beside it', () => {
    const play = (connection, feedback = 0) => {
        const {synthesizer} = tone({multiple: 1});
        for (const [register, value] of [[0xc0, feedback << 1 | connection], [0x20, 0x21], [0x40, 8], [0x60, 0xf0]]) synthesizer.write(register, value);
        synthesizer.write(0xb0, 0);
        synthesizer.write(0xb0, 0x31);
        return samples(synthesizer, 4000);
    };
    const alone = peak(play(0)), beside = peak(play(1));
    near(alone, FULL, 16, 'phase modulation keeps the level');
    near(beside, FULL * 1.5, 40, 'the sum of both operators');
    assert.notDeepEqual(play(0, 5), play(0));
});

test('the rhythm register plays five drums on the last three channels', () => {
    const DRUMS = {bass: 0x10, snare: 0x08, tom: 0x04, cymbal: 0x02, hat: 0x01};
    const kit = () => {
        const synthesizer = new OPL2Synthesizer();
        synthesizer.write(0x01, 0x20);
        for (const [channel, offset] of [[6, 0x10], [7, 0x11], [8, 0x12]]) {
            for (const slot of [offset, offset + 3]) for (const [register, value] of [[0x20, 0x01], [0x40, 0], [0x60, 0xf2], [0x80, 0xf8]]) synthesizer.write(register + slot, value);
            synthesizer.write(0xa0 + channel, 0x50 + 0x21 * channel);
            synthesizer.write(0xb0 + channel, 0x0d);
        }
        synthesizer.write(0xbd, 0x20);
        return synthesizer;
    };
    assert.equal(peak(samples(kit(), 1000)), 0);
    for (const [name, bit] of Object.entries(DRUMS)) {
        const synthesizer = kit();
        synthesizer.write(0xbd, 0x20 | bit);
        const hit = samples(synthesizer, 1500), loudest = peak(hit.slice(0, 200));
        // Drums are twice as loud as notes.
        if (name === 'hat') near(loudest, 7830, 60, name);
        else near(loudest, 2 * FULL, 160, name);
        // The metal ones jump between fixed places of the sine, the hat between two levels.
        const levels = new Set(hit.slice(0, 40).map(value => Math.round(Math.abs(value) / 800)));
        if (name === 'cymbal') assert.deepEqual([...levels], [10]);
        if (name === 'hat') assert.deepEqual([...levels].sort(), [10, 3]);
        synthesizer.write(0xbd, 0x20);
        samples(synthesizer, 20000);
        assert.equal(peak(samples(synthesizer, 100)), 0, `${name} ends`);
        // Without the mode bit the drum bits do nothing.
        synthesizer.write(0xbd, bit);
        assert.equal(peak(samples(synthesizer, 100)), 0, name);
    }
    // The other six channels keep their notes.
    const synthesizer = kit();
    for (const [register, value] of [[0x23, 0x21], [0x40, 0x3f], [0x43, 0], [0x63, 0xf0], [0xa0, 0x98], [0xb0, 0x31]]) synthesizer.write(register, value);
    near(peak(samples(synthesizer, 1000)), FULL, 16, 'a note');
});

test('speech synthesis is counted, not played', () => {
    const synthesizer = new OPL2Synthesizer();
    synthesizer.write(0x08, 0x40);
    assert.equal(synthesizer.speechRequests, 0);
    synthesizer.write(0x08, 0x80);
    assert.equal(synthesizer.speechRequests, 1);
});
