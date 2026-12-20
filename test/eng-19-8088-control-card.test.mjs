// ENG-19 · Tier A 8088 control card.
//
// Extracts the 74HC138-decoded 8255 PPI, 8254 PIT and 8259 PIC paths from a
// drawn backplane and runs an assembled guest: it reads the PPI switches, lets
// a PIT -> PIC IRQ0 ISR toggle an LED, acknowledges with EOI and resumes the
// interrupted main loop. Masking IRQ0 in the PIC or cutting the PIT OUT0 ->
// PIC IR0 wire suppresses the toggles. Logical I/O hooks and the independent
// 8088 bus trace (ALE-latched physical address/cycle kind) are recorded
// separately.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { extract8086Machine } from '../src/i8086-extract.js';
import { I8086Machine } from '../src/i8086-machine.js';
import { assemble } from '../src/i8086-asm.js';

function controlCardCircuit({ cutIrq = false } = {}) {
  const parts = [
    { id: 'cpu1', kind: 'i8088' },
    { id: 'ram1', kind: '62256' },
    { id: 'rom1', kind: '28c256' },
    { id: 'ppi1', kind: 'i8255' },
    { id: 'pit1', kind: 'i8254' },
    { id: 'pic1', kind: 'i8259' },
    { id: 'dec1', kind: '74hc138' },
    { id: 'dec2', kind: '74hc138' },
    { id: 'or1', kind: '74hc32' },
    { id: 'or2', kind: '74hc32' },
    { id: 'inv1', kind: '74hc04' },
    { id: 'gnd1', kind: 'gnd' },
    { id: 'vcc1', kind: 'vcc' },
  ];
  const wires = [];
  const w = (from, fromTerminal, to, toTerminal) => {
    wires.push({ from, fromTerminal, to, toTerminal });
  };
  for (let i = 0; i < 15; i++) {
    w('cpu1', `a${i}`, 'ram1', `a${i}`);
    w('cpu1', `a${i}`, 'rom1', `a${i}`);
  }
  for (let i = 0; i < 8; i++) {
    w('cpu1', `d${i}`, 'ppi1', `d${i}`);
    w('cpu1', `d${i}`, 'pit1', `d${i}`);
    w('cpu1', `d${i}`, 'pic1', `d${i}`);
  }
  // Memory: RAM $00000-$1FFFF, ROM $E0000-$FFFFF covering the reset vector.
  w('gnd1', 'gnd', 'dec1', 'g2ab');
  w('gnd1', 'gnd', 'dec1', 'g2bb');
  w('cpu1', 'mio', 'dec1', 'g1');
  w('cpu1', 'a17', 'dec1', 'a');
  w('cpu1', 'a18', 'dec1', 'b');
  w('cpu1', 'a19', 'dec1', 'c');
  w('dec1', 'y0b', 'ram1', 'csb');
  w('dec1', 'y7b', 'rom1', 'ceb');
  // I/O decoder: full high-byte zero decode via OR tree + inverter, MIO as
  // active-low enable; Y0 = PPI ($00), Y1 = PIT ($20), Y2 = PIC ($40).
  w('cpu1', 'a8', 'or1', '1a'); w('cpu1', 'a9', 'or1', '1b');
  w('cpu1', 'a10', 'or1', '2a'); w('cpu1', 'a11', 'or1', '2b');
  w('cpu1', 'a12', 'or1', '3a'); w('cpu1', 'a13', 'or1', '3b');
  w('cpu1', 'a14', 'or1', '4a'); w('cpu1', 'a15', 'or1', '4b');
  w('or1', '1y', 'or2', '1a'); w('or1', '2y', 'or2', '1b');
  w('or1', '3y', 'or2', '2a'); w('or1', '4y', 'or2', '2b');
  w('or2', '1y', 'or2', '3a'); w('or2', '2y', 'or2', '3b');
  w('or2', '3y', 'inv1', '1a');
  w('inv1', '1y', 'dec2', 'g1');
  w('cpu1', 'mio', 'dec2', 'g2ab');
  w('gnd1', 'gnd', 'dec2', 'g2bb');
  w('cpu1', 'a5', 'dec2', 'a');
  w('cpu1', 'a6', 'dec2', 'b');
  w('cpu1', 'a7', 'dec2', 'c');
  w('dec2', 'y0b', 'ppi1', 'csb');
  w('cpu1', 'a0', 'ppi1', 'a0');
  w('cpu1', 'a1', 'ppi1', 'a1');
  w('dec2', 'y1b', 'pit1', 'csb');
  w('cpu1', 'a0', 'pit1', 'a0');
  w('cpu1', 'a1', 'pit1', 'a1');
  w('dec2', 'y2b', 'pic1', 'csb');
  w('cpu1', 'a0', 'pic1', 'a0');
  if (!cutIrq) w('pit1', 'out0', 'pic1', 'ir0');
  return { parts, wires };
}

