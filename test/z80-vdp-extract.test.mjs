// ENG-14 / Z80-04 — wired TMS9918 port decode with the complete select mask
// carried into runtime dispatch. The ACIA's old $80-$FF window collides with
// the VDP at $98; moving ACIA /CS2 from ground to A4 releases $98/$99 while
// preserving $80/$81. Every mirror alias in both masks reaches its chip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractZ80Machine } from '../src/z80-extract.js';
import { Z80Machine } from '../src/z80-machine.js';

function vdpCircuit({ groundCs2 = false } = {}) {
    const parts = [
        { id: 'cpu1', kind: 'z80' },
        { id: 'rom1', kind: '28c256' },
        { id: 'ram1', kind: '62256' },
        { id: 'acia1', kind: 'mc6850' },
        { id: 'vdp1', kind: 'tms9918' },
        { id: 'glue1', kind: '74hc00' },   // memory decode
        { id: 'glue2', kind: '74hc00' },   // ~IORQ, ~A6, ~A5
        { id: 'glue3', kind: '74hc00' },   // VDP select terms
        { id: 'or1', kind: '74hc32' },     // combines into active-low VDP select
        { id: 'gnd1', kind: 'gnd' },
    ];
    const wires = [];
    const w = (f, ft, t, tt) => wires.push({ from: f, fromTerminal: ft, to: t, toTerminal: tt });
    for (let i = 0; i <= 14; i++) {
        w('cpu1', `a${i}`, 'rom1', `a${i}`);
        w('cpu1', `a${i}`, 'ram1', `a${i}`);
    }
    for (let i = 0; i < 8; i++) {
        w('cpu1', `d${i}`, 'rom1', `d${i}`);
        w('cpu1', `d${i}`, 'ram1', `d${i}`);
        w('cpu1', `d${i}`, 'acia1', `d${i}`);
        w('cpu1', `d${i}`, 'vdp1', `d${i}`);
    }
    // Memory: ROM $0000-$7FFF, RAM $8000-$FFFF.
    w('cpu1', 'mreqb', 'glue1', '1a'); w('cpu1', 'mreqb', 'glue1', '1b');
    w('cpu1', 'a15', 'glue1', '2a'); w('cpu1', 'a15', 'glue1', '2b');
    w('glue1', '1y', 'glue1', '3a'); w('glue1', '2y', 'glue1', '3b');
    w('glue1', '3y', 'rom1', 'ceb');
    w('glue1', '1y', 'glue1', '4a'); w('cpu1', 'a15', 'glue1', '4b');
    w('glue1', '4y', 'ram1', 'csb');

    // glue2: ~IORQ, ~A6, ~A5.
    w('cpu1', 'iorqb', 'glue2', '1a'); w('cpu1', 'iorqb', 'glue2', '1b');
    w('cpu1', 'a6', 'glue2', '2a'); w('cpu1', 'a6', 'glue2', '2b');
    w('cpu1', 'a5', 'glue2', '3a'); w('cpu1', 'a5', 'glue2', '3b');

    // ACIA: CS0 = ~IORQ, CS1 = A7, RS = A0; /CS2 = ground (old $80-$FF
    // alias) or A4 (releases $90-$9F while keeping $80-$8F).
    w('glue2', '1y', 'acia1', 'cs0');
    w('cpu1', 'a7', 'acia1', 'cs1');
    if (groundCs2) w('gnd1', 'gnd', 'acia1', 'cs2b');
    else w('cpu1', 'a4', 'acia1', 'cs2b');
    w('cpu1', 'a0', 'acia1', 'rs');

    // VDP selects $98-$9F: ~IORQ & A7 & ~A6 & ~A5 & A4 & A3.
    // n1=NAND(~IORQ,A7), n2=NAND(~A6,~A5), n3=NAND(A4,A3);
    // OR(n1,n2) then OR(that,n3) is low only when all three are low.
    w('glue2', '1y', 'glue3', '1a'); w('cpu1', 'a7', 'glue3', '1b');
    w('glue2', '2y', 'glue3', '2a'); w('glue2', '3y', 'glue3', '2b');
    w('cpu1', 'a4', 'glue3', '3a'); w('cpu1', 'a3', 'glue3', '3b');
    w('glue3', '1y', 'or1', '1a'); w('glue3', '2y', 'or1', '1b');
    w('or1', '1y', 'or1', '2a'); w('glue3', '3y', 'or1', '2b');
    w('or1', '2y', 'vdp1', 'csrb');
    w('or1', '2y', 'vdp1', 'cswb');
    w('cpu1', 'a0', 'vdp1', 'mode');
    w('cpu1', 'rdb', 'vdp1', 'rw');
    return { parts, wires };
}

