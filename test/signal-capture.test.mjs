import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SignalCapture, captureAudioBus } from '../src/signal-capture.js';
import { AudioBus } from '../src/audio-bus.js';
import { MC6845 } from '../src/mc6845.js';
import { freqFromCrossings } from './audio-analysis.mjs';

function toneSource(hz = 440, sampleRate = 48000) {
    let phase = 0;
    return {
        prepareAudio() { phase = 0; },
        renderAudio(dest, frames) {
            for (let i = 0; i < frames; i++) {
                dest[i] = 0.5 * Math.sin(2 * Math.PI * hz * (phase + i) / sampleRate);
            }
            phase += frames;
            return frames;
        },
    };
}

function toneCapture(sliceMs) {
    const capture = new SignalCapture();
    const bus = new AudioBus({ sampleRate: 48000 });
    bus.addSource(toneSource(440, 48000));
    captureAudioBus(capture, 'tone', bus, { durationMs: 100, sliceMs, source: 'test-tone', rendering: 'wire' });
    return capture;
}

test('ENG-04: a known tone reproduces its period across slice sizes and reports source/time', () => {
    const captures = [5, 10, 20].map(toneCapture);
    for (const capture of captures) {
        const samples = capture.audioSamples('tone');
        assert.equal(samples.length, 4800);
        const hz = freqFromCrossings(samples, 48000);
        assert.ok(Math.abs(hz - 440) < 4, `expected ~440 Hz, measured ${hz}`);
        const meta = capture.metadata('tone');
        assert.equal(meta.source, 'test-tone');
        assert.equal(meta.sampleRate, 48000);
        assert.equal(meta.rendering, 'wire');
        assert.equal(meta.tStartMs, 0);
        assert.ok(Math.abs(meta.tEndMs - 100) < 0.01);
        assert.equal(meta.gapCount, 0);
        assert.equal(meta.connected, true);
        assert.equal(capture.measure('tone').ok, true);
        assert.equal(capture.measure('tone', {requireWire: true}).ok, true);
    }
    assert.deepEqual(captures.map((c) => c.audioSamples('tone').length), [4800, 4800, 4800]);
});

test('ENG-04: a known raster reports frame bounds, active pixels and timestamps across slice sizes', () => {
    function captureRaster(sliceMs) {
        const charset = new Uint8Array(256 * 8);
        for (let row = 0; row < 8; row++) charset[8 + row] = 0x18; // char 1: two middle columns
        const crtc = new MC6845({ charset, vramSize: 256 });
        const wr = (reg, val) => { crtc.write(0, reg); crtc.write(1, val); };
        wr(1, 4); wr(6, 2); wr(9, 7); wr(10, 0x20);
        crtc.vram[0] = 1; crtc.vram[1] = 1;
        const frame = crtc.videoFrame();
        assert.equal(frame.width, 32);
        assert.equal(frame.height, 16);
        const capture = new SignalCapture();
        capture.attach({ name: 'crtc', type: 'video', source: 'crtc1', rendering: 'register' });
        for (let tMs = 0; tMs <= 40; tMs += sliceMs) capture.recordFrame('crtc', frame, { tMs });
        return capture;
    }
    const captures = [4, 8, 20].map(captureRaster);
    const metas = captures.map((capture) => capture.metadata('crtc'));
    for (const meta of metas) {
        assert.equal(meta.width, 32);
        assert.equal(meta.height, 16);
        assert.equal(meta.activePixels, 32, 'two 8x8 glyph cells with two lit columns each');
        assert.deepEqual(meta.bounds, { x0: 3, y0: 0, x1: 12, y1: 7 });
        assert.equal(meta.source, 'crtc1');
        assert.equal(meta.rendering, 'register');
        assert.equal(meta.frames, meta.frames);
        assert.ok(meta.tEndMs === 40);
    }
    assert.equal(new Set(metas.map((m) => `${m.activePixels}|${JSON.stringify(m.bounds)}`)).size, 1);
});

test('ENG-04: loss of sync invalidates the live frame and disconnect cannot replay stale output', () => {
    const capture = new SignalCapture({ clockHz: 1_000_000 });
    capture.attach({ name: 'v', type: 'video', source: 'vdp1', rendering: 'register' });
    const rgba = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < rgba.length; i += 4) { rgba[i] = 1; rgba[i + 1] = 2; rgba[i + 2] = 3; rgba[i + 3] = 255; }
    rgba[0] = 0; rgba[1] = 0; rgba[2] = 0;
    const frame = { width: 4, height: 4, rgba, frame: 1, signal: true };
    assert.equal(capture.recordFrame('v', frame, { tMs: 10 }), true);
    assert.ok(capture.latestFrame('v'));
    assert.equal(capture.recordFrame('v', { ...frame, frame: 2, signal: false }, { tMs: 20 }), false);
    assert.equal(capture.latestFrame('v'), null, 'loss of sync invalidates the frame');
    assert.equal(capture.measure('v').code, 'no-frame');
    assert.equal(capture.metadata('v').invalidatedFrames, 1);
    assert.equal(capture.recordFrame('v', { ...frame, frame: 3 }, { tMs: 30 }), true);
    assert.equal(capture.latestFrame('v').frame, 3);
    assert.equal(capture.disconnect('v'), true);
    assert.equal(capture.latestFrame('v'), null, 'disconnected video cannot replay its last frame');
    assert.equal(capture.measure('v').code, 'disconnected');

    capture.attach({ name: 'a', type: 'audio', source: 'ay1', rendering: 'wire', sampleRate: 48000 });
    capture.recordAudio('a', new Float32Array([0.1, 0.2, 0.3]), { tMs: 0 });
    assert.equal(capture.audioSamples('a').length, 3);
    capture.disconnect('a');
    assert.equal(capture.audioSamples('a').length, 0, 'disconnected audio is silenced');
    assert.equal(capture.recordAudio('a', new Float32Array([0.9]), { tMs: 10 }), false);
    assert.equal(capture.measure('a').code, 'disconnected');
});

test('ENG-04: register-rendered capture cannot satisfy a wire-level measurement; gaps are reported', () => {
    const capture = new SignalCapture();
    capture.attach({ name: 'reg', type: 'audio', source: 'ay1', rendering: 'register', sampleRate: 48000 });
    capture.recordAudio('reg', new Float32Array(480), { tMs: 0 });
    capture.recordAudio('reg', new Float32Array(480), { tMs: 20 }); // 10 ms gap
    assert.equal(capture.metadata('reg').gapCount, 1);
    assert.deepEqual(capture.metadata('reg').gaps[0], { startMs: 10, endMs: 20, source: 'ay1' });
    assert.equal(capture.measure('reg').ok, true);
    const refused = capture.measure('reg', { requireWire: true });
    assert.equal(refused.ok, false);
    assert.equal(refused.code, 'register-rendered');
    assert.match(refused.reason, /wire-level measurement/);

    const rgba = new Uint8ClampedArray(2 * 2 * 4);
    rgba.fill(255);
    capture.attach({ name: 'regv', type: 'video', source: 'vdp1', rendering: 'register' });
    capture.recordFrame('regv', { width: 2, height: 2, rgba, frame: 1 }, { tMs: 0 });
    assert.equal(capture.measure('regv', { requireWire: true }).code, 'register-rendered');
    capture.attach({ name: 'wirev', type: 'video', source: 'probe1', rendering: 'wire' });
    capture.recordFrame('wirev', { width: 2, height: 2, rgba, frame: 1 }, { tMs: 0 });
    assert.equal(capture.measure('wirev', { requireWire: true }).ok, true);
});
