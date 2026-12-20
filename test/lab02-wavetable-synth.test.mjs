// LAB-02: ROM wavetable synthesizer using the VID-01 74LS161 counter, an
// 8-bit R-2R ladder (R=10k, 2R=20k) and a 10k/10nF RC filter. Switch banks,
// verify the sample sequence, waveform period and filtered amplitude against
// an independent RC recurrence, then swap two ROM address wires and show the
// predictably permuted sequence distorts the waveform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardImpl } from '../src/board.js';
import { registerAllDevices } from '../src/register-all.js';

registerAllDevices();

const DIP28 = [
    'a14', 'a12', 'a7', 'a6', 'a5', 'a4', 'a3', 'a2', 'a1', 'a0',
    'd0', 'd1', 'd2', 'gnd', 'vcc', 'web', 'a13', 'a8', 'a9', 'a11',
    'oeb', 'a10', 'ceb', 'd7', 'd6', 'd5', 'd4', 'd3',
];
const net = (id, ...ts) => ({ id, terminals: ts.map(([part, terminal]) => ({ part, terminal })) });
const R = 10_000;
const R2 = 20_000;
const RF = 10_000;
const CF = 10e-9;
const RTH = R;                 // voltage-mode R-2R ladder output resistance
const TAU = (RTH + RF) * CF;   // 200 us with Rf=10k, C=10nF
const TS = 200_000;            // 200 us sample period (100 us low + 100 us high)
const ALPHA = 1 - Math.exp(-TS / 1e9 / TAU);

const TRIANGLE = [128, 160, 192, 224, 255, 224, 192, 160, 128, 96, 64, 32, 0, 32, 64, 96];
const SQUARE = Array.from({ length: 16 }, (_, i) => i < 8 ? 240 : 16);
const PERM = [0, 2, 1, 3, 4, 6, 5, 7, 8, 10, 9, 11, 12, 14, 13, 15];

function bankContents() {
    const contents = new Uint8Array(0x200).fill(0xff);
    TRIANGLE.forEach((v, i) => { contents[i] = v; });
    SQUARE.forEach((v, i) => { contents[0x100 + i] = v; });
    return contents;
}

