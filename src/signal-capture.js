/**
 * ENG-04 signal capture: timestamped audio and video observations with a
 * declared source and rendering mode.
 *
 * Audio capture records sample chunks into a channel and can drive an
 * AudioBus in emulated-time slices, so a known tone measures the same period
 * regardless of slice size. Video capture records frame metadata (size,
 * active pixel count, active bounds, source, timestamps) and invalidates the
 * live frame when sync is lost. Channels report gaps and detach cleanly:
 * after disconnect no live samples or frames are replayed.
 *
 * `rendering: 'register'` means the samples/frames came from a chip model's
 * register renderer (AY38912.renderAudio, MC6845.videoFrame). Such a capture
 * is useful for the face widgets but cannot satisfy a wire-level measurement:
 * `measure(name, {requireWire: true})` refuses it by name. Wire/decoded
 * captures use `rendering: 'wire'` (or `'analog'`/`'decoded'`).
 *
 * @module
 */

const WIRE_RENDERINGS = new Set(['wire', 'analog', 'decoded']);

function requireChannel(capture, name, type = null) {
    const channel = capture.channel(name);
    if (!channel) throw new Error(`signal capture channel ${JSON.stringify(name)} does not exist`);
    if (type && channel.type !== type) throw new Error(`signal capture channel ${JSON.stringify(name)} is ${channel.type}, not ${type}`);
    return channel;
}

function frameBounds(rgba, width, height) {
    const background = [rgba[0], rgba[1], rgba[2], rgba[3]];
    let activePixels = 0;
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            const different = rgba[i] !== background[0] || rgba[i + 1] !== background[1] ||
                rgba[i + 2] !== background[2] || rgba[i + 3] !== background[3];
            if (!different || rgba[i + 3] === 0) continue;
            activePixels++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        }
    }
    return { activePixels, bounds: activePixels ? { x0: minX, y0: minY, x1: maxX, y1: maxY } : null };
}

export class SignalCapture {
    constructor({ clockHz = 1_000_000 } = {}) {
        this.clockHz = clockHz;
        this._channels = new Map();
    }

    attach({ name, type, source, rendering = 'wire', sampleRate = 48000 } = {}) {
        if (typeof name !== 'string' || !name) throw new Error('signal capture channel needs a name');
        if (type !== 'audio' && type !== 'video') throw new Error('signal capture type must be audio or video');
        if (typeof source !== 'string' || !source) throw new Error('signal capture channel needs a source');
        if (type === 'audio' && (!Number.isFinite(sampleRate) || sampleRate <= 0)) {
            throw new Error('audio capture needs a positive sample rate');
        }
        const channel = {
            name, type, source, rendering,
            sampleRate: type === 'audio' ? sampleRate : null,
            connected: true,
            tStartMs: null, tEndMs: null,
            gaps: [], chunks: [], frames: [],
            currentFrame: null, invalidatedFrames: 0, droppedSamples: 0,
        };
        this._channels.set(name, channel);
        return this;
    }

    channel(name) { return this._channels.get(name) || null; }

    /** Detach a source. Live frames and samples are cleared immediately. */
    disconnect(name) {
        const channel = this.channel(name);
        if (!channel) return false;
        channel.connected = false;
        channel.currentFrame = null;
        channel.chunks = [];
        channel.samples = [];
        channel.frames = [];
        return true;
    }

    /**
     * Record a contiguous audio chunk (or one with an explicit timestamp jump).
     * A positive jump in simulated time is recorded as a gap.
     */
    recordAudio(name, samples, { tMs = 0 } = {}) {
        const channel = requireChannel(this, name, 'audio');
        const data = samples instanceof Float32Array ? samples : Float32Array.from(samples || []);
        if (!channel.connected) { channel.droppedSamples += data.length; return false; }
        if (!Number.isFinite(tMs) || tMs < 0) throw new Error('audio capture timestamp must be non-negative milliseconds');
        if (!data.length) return true;
        if (channel.tEndMs != null) {
            const toleranceMs = 0.5 / channel.sampleRate * 1000;
            if (tMs > channel.tEndMs + toleranceMs) {
                channel.gaps.push({ startMs: channel.tEndMs, endMs: tMs, source: channel.source });
            } else if (tMs < channel.tEndMs - toleranceMs) {
                throw new Error('audio capture timestamps must not move backwards');
            }
        }
        const lengthMs = data.length * 1000 / channel.sampleRate;
        if (channel.tStartMs == null) channel.tStartMs = tMs;
        channel.tEndMs = tMs + lengthMs;
        channel.chunks.push({ tMs, endMs: channel.tEndMs, samples: Float32Array.from(data),
            source: channel.source, rendering: channel.rendering, sampleRate: channel.sampleRate });
        return true;
    }

    /** Copy of the live captured audio; empty once the channel is detached. */
    audioSamples(name) {
        const channel = requireChannel(this, name, 'audio');
        if (!channel.connected) return new Float32Array(0);
        let total = 0;
        for (const chunk of channel.chunks) total += chunk.samples.length;
        const out = new Float32Array(total);
        let at = 0;
        for (const chunk of channel.chunks) { out.set(chunk.samples, at); at += chunk.samples.length; }
        return out;
    }