function controlProgram({ unmask = true } = {}) {
  return `
    CLI
    XOR AX, AX
    MOV DS, AX
    MOV WORD PTR [32], 400h       ; IVT entry 8 (IRQ0) -> 0000:0400
    MOV WORD PTR [34], 0
    MOV AL, 90h
    OUT 03h, AL                   ; 8255: A input (switches), B output (LEDs)
    IN AL, 00h
    OUT 01h, AL                   ; LEDs mirror the switches initially
    MOV AL, 13h
    OUT 40h, AL                   ; 8259 ICW1: single, ICW4 follows
    MOV AL, 08h
    OUT 41h, AL                   ; ICW2: IRQ0 -> INT 08h
    MOV AL, 01h
    OUT 41h, AL                   ; ICW4: 8086 mode
    MOV AL, ${unmask ? '0FEh' : '0FFh'}
    OUT 41h, AL                   ; unmask IRQ0 (or mask all)
    MOV AL, 36h
    OUT 23h, AL                   ; 8254 counter 0, mode 3, lobyte/hibyte
    MOV AL, ${2000 & 0xff}
    OUT 20h, AL
    MOV AL, ${(2000 >> 8) & 0xff}
    OUT 20h, AL
    STI
  LOOP:
    INC WORD PTR [500h]
    JMP LOOP
  `;
}

const ISR = `
    PUSH AX
    INC WORD PTR [502h]
    IN AL, 01h                    ; read LED latch
    XOR AL, 01h
    OUT 01h, AL                   ; toggle one LED from the timer ISR
    MOV AL, 20h
    OUT 40h, AL                   ; EOI re-arms the PIC
    POP AX
    IRET
`;

function boot({ cutIrq = false, unmask = true } = {}) {
  const extraction = extract8086Machine(controlCardCircuit({ cutIrq }));
  assert.ok(extraction.ok, extraction.reasons.join('; '));
  const logicalIO = [];
  const pinEdges = [];
  const aleBus = [];
  let machine;
  machine = new I8086Machine({
    clockHz: 5_000_000,
    regions: extraction.regions,
    chips: extraction.chips,
  }, {
    onPortAccess: (ev) => {
      logicalIO.push({ ...ev, cycles: machine.cycles });
    },
    onPinChange: (pin, level, tMs) => {
      pinEdges.push({ pin, level, tMs });
    },
  });
  machine.mem.set(assemble(controlProgram({ unmask }), { variant: '80186' }).bytes, 0x100);
  machine.mem.set(assemble(ISR, { variant: '80186' }).bytes, 0x400);
  machine.cpu.cs = 0;
  machine.cpu.ip = 0x100;
  machine.cpu.ss = 0;
  machine.cpu.sp = 0xfffe;
  machine.chips.ppi1.setInputPort('a', 0xa5);
  return { machine, extraction, logicalIO, pinEdges, aleBus };
}

function runCapture(ctx, steps) {
  const { machine, aleBus } = ctx;
  for (let i = 0; i < steps; i++) {
    machine.cpu.busTrace = [];
    machine.step();
    const trace = machine.cpu.busTrace;
    machine.cpu.busTrace = null;
    for (let j = 0; j < trace.length; j += 2) {
      aleBus.push({ kind: trace[j], address: trace[j + 1], cycles: machine.cycles });
    }
  }
}

const wordAt = (m, addr) => m.mem[addr] | (m.mem[addr + 1] << 8);
const BUS_NAMES = { 0: 'fetch', 1: 'read', 2: 'write', 3: 'in', 4: 'out', 5: 'fetch-s', 6: 'fetch' };

