// SPDX-License-Identifier: MIT
//
// Address-decode extractors for the classic CPU trainers: Intel 8085, RCA
// CDP1802 COSMAC ELF and Motorola MC6809. They share the 6502 extractor's
// method (union-find nets, combinational glue evaluation over all 65536
// addresses, explicit refusals for contention and floating selects) but keep
// each family's terminal names and config shape.
//
// The 8085 treats AD0-AD7 as the multiplexed low-address byte and follows an
// external 74HC373 latch (LE high during the address phase) to the memory
// address bus. The CDP1802 ELF is a 256-byte RAM page addressed by MA0-MA7.
// The MC6809 uses a straight A0-A15 bus and the shared MC6850/MC6821 selects.

const MEMORY_SELECT = {
    62256: { kind: 'ram', low: ['csb'] },
    '28c256': { kind: 'rom', low: ['ceb'] },
};

const BUS_CHIP_SELECT = {
    mc6850: { kind: 'acia6850', label: 'MC6850', high: ['cs0', 'cs1'], low: ['cs2b'],
        rs: [['rs', 0]] },
    mc6821: { kind: 'pia', label: 'MC6821', high: ['cs0', 'cs1'], low: ['cs2b'],
        rs: [['rs0', 0], ['rs1', 1]] },
};

const hx = (n) => '$' + n.toString(16).toUpperCase().padStart(4, '0');

function key (id, t) {
    return `${id}.${String(t).toLowerCase()}`;
}

function buildNets (wires) {
    const parent = new Map();
    const find = (k) => {
        let r = k;
        while (parent.has(r) && parent.get(r) !== r) r = parent.get(r);
        parent.set(k, r);
        return r;
    };
    const union = (a, b) => {
        const ra = find(a);
        const rb = find(b);
        if (ra !== rb) parent.set(ra, rb);
    };
    for (const w of wires) {
        const from = typeof w.from === 'string' ? w.from : w.from?.part;
        const fromTerm = w.fromTerminal ?? w.from?.terminal;
        const to = typeof w.to === 'string' ? w.to : w.to?.part;
        const toTerm = w.toTerminal ?? w.to?.terminal;
        if (typeof from !== 'string' || typeof fromTerm !== 'string') continue;
        if (typeof to !== 'string' || typeof toTerm !== 'string') continue;
        union(key(from, fromTerm), key(to, toTerm));
    }
    return { find, key };
}

function buildDrivers (parts, addrNets, addrWidth, find, key, reasons, memoryPins = []) {
    const netDriver = new Map();
    const setDriver = (net, d, what) => {
        const prev = netDriver.get(net);
        if (prev && (prev.type !== d.type || prev.bit !== d.bit || prev.gate !== d.gate ||
            prev.a !== d.a || prev.b !== d.b || prev.value !== d.value)) {
            reasons.push(`net has two drivers (${prev.what} and ${what}) — that is a short, not a decode`);
            return;
        }
        netDriver.set(net, { ...d, what });
    };
    for (let bit = 0; bit < addrWidth; bit++) {
        setDriver(addrNets[bit], { type: 'addr', bit }, `address bit A${bit}`);
    }
    for (const {net, name} of memoryPins) setDriver(net, {type: 'const', value: 0}, name);
    for (const p of parts) {
        if (p.kind === 'vcc') setDriver(find(key(p.id, 'vcc')), { type: 'const', value: 1 }, p.id);
        if (p.kind === 'gnd') setDriver(find(key(p.id, 'gnd')), { type: 'const', value: 0 }, p.id);
        if (p.kind === '74hc00' || p.kind === '74hc132' || p.kind === '74hc08' ||
            p.kind === '74hc32' || p.kind === '74ls32' || p.kind === '74ls08') {
            const kind = p.kind === '74hc32' || p.kind === '74ls32' ? 'or'
                : p.kind === '74hc08' || p.kind === '74ls08' ? 'and' : 'nand';
            const count = p.kind === '74hc32' || p.kind === '74hc08' || p.kind === '74ls32' ||
                p.kind === '74ls08' ? 4 : 4;
            for (let g = 1; g <= count; g++) {
                setDriver(find(key(p.id, `${g}y`)), {
                    type: kind, gate: `${p.id}.${g}`,
                    a: find(key(p.id, `${g}a`)), b: find(key(p.id, `${g}b`)),
                }, `${p.id}.${g}y`);
            }
        }
        if (p.kind === '74hc04' || p.kind === '74ls04') {
            for (let g = 1; g <= 6; g++) {
                setDriver(find(key(p.id, `${g}y`)), {
                    type: 'not', gate: `${p.id}.${g}`, a: find(key(p.id, `${g}a`)),
                }, `${p.id}.${g}y`);
            }
        }
    }
    return netDriver;
}