    /**
     * Record one video frame. A `signal:false` or malformed frame invalidates
     * the live frame so a stale earlier frame cannot be replayed.
     */
    recordFrame(name, frame, { tMs = 0 } = {}) {
        const channel = requireChannel(this, name, 'video');
        if (!channel.connected) return false;
        if (!Number.isFinite(tMs) || tMs < 0) throw new Error('video capture timestamp must be non-negative milliseconds');
        const rgba = frame && frame.rgba;
        const width = frame && frame.width;
        const height = frame && frame.height;
        const valid = frame && frame.signal !== false && Number.isInteger(width) && Number.isInteger(height) &&
            width > 0 && height > 0 && (rgba instanceof Uint8ClampedArray || rgba instanceof Uint8Array) &&
            rgba.length === width * height * 4;
        channel.tEndMs = tMs;
        if (channel.tStartMs == null) channel.tStartMs = tMs;
        if (!valid) {
            channel.currentFrame = null;
            channel.invalidatedFrames++;
            return false;
        }
        const { activePixels, bounds } = frameBounds(rgba, width, height);
        const snapshot = {
            width, height, frame: frame.frame ?? null, mode: frame.mode ?? null,
            fontMissing: frame.fontMissing === true, source: channel.source, rendering: channel.rendering,
            tMs, activePixels, bounds, sync: true,
        };
        channel.currentFrame = snapshot;
        channel.frames.push(snapshot);
        return true;
    }

    /** Latest valid frame, or null after loss of sync / disconnect. */
    latestFrame(name) {
        const channel = requireChannel(this, name, 'video');
        return channel.connected ? channel.currentFrame : null;
    }

    metadata(name) {
        if (name == null) return Object.fromEntries([...this._channels.keys()].map((key) => [key, this.metadata(key)]));
        const channel = requireChannel(this, name);
        return {
            name: channel.name, type: channel.type, source: channel.source, rendering: channel.rendering,
            connected: channel.connected, sampleRate: channel.sampleRate,
            tStartMs: channel.tStartMs, tEndMs: channel.tEndMs,
            gaps: channel.gaps.map((gap) => ({ ...gap })), gapCount: channel.gaps.length,
            chunks: channel.chunks.length, frames: channel.frames.length,
            invalidatedFrames: channel.invalidatedFrames, droppedSamples: channel.droppedSamples,
            activePixels: channel.currentFrame?.activePixels ?? null,
            bounds: channel.currentFrame?.bounds ?? null,
            width: channel.currentFrame?.width ?? null, height: channel.currentFrame?.height ?? null,
        };
    }

    /** A live measurement, optionally requiring a non-register wire source. */
    measure(name, { requireWire = false } = {}) {
        const channel = this.channel(name);
        if (!channel) return { ok: false, code: 'missing-channel', reason: `no capture channel named ${name}` };
        if (!channel.connected) {
            return { ok: false, code: 'disconnected', reason: `${name} is disconnected; no live ${channel.type} output` };
        }
        if (requireWire && !WIRE_RENDERINGS.has(channel.rendering)) {
            return { ok: false, code: 'register-rendered',
                reason: `${name} is a register-rendered ${channel.type} capture (${channel.source}); a wire-level measurement requires a decoded wire or analogue signal` };
        }
        if (channel.type === 'audio') {
            return { ok: true, type: 'audio', name, source: channel.source, rendering: channel.rendering,
                sampleRate: channel.sampleRate, tStartMs: channel.tStartMs, tEndMs: channel.tEndMs,
                gaps: channel.gaps.map((gap) => ({ ...gap })), samples: this.audioSamples(name) };
        }
        const frame = this.latestFrame(name);
        if (!frame) {
            return { ok: false, code: 'no-frame', reason: `${name} has no valid synchronized frame` };
        }
        return { ok: true, type: 'video', name, ...frame };
    }
}

/**
 * Drive an AudioBus in emulated-time slices and record each drained slice as a
 * timestamped capture chunk. Returns the captured samples.
 */
export function captureAudioBus(capture, name, bus, { durationMs = 100, sliceMs = 10,
    source = 'audio-bus', rendering = 'register' } = {}) {
    if (!(bus && typeof bus.advance === 'function' && typeof bus.read === 'function')) {
        throw new Error('captureAudioBus needs an AudioBus-like object');
    }
    if (!(durationMs > 0) || !(sliceMs > 0)) throw new Error('capture window and slice must be positive');
    capture.attach({ name, type: 'audio', source, rendering, sampleRate: bus.sampleRate });
    bus.advance(0);
    let tMs = 0;
    while (tMs < durationMs - 1e-9) {
        const next = Math.min(durationMs, tMs + sliceMs);
        bus.advance(next);
        const frames = Math.max(1, Math.round(bus.sampleRate * (next - tMs) / 1000));
        const dest = new Float32Array(frames);
        bus.read(dest, frames);
        capture.recordAudio(name, dest, { tMs });
        tMs = next;
    }
    return capture.audioSamples(name);
}

export default SignalCapture;
