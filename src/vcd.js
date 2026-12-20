// SPDX-License-Identifier: MPL-2.0
/**
 * IEEE-1364 Value Change Dump (VCD) streaming writer, clean-room parser, and
 * deterministic pin-stimulus playback engine (`VCD-01`).
 *
 * Supports 1-bit digital wires, multi-bit digital vectors, and IEEE-754 analog
 * `real` channels so captures open directly in GTKWave / PulseView and can be
 * replayed deterministically into simulated circuit nodes.
 */

const ID_MIN = 33; // '!'
const ID_MAX = 126; // '~'
const ID_BASE = ID_MAX - ID_MIN + 1; // 94 printable ASCII identifier chars

/** Encode a 0-based signal index as a compact IEEE-1364 VCD identifier. */
export function encodeVcdId (index) {
    let n = Math.max(0, Math.floor(index));
    let out = '';
    do {
        out = String.fromCharCode(ID_MIN + (n % ID_BASE)) + out;
        n = Math.floor(n / ID_BASE) - 1;
    } while (n >= 0);
    return out;
}

const TIMESCALE_NS = Object.freeze({
    s: 1e9,
    ms: 1e6,
    us: 1e3,
    ns: 1,
    ps: 1e-3,
    fs: 1e-6
});

/** Parse a VCD `$timescale` body (e.g. `"1ns"`, `"10 ps"`) into nanoseconds per tick. */
export function parseTimescaleNs (raw) {
    const match = String(raw || '').trim().match(/^(\d+)\s*(s|ms|us|ns|ps|fs)$/i);
    if (!match) throw new Error(`Invalid VCD timescale: ${JSON.stringify(raw)}`);
    const mult = Number(match[1]);
    const unit = match[2].toLowerCase();
    return mult * TIMESCALE_NS[unit];
}

function formatSignalValue (sig, value) {
    if (sig.type === 'real') {
        const num = Number(value);
        if (!Number.isFinite(num)) return `r0 ${sig.id}`;
        return `r${num.toPrecision(12).replace(/\.?0+(e|$)/i, '$1')} ${sig.id}`;
    }
    if (sig.width === 1) {
        if (value === 'x' || value === 'X' || value === 'z' || value === 'Z') {
            return `${String(value).toLowerCase()}${sig.id}`;
        }
        return `${value ? '1' : '0'}${sig.id}`;
    }
    if (typeof value === 'string' && /^[01xzXZ]+$/.test(value)) {
        return `b${value.toLowerCase()} ${sig.id}`;
    }
    const mask = (1n << BigInt(sig.width)) - 1n;
    const bits = (BigInt(Math.trunc(Number(value) || 0)) & mask).toString(2);
    return `b${bits} ${sig.id}`;
}

export class VcdWriter {
    /**
     * @param {{ timescale?: string, version?: string, date?: string, topScope?: string }} [options]
     */
    constructor (options = {}) {
        this.timescale = options.timescale || '1ns';
        this.timescaleNs = parseTimescaleNs(this.timescale);
        this.version = options.version || 'CrispWright cw-board VCD writer';
        this.date = options.date || '2026-01-01T00:00:00Z';
        this.topScope = options.topScope || 'bench';
        this._signals = [];
        this._byName = new Map();
        this._events = []; // [{ tick, id, encoded }]
        this._lastEncoded = new Map();
        this._lastTick = -1;
    }

    /**
     * Register a signal before (or alongside) recording transitions.
     * @param {string} name
     * @param {{ type?: 'wire'|'reg'|'real', width?: number, scope?: string }} [opts]
     */
    addSignal (name, opts = {}) {
        const key = `${opts.scope || this.topScope}.${name}`;
        if (this._byName.has(key)) return this._byName.get(key);
        const type = opts.type || 'wire';
        const width = type === 'real' ? 64 : Math.max(1, Math.floor(opts.width || 1));
        const sig = {
            id: encodeVcdId(this._signals.length),
            name,
            scope: opts.scope || this.topScope,
            type,
            width
        };
        this._signals.push(sig);
        this._byName.set(key, sig);
        this._byName.set(name, sig);
        return sig;
    }

