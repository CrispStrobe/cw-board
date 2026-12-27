# The wired 386DX from a drawn circuit

[`createI80386DXCircuitBoard`](../src/experimental/i80386dx-circuit.js) builds
the [386DX memory board](I80386DX-BOOT-CPU.md) from a circuit document: parts,
wires, breadboards, seated chips and jumpers. The drawing is the only wiring.
A missing wire stays missing and faults when the CPU needs it.

```js
const {board, options, ids} = createI80386DXCircuitBoard(document, {
    floppyImage, floppyBIOS: true
});
board.stepPhase({reset: true});
board.runPhases(1e6);
```

The second argument carries what is not drawn: ROM and diskette contents, the
`hardDisk` image with its geometry, a checkpoint, `floppyBIOS` and the solver. The compiled solver is the default.
`options` returns the hardware derived from the parts. `ids` maps each drawn
part to its part of the board model, which is the name `inspectMemory` takes.

The memory-board module exports the builder as well. Hosts look it up there, so
they keep working with an engine which does not have it.

## What the document holds

| Part | `kind` | How it is recognised |
| --- | --- | --- |
| 386DX in PGA-132 | `i80386dx_pga` | One per drawing. Terminals are package positions such as `H12`. |
| SRAM | `62256` | `params.role`, an id such as `ram0`, or the decoder select line it is wired to |
| SRAM above 1 MiB | `as6c4008` or `as6c8008` | `params.role`, an id such as `xram0`, or the decoder select line it is wired to |
| ROM | `28c256` | `params.role`, an id such as `rom0`, or the CPU byte lane it is wired to |
| Everything else | `i80386dx_fixture` | `params.role`, its id, or a pin which only that part has |
| Supply symbol | `vcc`, `gnd` | Joined to the supply of the inputs part. `params.volts` must be 5. |
| Breadboard | `breadboard` | `params.size` is `full`, `half` or `mini`, and `params.splitRails` cuts the rails in the middle |

The fixtures are the decoder, bus controller, inputs, POST latch, UART,
PIT, PIC, port 61h, speaker, real-time clock, DMA controllers, floppy controller,
hard disk, printer port, printer, network card, AdLib card, Sound Blaster, reset port, A20 port, A20 gate and data bus resistors of the memory board. They are
ideal parts with the pins listed by `describeTopology()`, not single chips
from a catalogue.

Wires may use `{from: {part, terminal}, to: {part, terminal}}` or the flat
`from`, `fromTerminal`, `to`, `toTerminal`. Either end can instead be a
breadboard hole, `{board, hole: 'a12'}`. `holeWires` are jumpers between two
holes, `seat.leadMap` puts the legs of a chip into holes, and `nets` lists
terminals which are joined. All of them can appear in one document.

The parts decide the hardware. Four SRAM chips are 64 KiB, or 128 KiB once A16
reaches their A14 pins, and more chips give 256 or 640 KiB. A PIC with a wired
INTA# turns on CPU interrupts. A speaker turns on timer counter 2 and
[port 61h](I80386DX-BOOT-CPU.md#pc-speaker). A `halt_probe` turns on the
[halt cycle](I80386DX-BOOT-CPU.md#halt-and-shutdown-cycles). A part with the role `rtc` adds the
[real-time clock](I80386DX-BOOT-CPU.md#real-time-clock), and one with the role
`pic_secondary` the [second PIC](I80386DX-BOOT-CPU.md#second-pic). A part with a PEREQ
terminal is the [387](I80386DX-BOOT-CPU.md#numeric-coprocessor), and one with an
IRQ13 terminal the logic for its errors. The role `reset_port` adds the
[reset port](I80386DX-BOOT-CPU.md#kernel-vector-setup-and-startup-output). The role `a20_port` adds
2 MiB from 1 MiB up, which also takes the `a20_gate` and four `as6c4008` chips.
With both ports, wire `reset_port.a20_keyboard` to the same terminal of the gate.
Four `as6c8008` chips make it 4 MiB. Eight of them make it 8 MiB, with a part of
the role `xram_bank` between the decoder's selects and theirs, and A22 on it. The
two kinds cannot be mixed.
The role `data_pullups` is a resistor pack on the data lines, for an
[open bus](I80386DX-BOOT-CPU.md#kernel-vector-setup-and-startup-output).
The role `ide`, or an IRQ14 terminal, is the
[hard disk](I80386DX-BOOT-CPU.md#kernel-vector-setup-and-startup-output). It needs the second PIC and the
`hardDisk` option, and that option is refused when no such part is drawn.
The role `lpt`, or an IRQ7 terminal, is the
[printer port](I80386DX-BOOT-CPU.md#printer-port). It needs the part with the role
`printer`, or a STROBE# input, at its other end.
The role `lan`, or a `lan_irq` terminal, is the
[network card](I80386DX-BOOT-CPU.md#network-card). Its interrupt goes where the
wire does, and the `network` option sets its port and station address.
The role `adlib` is the [AdLib card](I80386DX-BOOT-CPU.md#adlib-card).
The roles `sound_blaster` and `sound_blaster_dma`, or a `sound_irq` and a `tc1`
terminal, are the two sides of the digital half of a
[Sound Blaster](I80386DX-BOOT-CPU.md#sound-blaster). It needs the `adlib` part. The
`soundBlaster` option sets its port, and its interrupt goes where the wire does.
An address latch turns on
[pipelining](I80386DX-BUS.md#address-pipelining).

A drawing which cannot be this board is refused before it runs, with the code
`DRAWN_PART`, `DRAWN_WIRE` or `DRAWN_HOLE` and the name of the part.

## Speed

Wiring which forms the board's own nets runs in
[direct batches](I80386DX-BOOT-CPU.md#authored-wiring-on-the-direct-path),
whatever the wires, holes and chip names are. The shell-only FreeDOS floppy
reached `A:\>` in the same number of phases on a drawing with 640 KiB of
unnamed chips on breadboards and on the stock board. Three interleaved runs
took a median 2.50 s and 2.56 s of host CPU.
[Receipt](receipts/2026-12-23-wired-circuit-board.json)

## Tests

```sh
node --test test/eng-22-386dx-board.test.mjs
I80386DX_FREEDOS_IMAGE=floppy.img node --test test/eng-22-386dx-board.test.mjs
```

Each milestone draws a breadboarded machine with shuffled wires and unnamed
chips. The accelerated run must match a clock-stepped one: SRAM, POST and COM1,
PIC and PIT, interrupt acknowledge, ISA and floppy DMA, DMA grants, locked
transfers, waits, protected mode and faults. Most of them run plain and
pipelined. The second command adds FreeDOS up to its prompt and `VER`.

The Wasm region is compared with the clock-stepped board in
`test/i80386dx-native-*.test.mjs`. It covers ROM, SRAM, COM1 and the PIT, not a
complete drawn machine. Those tests need `HARRIS_NET_WASM` to name a build from
`scripts/build-wired-net-kernel.mjs`. Its Stop latency has not been measured.

The model is digital. Breadboard capacitance, supply droop and signal timing
within a clock phase are not simulated.
