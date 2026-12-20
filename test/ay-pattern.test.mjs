import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AyPattern, noteToPeriod, normalizeNote } from '../src/ay-pattern.js';

test('normalizes tracker notes and computes AY periods', () => {
    assert.equal(normalizeNote('a4'), 'A-4');
    assert.equal(normalizeNote('c#5'), 'C#5');
    assert.equal(normalizeNote('---'), null);
    assert.equal(noteToPeriod('A-4', 1_000_000), 71);
    assert.ok(Math.abs(noteToPeriod('E-4', 1_000_000) - 95) <= 1);
    assert.throws(() => normalizeNote('H4'), /unknown note/);
});

test('four-bar pattern edits one tracker cell and reopens with edit and tempo', () => {
    const p = new AyPattern();
    assert.equal(p.bars, 4);
    assert.equal(p.stepCount, 64);
    assert.equal(p.scoreRows().length, 64);
    assert.equal(p.scoreRows()[0].bar, 1);
    assert.equal(p.scoreRows()[63].bar, 4);
    p.setNote(5, 0, 'E-4');
    p.setNote(10, 1, 'G-4');
    p.setTempo(140);
    const reopened = AyPattern.fromJSON(JSON.parse(JSON.stringify(p.toJSON())));
    assert.equal(reopened.tempo, 140);
    assert.equal(reopened.getNote(5, 0), 'E-4');
    assert.equal(reopened.getNote(10, 1), 'G-4');
    assert.equal(reopened.getNote(0, 0), p.getNote(0, 0));
    assert.equal(reopened.scoreRows()[5].text.split(' ')[0], 'E-4');
    assert.throws(() => p.setNote(64, 0, 'C-4'), /step out of range/);
    assert.throws(() => p.setNote(0, 3, 'C-4'), /voice out of range/);
    assert.throws(() => p.setTempo(1000), /tempo must be 30..300/);
});

test('editing one note changes only that step in display and audio trace', () => {
    const base = new AyPattern();
    base.setNote(5, 0, 'C-4');
    const edited = AyPattern.fromJSON(base.toJSON());
    edited.setNote(5, 0, 'E-4');
    const a = base.renderAudio({ sampleRate: 8000, clockHz: 1_000_000 });
    const b = edited.renderAudio({ sampleRate: 8000, clockHz: 1_000_000 });
    assert.equal(a.steps.length, 64);
    assert.notDeepEqual(a.steps[5].notes, b.steps[5].notes);
    assert.match(base.scoreRows()[5].text, /^C-4/);
    assert.match(edited.scoreRows()[5].text, /^E-4/);
    for (let i = 0; i < 64; i++) {
        const sa = a.samples.subarray(a.steps[i].startSample, a.steps[i].startSample + a.steps[i].sampleCount);
        const sb = b.samples.subarray(b.steps[i].startSample, b.steps[i].startSample + b.steps[i].sampleCount);
        if (i === 5) {
            assert.notDeepEqual(sa, sb, 'edited step audio differs');
            assert.notEqual(a.steps[i].tones[0].hz, b.steps[i].tones[0].hz);
        } else {
            assert.deepEqual(sa, sb, `untouched step ${i} audio is identical`);
            assert.deepEqual(a.steps[i].tones, b.steps[i].tones);
        }
    }
    const fast = base; fast.setTempo(240);
    const c = fast.renderAudio({ sampleRate: 8000, clockHz: 1_000_000 });
    const d = edited; d.setTempo(240);
    const e = d.renderAudio({ sampleRate: 8000, clockHz: 1_000_000 });
    assert.ok(e.samples.length < a.samples.length, 'tempo change shortens the timeline');
    assert.equal(c.sampleRate, e.sampleRate);
});
