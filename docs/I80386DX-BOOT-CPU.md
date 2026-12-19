# Wired 386DX reset ROM execution

This candidate runs an original reset ROM on the existing
[386 instruction core](../src/experimental/i80386.js) through the
[386DX bus phases](I80386DX-BUS.md). It starts at the physical reset vector
`0xFFFFFFF0`, far-jumps to `F000:0100`, writes a byte to port `0x80` and
halts. A second ROM program writes an unaligned dword to four
independently wired 62256 SRAM banks, clears EAX, reloads the dword and
sends the reloaded low byte to POST. The instruction core has no backing
memory buffer to fall back to.

The opt-in [adapter](../src/experimental/i80386dx-boot-cpu.js) submits
one code byte at a time to the phase bus. It admits the real-mode forms
`JMP FAR ptr16:16`, `CLI`, immediate MOV into AL/AX/EAX or DX, direct
`MOV` between AL/AX/EAX and a 16-bit DS offset, byte IN and OUT with an
immediate or DX port, `TEST AL, imm8`, short `JZ` and `JMP`, and `HLT`. The operand-size prefix is admitted only on the listed EAX moves.
The phase caller settles the circuit between `beginPhase(read)` and
`endPhase(read)`, following the bus contract.

The adapter fetches the complete admitted instruction from the pins. For
a memory load, it also acquires the direct operand from bus completions
before calling the core. For a store, it collects the data bytes emitted
by the core and submits each physical transfer once. The adapter verifies
both code and operand addresses against the planned transfers. A dword at
`0x0503` crosses a naturally aligned bus word and is submitted as one byte
at `0x0503` and three at `0x0504`. Bus transfers within a word use the
existing byte enables and READY# protocol.

An IN supplies the core with the byte sampled from the addressed data lane
when READY# acknowledges the transfer. With DX, the adapter can address
ports above 255, for example the conventional COM1 registers at
`0x3F8–0x3FF`. The two net solvers exercise these transfers with a test
fixture. The default memory board decodes the POST port.

The public snapshot stays at the previous instruction until READY#
acknowledges the final transfer. RESET cancels a pending transfer and restores
the core's reset state. A physical write already acknowledged by an external
device remains committed. An unsupported instruction or CPU access requires
another reset.

## Reusable board and headless lesson

[`createI80386DXMemoryBoard`](../src/experimental/i80386dx-memory-board.js)
constructs the ideal digital topology with four 62256 SRAMs and four
read-only 28c256 EEPROM models. It maps SRAM from `0x0000` to `0xFFFF`,
ROM from `0xFFFF0000` to `0xFFFFFFFF`, and the default ROM alias from
`0xF0000` to `0xFFFFF`. The decoder selects byte lanes for writes.
The phase controller derives acknowledgement from ADS#, drives READY#,
and pulses the SRAM write-enable line before the CPU retires the bus
transfer. The POST latch samples resolved data at port `0x80`.