function makeEvaluator (netDriver, memo) {
    const evalNet = (net, depth = 0, addr = 0) => {
        if (depth > 32) throw new Error('combinational loop in the glue network');
        if (memo.current.has(net)) return memo.current.get(net);
        const d = netDriver.get(net);
        let v;
        if (!d) v = null;
        else if (d.type === 'addr') v = (addr >> d.bit) & 1;
        else if (d.type === 'const') v = d.value;
        else if (d.type === 'buf') v = evalNet(d.a, depth + 1, addr);
        else if (d.type === 'not') {
            const a = evalNet(d.a, depth + 1, addr);
            v = a === null ? null : 1 - a;
        } else {
            const a = evalNet(d.a, depth + 1, addr);
            const b = evalNet(d.b, depth + 1, addr);
            if (a === null || b === null) v = null;
            else if (d.type === 'nand') v = 1 - (a & b);
            else if (d.type === 'and') v = a & b;
            else v = a | b;
        }
        memo.current.set(net, v);
        return v;
    };
    return evalNet;
}

function classifySelectors (parts, netDriver, addrNets, find, key, reasons) {
    const memory = [];
    const chips = [];
    for (const p of parts) {
        const memSpec = MEMORY_SELECT[p.kind];
        const chipSpec = BUS_CHIP_SELECT[p.kind];
        if (!memSpec && !chipSpec) continue;
        const spec = memSpec || chipSpec;
        const pins = [];
        for (const t of spec.high || []) pins.push({ net: find(key(p.id, t)), want: 1, t });
        for (const t of spec.low || []) pins.push({ net: find(key(p.id, t)), want: 0, t });
        for (const pin of pins) {
            if (!netDriver.has(pin.net)) {
                reasons.push(`${p.id}.${pin.t} is undriven — a floating chip select is not a decode`);
            }
        }
        if (chipSpec) {
            for (const [rsPin, bit] of chipSpec.rs) {
                const rsNet = find(key(p.id, rsPin));
                const driver = netDriver.get(rsNet);
                if (!driver || driver.type !== 'addr' || driver.bit !== bit) {
                    reasons.push(`${p.id}.${rsPin} must ride A${bit} straight — the register-select decode is not inferred`);
                }
            }
        }
        const entry = {
            part: p, kind: spec.kind, label: memSpec ? memSpec.kind.toUpperCase() : chipSpec.label,
            pins, selected: new Uint8Array(65536),
        };
        (memSpec ? memory : chips).push(entry);
    }
    return { memory, chips };
}

function sweep (memory, chips, evalNet, memo, reasons) {
    for (let addr = 0; addr < 65536; addr++) {
        memo.current = new Map();
        for (const c of [...memory, ...chips]) {
            let on = 1;
            for (const pin of c.pins) {
                if (evalNet(pin.net, 0, addr) !== pin.want) { on = 0; break; }
            }
            c.selected[addr] = on;
        }
    }
    for (let addr = 0; addr < 65536; addr++) {
        const on = [...memory, ...chips].filter((c) => c.selected[addr]);
        if (on.length > 1) {
            reasons.push(`bus contention at ${hx(addr)}: ${on.map((c) => c.part.id).join(' and ')} are both selected — the decode must make them exclusive`);
            return false;
        }
    }
    return true;
}

function contiguousRange (selected, id, reasons) {
    let lo = -1;
    let hi = -1;
    let count = 0;
    for (let a = 0; a < 65536; a++) {
        if (selected[a]) {
            if (lo < 0) lo = a;
            hi = a;
            count++;
        }
    }
    if (lo < 0) {
        reasons.push(`${id} is never selected — check its chip-select wiring`);
        return null;
    }
    if (count !== hi - lo + 1) {
        reasons.push(`${id} is selected over a non-contiguous range — the machine model wants one window per chip`);
        return null;
    }
    return { lo, hi };
}

/**
 * Intel 8085 trainer extraction. AD0-AD7 feed an external 74HC373 address
 * latch; A8-A15 ride directly. RAM/ROM windows and optional 74HC374/74HC244
 * I/O buffers come from the drawn decode.
 */