function synthRig({ swapAddress = false } = {}) {
    const parts = [
        { id: 'VCC', kind: 'vcc', params: {}, terminals: ['vcc'] },
        { id: 'GND', kind: 'gnd', params: {}, terminals: ['gnd'] },
        { id: 'U161', kind: '74ls161', params: {}, terminals: [
            'd0', 'd1', 'd2', 'd3', 'q0', 'q1', 'q2', 'q3',
            'clk', 'clrb', 'loadb', 'enp', 'ent', 'rco', 'vcc', 'gnd'] },
        { id: 'ROM', kind: '28c256', params: { contents: bankContents() }, terminals: DIP28 },
        { id: 'MCU', kind: 'mcu', params: {}, terminals: ['CLK', 'BANK'] },
    ];
    for (let i = 0; i < 8; i++) {
        parts.push({ id: `R2_${i}`, kind: 'resistor', params: { ohms: R2 }, terminals: ['a', 'b'] });
        if (i > 0) parts.push({ id: `R_${i}`, kind: 'resistor', params: { ohms: R }, terminals: ['a', 'b'] });
    }
    parts.push({ id: 'R2_lsb', kind: 'resistor', params: { ohms: R2 }, terminals: ['a', 'b'] });
    parts.push({ id: 'Rf', kind: 'resistor', params: { ohms: RF }, terminals: ['a', 'b'] });
    parts.push({ id: 'Cf', kind: 'capacitor', params: { farads: CF }, terminals: ['a', 'b'] });

    const freeAddr = ['a4', 'a5', 'a6', 'a7', 'a9', 'a10', 'a11', 'a12', 'a13', 'a14'];
    const nets = [
        net('vcc', ['VCC', 'vcc'], ['U161', 'vcc'], ['U161', 'clrb'], ['U161', 'loadb'],
            ['U161', 'enp'], ['U161', 'ent'], ['U161', 'd0'], ['U161', 'd1'],
            ['U161', 'd2'], ['U161', 'd3'], ['ROM', 'vcc'], ['ROM', 'web']),
        net('gnd', ['GND', 'gnd'], ['U161', 'gnd'], ['ROM', 'gnd'], ['ROM', 'ceb'], ['ROM', 'oeb'],
            ['R2_lsb', 'a'], ['Cf', 'b'], ...freeAddr.map(p => ['ROM', p])),
        net('clk', ['MCU', 'CLK'], ['U161', 'clk']),
        net('bank', ['MCU', 'BANK'], ['ROM', 'a8']),
    ];
    // Q0/Q1 may be swapped into ROM A0/A1 to distort the sequence predictably.
    for (let i = 0; i < 4; i++) {
        const counterBit = swapAddress && i === 0 ? 1 : swapAddress && i === 1 ? 0 : i;
        nets.push(net(`a${i}`, ['U161', `q${counterBit}`], ['ROM', `a${i}`]));
    }
    // R-2R ladder: bit i -> 2R -> node i; R between node i-1 and node i;
    // node0 has 2R to ground; node7 is the ladder output.
    for (let i = 0; i < 8; i++) {
        const nodeTerms = [['R2_' + i, 'b']];
        if (i > 0) nodeTerms.push(['R_' + i, 'b']);
        if (i < 7) nodeTerms.push(['R_' + (i + 1), 'a']);
        if (i === 0) nodeTerms.push(['R2_lsb', 'b']);
        if (i === 7) nodeTerms.push(['Rf', 'a']);
        nets.push(net(`node${i}`, ...nodeTerms));
        nets.push(net(`bit${i}`, ['ROM', `d${i}`], ['R2_' + i, 'a']));
    }
    nets.push(net('filt', ['Rf', 'b'], ['Cf', 'a']));

    const board = new BoardImpl(5.0);
    board.setNetlist(parts, nets);
    let t = 0n;
    const tick = (ns) => { t += BigInt(ns); board.advanceTo(t); };
    const set = (pin, v) => board.setPin(pin, 'pushpull', !!v);
    board.setPin('CLK', 'pushpull', false);
    board.setPin('BANK', 'pushpull', false);
    tick(10_000);
    const readBits = () => {
        let code = 0;
        for (let i = 0; i < 8; i++) if (board.nodeVoltage(`bit${i}`) > 2.5) code |= 1 << i;
        return code;
    };
    const stepSample = () => {
        set('CLK', true);
        tick(100_000);
        const count = board.getDeviceState('U161')._count & 0xf;
        const code = readBits();
        set('CLK', false);
        tick(100_000);
        const volts = board.nodeVoltage('filt');
        return { count, code, volts };
    };
    const setBank = (bank) => set('BANK', bank & 1);
    return { board, tick, set, setBank, stepSample };
}

function rcSteady(samples, cycles = 80) {
    let y = 0;
    for (let c = 0; c < cycles; c++) {
        for (const code of samples) y += ALPHA * (5 * code / 256 - y);
    }
    const out = [];
    for (const code of samples) {
        y += ALPHA * (5 * code / 256 - y);
        out.push(y);
    }
    return out;
}

function runBank(rig, bank, { settleCycles = 3, captureSteps = 16 } = {}) {
    rig.setBank(bank);
    for (let i = 0; i < 16 * settleCycles; i++) rig.stepSample();
    const out = [];
    for (let i = 0; i < captureSteps; i++) out.push(rig.stepSample());
    return out;
}