const maskFor = (ports) => {
    let m = 0n;
    for (const p of ports) m |= 1n << BigInt(p);
    return m.toString(16).padStart(64, '0');
};

test('ENG-14: TMS9918 extracts as a vdp port device with its exact $98-$9F mask', () => {
    const r = extractZ80Machine(vdpCircuit({ groundCs2: false }));
    assert.ok(r.ok, r.reasons.join('; '));
    assert.deepEqual(r.regions, [
        { kind: 'rom', start: 0x0000, end: 0x7fff },
        { kind: 'ram', start: 0x8000, end: 0xffff },
    ]);
    const acia = r.ports.find((p) => p.name === 'acia1');
    assert.equal(acia.at, 0x80);
    // A7=1 and /CS2=A4=0: $80-$8F and its undecoded A6/A5 mirrors
    // $A0-$AF, $C0-$CF, $E0-$EF; $98/$99 are released.
    let aciaMask = 0n;
    for (let a = 0; a < 256; a++) if ((a & 0x80) && !(a & 0x10)) aciaMask |= 1n << BigInt(a);
    assert.equal(acia.selectMask, aciaMask.toString(16).padStart(64, '0'),
        'ACIA /CS2 on A4 selects A7=1/A4=0 ports, releasing $98/$99');
    assert.equal((BigInt('0x' + acia.selectMask) >> 0x98n) & 1n, 0n, '$98 released');
    assert.equal((BigInt('0x' + acia.selectMask) >> 0x80n) & 1n, 1n, '$80 preserved');
    const vdp = r.ports.find((p) => p.name === 'vdp1');
    assert.equal(vdp.kind, 'vdp');
    assert.equal(vdp.at, 0x98);
    assert.equal(vdp.selectMask, maskFor([0x98, 0x99, 0x9a, 0x9b, 0x9c, 0x9d, 0x9e, 0x9f]),
        'TMS9918 select mask covers exactly $98-$9F');
    assert.ok(r.lines.includes('CHIP vdp1 = TMS9918 AT PORT $0098'), r.lines.join('; '));
    assert.ok(r.notes.some((n) => /acia1 mirrors through ports/.test(n)), r.notes.join('; '));
    assert.ok(r.notes.some((n) => /vdp1 mirrors through ports \$0098-\$009F/.test(n)), r.notes.join('; '));
});

test('ENG-14: grounding ACIA /CS2 collides with the VDP at $98 and names both parts', () => {
    const r = extractZ80Machine(vdpCircuit({ groundCs2: true }));
    assert.equal(r.ok, false);
    assert.match(r.reasons.join('; '), /port-space contention at (?:port )?\$0098/);
    assert.match(r.reasons.join('; '), /acia1/);
    assert.match(r.reasons.join('; '), /vdp1/);
});

test('ENG-14: guest code writes VRAM through every VDP alias and serial through every ACIA alias', () => {
    const r = extractZ80Machine(vdpCircuit({ groundCs2: false }));
    assert.ok(r.ok, r.reasons.join('; '));
    const serial = [];
    const m = new Z80Machine({ clockHz: 1_000_000, regions: r.regions, ports: r.ports },
        { onSerial: (b) => serial.push(b) });
    const code = [];
    const ldA = (v) => code.push(0x3e, v);
    const out = (port) => code.push(0xd3, port);
    // Program the TMS9918 write address and store one byte via each of the
    // four register-pair aliases in $98-$9F.
    for (let k = 0; k < 4; k++) {
        const dataPort = 0x98 + 2 * k;
        const controlPort = dataPort + 1;
        const addr = 0x10 + 2 * k;
        ldA(addr & 0xff); out(controlPort);
        ldA(0x40 | ((addr >> 8) & 0x3f)); out(controlPort);
        ldA(0x5a + k); out(dataPort);
    }
    // Serial bytes through every odd alias in $80-$8F.
    for (let i = 0; i < 8; i++) {
        ldA(0x41 + i); out(0x81 + 2 * i);
    }
    // Released $91 must not reach the ACIA (nor VDP).
    ldA(0x5a); out(0x91);
    code.push(0x76);                      // HALT
    m.load(Uint8Array.from(code), 0);
    m.cpu.pc = 0; m.cpu.sp = 0xff00;
    m.advanceToMs(5);

    const vdp = m.chips.vdp1;
    for (let k = 0; k < 4; k++) {
        assert.equal(vdp.vram[0x10 + 2 * k], 0x5a + k,
            `alias port pair $${(0x98 + 2 * k).toString(16)} wrote VRAM address $${(0x10 + 2 * k).toString(16)}`);
    }
    assert.deepEqual(serial, [0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48],
        'all eight ACIA aliases in $80-$8F reach the serial transmitter, and released $91 does not');
});