    /**
     * Record a signal value at `timeNs` (monotonic non-decreasing).
     * Duplicate consecutive values for the same signal are suppressed.
     */
    record (nameOrId, timeNs, value) {
        const sig = this._byName.get(nameOrId) || this._signals.find(s => s.id === nameOrId);
        if (!sig) throw new Error(`Unknown VCD signal: ${nameOrId}`);
        const tick = Math.max(0, Math.round(timeNs / this.timescaleNs));
        if (tick < this._lastTick) {
            throw new Error(`Non-monotonic VCD timestamp: ${tick} < ${this._lastTick}`);
        }
        const encoded = formatSignalValue(sig, value);
        if (this._lastEncoded.get(sig.id) === encoded) return false;
        this._lastEncoded.set(sig.id, encoded);
        this._lastTick = tick;
        this._events.push({tick, id: sig.id, encoded});
        return true;
    }

    /** Render the complete IEEE-1364 VCD document. */
    toString () {
        const lines = [
            `$date\n  ${this.date}\n$end`,
            `$version\n  ${this.version}\n$end`,
            `$timescale ${this.timescale} $end`
        ];
        const byScope = new Map();
        for (const sig of this._signals) {
            if (!byScope.has(sig.scope)) byScope.set(sig.scope, []);
            byScope.get(sig.scope).push(sig);
        }
        for (const [scope, list] of byScope.entries()) {
            lines.push(`$scope module ${scope} $end`);
            for (const sig of list) {
                lines.push(`$var ${sig.type} ${sig.width} ${sig.id} ${sig.name} $end`);
            }
            lines.push('$upscope $end');
        }
        lines.push('$enddefinitions $end');

        let idx = 0;
        if (this._events.length && this._events[0].tick === 0) {
            lines.push('#0');
            lines.push('$dumpvars');
            while (idx < this._events.length && this._events[idx].tick === 0) {
                lines.push(this._events[idx++].encoded);
            }
            lines.push('$end');
        }

        let curTick = -1;
        for (; idx < this._events.length; idx++) {
            const ev = this._events[idx];
            if (ev.tick !== curTick) {
                curTick = ev.tick;
                lines.push(`#${curTick}`);
            }
            lines.push(ev.encoded);
        }
        return lines.join('\n') + '\n';
    }
}

/**
 * Clean-room IEEE-1364 VCD parser supporting `$timescale`, nested `$scope`,
 * `$var` (wire/reg/real), `$dumpvars`, `#timestamp`, scalar, `b` vector, and
 * `r` real value changes.
 */