export function extractI8085Machine (circuit) {
    const parts = circuit.parts || [];
    const reasons = [];
    const notes = [];
    const { find, key } = buildNets(circuit.wires || []);
    const cpu = parts.find((p) => p.kind === 'i8085');
    if (!cpu) return { ok: false, notes, reasons: ['no 8085 on the board'] };

    const latches = parts.filter((p) => p.kind === '74hc373' || p.kind === '74ls373');
    let latch = null;
    for (const candidate of latches) {
        let ok = true;
        for (let bit = 0; bit < 8; bit++) {
            if (find(key(candidate.id, `d${bit}`)) !== find(key(cpu.id, `ad${bit}`))) {
                ok = false;
                break;
            }
        }
        if (ok) { latch = candidate; break; }
    }
    if (!latch && latches.length === 0) {
        reasons.push('8085 needs an external 74HC373 address latch on AD0-AD7 — without it the multiplexed low address has no source');
        return { ok: false, notes, reasons };
    }
    if (!latch) {
        reasons.push('74HC373 latch inputs d0-d7 do not ride the 8085 AD0-AD7 pins — the latch cannot capture the low address byte');
        return { ok: false, notes, reasons };
    }

    if (find(key(cpu.id, 'ale')) !== find(key(latch.id, 'le'))) {
        return {ok: false, notes, reasons: ['8085 ALE must reach ' + latch.id + '.le to capture the low address']};
    }

    const latchNets = [];
    const cpuLowNets = [];
    for (let bit = 0; bit < 8; bit++) {
        cpuLowNets.push(find(key(cpu.id, `ad${bit}`)));
        latchNets.push(find(key(latch.id, `q${bit}`)));
    }
    const highNets = [];
    for (let bit = 8; bit < 16; bit++) highNets.push(find(key(cpu.id, `a${bit}`)));

    // Low-address drivers: CPU AD pins drive the latch D inputs (addr bit),
    // and the latch Q output follows D (transparent during the address phase).
    // The sweep describes memory cycles, whose IO/M is low.
    const netDriver = buildDrivers(parts, [...cpuLowNets, ...highNets], 16, find, key, reasons,
        [{net: find(key(cpu.id, 'iom')), name: '8085 IO/M on memory cycles'}]);
    const latchEnable = netDriver.get(find(key(latch.id, 'oeb')));
    if (latchEnable?.type !== 'const' || latchEnable.value !== 0) {
        reasons.push(latch.id + '.oeb must be held low to drive the memory address bus');
    }
    for (let bit = 0; bit < 8; bit++) {
        const net = latchNets[bit];
        const prev = netDriver.get(net);
        const d = { type: 'buf', a: cpuLowNets[bit], what: `${latch.id}.q${bit}` };
        if (prev && (prev.type !== d.type || prev.a !== d.a)) {
            reasons.push(`net has two drivers (${prev.what} and ${d.what}) — that is a short, not a decode`);
            continue;
        }
        netDriver.set(net, d);
    }
    const addrNets = [...latchNets, ...highNets];
    if (reasons.length) return { ok: false, notes, reasons };

    const selectors = classifySelectors(parts, netDriver, addrNets, find, key, reasons);
    if (reasons.length) return { ok: false, notes, reasons };
    if (!selectors.memory.length) reasons.push('no RAM or ROM chip on the 8085 board');
    if (reasons.length) return { ok: false, notes, reasons };

    const memo = { current: new Map() };
    const evalNet = makeEvaluator(netDriver, memo);
    if (!sweep(selectors.memory, selectors.chips, evalNet, memo, reasons)) {
        return { ok: false, notes, reasons };
    }
    const regions = [];
    const lines = [`MAP ROM/RAM on 8085 ${cpu.id} with external ${latch.id} address latch`];
    for (const c of selectors.memory) {
        const r = contiguousRange(c.selected, c.part.id, reasons);
        if (!r) continue;
        regions.push({ kind: c.kind, start: r.lo, end: r.hi, part: c.part.id });
        lines.push(`MAP ${c.kind.toUpperCase()} ${hx(r.lo)}-${hx(r.hi)}`);
    }
    const ports = [];
    const outLatches = parts.filter((p) => p.kind === '74hc374');
    const inBuffers = parts.filter((p) => p.kind === '74hc244');
    for (const p of outLatches) {
        ports.push({ kind: 'latch', name: p.id, at: 0, selectMask: 'f'.repeat(64) });
        lines.push(`PORT OUT latch ${p.id} (74HC374) on the I/O write strobe`);
    }
    for (const p of inBuffers) {
        ports.push({ kind: 'buffer', name: p.id, at: 0, selectMask: 'f'.repeat(64) });
        lines.push(`PORT IN buffer ${p.id} (74HC244) on the I/O read strobe`);
    }
    if (ports.length) notes.push('8085 I/O cards are direction-selected and alias across ports $00-$FF');
    if (reasons.length) return { ok: false, notes, reasons };
    return {
        ok: true, kind: 'i8085', notes, reasons: [], lines,
        regions, chips: [], ports,
        config: { clockHz: 1_000_000, aleConnected: true, regions, chips: [], ports },
    };
}

