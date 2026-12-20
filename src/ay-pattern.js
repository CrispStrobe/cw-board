/**
 * Four-bar AY-3-8912 pattern sequencer for the W65C02 music workstation.
 *
 * The tracker stores note names per step and voice, converts them to the AY's
 * 12-bit tone periods for a chosen chip clock, and can render a deterministic
 * audio trace one step at a time. A step boundary restarts the AY counters so a
 * one-note edit changes only that step's trace; the model itself is pure and
 * serialises to JSON for reopening with edits and tempo intact.
 *
 * @module
 */
import { AY38912 } from './ay-3-8912.js';

const SEMITONES = Object.freeze({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 });
const NOTE_RE = /^([A-Ga-g])([#b]?)(-?)(\d)$/;
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Canonical tracker spelling: `C-4`, `C#4`, `A-4`. */
export function normalizeNote(note) {
    if (note === null || note === undefined || note === '' || note === '---') return null;
    const match = NOTE_RE.exec(String(note).trim());
    if (!match) throw new Error(`unknown note ${JSON.stringify(note)} — use C-4, C#4, A-4 or ---`);
    const [, letter, accidental, , octave] = match;
    const base = SEMITONES[letter.toUpperCase()];
    const semitone = accidental === '#' ? base + 1 : accidental === 'b' ? base - 1 : base;
    const midi = (Number(octave) + 1) * 12 + semitone;
    if (midi < 0 || midi > 127) throw new Error(`note out of range: ${note}`);
    const name = NOTE_NAMES[((semitone % 12) + 12) % 12];
    const oct = Number(octave) + (semitone < 0 ? -1 : semitone >= 12 ? 1 : 0);
    return `${name}${name.length === 1 ? '-' : ''}${oct}`;
}

export function noteToMidi(note) {
    const normalized = normalizeNote(note);
    if (!normalized) return null;
    const letter = normalized[0];
    const sharp = normalized[1] === '#';
    const octave = Number(normalized.slice(sharp ? 3 : 2));
    return (octave + 1) * 12 + SEMITONES[letter] + (sharp ? 1 : 0);
}

export function noteToFrequency(note) {
    const midi = noteToMidi(note);
    return midi === null ? null : 440 * (2 ** ((midi - 69) / 12));
}

export function noteToPeriod(note, clockHz = 1_000_000) {
    const hz = noteToFrequency(note);
    if (hz === null) return null;
    return Math.max(1, Math.min(4095, Math.round(clockHz / (32 * hz))));
}

export class AyPattern {
    constructor({ bars = 4, stepsPerBar = 16, tempo = 120, voices = 3, steps = null } = {}) {
        if (!Number.isInteger(bars) || bars < 1 || bars > 16) throw new Error('bars must be 1..16');
        if (!Number.isInteger(stepsPerBar) || stepsPerBar < 1 || stepsPerBar > 64) {
            throw new Error('stepsPerBar must be 1..64');
        }
        if (!Number.isInteger(voices) || voices < 1 || voices > 3) throw new Error('voices must be 1..3');
        this.bars = bars;
        this.stepsPerBar = stepsPerBar;
        this.voices = voices;
        this.tempo = 120;
        this.setTempo(tempo);
        const count = this.stepCount;
        this.steps = Array.from({ length: count }, () => Array(voices).fill(null));
        if (steps) {
            if (!Array.isArray(steps) || steps.length !== count) throw new Error('pattern steps do not match bars × stepsPerBar');
            for (let i = 0; i < count; i++) {
                if (!Array.isArray(steps[i]) || steps[i].length !== voices) throw new Error(`row ${i} does not match voice count`);
                for (let v = 0; v < voices; v++) this.steps[i][v] = normalizeNote(steps[i][v]);
            }
        }
    }

    get stepCount() { return this.bars * this.stepsPerBar; }

    setTempo(bpm) {
        const n = Number(bpm);
        if (!Number.isFinite(n) || n < 30 || n > 300) throw new Error('tempo must be 30..300 BPM');
        this.tempo = Math.round(n);
        return this;
    }

    setNote(step, voice, note) {
        if (!Number.isInteger(step) || step < 0 || step >= this.stepCount) throw new Error('step out of range');
        if (!Number.isInteger(voice) || voice < 0 || voice >= this.voices) throw new Error('voice out of range');
        this.steps[step][voice] = normalizeNote(note);
        return this;
    }

    getNote(step, voice) {
        return this.steps?.[step]?.[voice] ?? null;
    }

    /** Score/tracker rows in playback order, with bar and beat positions. */
    scoreRows() {
        return this.steps.map((notes, index) => ({
            index,
            bar: Math.floor(index / this.stepsPerBar) + 1,
            stepInBar: index % this.stepsPerBar,
            beat: (index % this.stepsPerBar) / 4 + 1,
            notes: [...notes],
            text: notes.map((note) => note || '---').join(' '),
        }));
    }

    toJSON() {
        return { version: 1, bars: this.bars, stepsPerBar: this.stepsPerBar,
            tempo: this.tempo, voices: this.voices, steps: this.steps.map((row) => [...row]) };
    }

    static fromJSON(data) {
        if (!data || data.version !== 1) throw new Error('unsupported AY pattern format');
        return new AyPattern({ bars: data.bars, stepsPerBar: data.stepsPerBar,
            tempo: data.tempo, voices: data.voices, steps: data.steps });
    }

    /** Write one step's notes into an AY-3-8912 register file. */
    applyStep(ay, step, clockHz = 1_000_000) {
        if (!ay || typeof ay.select !== 'function' || typeof ay.write !== 'function') {
            throw new Error('applyStep needs an AY-3-8912');
        }
        if (!Number.isInteger(step) || step < 0 || step >= this.stepCount) throw new Error('step out of range');
        const notes = this.steps[step];
        // Tone enabled on all three channels, noise disabled.
        ay.select(7); ay.write(0x38);
        const tones = [];
        for (let voice = 0; voice < 3; voice++) {
            const note = notes[voice] ?? null;
            const period = note ? noteToPeriod(note, clockHz) : 0;
            ay.select(voice * 2); ay.write(period & 0xff);
            ay.select(voice * 2 + 1); ay.write((period >> 8) & 0x0f);
            ay.select(8 + voice); ay.write(note ? 15 : 0);
        }
        for (const tone of ay.audioTone()) tones.push({ hz: tone.hz, on: tone.on, vol: tone.vol });
        return { notes: [...notes], tones };
    }

    /**
     * Render the pattern to one Float32Array. Each step starts with a fresh AY
     * state so a single edited note changes only that step's samples; the
     * returned step table carries sample offsets, notes and tone metadata.
     */
    renderAudio({ clockHz = 1_000_000, sampleRate = 48000 } = {}) {
        const stepMs = 60_000 / this.tempo / 4; // 16th notes, 4/4
        const samplesPerStep = Math.max(1, Math.round(sampleRate * stepMs / 1000));
        const cyclesPerStep = Math.max(1, Math.round(clockHz * stepMs / 1000));
        const samples = new Float32Array(samplesPerStep * this.stepCount);
        const steps = [];
        for (let index = 0; index < this.stepCount; index++) {
            const ay = new AY38912({ clockHz });
            const meta = this.applyStep(ay, index, clockHz);
            ay.prepareAudio(sampleRate);
            ay.advance(cyclesPerStep);
            const buf = new Float32Array(samplesPerStep);
            const got = ay.renderAudio(buf, samplesPerStep, sampleRate);
            samples.set(buf, index * samplesPerStep);
            steps.push({
                index, bar: Math.floor(index / this.stepsPerBar) + 1,
                startSample: index * samplesPerStep,
                sampleCount: samplesPerStep,
                rendered: got,
                ...meta,
            });
        }
        return { sampleRate, clockHz, tempo: this.tempo, stepMs,
            stepSamples: samplesPerStep, samples, steps };
    }
}

export default AyPattern;