test('ENG-14: legacy fixed-port Z80 configurations still work without a selectMask', () => {
    const serial = [];
    const m = new Z80Machine({
        clockHz: 1_000_000,
        regions: [{ kind: 'ram', start: 0, end: 0xffff }],
        ports: [
            { kind: 'acia6850', name: 'acia1', at: 0x80 },
            { kind: 'vdp', name: 'vdp1', at: 0x98 },
        ],
    }, { onSerial: (b) => serial.push(b) });
    // LD A,$10 / OUT ($99),A / LD A,$40 / OUT ($99),A / LD A,$5A / OUT ($98),A / LD A,'K' / OUT ($81),A / HALT
    m.load(Uint8Array.from([
        0x3e, 0x10, 0xd3, 0x99, 0x3e, 0x40, 0xd3, 0x99,
        0x3e, 0x5a, 0xd3, 0x98, 0x3e, 0x4b, 0xd3, 0x81, 0x76,
    ]), 0);
    m.cpu.pc = 0; m.cpu.sp = 0xff00;
    m.advanceToMs(5);
    assert.equal(m.chips.vdp1.vram[0x10], 0x5a);
    assert.deepEqual(serial, [0x4b]);
});


test('Z80-04: TMS9918 VBLANK interrupt reaches the Z80 IM 1 handler and stops when IE is cleared', () => {
    const r = extractZ80Machine(vdpCircuit({ groundCs2: false }));
    assert.ok(r.ok, r.reasons.join('; '));
    const m = new Z80Machine({ clockHz: 1_000_000, regions: r.regions, ports: r.ports }, {});
    // Main: R1 = $60 (screen on + IE), IM 1, EI, loop: HALT; JR loop.
    // Handler at $0038: LD HL,$8000; INC (HL); IN A,($99) (clears F); EI; RETI.
    const code = new Uint8Array(0x100);
    code.set([
        0x3e, 0x60, 0xd3, 0x99, 0x3e, 0x81, 0xd3, 0x99,
        0xed, 0x56, 0xfb,
        0x76, 0x18, 0xfd,
    ], 0);
    code.set([0x21, 0x00, 0x80, 0x34, 0xdb, 0x99, 0xfb, 0xed, 0x4d], 0x38);
    m.load(code, 0);
    m.cpu.pc = 0;
    m.cpu.sp = 0xff00;
    m.advanceToMs(50); // three 60 Hz VBLANKs at 1 MHz
    const vdp = m.chips.vdp1;
    const first = m.mem[0x8000];
    assert.ok(first >= 2 && first <= 4, `VBLANK interrupts serviced (${first})`);
    assert.equal(m.cpu.halted, true, 'CPU returns to the HALT loop after each IM 1 handler');
    assert.ok(vdp.frame >= 3, 'VBLANK frames advanced while the handler counted interrupts');

    // Clear IE: no further VBLANK interrupt reaches the CPU even though frames pass.
    vdp.write(1, 0x40); // R1: screen on, interrupt enable clear
    vdp.write(1, 0x81);
    m.advanceToMs(100);
    assert.equal(m.mem[0x8000], first, 'interrupt disabled suppresses service');
    assert.ok(vdp.frame >= 5, 'frames still advance while interrupt service is suppressed');
});