/** RCA CDP1802 COSMAC ELF: 256-byte RAM page on MA0-MA7 and EF/Q front panel. */
export function extractCdp1802Machine (circuit) {
    const parts = circuit.parts || [];
    const reasons = [];
    const notes = [];
    const { find, key } = buildNets(circuit.wires || []);
    const cpu = parts.find((p) => p.kind === 'cdp1802');
    if (!cpu) return { ok: false, notes, reasons: ['no CDP1802 on the board'] };
    // Require a RAM part; the page is 256 bytes, so MA0-MA7 must reach it.
    const ram = parts.find((p) => p.kind === '62256');
    if (!ram) {
        reasons.push('CDP1802 ELF needs a 62256 RAM for its 256-byte page');
        return { ok: false, notes, reasons };
    }
    for (let bit = 0; bit < 8; bit++) {
        if (find(key(cpu.id, `ma${bit}`)) !== find(key(ram.id, `a${bit}`))) {
            reasons.push(`${cpu.id}.ma${bit} does not reach ${ram.id}.a${bit} — the 256-byte address page is incomplete`);
            break;
        }
    }
    if (find(key(ram.id, 'csb')) === find(key(ram.id, 'csb'))) {
        const csNet = find(key(ram.id, 'csb'));
        const drivers = [];
        for (const p of parts) {
            if (p.kind === 'vcc' && find(key(p.id, 'vcc')) === csNet) drivers.push('vcc');
            if (p.kind === 'gnd' && find(key(p.id, 'gnd')) === csNet) drivers.push('gnd');
        }
        if (drivers.length !== 1) {
            reasons.push(`${ram.id}.csb must be tied low for the ELF's 256-byte page`);
        }
    }
    if (reasons.length) return { ok: false, notes, reasons };
    const regions = [{ kind: 'ram', start: 0, end: 0xff, part: ram.id }];
    const lines = [
        `MAP RAM $0000-$00FF (256-byte ELF page on ${ram.id})`,
        `FRONT PANEL ${cpu.id}: EF1-EF4 switches, Q output`,
    ];
    notes.push('CDP1802 memory is the 256-byte ELF page; MA0-MA7 wrap inside it');
    return {
        ok: true, kind: 'cdp1802', notes, reasons: [], lines, regions, chips: [],
        config: { clockHz: 1_000_000, memoryBytes: 256, regions, chips: [] },
    };
}

/** Motorola MC6809 trainer: A0-A15 decode for RAM, ROM, MC6850 and MC6821. */
export function extractM6809Machine (circuit) {
    const parts = circuit.parts || [];
    const reasons = [];
    const notes = [];
    const { find, key } = buildNets(circuit.wires || []);
    const cpu = parts.find((p) => p.kind === 'm6809');
    if (!cpu) return { ok: false, notes, reasons: ['no MC6809 on the board'] };
    const addrNets = [];
    for (let bit = 0; bit < 16; bit++) addrNets.push(find(key(cpu.id, `a${bit}`)));
    const netDriver = buildDrivers(parts, addrNets, 16, find, key, reasons);
    if (reasons.length) return { ok: false, notes, reasons };
    const selectors = classifySelectors(parts, netDriver, addrNets, find, key, reasons);
    if (reasons.length) return { ok: false, notes, reasons };
    if (!selectors.memory.length) reasons.push('no RAM or ROM chip on the MC6809 board');
    if (reasons.length) return { ok: false, notes, reasons };
    const memo = { current: new Map() };
    const evalNet = makeEvaluator(netDriver, memo);
    if (!sweep(selectors.memory, selectors.chips, evalNet, memo, reasons)) {
        return { ok: false, notes, reasons };
    }
    const regions = [];
    const chips = [];
    const lines = [`MAP MC6809 ${cpu.id} with straight A0-A15 decode`];
    for (const c of selectors.memory) {
        const r = contiguousRange(c.selected, c.part.id, reasons);
        if (!r) continue;
        regions.push({ kind: c.kind, start: r.lo, end: r.hi, part: c.part.id });
        lines.push(`MAP ${c.kind.toUpperCase()} ${hx(r.lo)}-${hx(r.hi)}`);
    }
    for (const c of selectors.chips) {
        const r = contiguousRange(c.selected, c.part.id, reasons);
        if (!r) continue;
        const span = r.hi - r.lo + 1;
        chips.push({ kind: c.kind, name: c.part.id, at: r.lo, span });
        lines.push(`CHIP ${c.part.id} = ${c.label} AT ${hx(r.lo)}`);
        if (span > 2) notes.push(`${c.part.id} mirrors through ${hx(r.lo)}-${hx(r.hi)} (decoded coarsely)`);
    }
    if (!regions.some((r) => r.kind === 'rom' && r.start <= 0xfffe && r.end >= 0xffff)) {
        reasons.push('no ROM covers the MC6809 reset vector at $FFFE-$FFFF');
    }
    if (reasons.length) return { ok: false, notes, reasons };
    return {
        ok: true, kind: 'm6809', notes, reasons: [], lines, regions, chips,
        config: { clockHz: 1_000_000, regions, chips },
    };
}

export default { extractI8085Machine, extractCdp1802Machine, extractM6809Machine };