Pass `enabled: true` to opt in and `netBackend: 'compiled'` to use the
indexed ideal-net solver. Both modes use the same wiring and device
controllers. Use `stepPhase({reset: true})` before running. The
`runPhases(budget)` limit leaves a waiting or running board resumable.
Pass `holdReady: true` to `stepPhase` to hold an eligible transfer.
Use `editWires` at construction to alter the topology. Memory inspection
returns copied diagnostics. After a circuit fault, construct a fresh
board to run again.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental
node scripts/run-i80386dx-memory-board.mjs --experimental --compiled
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled
node --test test/i80386dx-boot-cpu.test.mjs test/i80386dx-pga.test.mjs
```

The headless runs check an original ROM that retires seven
instructions, restores `EAX=0x1796C35A`, and outputs `0x5A` once. The
tests compare ordered transfers, all four SRAM lane writes and POST
output across both solvers. They also cover byte and word moves,
unmapped or disconnected ROM/SRAM nets, missing READY#, bounded
resumption, and reset between physical writes. A CPU reset leaves
already acknowledged SRAM writes in place.

## PGA-132 terminals

Pass `cpuPackage: 'pga132'` to `createI80386DXMemoryBoard` or `--pga`
to the headless lesson. With that option the circuit endpoints are the
physical positions, for example `cpu.C9` for RESET, `cpu.G13` for READY#,
`cpu.E14` for ADS# and `cpu.H12` for D0. The direct signal-name topology
remains the default. The [package module](../src/experimental/i80386dx-pga.js)
exports the mapping and a digital part descriptor with 132 coordinates.
The assignments match Table 1-1 in the
[Intel386 DX datasheet](https://datasheets.chipdb.org/Intel/x86/386/datashts/23163011.pdf),
document 231630-011, SHA-256
`5bdd57095a6e12aa79a8dda5931df24569f113bb937da0fb7f5aff759c5164d4`.

Each of the 20 VCC and 21 VSS pins must resolve to its correct logic
level. The memory-board circuit refuses wires on NC positions and the
package requires a driven CLK2. HLDA stays inactive and LOCK# is
asserted during the interrupt-acknowledge pair. HOLD,
NMI, pipelining and coprocessor requests are refused on this subset.
The CPU accepts maskable interrupts only with the optional wired PIC
interrupt path.
The caller still defines the simulated phase boundaries. A connected
CLK2 establishes a defined input level here. Clock edges, reset latency,
the Circuit Editor palette and graphics remain separate milestones.

This profile uses fixed-width 32-bit memory banks, an ideal address
decoder, and instruction-boundary CPU inspection. HLT stops instruction
execution without emitting a physical HALT cycle. The boot instruction
subset remains the limit for both package options.

### Circuit document handoff

The memory-board factory exposes `describeTopology()` with the part IDs,
wireable terminals, and wires actually installed in the solver. In PGA mode
its CPU terminals are the package coordinates, omitting NC pads. The
`editWires(stockWires, parts)` callback also receives that terminal manifest
and can supply a circuit document's complete set of wires. Omitting a wire
from the returned array leaves it disconnected. Both the manifest and the
returned topology are copies.

## Optional wired COM1

Pass `com1: true` to add a UART bridge at ports `0x3F8–0x3FF`. It reuses
the functional PC's NS16C550 model. The bridge decodes the wired address
and byte-enable signals and takes its transfer direction and data from its
own terminals. A read or write affects UART state only when the bus
acknowledges the transfer. RESET clears the UART and any unread input.
The default board uses the original memory and POST circuit.

Use `serialIn(byte)` to inject a received byte after reset and
`drainSerial()` to retrieve and clear the transmitted bytes. Transmit
is byte-level, and IRQ4 and serial bit timing are outside this board
fixture. The optional block is available through the board factory.
[CrispWright #2781](https://github.com/CrispStrobe/crispwright/pull/2781)
added the COM1 lesson and Controller terminal alongside memory and POST.
[ENG-22](BREADBOARD-ROADMAP.md#bb-pc--wired-x86) tracks the next wired stages.

The headless test runs owned ROM programs on the PGA-132 board in both
net solvers. It programs the divisor and FIFO, checks line status, echoes
two binary bytes, and then checks line status again. Rewiring two data
pins changes the transmitted byte, and removing one faults the write.

```sh
node --test test/i80386dx-com1.test.mjs
```

### Run the COM1 echo lesson

The original echo ROM programs COM1, waits for the line status register
to report data, reads the receive register and writes the byte back to
the transmit register. Use a terminal line or pipe in bytes. Standard
output contains the UART bytes, and EOF ends the command. The CLI
advances the board in bounded slices while processing input.

```sh
printf 'Wired COM1
' | node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --com1
```

The CLI sends each input byte only after the previous byte has been
echoed, so even input larger than the UART's FIFO is echoed in order.
Without `--com1`, the command runs the original SRAM/POST lesson and
prints its JSON receipt.

## Optional wired 8254 counter

Pass `pit: true` to install counter 0 at I/O port `0x40` and its control
register at `0x43`. This model admits binary modes 0, 2 and 3. The board
routes byte selects, address, direction and data through the net solver.
Register accesses commit on READY# acknowledgement. The other channels and
8254 read-back commands are outside this board profile.

The board supplies an ideal clock with a four-phase half period. Its
CLK0 wire feeds the counter, which advances on falling edges even during
CPU wait states or when stepping phases after HLT. GATE0 is wired high
and OUT0 goes to an explicit probe. Inspect the solved probe and clock
levels through `snapshot().pit` and use `editWires` to change those
connections. Mode 2 holds OUT0 low until the next falling edge. This
profile exposes the waveform for inspection. Add the wired PIC options
below to route the waveform to an interrupt input.

```sh
node --test test/i80386dx-pit.test.mjs
```

## Optional wired 8259 poll lesson

Pass `pic: true` to install a single 8259 command port at `0x20`
and a data port at `0x21`. With `pit: true`, the board wires OUT0 to
IR0 by default. The other IRQ inputs are grounded. The PIC latches a
rising edge, retains masked requests, exposes INT through a probe, and
supports fixed priority with explicit EOI. The polling lesson keeps INTR idle and services the request by issuing
OCW3 and reading the poll word.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --pic
```

The ROM writes the IRQ0 poll word `0x80` to the POST latch, sends EOI and
halts. The JSON includes the solved timer and interrupt levels, PIC
request and in-service bits, and the interrupt mask. Changing the IRQ
wire to another input changes the IRQ number in the poll word.

## Optional wired CPU interrupt lesson

Pass `interrupts: true` together with `pic: true` and `pit: true` to wire
PIC INT to 386DX INTR and route the decoded INTA# strobe back to the PIC.
The CPU samples maskable INTR at an instruction boundary with IF set and
observes the STI delay. An accepted interrupt wakes HLT. The two
acknowledge cycles yield the vector, followed by a wired IVT read and
three acknowledged stack writes. Real-mode IRET reads the saved frame
over the same SRAM bus.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --irq
```

The ROM installs vector 8 in SRAM, starts the PIT, and sleeps. Its
handler writes a RAM marker, sends EOI and returns. The interrupted
program reads the marker, reports POST `0x86` and halts with SP restored.
This path covers maskable interrupts with an aligned 16-bit real-mode
stack and IVT; protected-mode vectors and NMI remain separate milestones.