export function parseVcd (text) {
    const src = String(text || '');
    const tokens = src.match(/\$[a-zA-Z_]+|\S+/g) || [];
    let timescaleNs = 1;
    const scopeStack = [];
    const signals = [];
    const byId = new Map();
    const samples = [];

    let i = 0;
    let inDefs = true;
    let curTick = 0;

    while (i < tokens.length) {
        const tok = tokens[i++];
        if (inDefs) {
            if (tok === '$timescale') {
                const parts = [];
                while (i < tokens.length && tokens[i] !== '$end') parts.push(tokens[i++]);
                if (tokens[i] === '$end') i++;
                timescaleNs = parseTimescaleNs(parts.join(' '));
            } else if (tok === '$scope') {
                // $scope <type> <identifier> $end
                i++; // type (module, task, etc.)
                const scopeName = tokens[i++] || 'top';
                while (i < tokens.length && tokens[i] !== '$end') i++;
                if (tokens[i] === '$end') i++;
                scopeStack.push(scopeName);
            } else if (tok === '$upscope') {
                while (i < tokens.length && tokens[i] !== '$end') i++;
                if (tokens[i] === '$end') i++;
                scopeStack.pop();
            } else if (tok === '$var') {
                const type = (tokens[i++] || 'wire').toLowerCase();
                const width = Math.max(1, Number(tokens[i++] || 1));
                const id = tokens[i++] || '';
                const name = tokens[i++] || '';
                while (i < tokens.length && tokens[i] !== '$end') i++;
                if (tokens[i] === '$end') i++;
                const sig = {
                    id,
                    name,
                    scope: scopeStack.join('.') || 'top',
                    type,
                    width
                };
                signals.push(sig);
                byId.set(id, sig);
            } else if (tok === '$enddefinitions') {
                while (i < tokens.length && tokens[i] !== '$end') i++;
                if (tokens[i] === '$end') i++;
                inDefs = false;
            } else if (tok.startsWith('$')) {
                while (i < tokens.length && tokens[i] !== '$end') i++;
                if (tokens[i] === '$end') i++;
            }
            continue;
        }

        if (tok === '$dumpvars' || tok === '$dumpon' || tok === '$dumpoff' || tok === '$end') {
            continue;
        }
        if (tok === '$comment') {
            while (i < tokens.length && tokens[i] !== '$end') i++;
            if (tokens[i] === '$end') i++;
            continue;
        }
        if (tok.startsWith('#')) {
            curTick = Number(tok.slice(1)) || 0;
            continue;
        }
        const first = tok[0];
        if (first === 'b' || first === 'B') {
            const bits = tok.slice(1).toLowerCase();
            const id = tokens[i++] || '';
            const sig = byId.get(id);
            if (!sig) continue;
            const value = /^[01]+$/.test(bits) ? parseInt(bits, 2) : bits;
            samples.push({timeNs: curTick * timescaleNs, id, name: sig.name, value, bits});
        } else if (first === 'r' || first === 'R') {
            const value = Number(tok.slice(1));
            const id = tokens[i++] || '';
            const sig = byId.get(id);
            if (!sig) continue;
            samples.push({timeNs: curTick * timescaleNs, id, name: sig.name, value});
        } else if (first === '0' || first === '1' || first === 'x' || first === 'X' || first === 'z' || first === 'Z') {
            const id = tok.slice(1);
            const sig = byId.get(id);
            if (!sig) continue;
            const ch = first.toLowerCase();
            const value = ch === '1' ? 1 : ch === '0' ? 0 : ch;
            samples.push({timeNs: curTick * timescaleNs, id, name: sig.name, value});
        }
    }

    return {timescaleNs, signals, samples};
}

/**
 * Deterministic VCD pin-stimulus player (`vcd_player`).
 * Evaluates parsed VCD channels at any simulation time `tNs` using binary
 * search over each channel's sorted transition timeline.
 */
export function createVcdPlayer (vcdInput, options = {}) {
    const parsed = typeof vcdInput === 'string' ? parseVcd(vcdInput) : vcdInput;
    const vHigh = options.vHigh ?? 5.0;
    const vLow = options.vLow ?? 0.0;
    const loop = Boolean(options.loop);

    const timelines = new Map();
    let durationNs = 0;
    for (const s of parsed.samples) {
        if (s.timeNs > durationNs) durationNs = s.timeNs;
        let list = timelines.get(s.name);
        if (!list) {
            list = [];
            timelines.set(s.name, list);
        }
        list.push({timeNs: s.timeNs, value: s.value});
    }

    function valueAt (signalName, tNs) {
        const list = timelines.get(signalName);
        if (!list || list.length === 0) return undefined;
        const effectiveT = loop && durationNs > 0 ? ((tNs % durationNs) + durationNs) % durationNs : tNs;
        let lo = 0;
        let hi = list.length - 1;
        let best = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (list[mid].timeNs <= effectiveT) {
                best = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        return best >= 0 ? list[best].value : undefined;
    }

    function voltageAt (signalName, tNs) {
        const sig = parsed.signals.find(s => s.name === signalName);
        const val = valueAt(signalName, tNs);
        if (val === undefined || val === 'z' || val === 'x') return null;
        if (sig && sig.type === 'real') return Number(val);
        return val ? vHigh : vLow;
    }

    return {
        signals: parsed.signals,
        timescaleNs: parsed.timescaleNs,
        durationNs,
        valueAt,
        voltageAt
    };
}