describe('ENG-19 — 8088 control card', () => {
  it('extracts the PPI, PIT and PIC paths and their IRQ0 wire', () => {
    const { extraction } = boot();
    const ppi = extraction.chips.find((c) => c.kind === 'ppi');
    const pit = extraction.chips.find((c) => c.kind === 'pit');
    const pic = extraction.chips.find((c) => c.kind === 'pic');
    assert.equal(ppi.at, 0x00);
    assert.equal(pit.at, 0x20);
    assert.equal(pic.at, 0x40);
    assert.equal(pit.irq, 0, 'PIT OUT0 drives PIC IR0');
    assert.ok(extraction.notes.some((n) => /counter 0 OUT drives pic1 IR0/.test(n)));
  });

  it('reads switches, toggles LEDs from the timer ISR, acknowledges and resumes', () => {
    const ctx = boot();
    runCapture(ctx, 300);              // complete setup, before the first PIT tick
    ctx.pinEdges.length = 0;           // only count post-setup LED toggles
    runCapture(ctx, 11700);
    const { machine, logicalIO, pinEdges, aleBus } = ctx;
    assert.equal(machine.chips.ppi1.inA, 0xa5, 'switches are presented on port A');
    assert.ok(logicalIO.some((e) => e.dir === 'in' && e.port === 0 && e.value === 0xa5),
      'guest read the switch byte from port A');
    assert.ok(logicalIO.some((e) => e.dir === 'out' && e.port === 1 && e.value === 0xa5),
      'guest copied the switches to the LED port');
    assert.ok(wordAt(machine, 0x502) >= 3, `ISR ran ${wordAt(machine, 0x502)} times`);
    assert.ok(wordAt(machine, 0x500) > 0, 'main loop resumed between interrupts');
    assert.equal(machine.chips.pic1.isr, 0, 'EOI cleared the in-service bit');
    const ledEdges = pinEdges.filter((e) => e.pin === 'ppi1.PB0');
    assert.ok(ledEdges.length >= 4, `PB0 toggled ${ledEdges.length} times`);
    assert.ok(ledEdges.some((e) => e.level === 1) && ledEdges.some((e) => e.level === 0));
    // Reconstruct the initial write and the toggles from the pin records.
    assert.equal(machine.chips.ppi1.outB & 1, ledEdges[ledEdges.length - 1].level);

    // Independent records: logical I/O hook order vs the 8088 bus trace.
    const logical = logicalIO.map((e) => `${e.dir}:${e.port.toString(16)}`);
    const busIO = aleBus.filter((e) => e.kind === 3 || e.kind === 4)
      .map((e) => `${e.kind === 3 ? 'in' : 'out'}:${e.address.toString(16)}`);
    assert.deepEqual(busIO, logical,
      'the ALE-latched bus trace and logical I/O hook agree on every port cycle');
    assert.ok(logical.includes('in:0') && logical.filter((x) => x === 'out:1').length >= 4);
    assert.ok(logical.includes('out:20'), 'PIT counter reload was written on the bus');
    assert.ok(logical.includes('out:23'), 'PIT control word was written on the bus');
    assert.ok(logical.filter((x) => x === 'out:40').length >= 4, 'ISR EOI writes on the bus');
    assert.ok(aleBus.every((e) => Number.isInteger(e.address) && Number.isInteger(e.cycles)));
    assert.ok(aleBus.some((e) => BUS_NAMES[e.kind] === 'fetch'));
    assert.ok(aleBus.slice(1).every((e, i) => e.cycles >= aleBus[i].cycles),
      'ALE-latched cycle timestamps are monotonic');
  });

  it('masking IRQ0 in the PIC suppresses toggles while the main loop runs', () => {
    const ctx = boot({ unmask: false });
    runCapture(ctx, 300);
    ctx.pinEdges.length = 0;
    runCapture(ctx, 11700);
    const { machine, pinEdges } = ctx;
    assert.equal(wordAt(machine, 0x502), 0, 'no ISR while IRQ0 is masked');
    assert.ok(wordAt(machine, 0x500) > 0, 'main loop still runs');
    assert.equal(pinEdges.filter((e) => e.pin === 'ppi1.PB0').length, 0, 'no LED toggles');
    assert.equal(machine.chips.ppi1.outB, 0xa5, 'LED latch stays at the switch value');
  });

  it('cutting the PIT OUT0 -> PIC IR0 wire suppresses toggles', () => {
    const ctx = boot({ cutIrq: true });
    const pit = ctx.extraction.chips.find((c) => c.kind === 'pit');
    assert.equal(pit.irq, undefined, 'cut wire means no irq wiring in the extracted config');
    runCapture(ctx, 300);
    ctx.pinEdges.length = 0;
    runCapture(ctx, 11700);
    const { machine, pinEdges } = ctx;
    assert.equal(wordAt(machine, 0x502), 0, 'no ISR with the IRQ wire cut');
    assert.ok(wordAt(machine, 0x500) > 0, 'main loop still runs');
    assert.equal(pinEdges.filter((e) => e.pin === 'ppi1.PB0').length, 0, 'no LED toggles');
  });
});