test('LAB-02: both ROM banks play their exact sample sequence and RC-filtered waveform', () => {
    const rig = synthRig();
    for (const [bank, wave] of [[0, TRIANGLE], [1, SQUARE]]) {
        const captured = runBank(rig, bank);
        const codes = captured.map(s => s.code);
        const counts = captured.map(s => s.count);
        assert.deepEqual(counts, Array.from({ length: 16 }, (_, i) => counts[0] === 0 ? i : (counts[0] + i) & 15),
            `bank ${bank}: counter walks 16 consecutive scan positions`);
        for (let i = 0; i < 16; i++) {
            assert.equal(codes[i], wave[captured[i].count],
                `bank ${bank}: counter ${captured[i].count} selects ROM sample ${wave[captured[i].count]}`);
        }
        // Filtered amplitude against the independent RC recurrence for the
        // captured sequence: alpha = 1 - exp(-Ts/((Rth+Rf)*C)).
        const expected = rcSteady(codes);
        const measured = captured.map(s => s.volts);
        const peakToPeak = (xs) => Math.max(...xs) - Math.min(...xs);
        const expectedPP = peakToPeak(expected);
        const measuredPP = peakToPeak(measured);
        assert.ok(Math.abs(measuredPP - expectedPP) / expectedPP < 0.08,
            `bank ${bank}: filtered amplitude ${measuredPP.toFixed(3)} V vs RC reference ${expectedPP.toFixed(3)} V`);
        for (let i = 0; i < 16; i++) {
            assert.ok(Math.abs(measured[i] - expected[i]) < 0.12,
                `bank ${bank} filtered sample ${i}: ${measured[i].toFixed(3)} vs ${expected[i].toFixed(3)}`);
        }
        // Same 16-sample period: the waveform repeats after one wrap.
        const next = runBank(rig, bank, { settleCycles: 0, captureSteps: 16 });
        // Note: runBank reorders? no; it directly captures the next 16 samples.
        for (let i = 0; i < 16; i++) {
            assert.ok(Math.abs(next[i].volts - measured[i]) < 0.12,
                `bank ${bank}: next-cycle sample ${i} repeats the same waveform phase`);
        }
    }
    // Bank switching changes the sample sequence and filtered amplitude.
    const tri = runBank(rig, 0, { settleCycles: 2 }).map(s => s.volts);
    const sqr = runBank(rig, 1, { settleCycles: 2 }).map(s => s.volts);
    assert.notDeepEqual(tri, sqr, 'switching the bank changes the waveform');
});

test('LAB-02: swapping two address wires permutes the sample sequence predictably', () => {
    const good = synthRig();
    const swapped = synthRig({ swapAddress: true });
    const normal = runBank(good, 0);
    const permuted = runBank(swapped, 0);
    for (let i = 0; i < 16; i++) {
        assert.equal(permuted[i].code, TRIANGLE[PERM[permuted[i].count]],
            `swapped wire at counter ${permuted[i].count} reads sample ${PERM[permuted[i].count]}`);
    }
    const codes = permuted.map(s => s.code);
    assert.notDeepEqual(codes, normal.map(s => s.code), 'the sequence is not the normal triangle');
    const measured = permuted.map(s => s.volts);
    const expected = rcSteady(codes);
    for (let i = 0; i < 16; i++) {
        assert.ok(Math.abs(measured[i] - expected[i]) < 0.14,
            `swapped filtered sample ${i}: ${measured[i].toFixed(3)} vs ${expected[i].toFixed(3)}`);
    }
    const pp = (xs) => Math.max(...xs) - Math.min(...xs);
    assert.ok(Math.abs(pp(measured) - pp(expected)) / pp(expected) < 0.10,
        'swapped waveform amplitude still follows the RC-filtered permuted sequence');
    const normalVolts = normal.map(s => s.volts);
    const maxDistortion = Math.max(...measured.map((v, i) => Math.abs(v - normalVolts[i])));
    assert.ok(maxDistortion > 0.2,
        `the swapped waveform is measurably distorted from the original (${maxDistortion.toFixed(3)} V)`);
});
