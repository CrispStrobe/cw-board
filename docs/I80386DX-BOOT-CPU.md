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
one code byte at a time to the phase bus. It runs the
[full instruction set](#full-instruction-set). It plans the common real-mode
forms itself, which began with
`JMP FAR ptr16:16`, `CLI`, immediate MOV into AL/AX/EAX or DX, `MOV DS, AX` or `MOV ES, AX`,
direct `MOV` between AL/AX/EAX and a 16-bit memory offset, byte IN and OUT with an
immediate or DX port, `TEST AL, imm8`, `CMP AX, imm16`, short `JZ`, `JNZ` and `JMP`, and `HLT`.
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
constructs an ideal digital topology with four 62256 SRAMs and four
read-only 28c256 EEPROM models by default. It maps the default SRAM from
`0x0000` to `0xFFFF`, ROM from `0xFFFF0000` to `0xFFFFFFFF`, and the default ROM alias from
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
package requires a driven CLK2. The optional bus-hold lesson enables
HOLD and HLDA. LOCK# is asserted during the interrupt-acknowledge pair.
[Address pipelining](I80386DX-BUS.md#address-pipelining) is optional.
A [387](#numeric-coprocessor) is optional.
The CPU accepts maskable interrupts only with the optional wired PIC
interrupt path.
The caller still defines the simulated phase boundaries. A connected
CLK2 establishes a defined input level here. Clock edges, reset latency,
the Circuit Editor palette and graphics remain separate milestones.

This profile uses fixed-width 32-bit memory banks, an ideal address
decoder, and instruction-boundary CPU inspection. HLT stops instruction
execution without a bus cycle unless the board has the
[halt cycle](#halt-and-shutdown-cycles).

### Full instruction set

Instructions outside the planned forms run on the shared 386 core through
[`i80386dx-general-path.js`](../src/experimental/i80386dx-general-path.js).
The core stops at each read which has not arrived, the cycle runs on the pins,
and the instruction starts again with the completed cycles replayed. Every
cycle therefore happens once and in order. This covers 32-bit code, protected
mode, paging, virtual-8086 mode, task switches, string repeats, locked
read-modify-write cycles, and exceptions through the guest's own vectors.
Sections below which name an instruction "outside the wired subset" record
where a boot stopped at the time.

On wiring with a proven memory map, protected-mode code runs in direct batches,
paged or not. An instruction which memory and the TLB answer completely runs
once, and its writes, locked ones included, follow when it has ended. It may miss the
TLB once if the page tables need no new accessed or dirty bit; the batch then makes
the two reads itself. Another TLB miss, a fault, a task switch, a port access or a batch without room for the whole
instruction takes it back and starts it again cycle by cycle, so its transfers
and phases stay the same. Other wiring still settles every phase on the nets,
as does address pipelining.

| Protected-mode code, median host CPU of 5 runs | Before | After |
|---|---:|---:|
| 32-bit loop without paging | 499,000 | 1,442,000 |
| The same loop, paged | 433,000 | 1,236,000 |
| Paged ring 3 loop with `LOCK INC` and timer interrupts | 69,000 | 386,000 |

The figures are instructions a second. Planned real-mode loops reach several
million. See the [receipt](receipts/2026-12-23-wired-protected-mode.json).

Common 32-bit instructions no longer enter the core there. Each is decoded once
when its bytes are fetched, and the decoded form then does moves, arithmetic,
shifts, near branches, stack operations and the steps of MOVS and STOS. It
checks limits, rights and the TLB before it changes anything. If a check fails,
or tracing, a breakpoint or an interrupt shadow is active, the core executes the
instruction as before. The same holds for every form without a plan.
The test runs random operands through both and compares registers, flags and the
order of the accesses. These are three interleaved pairs on one shared host,
with 4 MiB of extended memory and HDPMI32 loaded:

| Program, host CPU | Phases | Before | After |
| --- | ---: | ---: | ---: |
| Lua 5 script with 5,000 tables | 201,083,949 | 17.6 to 18.0 s | 11.8 to 12.0 s |
| `gifsicle --info`, which unpacks itself first | 675,259,426 | 36.3 to 37.2 s | 18.4 to 19.0 s |

Both programs and an assembly with JWasm left the same RAM and serial output,
and the same board state at each sample of 65,521 phases.

The batches reach memory through one object. It was a literal with getters, and
V8 keeps the properties of such an object in a dictionary. Defining the getters
afterwards avoids that, with the same phases, states and output. In three more
interleaved pairs `gifsicle --info` fell from 18.0 to 19.1 s to 15.2 to 15.5 s,
and the Lua script from 11.6 to 12.2 s to 10.4 to 11.0 s. A FreeDOS boot from
reset stayed within noise.

A decoded instruction cannot change CR0, the code segment, the interrupt flag
or the debug state, so a run of them tests these once. That took
`gifsicle --info` from 16.0 to 16.6 s to 14.6 to 14.9 s in three pairs of a later
session. The Lua script did not change measurably.

16-bit protected and virtual-8086 code have such plans too, which DOS needs once
a memory manager runs it in virtual-8086 mode, and so does real mode while CS or SS
keeps a 32-bit segment from protected mode, as BSD's boot loaders leave it. Loads of
segment registers are planned in virtual-8086 and real mode only. An instruction whose bytes have not changed
keeps its plan when something is written next to it. Starting the installed
FreeDOS 1.4 from the hard disk and running `DIR` takes
1,000,001,049 phases. Its host CPU time fell from 67.1 to 72.1 s to 44.2 to
50.1 s in three interleaved pairs, with the same RAM and sampled states.

IN, OUT, INS and OUTS run from plans where a device can answer without an effect
on the other nets. The current task's I/O permission map is checked first, with
its bus cycles. With `openBus`, the pull-ups answer a port which no device
claims, and that is known from the wiring. That boot reads three such ports
about 1.3 million times. In three more pairs it fell from 50.4 to 58.0 s to 31.6
to 36.9 s, again with the same RAM and sampled states. Most of the gain comes
from the absent ports: the plans alone took a median 40.8 s to 37.5 s and were
faster in three of four pairs. The Lua script and the real-mode unpacker stayed
within noise in both changes.

Fetched instructions and their plans are kept by the low bits of their physical
address. With 16,384 places, code 16 KiB apart shared one, and that boot made
1.6 million of its plans because DOS, the BIOS and the memory manager evicted
each other. With 65,536 places it makes 0.3 million. Three interleaved pairs
fell from 33.5 to 34.4 s to 30.0 to 31.2 s. Mixing upper address bits into the
index did not help further.

Plans for DIV, MUL, POP r/m, the flag instructions and the far transfers of
virtual-8086 code halved the instructions which the core still runs in that
boot, from 780,720 to 359,976. The time did not change: 25.8 to 26.9 s without
them and 26.2 to 26.7 s with them. They were dropped.

Some of these were tried again with guests which use them more. In OpenBSD 2.2,
CLI, STI and the instruction after STI are 87% of what the core still runs from
400 to 3,500 million phases. With plans for them, five alternating pairs over
2,000 million phases had a median of 54.5 s, against 54.0 s without, and equal
states. One-operand multiplications are 76% of what the core runs while LPQ1
compresses. Plans for them without BigInt, on top of the others, gave a median
of 23.8 s against 24.2 s in three pairs, inside the spread. Both were dropped.

FastDoom uses other instructions: SHLD and SHRD with a constant are about 600,000 of what
the core runs in 400 million phases of its demo, and one-operand multiplications and
divisions 200,000. Three rounds on a busy host, each to 1,200 million phases after the
title, took 129.5, 134.8 and 140.2 s of host CPU without plans for them, 130.1, 130.7 and
146.8 s with SHLD and SHRD, and 134.7, 136.9 and 143.5 s with all of them. The states
were equal. These plans were dropped as well.

Moving the aligned transfers of a repeated MOVS, STOS or SCAS in one loop, up to
the end of a page, was dropped too. It covered 2.2 million transfers of that
boot, with the same phases, RAM and state hashes. Three alternating pairs on a
loaded host took 29.0, 31.0 and 32.0 s without it and 29.5, 31.5 and 30.7 s
with it.

Some details are approximate:

- Updates of a descriptor's accessed bit and a TSS's busy bit do not assert LOCK#.
- Code reads ahead of an instruction which faults may be repeated.
- Such a read may set the accessed bit of the next code page.

The debug registers work: execution breakpoints are faults, data breakpoints
and the TSS debug trap bit are traps, and DR6 collects the reasons. While a
breakpoint is enabled every instruction takes the general path, so the CPU
runs slower. These details are choices rather than checked behaviour:

- A data breakpoint is always reported on its own instruction, as with LE or GE set.
- The pushes of an interrupt or fault entry do not trigger data breakpoints.
- A load of SS does not report a data breakpoint which it meets.
- `MOV` to or from DR4 and DR5 reaches DR6 and DR7.
- Vector 1 clears DR7.GD, and opcode `F1` enters it without a bit in DR6.
- R/W value 2 never matches, and LEN value 2 covers one byte.

`MOV` to or from the TR6 and TR7 test registers raises an error on the host
instead of running.

### Circuit document handoff

[A drawn circuit](I80386DX-CIRCUIT.md) with breadboards builds this board.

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
is byte-level. Add the wired PIC to route UART interrupts through IRQ4
as described below.
[Brickwright #2781](https://github.com/CrispStrobe/brickwright/pull/2781)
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
register at `0x43`. This model has modes 0 to 5, binary and
BCD counts and the read-back command. Bit 3 of a control word does not count
in modes 2 and 3, so 6 and 7 select them too; the status byte then names 2 or 3.
The timer does not answer a read of the control register, which gives `0xff`
with `openBus` and is refused without it. The native timer has only binary modes 0,
2 and 3, without read-back. The board routes byte selects, address, direction and data through
the net solver. Register accesses commit on READY# acknowledgement. Any
counter without wires is refused. Modes 1 and 5 start on a rising gate, so
counter 0 needs its GATE0 wire moved to a signal that changes. An odd count
in mode 3 keeps OUT0 high one clock longer than low.

The board supplies an ideal clock with a four-phase half period. Its
CLK0 wire feeds the counter, which advances on falling edges even during
CPU wait states or when stepping phases after HLT. GATE0 is wired high
and OUT0 goes to an explicit probe. Inspect the solved probe and clock
levels through `snapshot().pit` and use `editWires` to change those
connections. Modes 2, 4 and 5 hold OUT0 low until the next falling edge. This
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
supports explicit and automatic EOI, rotating priority and special mask mode.
Buffered mode (ICW4 bit 3) is accepted and changes nothing, as the board has no
buffer on SP#/EN#. Level triggering is refused, and so is a cascade without the
[second PIC](#second-pic).
The polling lesson keeps INTR idle and services the request by issuing OCW3
and reading the poll word.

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
writes for the three saved stack words. A word spanning two physical bus
words is split across two acknowledgements. Real-mode IRET reads the
saved frame over the same SRAM bus and wraps the 16-bit stack pointer
between saved words.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --irq
```

The ROM installs vector 8 in SRAM, starts the PIT, and sleeps. Its
handler writes a RAM marker, sends EOI and returns. The interrupted
program reads the marker, reports POST `0x86` and halts with SP restored.
This path covers maskable interrupts with a 16-bit real-mode stack and an
aligned IVT. Each saved word must fit within SS, and the entry frame
must fit contiguously within SS. Protected-mode vectors take the
[general path](#full-instruction-set).

## Optional wired COM1 interrupt lesson

Pass `com1: true`, `pic: true` and `interrupts: true` to route COM1
through the wired PIC to the CPU. The UART's IRQ output is connected to
IR4. The board gates it with MCR OUT2, as on the
[PC serial adapter](https://bitsavers.trailing-edge.com/components/national/_appNotes/AN-0491.pdf#page=4).
The ROM installs vector 0x0C, enables receive interrupts, and sleeps
until input arrives. Its handler drains the UART receive FIFO, echoes
each byte, sends EOI and returns to HLT.

```sh
printf 'Wired COM1 IRQ\n' | node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --com1-irq
```

The command waits for IRET before submitting the next byte. The original
`--com1` command remains the polling lesson.

## Optional wired non-maskable interrupt lesson

Pass `nmi: true` to connect a virtual switch to the CPU NMI terminal.
Use `stepPhase({nmiLevel: true})` to drive the switch high and a
subsequent phase with `nmiLevel: false` to release it. RESET drives the
switch low and clears latched requests.

The CPU accepts a low-to-high transition at an instruction boundary even
with IF clear. It fetches vector 2 directly from the IVT. One additional
edge can be retained during service and dispatched after IRET. These are
logical phase transitions rather than minimum CLK2 pulse-width checks.
See section 5.2.9.3 of the
[Intel386 DX datasheet](https://files.tholin.dev/Public/Datasheets/CPUs/80386.pdf#page=66).

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --nmi
```

The ROM sleeps after CLI, reports POST `0x02` from its handler, and
returns to HLT with SP restored.

## Optional wired bus-hold lesson

Pass `hold: true` to connect a HOLD switch and an HLDA probe. Use
`stepPhase({holdLevel: true})` to request the bus and a phase with
`holdLevel: false` to release it. `snapshot().hlda` reports the
solved probe level.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --hold
```

The lesson holds the bus through 16 phases before the first fetch,
then releases it and runs the normal SRAM/POST ROM.

## Optional wired DMA SRAM lesson

Pass `dma: true` to attach a second bus master to the same address,
data, and control nets as the CPU. Call
`requestDMA({kind: 'memory-write', address: 0x503, width: 4, value: 0x89abcdef})`
or supply `kind: 'memory-read'` to read. A request can cover one to four
bytes within the installed SRAM. The requester drives HOLD and waits for
wired HLDA before driving its first transfer. A second request is
refused while the first is pending.

Transfers use the SRAM decoder, byte enables and READY# handshake.
Unaligned requests split at a physical word boundary. Reset cancels
unacknowledged bytes and preserves committed SRAM writes. Read
`snapshot().dma` for `status`, the number of completed bytes and, for
reads, the little-endian `readValue`. Only DMA phase receipts add
`master: 'dma'`.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --dma
```

The ROM loads the DMA-written value and reports POST `0xEF`. The
requester then reads the same value back while the CPU remains halted.
This mode is a programmed bus-master fixture. The 8237 lesson below
adds CPU-programmed channel registers and a peripheral request line.

## Optional wired 8237 channel 2 lesson

Pass `isa8237: true` to connect the primary 8237 control registers and
the channel 2 page register to the I/O bus. The board supports channel 2
byte transfers, and mode bit 5 makes the address count down. The default SRAM occupies page zero. The test
peripheral requests service through a wired DREQ2 net. Each byte runs
through HOLD/HLDA and the existing SRAM READY# path. The peripheral
receives DACK2# and drives the selected data lane for a write, or samples
its own data terminals for a read. After an acknowledged beat, the
shared I8237 model updates the address and count. In single mode the
bus is released between bytes.

Use `stageDMA8237(Uint8Array.of(...))` to attach bytes for a memory write
or `stageDMA8237(length)` to receive bytes from memory. Read the latter
through `dma8237Output()`. Active-high TC reaches the peripheral on the
last acknowledged byte and ends the staged stream. A cut TC wire leaves
the controller's terminal count visible while the peripheral can still
assert DREQ. The solved peripheral levels are available in
`snapshot().isa8237.handshake`.

No DREQ reaches channels 0, 1 and 3. Programs can set and read back their
registers, with the pages of channels 1 and 3 at ports 83h and 82h, and it has
no other effect. A software request on one of them raises
`UNSUPPORTED_DMA_CHANNEL`, as no device would answer it. Port 87h, the page of
channel 0, is not connected.

The fixture models logical bus phases and an ideal byte-lane adapter.
Data transfers on these channels, auto-initialization and full ISA timing
remain separate. The optional AT cascade is covered below. See the
[Intel 8237A transfer-mode reference](https://pdos.csail.mit.edu/6.828/2014/readings/hardware/8237A.pdf#page=5)
and the [PIIX4 ISA signal reference](https://macdat.net/files/pdf/mitac/service_manuals/5031.pdf#page=23).

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --8237
```

The ROM programs channel 2 for four bytes, waits for terminal count,
and reads the value via the CPU bus. POST is `0xEF` and EAX is
`0x89ABCDEF`.

## Optional AT DMA cascade

Pass `atDMA: true` to route primary DMA requests through the secondary
8237 on AT channel 4. Firmware sets cascade mode through port `0xD6`
and unmasks the channel through `0xD4`. Primary HRQ feeds the secondary
DREQ input. The secondary requests HOLD and returns the CPU's grant to
the primary through DACK4#. The primary controller then transfers the
channel 2 byte through the existing SRAM path. See the
[Intel cascade description](https://pdos.csail.mit.edu/6.828/2014/readings/hardware/8237A.pdf#page=5)
and the [IBM AT Technical Reference](https://bitsavers.trailing-edge.com/pdf/ibm/pc/at/6139362_PC_AT_Technical_Reference_Sep85.pdf#page=125).

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --at-dma
```

The ROM moves four bytes via channel 2, using channel 4 only for bus
arbitration. A masked channel 4 blocks the primary request. Before a
grant, software can still change the primary channel's address.

## AT channels 5–7 word transfers

With the same AT configuration, channels 5–7 each have their own DREQ,
DACK# and peripheral terminal-count connection. Firmware programs each
word address, word count and page latch through its own ports.

| Channel | Address port | Count port | Page port |
| --- | --- | --- | --- |
| 5 | C4h | C6h | 8Bh |
| 6 | C8h | CAh | 89h |
| 7 | CCh | CEh | 8Ah |

The board uses fixed priority. When requests are pending together at
arbitration, the secondary services the channel 4 cascade first, then
channels 5, 6 and 7. In single mode the bus is released after each word.
The low bit of each page latch is stored but has no effect on a word
address. See the [IBM AT Technical Reference](https://bitsavers.trailing-edge.com/pdf/ibm/pc/at/6139362_PC_AT_Technical_Reference_Sep85.pdf#page=24).

Use `stageDMA8237(Uint16Array.of(...), {channel: 6})` to write words to
memory. To read words, pass the desired length and call `dma8237Output(6)`
after the transfer. The controller advances the address and decrements the
count once per word, after the wired READY# acknowledgement. Inspect solved
DACK# and TC levels in `snapshot().dmaWords[channel].handshake`.
`snapshot().dma16` remains an alias for the channel 5 snapshot.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --at-dma16=6
```

Select 5, 6 or 7 to boot the corresponding ROM. Each moves two words to
byte addresses 0502h and 0504h, reads them back as EAX `0x89ABCDEF`,
and reports POST `0xEF`. The unqualified `--at-dma16` flag selects
channel 5. The fixture covers transfers within installed SRAM.

## Expanded SRAM and DMA page wrapping

Set `sramBytes: 0x20000` to use the full 128 KiB across the four 62256
chips. CPU bus address A16 now connects to each SRAM's A14 input.
Set `sramBytes: 0x40000` to add four more 62256 chips for 256 KiB. A17
selects the second group of byte lanes through the address decoder.
Set `sramBytes: 0xa0000` for 640 KiB of conventional memory. Five groups
of four 62256 chips cover `00000h–9FFFFh`. DMA page 9 can reach the last
byte of SRAM. The video aperture starting at `A0000h` selects no SRAM.
The default 64 KiB topology keeps the original connections.

The primary DMA counter wraps within a 64 KiB page. The secondary
counts words, can cross the 64 KiB midpoint, and wraps within a 128 KiB
page without changing the page latch. DMA page programming beyond the
installed SRAM raises a fault. With `extendedMemory`, the pages from 10h up
reach the memory there. The addresses pass the A20 gate like those of the CPU,
so a closed gate moves them down by 1 MiB. Linux keeps its diskette buffer above
1 MiB. See the [IBM AT Technical Reference](https://bitsavers.org/pdf/ibm/pc/at/6139362_PC_AT_Technical_Reference_Sep85.pdf#page=26).

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --at-dma-wrap
```

The ROM programs channel 6 at the end of the upper 128 KiB page. The
first word reaches `0x3FFFE` and the second wraps to `0x20000`. The
CPU reads both through the wired bus and reports POST bytes `0xEF`,
then `0xAB`.

## Demand and block transfers

Primary channel 2 and secondary word channels 5–7 accept single, demand,
and block modes. In demand mode the controller holds the grant while the
wired DREQ stays asserted. A falling DREQ allows the in-flight unit to
complete, then releases the CPU bus while saving the address and count.
Reasserting DREQ resumes that transfer. In block mode DREQ starts the
transfer and the grant stays with that channel through terminal count
even if DREQ drops. A higher-priority request waits for the current grant
to end. See the [Intel 8237A transfer-mode reference](https://pdos.csail.mit.edu/6.828/2014/readings/hardware/8237A.pdf#page=5).

Use `setDMA8237Request(channel, false)` to pause a staged peripheral's DREQ
and `setDMA8237Request(channel, true)` to resume it. A completed buffer
automatically drops DREQ. If a block consumes its buffer before terminal
count, the board reports `DMA_PERIPHERAL_UNDERRUN` before an unstaged unit
can reach SRAM. Reset releases the bus and leaves acknowledged writes intact.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --at-dma16=6 --dma-mode=block
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --at-dma --dma-mode=demand
```

The ROMs complete the same SRAM round-trip in all three modes.

## External end of process and auto-initialization

The primary and secondary controllers each have a wired, active-low
external EOP input. Use `setDMA8237EOP('primary', true)` or
`setDMA8237EOP('secondary', true)` to assert the corresponding fixture
input. Pass `false` to release it. An input pulse sampled during a transfer
stays pending through a READY# wait. The acknowledged unit completes,
the controller sets the channel's completion status and releases the
grant, and the fixture discards the untransferred part of that buffer.

Set bit 4 of the channel's mode register to enable auto-initialization.
On natural terminal count or external EOP, the controller reloads the
base address and count and leaves its channel unmasked. A fresh staged
buffer can request service again without CPU register writes. The
diagnostics count natural terminal counts and external ends separately.
See the [Intel 8237A EOP pin description](https://pdos.csail.mit.edu/6.828/2014/readings/hardware/8237A.pdf#page=3)
and [auto-initialize description](https://pdos.csail.mit.edu/6.828/2014/readings/hardware/8237A.pdf#page=6).

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --at-dma-eop
```

The ROM configures channel 6 for auto-initializing block DMA. The CLI
pulses EOP during a READY# wait and checks that only the first word was
transferred. It then stages a new buffer and checks both SRAM words.
The fixture exposes separate logical external EOP input and peripheral
TC outputs. The shared bidirectional electrical pin and full ISA
timing remain separate work.

## Floppy sector read through channel 2

Pass `floppy: true` to connect a diskette controller to the
primary 8237 on channel 2. Mount a raw image as `floppyImage`, a
`Uint8Array`, with optional `floppyGeometry` in the same format as
the uPD765 core. The board copies the image. Without media the controller
reports a failed READ DATA result to firmware. Use `atDMA: true` to
send the floppy request through the secondary channel 4 cascade.

The ROM writes the digital output register at 3F2h, uses the status
register at 3F4h, and sends commands and reads results at 3F5h.
The controller asserts DREQ2, drives the selected data lane under
DACK2#, and advances the sector only after the SRAM cycle reaches READY#.
The FDC receives terminal count through its own wire. With `pic: true`
its IRQ6 output is wired to the PIC. See the [IBM AT diskette adapter interface](https://minuszerodegrees.net/oa/OA%20-%20IBM%20PC%20AT%20Fixed%20Disk%20and%20Diskette%20Drive%20Adapter.pdf#page=40).

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --floppy
```

The ROM reads 512 generated bytes into SRAM at `0x0600`, saves the
seven controller result bytes at `0x0510`, and stores the PIC IRQ6
poll result `0x86` at `0x0518`. The CLI verifies the whole sector and
POST `0x5A`. Controller setup, READ ID and DMA READ DATA are supported.
READ ID names the sectors of a track in turn, and an opcode the uPD765
does not have returns the status 80h without an interrupt. The end of a seek
discards reset statuses which SENSE INTERRUPT has not fetched, as in
[QEMU's controller](https://github.com/qemu/qemu/blob/master/hw/block/fdc.c). Any
command but SENSE INTERRUPT also takes back the IRQ6 of a reset nobody has asked
about, so that its own end makes a new edge for the PIC. The
[FreeBSD 2.0.5 driver](https://raw.githubusercontent.com/freebsd/freebsd-src/releng/2.0.5/sys/i386/isa/fd.c)
ignores the reset interrupt and then waits for the one of RECALIBRATE. MAME's
[uPD765 model](https://github.com/mamedev/mame/blob/master/src/devices/machine/upd765.cpp)
lets the line fall at a command byte too; a datasheet statement is missing. RECALIBRATE
gives up after 77 steps like a uPD765; with `systemServices` it makes 80, the
number of the later [Intel 82078](https://bitsavers.trailing-edge.com/components/intel/_dataSheets/82078_CHMOS_Single-Chip_Floppy_Disk_Controller_Jan94.pdf),
because NetBSD 1.1 finds no drive when the head stands on the last cylinders.
Drives 1 to 3 do not exist and never reach track 0. READ TRACK, the
deleted data and scan commands and drive timing remain separate work.

When SPECIFY turns DMA off, the program moves each byte of a sector through
port 3F5h while bit 5 of port 3F4h is set. No terminal count reaches the
controller then, so it ends after the last sector of the command with the
end-of-cylinder status. The next byte is always ready at once. The interrupt
which the uPD765 raises for each byte in this mode is not modelled, so programs
have to poll.

## Boot an authored diskette sector

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --floppy-boot
```

The reset ROM programs DMA to load the first diskette sector from CHS
0/0/1 into SRAM at `0000:7C00`, the conventional PC bootstrap address.
It waits for IRQ6, accepts vector `0x0E` through the two wired INTA#
cycles, sends PIC EOI and returns through IRET. It then reads the floppy
result, verifies DMA terminal count, and requires the fixture's `55 AA`
signature before jumping to the sector. See the [System BIOS bootstrap reference](https://bitsavers.org/pdf/ibm/pc/ps2/bios/System_BIOS_for_IBM_PC_XT_AT_Computers_and_Compatibles_198908.pdf#page=141).

The authored sector copies its own marker into low SRAM and writes
`0xB7` to POST. An invalid signature reports `0xE1`. A successful
floppy result with unfinished DMA reports `0xE2`. A diskette error
reports its failed ST0 byte. The example uses an owned ROM and payload.
General PC BIOS services and DOS boot remain separate work.

## Two-stage diskette bootstrap

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --floppy-stage2
```

The same reset ROM boots sector 1 at `0000:7C00`. Code in that sector
reprograms channel 2 to read CHS 0/0/2 into `0000:8000`, waits for a new
wired IRQ6, and checks the new floppy result, DMA terminal count and
loaded signature. This uses the controller's READ DATA command and DMA
registers directly. See the [uPD765 programming reference](https://mirror.math.princeton.edu/pub/oldlinux/Linux.old/study/hardware/Floppy/floppy.htm).

The second sector prints `Stage 2` through COM1 and reports POST
`0xD2`. The CLI checks both 512-byte SRAM copies, two DMA terminal
counts, both IRQ6 deliveries, and the serial text. A missing second
sector reports the controller's diskette error. A corrupt second
signature reports `0xE1` before jumping. BIOS `INT 13h` services and
general-purpose disk boot remain separate work.

## BIOS-style INT 13h disk read

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --floppy-int13
```

This variant installs an owned disk service in IVT vector `0x13`. The
first sector calls `INT 13h` with AH=02h and AL=1. The adapter runs the
software interrupt through the wired IVT and stack without issuing a
PIC acknowledge. The ROM programs the floppy DMA, waits for the real
IRQ6, then edits the saved carry flag and returns through IRET. The
call follows the CHS read register and carry conventions for its
supported requests. See [Ralf Brown's INT 13h read entry](https://delorie.com/djgpp/doc/rbinter/id/13/6.html).

The service reads sectors with AH=02h and writes sectors with AH=03h.
Both operations accept 1–63 contiguous 512-byte sectors from either
head of drive A. The service takes the cylinder from CH and explicitly
issues SEEK.
The ROM waits for IRQ6, issues SENSE INTERRUPT STATUS, and verifies both
ST0 and the reported cylinder before programming DMA. With known
double-sided geometry, transfers can continue from head zero to head
one on the same cylinder. The controller switches heads at the last
sector of the first track, and the DMA terminal count stops at the
requested sector. See [Ralf Brown's multitrack read notes](https://fd.lod.bz/rbil/interrup/bios/1302.html)
and [multitrack write notes](https://fd.lod.bz/rbil/interrup/bios/1303.html).
[Floppy controller SEEK and SENSE commands](https://mirror.math.princeton.edu/pub/oldlinux/Linux.old/study/hardware/Floppy/floppy.htm).

The service saves the guest's DS and uses segment zero for its scratch
area and BIOS status. The interrupt frame stays on the guest's stack,
including when the boot loader changes SS after relocating.
The physical range computed from ES:BX must start at or above `0552h`
(or `0500h` with `systemServices`, as described below), fit in installed SRAM, and stay within one 64 KiB DMA page. The BIOS
also checks the active stack range, including the space used by a nested
wired timer IRQ. The last byte may sit at the end of the DMA page.
Equivalent segment:offset pairs select the same page and offset. On success the service returns the sector
count in AL with AH and carry clear. Errors set carry and leave AL
zero. AH reports 01h for an invalid function or count, 03h for write
protection, 04h for a sector error, 09h for an invalid DMA buffer, or
40h for a failed seek.

Writes require a virtual diskette mounted with `floppyWritable: true`.
With known geometry, the BIOS rejects a transfer that would run past
the cylinder before touching the controller. With a custom ROM built
without geometry, transfers use one head and the controller reports an
error at the physical end of the track. Sectors already transferred
retain their data.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --floppy-int13-track
```

The ROM loads the first floppy sector. Its loader requests sectors 2
and 3 together through INT 13h, and the second-stage code reads a marker
from sector 3. The CLI verifies all three sectors across two DMA
services. The second stage prints `Stage 2` and reports POST `0xD2`.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --floppy-int13-seek
```

This image places the second-stage code and data on cylinder 1,
head 1. Its loader requests sectors 2 and 3 into ES:BX=`0800:0000`.
The CLI checks the three IRQ6 deliveries for the boot read, seek and
second read, and verifies both SRAM buffers against the image.
Additional BIOS services and DOS boot remain separate work.


## Floppy sector writes through the wired DMA bus

Mount the disk with `floppy: true` and `floppyWritable: true` to enable
WRITE DATA. The default diskette is write-protected and reports the FDC
status bit for a protected sector. The board keeps a working copy of the
mounted bytes. Call `exportFloppyImage()` to retrieve a copy of the current
image.

During WRITE DATA, channel 2 reads each byte from SRAM and the diskette
controller samples its physical data pins when READY# acknowledges the
cycle under DACK2#. An unfinished sector buffered by the controller is
discarded on reset. An early terminal count ends a short write with the
remaining sector bytes zero-filled by the uPD765 core. See the [uPD765
write command reference](https://mirror.math.princeton.edu/pub/oldlinux/Linux.old/study/hardware/Floppy/floppy.htm).

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --floppy-write
```

The ROM reads sector 1 into SRAM, changes two dwords, writes the result
to sector 2, and reads sector 2 back into a separate SRAM buffer. The
CLI checks all 512 bytes in both the exported image and the readback
buffer. Each operation delivers its own wired IRQ6. The ROM reports
POST `0xD6`. The BIOS AH=03h service uses the same wired transfer
path. On-disk export from the Brickwright app remains separate work.


## Eject and replace a wired floppy

Save the working image with `board.exportFloppyImage()` before ejecting
if you need to keep guest writes. Call `board.ejectFloppy()` to empty
drive A and `board.replaceFloppy(image, {writable: true})` to install a
replacement without resetting the CPU. Replacement media uses the
drive's existing geometry. The board copies the input and uses write
protection by default. Both media operations return `false` while the
controller is busy.

Guest code can read the disk-change latch on bit 7 of the controller's
digital input register at port `03F7h`. Inserting or ejecting a disk
asserts the signal. Moving the head with a disk installed clears it.
BIOS data transfers from an empty drive set carry and return AH=80h
(drive not ready). AH=01h reports the same saved status. See [BIOS disk
operation status codes](https://fd.lod.bz/rbil/interrup/bios/1301.html).

## BIOS disk status and write CLI

The ROM records the result in the BIOS data area at `0040:0041`.
AH=01h returns that status in AH and sets carry when the saved
status indicates failure. A successful read, write or reset clears the
saved error. The handler restores the caller's DS and uses the same
status byte regardless of where the caller's stack resides.
See [Ralf Brown's INT 13h status entry](https://fd.lod.bz/rbil/interrup/bios/1301.html).

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled --floppy-bios-write
```

The boot sector reads sector 2 through INT 13h, modifies its contents,
writes it back, and reads it into another SRAM buffer. The CLI opts
into writable media and verifies all 512 bytes in both the exported
working image and the separate readback buffer. The original input
bytes are preserved. See [Ralf Brown's INT 13h write entry](https://fd.lod.bz/rbil/interrup/bios/1303.html).

## BIOS sector verification

INT 13h AH=04h uses the same sector count and CHS range as a floppy
read. It leaves ES:BX intact and uses no guest DMA buffer. The ROM
issues READ DATA with channel 2 in 8237 verify mode. Channel 2
acknowledges the floppy controller and advances to terminal count
while memory and I/O read and write strobes stay inactive. The
controller still returns its normal status through IRQ6.

On success the service returns the number of sectors verified in AL
with AH and carry clear. Invalid addresses and unavailable media use
the same status codes as reads. Raw sector images carry no recorded
CRC fields, so verification checks the modeled sectors and controller
status. See [BIOS verify sectors](https://fd.lod.bz/rbil/interrup/bios/1304.html)
and the [8237A transfer modes](https://pdos.csail.mit.edu/6.828/2018/readings/hardware/8237A.pdf#page=6).

## BIOS format track

Format utilities can call INT 13h AH=18h with the highest cylinder in CH
and sectors per track in CL. For the mounted geometry, the service returns
the diskette parameter table in ES:DI. The caller can install the returned
pointer in INT 1Eh if needed. Legacy AH=17h accepts type 01h on 320/360 KB
profiles, 03h on 1.2 MB, and 04h on 720 KB. Use AH=18h for 1.44 MB and
other configured layouts. Both setup calls validate the request before
any track writes. A geometry or type mismatch returns AH=0Ch, and valid
requests on an empty drive return AH=80h. See [BIOS format
type](https://fd.lod.bz/rbil/interrup/bios/1317.html) and [BIOS media
type](https://fd.lod.bz/rbil/interrup/bios/1318.html).

For writable drive A media, INT 13h AH=05h formats the sectors listed
at ES:BX on the cylinder in CH and the head in DH. Set DL to zero and
AL to the number of four-byte cylinder, head, sector and size records.
Each record must name a sector on that track in the mounted geometry
and use size code 2 for 512-byte sectors. The BIOS reads the format gap
and filler bytes from the table at INT 1Eh. The table must be readable
through byte 8, specify size code 2, and allow at least AL sectors.
A null vector uses the ROM defaults, including filler 0xF6. DMA
channel 2 sends the list to the controller, which fills each listed sector
in the working image. If a later record fails, sectors already formatted
retain their fill bytes.

An invalid table returns AH=01h, a protected disk returns AH=03h, an
invalid sector ID returns AH=04h, and an invalid DMA buffer returns
AH=09h, with carry set in each case. The same BIOS status byte is
available through AH=01h. See [BIOS track formatting](https://fd.lod.bz/rbil/interrup/bios/1305.html)
and the [diskette parameter table](https://fd.lod.bz/rbil/interrup/bios/1e.html).

## BIOS disk reset

Call INT 13h with AH=00h and DL=0 to reset drive A. The ROM masks DMA
channel 2, pulses the floppy controller's reset line, waits for IRQ6,
drains the four reset completions, and restores the controller's transfer
settings. It then recalibrates the drive to track zero, retrying when the
head needs more than 77 steps. The next read or write reprograms and
unmasks channel 2. A successful reset returns AH=00h with carry clear.
An unsupported drive returns AH=01h with carry set. A failed
recalibration returns AH=40h with carry set. See [Ralf Brown's INT 13h
reset entry](https://fd.lod.bz/rbil/interrup/bios/1300.html).

## BIOS diskette geometry

Use `createI80386DXMemoryBoard({enabled: true, floppy: true,
floppyBIOS: true, floppyImage, pic: true, interrupts: true})` to boot
drive A with the built-in BIOS.
The low ROM alias must be enabled. Supply a named uPD765 layout or pass
an explicit `floppyGeometry` for custom media. Standard layouts can also
be inferred from image length. The board configures the ROM from the
controller's resolved geometry, as the INT 13h CLI does.

To build a ROM separately, pass the mounted disk's geometry to
`createI80386DXFloppyBootROM({int13: true, floppyGeometry, sramBytes})`.
Use the board's SRAM size when building the ROM separately. The BIOS
supports one-based layouts with 512-byte sectors and up to 256 cylinders,
two heads, and 63 sectors per track.

The disk BIOS sets the installed conventional memory in KiB at
`0040:0013`. INT 12h reads that BIOS Data Area word into AX over the
wired memory bus. [INT 12h memory size](https://fd.lod.bz/rbil/interrup/bios/12.html).

INT 13h AH=08h returns the last cylinder and sector in CX, the last head
and drive count in DX, and the BIOS type code in BL for a recognized
format. Custom layouts return BL=0. ES:DI and the INT 1Eh vector point to
the same ROM-resident parameter table. The BIOS uses the configured
values without seeking, requesting DMA, or changing the mounted image.
If no geometry is configured, or DL requests another drive, the call
returns AH=07h and sets carry. [INT 13h drive parameters](https://fd.lod.bz/rbil/interrup/bios/1308.html).

When geometry is configured, BIOS reads and writes check the cylinder,
head, and full sector range before initiating a seek or DMA. A bad
cylinder returns AH=40h. A bad head or sector range returns AH=04h.
In particular, a write that extends beyond the end of the track leaves
every sector unchanged.

## Relocating a boot sector and probing a raw diskette

The boot adapter executes MOVSB and MOVSW with or without REP as separate
physical source reads and destination writes. The instruction engine
performs one repetition at a time, so the existing interrupt boundary
remains between repetitions. A zero repeat count issues no data cycle.
The adapter checks both segment limits before issuing the source read.
The normal byte-lane rules handle words that cross a bus boundary.

Use a standard-size raw floppy image with this diagnostic CLI. It mounts
media read-only, enables the disk BIOS for the mounted geometry, and
provides 256 KiB of wired SRAM by default. Use `--ram-kib=64|128|256|640`
to select a size. The JSON reports the configured `ramKiB`, final CS:IP,
POST, serial output, DMA count and any circuit fault.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled \
  --floppy-image=/path/to/boot.img --phase-budget=24000
```

Add `--timing` to report wall time, host CPU time, bus phases per
second, and retired guest instructions per second for the requested
run. The measurement starts after board construction and reset.
Disk and UART waits count toward bus phases and wall time, so report
the boot stage and phase budget when comparing runs. The compiled PGA
checks package power, CLK2 and fixed inputs on the initial phase and
when the solver publishes a change on those nets. The CPU still
samples its active bus and interrupt inputs as the phases advance.
Compiled memory adapters read address and data pins as words
from the settled circuit and drive read data through the eight output
pins together. The registered memory model handles bus turnaround,
high-impedance release and trailing-edge write commits. Floating,
unknown and conflicting inputs still raise circuit faults before peer
memory writes can commit.
The default
budget is 24,000 phases. An explicit budget must leave room to count
the reset phase within JavaScript's safe integer range.

For long boots, add `--progress-phases=524288` to print a JSON progress
record to stderr after every 524,288 phases. The records provide the
guest CS and IP, retired instructions, floppy DMA byte count, and
serial bytes since the last record. With `--timing`, each progress
record also includes cumulative elapsed time, host CPU time, and
throughput since reset. The final JSON report on stdout contains the
full serial transcript.

A boot ROM halt, exhausted phase budget, or circuit fault exits with a
nonzero status. A guest halt only indicates that execution reached a
halt instruction in guest code.

The built-in floppy BIOS installs a serial teletype when the board has
`com1: true`, as it does in the raw-image CLI. INT 10h AH=0Eh sends AL
to the wired COM1 UART at 9600 baud, 8N1. The handler waits for the UART
and preserves the caller's registers and flags. The CLI includes bytes
already transmitted in its `serial` field even if execution later faults.
The same COM1 configuration provides character input for INT 16h.
AH=00h and AH=10h wait for a byte. A blocking read keeps hardware
interrupts enabled if the caller entered with IF set, and always with an
AT keyboard, whose keys only arrive by IRQ1. There the boot sector also
starts with interrupts enabled, as from a hard disk. AH=01h and AH=11h
set ZF when no key is ready and otherwise peek at the pending key.
AH=05h queues the scan-code and character pair in CX and returns AL=1
if the BIOS data area keyboard buffer is full. Reads and peeks return
the character in AL and the scan code in AH. COM1 bytes enter with a
zero scan code. The buffer starts with 15 usable slots and follows the
head, tail and bounds in the BIOS data area, so a guest can flush it
using the usual BIOS data area pointers.
[Keyboard buffer head](https://fd.lod.bz/rbil/memory/keyboard/m0040001a.html).
[Store a BIOS keystroke](https://fd.lod.bz/rbil/interrup/bios/1605.html).

The AH=02h and AH=12h queries return zero shift flags and preserve
queued input. COM1 carries character bytes and has no modifier-key state.
[Keyboard shift flags](https://fd.lod.bz/rbil/interrup/bios/1602.html).
[Extended shift flags](https://fd.lod.bz/rbil/interrup/bios/1612.html).

The raw-image CLI accepts a UTF-8 input string through `--serial-input`.
To queue a menu
choice when the prompt appears, use these arguments with the raw floppy
command and a phase budget that reaches the menu.

```sh
--serial-after='Select from Menu' --serial-input=2
```

Repeat `--serial-after` and `--serial-input` in matching order to answer
multiple prompts. Each marker must appear in COM1 output after the
previous reply has been queued. The CLI waits for room in the receive
buffer before sending each byte. The JSON field `serialInputBytes`
counts bytes accepted by COM1 during the run.

Use `--serial-until=marker` to stop successfully when the marker appears
after all queued replies. The report then contains
`outcome: "serial-marker"` and `serialMarkerReached: true`. The command
returns a nonzero exit status if the guest faults, halts, or exhausts
the phase budget before the marker arrives. By default, markers match
literal UART bytes, including terminal escape sequences.

Use `--serial-match=plain` for prompts whose characters are separated
by BIOS terminal commands. The CLI ignores CSI and ESC 7/8 commands
when matching reply and stop markers. JSON output and progress
reports preserve the raw UART transcript. For example, to decline
the FreeDOS 1.4 installer over COM1, use these arguments.

```sh
--serial-match=plain --serial-after='[Y,N]?' --serial-input=$'n\r'
```

Pass `--save-floppy=updated.img` together with `--floppy-image=boot.img`
to let the guest write to a copy of the input image. The CLI saves the
copy after a successful guest halt or serial stop, once the floppy
transfer has finished. The output path must be new. A phase-budget
stop or a fault leaves no saved image, and the CLI says so.

### Save and resume a wired boot

At a serial marker or phase-budget stop, `--save-checkpoint=state.chk`
saves a new file at the following resumable instruction boundary. The
wired DMA master and FDC must have released the bus and finished the
transfer. The report's `checkpointPhase` records the exact saved phase,
including any extra phases needed to reach that boundary. The original
floppy stays read-only unless you explicitly request a writable copy.
Checkpoint files are local Node/V8 data. Use a checkpoint you produced
with this runner and keep the original disk image, RAM size, board
package, net backend and write-protection settings for restore.

The following run boots the official FreeDOS 1.4 1.44 MB floppy, picks
English, declines installation and looks for the command prompt.
Allow time for hundreds of millions of physical phases.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled \
  --floppy-image=/path/to/144m/x86BOOT.img --ram-kib=640 \
  --phase-budget=380000000 --progress-phases=4194304 --timing \
  --serial-match=plain --serial-after='Select from Menu' --serial-input=1 \
  --serial-after='[Y,N]?' --serial-input=$'n\r' --serial-until='A:\>' \
  --save-checkpoint=/path/to/wired-dos.chk
```

If the run exhausts its phase budget, inspect `outcome` and resume the
same checkpoint with an additional budget. Use a fresh output filename
when saving a later checkpoint. Once the prompt has been reached,
resume it and attach the terminal to the wired COM1 UART.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled \
  --floppy-image=/path/to/144m/x86BOOT.img --ram-kib=640 \
  --resume-checkpoint=/path/to/wired-dos.chk --terminal
```

The terminal sends Enter as carriage return, replays the captured COM1
screen and streams new guest bytes on stdout. End input or press
Ctrl-C to close the terminal. For automated command tests, pair `--serial-input=$'ver\r'`
with `--serial-until='A:\>'` instead. Watch `resumedFromPhase` to
confirm the process loaded the saved board before running new phases.

### Boot directly to FreeCOM

For an interactive shell, prepare a copy of the official 1.44 MB
FreeDOS 1.4 boot floppy with a short startup configuration. The
preparer verifies the release image and changes only the contents of
`FDCONFIG.SYS` and `FDAUTO.BAT`. The kernel, FreeCOM interpreter,
disk geometry and installed files stay in place. The wired CPU runs
the floppy loader and DOS normally, then reaches the shell without
running the installer or language menu.

```sh
node scripts/prepare-i80386dx-freedos-shell.mjs /path/to/144m/x86BOOT.img /path/to/shell.img
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled \
  --floppy-image=/path/to/shell.img --ram-kib=640 --phase-budget=80000000 \
  --serial-match=plain --serial-until='A:\>' --timing \
  --save-checkpoint=/path/to/shell.chk
```

Pass `--freedos-shell` to boot straight to the shell from the original
release image. The launcher verifies the original image, prepares the
shell copy in memory, and defaults to 640 KiB of SRAM. Use the same flag
and original image when resuming a checkpoint created this way.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled \
  --floppy-image=/path/to/144m/x86BOOT.img --freedos-shell --terminal \
  --save-checkpoint=/path/to/shell.chk
```

The compiled JavaScript devices are the default for the full floppy board.
Resume `shell.chk` with that copy of the floppy. `timing.startupMilliseconds`
reports file I/O and board setup. Execution timing begins at the
restored phase.

The shell-only floppy reached `A:\>` from reset after 73,020,416
wired phases, in 9 minutes 4 seconds elapsed and 5 minutes 10 seconds
of host CPU time. The checkpoint was saved at phase 73,020,421.
Starting a fresh terminal process restored and displayed the prompt
in 1.91 seconds on the same host. Running `VER` and `DIR /B` then
returned to the prompt within 12.96 seconds of launching the terminal.
The listing contained all five visible FAT12 root entries.

### Benchmark boot and DOS commands

Use the original release image in `stock` mode or the output of the
shell-image preparer in `shell` mode. Both start at reset and wait for
`A:\>` over wired COM1. The benchmark reports startup time, host CPU
time, elapsed time, and emulated phases. It times each command from
serial input to the next prompt.

```sh
node scripts/bench-i80386dx-freedos.mjs stock /path/to/x86BOOT.img /path/to/wired-net-kernel.wasm
node scripts/bench-i80386dx-freedos.mjs shell /path/to/shell.img /path/to/wired-net-kernel.wasm
node scripts/bench-i80386dx-freedos.mjs resume /path/to/x86BOOT.img /path/to/wired-net-kernel.wasm /path/to/prompt.chk VER 'DIR /B'
```

With no command arguments, the benchmark runs `ECHO`, `VER`,
`DIR /B`, `TYPE FDCONFIG.SYS`, and `DIR` in order. The `resume`
mode reports checkpoint restore separately and skips the cold boot.
The floppy remains read-only in each mode. Pass `js` in place of the kernel
path to measure the default compiled JavaScript devices.

The December 20 run reached the prompt in 388,004,864 phases with the
original floppy and 73,020,416 phases with the shell-only floppy.
The stock run took 16m 47s elapsed on a CPU worker. The shell-only run
took 18m 50s elapsed on the busy Apple M1, with 3m 30s of CPU time.
Compare phase counts across those hosts. The receipt includes verified
command timings, paired backend measurements, and the native memory
region sample. [December 20 benchmark receipt](receipts/2026-12-20-wired-freedos-prompt.json)

### Try the native wired kernel

Build the freestanding kernel with a Wasm-capable Clang and LLD.

```sh
mkdir -p /path/to/kernel-build
CLANG=/path/to/wasm32-clang node scripts/build-wired-net-kernel.mjs /path/to/kernel-build
HARRIS_NET_WASM=/path/to/kernel-build/wired-net-kernel.wasm node --test \
  test/i80386dx-native-bus.test.mjs test/i80386dx-native-memory-region.test.mjs \
  test/i80386dx-native-uart.test.mjs test/i80386dx-native-pit.test.mjs
```

On the populated floppy board, `--native-bus=kernel.wasm` selects
the CPU and DMA bus sequencers, `--native-uart=kernel.wasm` selects
COM1 and `--native-pit=kernel.wasm` selects the wired 8254 counter 0.
These optional engines share the board's checkpoint format with
their JavaScript equivalents. The populated floppy board resolves
the complete circuit on the JavaScript phase scheduler. The bus adapter
checks clock order against the live Wasm state. One closing-phase query
identifies the pins needed for a possible acknowledgement. The resolved
READY# level gates further sampling, so a high READY# stalls the transfer
without sampling BS16# or the data bus.

For independent transfers, `board.createNativeMemoryRegion(wasmBytes)`
admits a fresh signal-pin or PGA132 board with ROM, up to 640 KiB of
SRAM, and optional COM1 and 8254 timer. PGA power and other fixed
package inputs must retain their original sole drivers. After `resetMemoryBus()`,
use `submitMemory(transfer)` and `runMemory(phases, {holdReady})`
to drive the physical pins through a wait. `runIdle(phases)` advances
the clock while the host has no transfer to submit.

`runMemoryBatch(transfers)` accepts up to 1,024 independent requests
and returns their receipts in order. It yields at a COM1 output byte
or an edge on the PIT probe. If the result includes `pendingTransfer`,
finish that transfer with `runMemory()` before submitting the
remaining requests. Otherwise resume with the requests after the
last receipt. The region uses the actual net map, including edited
wires. `board.createNativeExecution(wasmBytes)` connects the existing
CPU interpreter to those physical transactions. This hybrid runs the
COM1 ROM from the CLI with signal pins or `--pga`. A rebuilt kernel
batches the remaining byte reads of an already decoded instruction.
Each fetch still clocks the physical bus, and a PIT edge can suspend
the batch with a pending transfer. The host writes batch commands into
Wasm memory and reads receipts from it directly. The populated floppy
board uses the JavaScript phase scheduler for PIC interrupts and DMA.

```sh
printf 'Wired COM1\r\n' | node scripts/run-i80386dx-memory-board.mjs \
  --experimental --compiled --com1 --native-region=/path/to/kernel-build/wired-net-kernel.wasm
```

A ROM loop writing and reading wired SRAM completed 524,288 phases
with the same processor state, bytes and write counts in three
paired runs. Median host CPU time fell from 1.36 seconds on the
compiled JavaScript board to 0.62 seconds with hybrid execution.

```sh
node scripts/bench-i80386dx-wired-region.mjs /path/to/kernel-build/wired-net-kernel.wasm
node scripts/bench-i80386dx-wired-region.mjs /path/to/kernel-build/wired-net-kernel.wasm --pga
```

With 640 KiB and PGA132 wiring, the batched region used 15% less CPU
across three SRAM-loop pairs. Both paths matched CPU state and all
20 SRAM banks. Full shell-only cold boots with compiled JavaScript
devices and per-phase Wasm devices both took 73,020,416 phases.
JavaScript used 126.5 CPU seconds versus 129.8 for per-phase Wasm.
The stock-prompt replay and individual timings are in the
[expanded benchmark receipt](receipts/2026-12-20-wired-freedos-pga-region.json).

The populated floppy board still schedules the PIC, 8237, floppy and
full PGA wiring in JavaScript. In paired 700,000-phase windows on
the 1.44 MB FreeDOS boot, settling and driver changes reduced median
host CPU time from 6.48 to 5.82 seconds early in startup and from
4.79 to 4.52 seconds during the installer. Both variants produced
the same board reports. Calling the Wasm bus, UART and PIT per phase
took 6.21 and 5.03 CPU seconds. The circuit uses the JavaScript
devices by default.

The populated compiled board now schedules bank updates from changed
physical nets and samples identical ordered address nets once per
settlement pass. Three interleaved pairs ran `DIR /B` from the saved
original FreeDOS prompt. Median execution time fell from 9.46 to 7.53
seconds elapsed and from 10.23 to 8.28 seconds of host CPU time. Each
run returned to the next prompt after 4,903,936 phases and produced the
same listing and board report. In two additional pairs covering the
first 750,000 cold phases, median host CPU time fell from 2.43 to 2.03
seconds with matching reports.

Memory settlement now watches a bank's data pins during writes.
During reads it still responds when an output is wired back to an
address or control pin. The board keeps turnaround and write-edge
passes, reuses settled addresses, and samples I/O selects from their
bound physical pins. Compared with the preceding revision, three pairs of the same `DIR /B` workload reduced median
elapsed time from 7.51 to 6.69 seconds and host CPU time from 8.26 to
7.41 seconds. Two paired 750,000-phase starts reduced median host CPU
time from 2.21 to 2.07 seconds. The command and startup reports matched
at the same physical phase counts.

The next revision used settled changes on the DMA request pins to
schedule request samples. DMA register writes and resets still
trigger a fresh sample. Packed pin reads now check several lanes at
a time, and the boot decoder waits for the known remaining
instruction length while the CPU fetches every byte on the bus.
In three interleaved pairs, the same saved-prompt `DIR /B` took 6.10
seconds elapsed and 6.79 seconds of host CPU time, down from 6.89
and 7.57 seconds respectively. All runs completed the same 4,903,936
wired phases and returned identical board reports and output. In
two paired 750,000-phase starts, median host CPU time fell from 1.92
to 1.82 seconds.

The board now refreshes COM1, floppy IRQ, DMA request and EOP outputs
after the events that can change them. The compiled solver also
retains a word evaluator's previous output so it can drive just the
changed bits. In three pairs from the saved original prompt, median
`DIR /B` execution fell from 6.01 to 5.75 seconds elapsed.
`COPY FDCONFIG.SYS NUL` fell from 6.65 to 6.01 seconds over three
pairs. Output, final board reports and physical phase counts agreed
in every pair. Two pairs at reset also matched through 750,000 phases,
with median host CPU time falling from 2.03 to 1.98 seconds.

The compiled solver now resolves and publishes changes in the same pass
when none of the dirty wires feed an evaluator and no work is pending.
The 386DX board also reuses its CPU and DMA output vectors. In three
pairs from the original FreeDOS checkpoint, median elapsed time fell
from 5.97 to 5.46 seconds for `DIR /B` and from 6.27 to 5.75 seconds
for `COPY FDCONFIG.SYS NUL`. The output, board reports and physical
phase counts matched for both commands. In two paired 750,000-phase
starts, median host CPU time fell from 1.81 to 1.75 seconds with
matching reports.

The compiled 386DX memory decoder is scheduled by the physical nets on
its address, lane and control inputs. A change confined to a decoder
output can publish in the passive settlement pass. An output wired
back to an input still schedules the decoder through the shared net.
Checkpoint replay recomputes the decoder once from the restored wires
and then continues with input-only scheduling.

The compiled board updates only changed bits of a byte while a memory
bank keeps driving its data bus. Initial output, release, and drive
after release still address all eight lanes. Other devices can drive
the shared nets independently and the solver still resolves contention.

The board sets RAM WE# high at the start of the first phase, including
after checkpoint replay. Each write pulse then releases WE# when it
completes. The PIC publishes INT after a state change, including reset
and a committed poll read. PIT output changes reach the PIC before IRQ
sampling. A late PIT register access can still update the wire at the
end of the phase.

READY# is driven low for an acknowledgement and restored high at the
start of the next phase. The bus master samples the resolved READY# pin
on the relevant clock edge. The compiled controller skips its separate
check only when its output is the sole driver of that pin. The PIT clock
driver updates on divider edges. The compiled timer uses that divider
level when it is the sole CLK0 driver and caches GATE0 when wired solely
to VCC. When the PIT and PIC share the board's reset driver, they reuse
one resolved sample. Other wiring uses the individual pin checks.
When READY# connects only to its controller and the bus masters, its
release settles with the next circuit update, before the next closing
edge. CLK0 likewise settles with the next update when wired solely to
the PIT. Extra consumers retain their original settling boundary.

When byte peripherals share physical address and lane-select nets, the
compiled board looks up their fixed port map using the resolved pins.
Individually wired selects and overlaps still use the per-device checks.

Bus acknowledgements extract the selected bytes with shifts and masks.
Four-byte values retain their unsigned representation, including reads
and writes with the high bit set.

When idle memory banks share power and command nets, the compiled solver
checks those nets together. It skips a bank's preview when both commands
are inactive, or when the bank's resolved select is high and the power
and command levels are valid. The solver maintains the deselected mask
as nets publish, so checking idle banks requires no separate select
read. Active banks still preflight and commit together, and unresolved
inputs go through the bank's ordered pin checks.

The masked memory solver consumes data-pin notifications while a bank
is writing. Entering a write cycle samples the settled pins after
turnaround and discards notifications from before the first active write.
If a preview requests no further sample and leaves the board-owned
data drivers unchanged, the solver can finish without another net pass.

The compiled board compares the CPU's address, data and control vectors
between phases. It sends a group to the pin drivers only when its value
or release mask changes. The first phase publishes all three groups,
including after checkpoint replay.

The compiled AT DMA board reuses the primary arbitration sample for
secondary HOLD when primary HOLD is the only driver on the DREQ4 net.
Other wiring still samples DREQ4 after the timer and PIC outputs settle,
so a level change or contention during those updates remains visible.
On a dedicated DREQ4 net, the board publishes the primary HOLD value
from arbitration directly. Idle DACK# and terminal-count nets with a
sole controller driver keep their last sample. The HLDA probe reuses
the bus owner's sample when they share a net. Rewired handshake and
probe nets still use their resolved levels.

The compiled solver stores a wire's logic level and contention in one
byte for each of the resolved and published states. Contention changes
still notify watchers when the logic level stays X. Driver snapshots
commit even when a change leaves the resolved wire state unchanged.

Direct board callers can use `serialIn(byte, {waitForRoom: true})` to
retry a full receive buffer. Calling `serialIn(byte)` models immediate
arrival, including UART overrun.

After relocation, the wired adapter handles the loader's BP-relative
stack locals, sector arithmetic, and far pointer loads. It uses the
wired SRAM bus for near calls, returns, word stack transfers and LODSB.
Words and far pointers that cross a data-lane boundary use the same
physical split as direct operands. The adapter checks segment limits
before issuing an operand transfer.

The loader updates its sector and segment counters with word ADD and
ADC against BP-relative operands. The adapter reads the operand over
the wired bus, lets the CPU core compute the result and flags, and
writes the result back to the same address. An unaligned word can
take two read cycles and two write cycles. The updated instruction
pointer and flags become visible after the final write is acknowledged.

For CMPSB and CMPSW, the adapter reads DS:SI and ES:DI in that order.
The CPU core advances the pointers. REPE stops at unequal operands,
REPNE stops at equal operands, and both stop when CX reaches zero.
The initial comparison runs with any
incoming ZF when CX is positive. Each completed comparison is an
instruction boundary. A zero repeat count issues no data cycle.
The directory scanner can then use ES-relative reads for the entry
fields and its end-of-directory marker.

The FAT12 loader reads packed cluster links with LODSW and writes a
word-sized cluster list with STOSW. LODSW uses DS:SI and STOSW uses
ES:DI, and both follow the direction flag. The adapter also admits
the BP-relative load of DS, the word arithmetic that converts
clusters to sectors, and a far jump through a pointer on the caller's
stack. These memory operations retain the wired bus's segment-limit
checks and split-word transfers.

The official FreeDOS 1.4 Floppy Edition's `144m/x86BOOT.img` transfers
its first sector through the FDC, relocates it to `1FE0:7C00`, and sets
SP to `7BA0`. The loader computes the FAT and root-directory locations
and sends its progress dot through COM1. Its first directory read
requests a buffer at `1FE0:63A0` (physical `261A0h`). The BIOS selects
DMA page 2 and reads the sector into that buffer. The loader copies
the sector with REP MOVSB, updates the counters on its relocated
stack, and starts the next directory-sector read. At 30,000 phases
the compiled raw CLI shows `.` on COM1 and 1,369 DMA bytes with the
second directory transfer still in progress. This probe uses an
unpacked image supplied at runtime.
[FreeDOS 1.4 release downloads](https://www.freedos.org/download/).

For a shorter FAT probe, a copy of that image keeps the FreeDOS boot
sector and the complete 91-sector kernel, with a one-sector root
directory and a one-sector FAT in each mirror. The rebuilt FAT
renumbers the kernel's clusters. The wired CPU walks that chain and
enters INT 13h for the first kernel sector. At the 51,500-phase budget
the compiled run reports `...` on COM1 and 1,536 DMA bytes for the
boot, directory, and FAT sectors. The next sector transfer is still
being set up.

With the earlier page-zero BIOS, FreeDOS printed `.Error!` and waited for
keyboard input. An Enter byte supplied to COM1 advanced from that wait
at `1FE0:7D59` to INT 19h at `1FE0:7D5B`.

## FAT12 loader and string operations

The FAT12 boot path reads packed cluster entries with LODSW and writes
its cluster list with STOSW. The far jump through the loader's stack
reads the complete offset and segment before transferring control.
Both indirect `JMP FAR [mem]` and `CALL FAR [mem]` assemble to the far
memory forms. A named far code target continues to use its relocation.

LODS uses DS:SI. STOS and SCAS use ES:DI. REP LODS and REP STOS
step one element at a time, and REPE/REPNE SCAS use the core's CX and
ZF handling. A zero repeat count leaves memory untouched. The adapter
splits a word across lanes when required and publishes a pending store
only after the wired write completes.

A reduced diagnostic volume used the FreeDOS 1.4 boot sector with a
16-entry root directory, two one-sector FATs, and a synthetic `KERNEL.SYS`
that starts in cluster 2 and continues in cluster 5. The first directory
entry has a different name. The wired CLI read five sectors, entered the
loaded program at `0060:0000`, and halted at `0060:000C` after the program
reported the byte from the second cluster. This exercises the directory
search, the odd and even FAT12 entries, and the final handoff. The
unmodified FreeDOS kernel remains a separate qualification target.

## FreeDOS kernel entry relocation

The FreeDOS 1.4 kernel starts by saving the boot-drive byte, moving its
image forward through two overlapping segments, and setting up a new
stack. It then jumps to offset zero in its current code segment. The
wired adapter admits the remaining register forms in this stub and
continues to schedule each MOVSB repetition on the physical SRAM bus.

A diagnostic floppy loaded the first and last sectors of the original
kernel at their real offsets using INT 13h. Both sectors matched the
source bytes and the compiled board reached the kernel's relocation
loop at `0060:B585`. The middle of the kernel was omitted from that
probe. Separate tests on both solvers complete the overlapping copy
with an authored payload and verify the boot-drive byte, the relocated
bytes, the new stack pointer, and the final near jump.

## Compressed kernel handoff

The relocated FreeDOS 1.4 stub copies the compressed payload backward
with REP MOVSW. Its CS-relative byte update reads and writes the code
segment over the SRAM bus. A real-mode RETF then reads IP and CS from
the wired stack to enter the decompressor. It uses the same saved-word
scheduler as IRET, with two words instead of three. Crossing a physical
bus boundary splits a word into byte transfers. Wrapping SP between
valid words is supported. A word that straddles the segment limit
faults before issuing any stack reads.

The decompressor's SI-relative bitstream reads and its match-copy
register forms use the same staged operand path as the boot loader.
Both solvers exercise the backward copy, the code-segment write, split
and wrapped far returns, the segment limit, and a short bitstream
fixture.

The CLI also tests the unpacked kernel's teletype calling pattern in an
authored boot sector. It saves BX and FLAGS, sends a marker through BIOS
INT 10h to COM1, and verifies that the guest restores the saved state.

For the live probe, the boot EPROM copied all 46,485 bytes of the
release's `KERNEL.SYS` into `0060:0000` over the wired bus and jumped to
its entry point with drive zero in BX. Both relocations used the
unaltered guest code. On the compiled board the kernel was executing
inside the decompressor at `12CE:0091` after 1,560,001 phases. This probe
covers the kernel from its entry and uses an EPROM staging program for
the initial load. [FreeDOS 1.4 Floppy Edition](https://www.freedos.org/download/).

The raw-image CLI also reached the decompressor from reset using the
original 1.44 MB floppy and 640 KiB of SRAM. The compiled PGA board
transferred 58,880 bytes through DMA and reached `12CE:0064` after
4,200,000 bus phases. It had retired 306,637 instructions without a
circuit fault. This run reached the phase limit inside the decompressor.

A December 16 rerun on the compiled PGA board used the same original
floppy and 640 KiB of SRAM. It reached `12CE:0034` in the decompressor
after 4,200,000 bus phases, 58,880 DMA bytes, and 305,508 retired
instructions. It spent 236.4 seconds wall time and 175.2 seconds host CPU
time to reach the phase budget with no circuit fault. It had yet to
reach a DOS prompt.

Repeating the same cold boot with the later compiled-net, bus-pin and
packed-decoder optimizations reached `12CE:0034` again, with 58,880 DMA
bytes, 305,508 retired instructions and no circuit fault. It used
101.0 seconds of host CPU time and 176.4 seconds elapsed for the same
4,200,000 phases. The run ended in the decompressor.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled \
  --floppy-image=/path/to/144m/x86BOOT.img --ram-kib=640 \
  --phase-budget=4200000 --progress-phases=524288 --timing
```

A longer reset-to-floppy replay on `b135c26b` ran for 12,500,000 phases.
The loader had transferred 58,880 bytes through DMA, the kernel
finished decompression, and the startup code at `0268:A506` had
printed the progress markers `12` over COM1. The board was still
running without a circuit fault after retiring 1,245,628 instructions.

A follow-up from reset with the original floppy and the writable-copy
branch reached `12CE:0034` at phase 3,153,921. The floppy DMA had
transferred 58,880 bytes. The last sample was inside the decompressor
when the run was stopped under host contention.

A later run from reset with scripted serial replies reached
`1FE0:7DD0` at 524,288 phases and recorded 16,896 floppy DMA bytes.
It was stopped during the loader under host contention.

A subsequent run from reset with BIOS format-table support used the
unaltered 1.44 MB FreeDOS 1.4 boot floppy with 640 KiB of SRAM. The
first progress record was at `1FE0:7DD0` after 1,048,576 phases with
32,768 DMA bytes. At 2,097,152 phases execution had reached
`0060:B585` with 58,880 DMA bytes. The run was stopped under host
contention before the language menu or installer confirmation.

On December 17, a headless compiled PGA run from reset with the
original FreeDOS 1.4 floppy and 640 KiB of SRAM reached the language
menu and selected English via COM1. At 34,080,195 phases it stopped
inside IRQ0 on `CALL FAR [BX]` at `0070:0526`. Time from reset was
122.6 seconds elapsed and 119.6 seconds of host CPU time. The wired
decoder now accepts the indirect far call. Regression tests on both
solvers cover an unaligned pointer in DS, the stack frame, and the
return to the caller.

With the fix, the same floppy printed the FreeCOM 0.86 banner by
phase 46,137,344. The run reached its 65,000,000-phase budget without
a circuit fault, after transferring 155,136 bytes through floppy DMA.
It spent 290.8 seconds elapsed and 268.4 seconds of host CPU time.
The installer confirmation and `A:\>` had yet to appear on COM1.

A longer headless run on the subsequent memory-scheduler revision
used the same read-only floppy and selected English at phase
20,556,800. The guest began emitting the FreeDOS logo over COM1 by
phase 90,177,536. At the 150,000,000-phase limit it was still executing
in FreeCOM at `1118:3850`, with 14,285,735 retired instructions,
174,080 DMA bytes, and no circuit fault. Neither the installer
confirmation nor a DOS prompt appeared. The run took 1,238.4
seconds elapsed and 909.7 seconds of host CPU time.

A cold run on `6fc6a940` with the original 1.44 MB floppy passed
the installer confirmation. COM1 echoed N and Enter, then printed
that installation had been aborted by the 293,601,280-phase
checkpoint. The run reached its 300,000,000-phase limit after
42 minutes 20 seconds elapsed and 23 minutes 27 seconds of host CPU
time. FreeCOM was still running at `1118:3262`, with 28,608,585
retired instructions, 384,512 floppy DMA bytes, and no circuit fault.
The CLI never saw `A:\>`, so the elapsed time gives a lower bound
for this run on the busy host. The run was briefly paused to inspect
the guest while diagnosing the slow progress.

A follow-on run used the same original floppy from reset and saved a
wired checkpoint at phase 380,000,003 after reaching its phase budget.
A new process restored that checkpoint and ran another 8,004,608 phases
before COM1 displayed `A:\>`. The prompt arrived at phase 388,004,611,
with no circuit fault. Combined execution time was 46 minutes 46
seconds elapsed and 27 minutes 13 seconds of host CPU time. The
prompt checkpoint was saved at phase 388,004,615. The original boot
image remained read-only. A new terminal process displayed the saved
prompt in 0.61 seconds on the same host. Through the wired COM1
UART, `VER` printed FreeCOM 0.86 and `DIR /B` listed all five visible
FAT12 root entries before returning to the prompt.

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --pga --compiled \
  --floppy-image=/path/to/144m/x86BOOT.img --ram-kib=640 \
  --phase-budget=300000000 --progress-phases=4194304 --timing \
  --serial-match=plain --serial-after='Select from Menu' --serial-input=1 \
  --serial-after='[Y,N]?' --serial-input=$'n\r' --serial-until='A:\>'
```

## Kernel startup in high conventional memory

FreeDOS 1.4 reports progress through BIOS teletype calls as it starts
the unpacked kernel. It reads the conventional-memory size through
INT 12h, puts its stack near the resulting memory ceiling, and copies
the initialization code upward with backward REP MOVSW. The wired
adapter now handles the shifts and segment arithmetic used by that
setup and the CS-relative segment load at the relocated entry.

The earlier EPROM probe used `0000:8000` for its temporary stack. That
address overlaps the compressed kernel, and the relocation stub's
stack writes corrupted part of the payload. A fresh diagnostic used
the release boot sector's `1FE0:7BA0` stack. At the unpacked entry, the
resulting bytes across physical `00600h–126DFh` matched a headless QEMU
run booting the original release floppy. QEMU served as an independent
reference for this check.

Starting from that verified unpacked checkpoint on the compiled board,
the original code printed `123` through the wired COM1 UART. It reached
`8F99:13B8` after 563,886 phases. A second checkpoint verified the
subsequent LDS and LES pointer loads and the drive-table writes
through ES. It reached the kernel's next `CMP BX, imm16` at
`8F99:A96A`, which is outside the current wired instruction subset.
Both startup probes stage memory at their stated checkpoints.

## Kernel vector setup and startup output

The kernel saves selected BIOS vectors, installs its own vectors, and
uses its INT 29h handler to send startup text to BIOS INT 10h. These
operations now run through the wired IVT, RAM and stack. INT 29h reads
the handler that the guest installed. If the vector is still zero, the
adapter reports `UNINITIALIZED_BOOT_VECTOR` before writing the stack
frame. The existing BIOS teletype handler delivers each byte through
the COM1 UART.

A guest may also install handlers for vectors the ROM does not serve,
such as INT 15h or INT 60h, and a zero vector is reported the same way.
INT 10h, 14h and 16h (on a board with COM1) and INT 1Ah still refuse a
function that the ROM lacks, even when the guest has hooked the vector.
The ROM handlers do not check for unknown functions, so a hook that
passed such a call on would run a different one.

The board option `systemServices` adds an INT 15h handler to the floppy
BIOS. AH=88h reports 0 KiB above 1 MiB. On a board with `pit`, AH=86h waits
CX:DX microseconds by polling counter 0, with interrupts on. It works in
modes 2 and 3 with any divisor, but needs the two-byte access which the BIOS
sets. The wait can run a little long, and one of more than about an hour
returns with carry set. Every other function returns with carry set and
AH=86h, the answer for a function the BIOS lacks; so does the wait on a
board without `pit`. On a board with `rtc` and `atPIC`, AH=C0h points ES:BX at a
table which describes an AT with model byte FCh, submodel 1, a second 8259 and a
real-time clock, F000:FFFE holds the model byte, and F000:FFF5 the date of the ROM. The layout follows
[Ralf Brown's list](http://www.ctyme.com/intr/rb-1594.htm). HimemX reads the
table to rule out a Micro Channel. With the model byte, `MEM` shows the full 2,048K
of XMS under FDXMS, where it showed only the free 1,889K before. The other services then also answer functions
they lack: INT 16h returns with the registers unchanged, INT 14h returns
AX=8000h, and INT 1Ah sets carry.

With `rtc` and `atPIC` the system services also set every interrupt vector when the
board starts or restarts. Vectors nobody serves point to an IRET, so that a
program may ask for a driver which is not there. JemmEx's `VCPI`, for
one, looks for a debugger with INT 68h and crashed on the zero vector. Vectors 60h
to 66h and 79h are zero, as in
[SeaBIOS](https://chromium.googlesource.com/chromiumos/third_party/seabios/+/0.13.558.B/src/post.c).
Unlike there, unused processor exceptions and device lines are zero too, so that
the board still reports them.

INT 10h serves one page of color text. A call for another page, a graphics or
40-column mode, a palette, a pixel, or a newer adapter returns with the screen
and the registers unchanged, and AH=04h reports no light pen. A cursor
position off the screen, which programs use to hide the cursor, becomes the
start of the line below it. The option is off by default,
so the stock ROM keeps its bytes and faults on all of these. The command
line has it as `--system-services`. The native timer lacks the read-back
command, so the wait faults there.

With `systemServices`, INT 13h keeps its scratch bytes at 04B0h to 04CCh, the
controller's result bytes at 0442h and the arrival of IRQ6 in bit 7 of 043Eh,
as in the [BIOS data area](https://stanislavs.org/helppc/bios_data_area.html). Reads
and writes may then start at 0500h, where some boot loaders put a directory or a
kernel. ELKS 0.9.2 loads its kernel there; it boots to a shell and runs its own
diskette, disk, keyboard, screen and timer drivers on the board. The stock ROM
has its scratch at 0520h to 0551h and refuses such a buffer.

With `systemServices`, INT 19h and a jump to the reset address also restart
a running system, as `FDAPM WARMBOOT` does. The ROM resets the floppy
controller and takes drive A back to track 0 before the usual bootstrap,
which on its own expects a machine that has just been powered on. FreeDOS
restarts to its prompt this way. A PC with every option has a longer bootstrap
than fits below the keyboard service, so the ROM then holds it at F000:3A00
instead of F000:0800. INT 17h reports a time-out, an
I/O error and no paper unless the board has the [printer port](#printer-port). DOS then shows its usual error for `PRN`.

`resetPort` adds the part of an AT keyboard controller which programs use to
restart the machine. Command FEh at port 64h raises RESET of the CPU and its
387 for 64 phases. The other devices keep their state, so the ROM needs
`systemServices` to boot again. `FDAPM COLDBOOT` then returns to the prompt.
Without `keyboard`, a read of port 64h shows both buffers empty, any other
command faults, and there is no keyboard behind it. `extendedMemory` adds the commands for the A20
gate, described below. The option needs the JavaScript bus.
`--system-services` includes it on that bus. The pulse length is this board's
choice, not a figure from a datasheet.

`extendedMemory` adds 2 MiB of SRAM from 1 MiB up, as four 512 KiB chips with
one select line for each byte lane. It needs 640 KiB below and the JavaScript
bus. A20 of the CPU then reaches the memory through an AND gate which bit 1 of
port 92h opens. The gate is open after a reset, because the first fetch from
FFFFFFF0h needs it, and the bootstrap closes it. An address in an odd megabyte
then wraps to the one below, as real-mode programs expect. Any other bit
written to port 92h faults, so the fast reset is left out.

With `systemServices`, INT 15h reports the size in AH=88h and AX=E801h, moves
blocks with AH=87h and serves the gate in AX=2400h to 2403h. The move runs in protected
mode with interrupts off and puts the gate back as it was. A table whose
limits are too small for the move is refused with AH=02h and carry. With
`rtc`, the setup bytes hold the size too. With HimemX 3.39 or
FDXMS 0.94 and `DOS=HIGH`, the FreeDOS kernel moves into the first 64 KiB above
1 MiB, and `MEM` reports the rest as XMS. The command line has the option as
`--extended-memory`.

With `resetPort` as well, the keyboard controller has its own line to the gate,
and the gate opens when either line is high. Command D1h at port 64h and a byte
at port 60h set the line from bit 1. D0h reads it back at port 60h, and FFh does
nothing, as in the wait which some drivers end with. The byte needs bit 0, which
is RESET. The other output bits are not modelled and read as zeros, and any
other byte for port 60h faults, since there is no keyboard. INT 15h then reports
the state of both lines, closes both, and names both in AX=2403h. The bootstrap
closes both too. The commands follow
[Brouwer's list](https://aeb.win.tue.nl/linux/kbd/scancodes-11.html) and
[HelpPC](https://stanislavs.org/helppc/8042.html). FDXMS uses them unless its
`PS` argument selects port 92h, and FreeDOS loads high either way. A gate drawn
without the new wire works from port 92h alone.

`extendedMemory: 0x400000` fits 4 MiB instead, as four 1 MiB chips in the same
places with A21 on their extra address pin. `true` and `0x200000` both mean 2 MiB.
The chip is modelled on the AS6C8008, which a distributor lists for 2.7 to 5.5 V,
without its second chip enable. The command line takes the size in KiB, as in
`--extended-memory=4096`. `MEM` reports 4,096K of XMS. A Lua 5 script which
fills 25,000 tables stops for lack of memory with 2 MiB. With 4 MiB, under
HDPMI32, it prints the same results as on the host.

`extendedMemory: 0x800000` fits 8 MiB, as two banks of those chips. The decoder's
32 outputs are all in use, so one more part, `xram_bank`, takes its four selects
and A22 and passes each select on to the chip in one bank or the other. Addresses
from 4 to 8 MiB are in the upper bank and the rest in the lower. `MEM` reports
8,192K of XMS. LPQ1 packs a 12,000-byte file there under HDPMI32 and unpacks it
again, with the MD5 sum it has on the host. With 4 MiB it stops for lack of
memory. The boot diskette of OpenBSD 2.2 starts to a shell, where 4 MiB left its
kernel 340 KB and it hung.

`openBus` lets software probe for hardware which is not there. A resistor pack
on the 32 data lines, with its common pin at VCC, holds them high while nothing
drives them, so an absent port or empty memory reads as ones. A write which no
part takes is dropped. Without the option both fault, which is how a wiring
mistake shows, so the stock board stays strict. Two parts driving against each
other fault either way, and DMA still needs SRAM at its address. The option
needs the JavaScript bus and is `--open-bus` on the command line.

With `openBus` and `extendedMemory`, JEMM386 5.86 loads after HimemX 3.39. It
runs FreeDOS in virtual 8086 mode with paging, and `MEM /C` reports 192 KiB of
upper memory and 2,032 KiB of expanded memory, both mapped from the 2 MiB.
Direct batches read empty memory too. JEMM386 scans 192 KiB of it a byte at a
time, and the start to the prompt fell from 11.4 to 7.0 s of host CPU for the
same 86,356,678 phases (two runs each on a shared host, all within 0.1 s).

They drop writes to empty memory as well. DOS games made for VGA draw at A0000h
without a check for the display. Each such write used to go over the nets, and
the next batch then discarded every decoded instruction. Up to a point 120
million phases after their start, Flappy Bird went from 50.8 to 29.1 s of host
CPU and Smiley from 60.5 to 30.3 s, boot included (means of two alternated runs
on a shared host). Both end in the same state as before. They need the `vga` card
below for a picture.

Programs with 32-bit DOS extenders run on this board: CWSDPMI, HDPMI32 and
PMODE/W. An LZOP archive made here passes LZOP's own test and MD5SUM matches the
host, both with JEMM386 and without. LPQ1 needs 8 MiB.

`keyboardIRQ` moves the console's input from polling to IRQ4. Each byte from
COM1 goes into the BIOS keyboard queue as it arrives, so typing ahead during
disk work is kept. The queue holds 15 keys. When it is full, the next byte
stays in the UART and the interrupt is off until INT 16h takes a key. A sender
which checks for room, like the command line, then loses nothing. INT 14h
receives from the same queue. A program which installs its own IRQ4 handler
takes COM1 over.

Keys then also have the scan codes of a US keyboard, which programs need for
the arrow and function keys and for Alt. The handler reads the `ESC [` and
`ESC O` sequences of a terminal, with Shift, Alt and Ctrl, and drops those it
does not know. ESC and another character together are that key with Alt, and
ESC with nothing after it for about 20 ms is the Esc key. A script which sends
ESC should therefore pause before the next key. DEL from a terminal is
Backspace. INT 14h sees the translated keys too, so a program which receives
binary data through it should use a board without this option.
At the FreeDOS prompt the arrow keys recall and edit a command line.
They also move the bar in `VCHOICE`, which draws the FreeDOS installer menus.
`--system-services` includes `keyboardIRQ` on the JavaScript bus.

`keyboard` puts an AT keyboard behind the controller of `resetPort`, with its
request wired to IRQ1. It needs the PIC, the JavaScript bus and, with the floppy
BIOS, COM1 for the text service. Port 60h holds one byte at a time and IRQ1
stays up until it is read. The next byte arrives 8,192 phases later, about 0.86 ms,
which is this board's choice. The controller takes 20h to 3Fh and 60h to 7Fh for
the command byte and the rest of its RAM, AAh, ABh, ADh, AEh, C0h, D0h to D2h,
E0h and F0h to FFh, of which the even ones pulse RESET. C0h reports an unlocked
keyboard and a color display. Any other command does nothing, which is this
board's choice, as the [list](https://aeb.win.tue.nl/linux/kbd/scancodes-11.html)
it follows does not say what a controller does with commands it lacks. It always
translates to scan codes of set 1, so a command byte without that bit faults. The keyboard
answers EDh, EEh, F0h, F2h to F6h, FEh and FFh. It has scan code set 2 alone and
asks for a repetition when F0h selects another. Its lights and repeat rate have no
effect, and a key which is held down only repeats if the sender repeats it.

The ROM's INT 9 handler fills the queue of INT 16h and keeps the shift state
in the data area for AH=02h and 12h. It has Caps Lock, Num Lock, character codes
typed with Alt on the number pad, Pause, Ctrl-Break through INT 1Bh and
Ctrl-Alt-Del. With `systemServices` it offers each code to INT 15h AH=4Fh first.
Print Screen and SysRq do nothing. `keyboardIn(codes)` sends the scan codes of
one key, and with `{waitForRoom: true}` it refuses them until the key before is
read and the BIOS queue has room. Programs which read port 60h or hook INT 9
work with it. On an installed FreeDOS 1.4, `KEYB GR` swaps Y and Z, Alt+F opens
the menu of `EDIT`, which it does not with keys from COM1, and
Ctrl-Alt-Del restarts from JemmEx's virtual 8086 mode.

On the command line `--keyboard`, with `--system-services`, sends the terminal's
input this way. Characters become the keys of a US keyboard, and the `ESC [`
sequences become arrow and function keys. Keys with Ctrl or Alt take about
0.1 s, since `EDIT` misses Alt when the letter follows at once. Output still goes
to COM1. The scan codes and queue words follow HelpPC's
[table](https://stanislavs.org/helppc/scan_codes.html). A few words for the gray
keys, the byte time and the command byte after power-on have not been checked
against a real AT.

`mouse` adds a PS/2 mouse to the same controller, with its request wired to
IRQ12, input IR4 of the second PIC. It needs `keyboard`, `atPIC` and, with the
floppy BIOS, `systemServices`. The controller then also takes A7h, A8h, A9h, D3h
and D4h, and bit 5 of port 64h marks a byte from the mouse. The mouse and the
keyboard share one byte time, and the keyboard goes first.
`mouseIn({dx, dy, buttons})` moves it by counts to the right and up, with bits
for the left, right and middle buttons. Motion adds up until the controller has
room for the next packet of three bytes, and a disabled mouse drops it. Sample
rate, resolution and scaling are kept and reported but change nothing.

The ROM finds the mouse at reset, sets bit 2 of the equipment word and offers
INT 15h AX=C200h to C207h. INT 74h collects a packet and calls the program's
handler. Its state is in the data area at 40:D0h to 40:DEh, which is this BIOS's
own choice, since it has no extended data area. On an installed FreeDOS 1.4 the
CuteMouse driver finds the mouse, and a click opens the File menu of `EDIT`. The
command line has no mouse, since its terminal only sends characters.

`cga` adds a color graphics adapter at ports 3D0h to 3DFh. It widens the text
SRAM at B8000h to the card's 16 KiB. With the floppy BIOS it needs
`systemServices` and COM1. The retrace bits of port 3DAh follow the board's
phases, about 60 frames a second. `renderDisplay()` returns the picture as RGBA
pixels with its size and mode, and null without the card or on a board whose
memory wiring was not recovered. It returns the same object until the picture
changes, so that a viewer can call it for each frame. `readTextScreen()` follows
the card's start address and 40- or 80-column layout. It returns a fresh array
of lines in text mode and null in graphics mode.

Both readers track writes and replacement of each of the four physical text
SRAM arrays. A change to the visible window samples the new bytes even if
the chips have had no writes. The cursor and blinking attributes follow
guest phases while the CPU is idle. Callers using `Wired386DXCGA.render`
directly may pass a third argument that changes with their memory. Omit
it to resample on every call.

The same SRAM can hold instructions. Once the processor fetches code there,
direct writes invalidate cached instructions just as writes on the pins do.
The regression in `test/i80386dx-code-fetch.test.mjs` crosses a 16-byte
cache line and checks the physical stored byte with two data wires swapped.

The ROM starts the card in mode 3 and offers INT 10h for modes 0 to 6: cursor,
scrolling, characters, strings, pixels, palette and teletype. INT 1Fh points to
the upper half of its 8 by 8 font, and the lower half is at F000:FA6E. The
80-column text modes keep their copy on COM1; the others only go to the card.

`createI80386DXCGARingsROM()` is a small program for a board of only memory and
the card. It draws colored rings in mode 4 and halts with C6h in the POST latch.

On the command line the card is `--cga`, with `--system-services`.
`--save-picture=path.ppm` writes the picture at the end of the run to a new file.

On an installed FreeDOS 1.4, `EDIT`, `MODE CO40`, `MODE BW80` and `DEBUG` run on
the card, and CuteMouse draws its pointer in the graphics modes. The copy of the
memory at BC000h, snow, the light pen and BIOS text pages above 0 are left out.
`renderDisplay()` reads the SRAM directly instead of over address wires from the
6845. The register tables and BIOS details have not been checked against a real
card.

OpenGEM 6 with its CGA driver runs in 640 by 200 pixels, from a second hard disk and
with CuteMouse 2.1. Its desktop, menus and disk windows follow the PS/2 mouse, and its
`2048.APP` starts from its icon and plays with the arrow keys. GEM takes no notice of the
first click after it starts, wherever the pointer is.

`vga` adds a VGA with 256 KiB in four planes instead, at A0000h to BFFFFh and
ports 3C0h to 3DFh. It cannot be combined with `cga`, and with the floppy BIOS it
needs `systemServices` and COM1. The card keeps the planes itself, so its memory is
not on the SRAM chips. `renderDisplay()` works as with `cga` and shows text
in 720 by 400 pixels.

The ROM starts the card in mode 3 and offers INT 10h for modes 0 to 6 and 0Dh to
13h: pages, scrolling, characters, strings, pixels, palette and DAC, fonts
of 8, 14 and 16 lines, loaded characters, the information calls AH=12h, 1Ah and 1Bh,
and AH=1Ch to save and restore the state of the card. The layout of that saved state
is this board's own.
AX=1112h gives 50 rows of text. AH=12h with BL=30h sets the lines of the next text mode to
200, 350 or 400; with 350 the small font gives 43 rows. The register values and calls follow the tables of
SeaBIOS's [VGA BIOS](https://raw.githubusercontent.com/coreboot/seabios/master/vgasrc/stdvgamodes.c)
and [Ralf Brown's list](http://www.ctyme.com/intr/rb-0221.htm); the program is this
board's own. Only page 0 of the 80-column text with 25 rows is copied to COM1.

Register numbers which a VGA lacks read as zero, so programs which probe for other
chips find a plain VGA. The CRTC compares all eight bits of its index: number 33h, where
XFree86 writes a start address of other cards, does not reach the row length in 13h.

These parts are left out: mode 7 and the ports at 3B0h, the table of saved pointers at
40:A8h, DMA into the window, and wait states. Program code in
the window runs over the nets, which is slow. The retrace times follow the phases,
which is this board's choice, and nothing has been checked against a real card.

On the command line the card is `--vga`, with `--system-services`, and
`--save-picture` works as above.

These programs from the FreeDOS
[games](https://www.ibiblio.org/pub/micro/pc-stuff/freedos/files/repositories/latest/games/)
were started on the card from a second hard disk, with 8 MiB. Flappy Bird, Smiley,
Space Invaders, EV4DE and Nibbles were seen in play. Dungeons of Noudar got as far as
its loading screen, SaysWho to its board, Block Drop to its instructions, Hangman to
its list of vocabularies and Vitetris to its game screen. NetHack 5.0.0 draws its first
level, after a start of 1,500 to 3,000 million phases. Emeritus Pong shows its menu, but
a page fault ends it when a game starts; its manual asks for a newer processor. EW Snake ends
in a protection fault: where the AC flag cannot be changed, as on a 386, its processor
test reads CR0, which the extender's ring 3 does not allow. With the `cga` card Zmiy, Sudoku86, Four in a Row
and Simple Senet play. Linux 1.0.9 and FreeBSD 2.0.5 use the VGA for their text consoles.
With `vga=ask` the boot code of Linux 2.0.30 offers 80 columns with 25, 28, 30, 34, 43, 50
or 60 rows. The kernel was started with each of the other six and reached its login prompt.
`MODE CON LINES=43`, `50` and `25` of FreeDOS work too.

OpenGEM 6 uses the card in 640 by 480 pixels with 16 colors, once its driver `SDPSC9.VGA`
takes the place of the CGA one in `GEMAPPS\GEMSYS`. Its menus, disk windows and folders
follow the PS/2 mouse, and `2048.APP` plays with the arrow keys. The dark yellow desktop is
the driver's own color.

[FastDoom](https://github.com/viti95/FastDoom/releases) 1.3.0 also runs there, with 8 MiB
and the levels of [Freedoom](https://github.com/freedoom/freedoom/releases) 0.13.0. It
showed its title picture and played its first demo in E1M6. A new game in E1M1, started from
the menu, took the keys for walking, turning and firing. A press of 8 million phases fired no
shot, while one of 60 million did. With `snd_sfxdevice 1` in `FDOOM.CFG` the shots and the
menu sound on the PC speaker. The WAD file was cut down to the levels E1M1 and E1M6 with
that one demo, because FreeDOS follows the file's cluster chain again at every
backward seek.

`hardDisk` adds an IDE hard disk as drive 80h, with ports 1F0h to 1F7h and 3F6h
and its interrupt on IRQ14. It takes a raw image with its geometry, as in
`{image, cylinders, heads, sectors}`, up to 1,024 cylinders of 16 heads and 63
sectors. It needs `atPIC` and the JavaScript bus, and with the floppy BIOS also
`systemServices`. The data port is 16 bits wide on D0 to D15 and the other
registers use one byte lane. A byte access to the data port faults.

The bootstrap resets the drive and waits for its interrupt. Without the IRQ14
wire it finds no drive. INT 13h then has the functions 00h to 04h, 08h, 09h,
0Ch, 0Dh, 10h, 11h, 14h and 15h with cylinder, head and sector. With sector
numbers instead it has 41h to 44h, 47h and 48h, described as version 1.x of the
[extensions](https://www.ctyme.com/intr/rb-0706.htm), for 1 to 127 sectors a
call. After an error the packet holds the number of sectors done. The other
functions end with status 01h, and so does any call for a missing disk. FreeDOS
1.4 reads and writes through these calls once its partition has type 0Eh, and
its boot sector uses them on a type 06h partition too. With `rtc`, the setup bytes hold drive type
47 and its geometry. A diskette still starts first. If it has no boot
signature, or with `boot: true`, the hard disk does. Seeks take no time, and
the pause between sectors is the disk model's, so its speed says nothing about
a real drive. How this board splits a doubleword at 1F0h, the width signal and
some register details have not been checked against the ATA standard. IDENTIFY
names the drive `WIRED 386DX ATA DISK`. A
[drawn circuit](I80386DX-CIRCUIT.md) can have the disk as well.

`hardDisk.second` adds another disk on the same cable, as drive 81h. It takes
its own image, up to the same limits and of any other size. Both drives take
each register write, and the drive bit at 1F6h selects the one which runs the
commands, answers and interrupts. INT 46h points to its geometry, and
`exportHardDiskImage(1)` returns its contents. FreeDOS started from a 39 MiB
disk, found a 2.7 MiB disk as D: and copied files in both directions, and
`FDISK /INFO 2` showed the right geometry.

The command line has `--hard-disk=PATH`. The image counts as 16 heads and 63
sectors unless `--hard-disk-chs=C,H,S` gives another geometry. The file stays
unchanged. `--save-hard-disk=PATH` writes the changed disk to a new file under
the same conditions as `--save-floppy`, and `--boot-hard-disk` skips the
diskette. `--second-hard-disk=PATH`, `--second-hard-disk-chs=C,H,S` and
`--save-second-hard-disk=PATH` do the same for the second disk. A checkpoint
holds both.

With a blank 2.7 MiB image, FreeDOS 1.4's `FDISK /AUTO`, `FORMAT` and `SYS` make a
disk from which the board starts to `C:\>`. The installer of the same diskette
partitions a blank 20 MiB disk, restarts the board, formats the disk and
transfers the system. For its further diskettes, `--next-floppy=PATH` queues an
image, once for each diskette. Byte 1Ch (Ctrl-\) in the console input puts the
next one in the drive, and the one it replaces goes to the end of the queue. In
a cooked terminal that key ends the process, so use `stty quit undef` first. All
images need the size of the first. `--save-floppy` saves the one in the drive.
A scripted run answered the installer's prompts and changed the diskettes on a
blank 39 MiB disk (80 cylinders, 16 heads, 63 sectors). It unpacked all six
and reported the installation complete after 78,150 million phases, in 59 minutes on a
busy shared host. That disk then started the board to `C:\>` with upper memory,
XMS and EMS. Its CD driver found no drive, as the board has none.

FreeDOS 1.4's own disk tools ran on an installed disk. `CHKDSK` found no errors, in 263
seconds of the machine's time for 40 MB. `FORMAT A: /U` formatted a diskette of random
bytes, and `DISKCOPY` made a copy which differs from its source in the four bytes of the
serial number, which it renews. `ZIP -9` packed 225 files (592,467 bytes), and unpacked
on the host they were all the same. `PRINT` printed a file while the prompt went on.

GCC 3.4.6 from DJGPP compiles and links C programs in FreeDOS on a board with the 387
and 8 MiB of extended memory, a small one in under 12 minutes of the machine's time. A
test of floating point, 64-bit integers and a sorted tree printed the same as on the
host. So did a program that walks 10 MiB three times, more than the board has, which
CWSDPMI pages to the disk. With 4 MiB the compiler itself has to page and had not finished after an
hour of the machine's time. It did not finish in QEMU with that much memory either, in
seven minutes on the host.

Minix 2.0.4 installs itself too, on a board with 4 MiB of extended memory. Its
`setup` partitions a blank 49 MiB disk (100 cylinders, 16 heads, 63 sectors),
makes swap space and file systems and copies itself over from the diskette, in 3
minutes on a shared host. The disk needs a master boot sector before it can
start the board, which `installboot -m /dev/c0d0 /usr/mdec/masterboot` writes.
It then starts Minix in 32-bit protected mode to a login, with swap on.

`setup /usr` then unpacked the binaries and the system sources from three and two
diskettes. Minix's own `format -v` formatted and verified a diskette full of random
data, which read back as F6h throughout. `make` in `/usr/src/tools` compiled the kernel,
its servers and `init` in the guest, about 40,000 million phases, and the image was
copied to `/minix/own`. The next start reports `Loading Minix own.` and reaches a shell.
Without a set clock the board starts in 2000, so `make` takes every newer source as
changed.

NetBSD 1.1 installs itself as well, with 4 MiB and the same disk geometry. Its
diskettes label the disk, make the file systems and copy the kernel. The system
then starts from the disk, where `Load_fd` read the `base11` and `etc11` sets
from nine 1.2 MB DOS diskettes and `Extract` unpacked them. The next start runs
`/etc/rc` with its daemons and reaches the login. There `root` got a shell, and
`halt` stopped the system cleanly.

OpenBSD 2.2 was installed from the shell of its boot diskette, not through its
installer's menu, with 8 MiB and a blank 98 MiB disk (200 cylinders, 16 heads, 63
sectors). Its own tools made the partition, the label and the file systems.
`gzip` and `tar` unpacked `base22` and `etc22` from a raw second hard disk, which
also held the kernel, and `installboot` made the disk start the board. OpenBSD
then comes up from it with its daemons, and `root` logs in. `halt` stops it cleanly.

XFree86 3.3.1 runs under that system with the `vga` card. Its `XF86_VGA16` server, set to
the `generic` chip set, shows the root window in 640 by 480 pixels, `xclock` keeps time in
it and the PS/2 mouse moves the pointer. With `twm` and `xterm` the keyboard runs commands
in the terminal, and the mouse drags its window by the title bar. This was tried with the daemons stopped, because
the kernel itself does not survive a shortage of memory: once a program takes more than the 8 MiB
have left, the page daemon stops in `_pmap_changebit` with a page fault. A Perl string of 9
million bytes is enough. QEMU with 8 MiB pages the same program out as a 486, and stops
in the same place when the kernel's test for the processor is changed to answer 386.

Memtest86+ 1.70 and 2.01 start unmodified from their own diskettes with 2 MiB of extended
memory. Both name the processor 386 and find 2,688 KiB. 1.70 ran for 50,000 million phases,
through the first 69 percent of a pass including tests 0 to 6, without a memory error. 4.20 executes
`RDTSC` without asking for the processor first, which a 386 does not have.

Slackware 3.3 went through its `setup` with the `vga` card, the same disk and 8 MiB. The
boot diskette starts Linux 2.0.30 and the second diskette holds the installer. `fdisk` made
the partitions, and `setup` checked and enabled the swap space, made an ext2 file system and
unpacked the A series from a DOS partition on a second hard disk. It then formatted a
diskette, wrote a boot diskette, loaded a screen font of 14 lines and put LILO on the disk.
From there the system starts to a login, and `halt` stops it cleanly.

`installpkg` added XFree86 3.3.1 and `fvwm` to that system. `startx` brings up the desktop with
the `XF86_VGA16` server. The PS/2 mouse opens the menus, and an `xterm` started from them
runs commands. Ctrl-Alt-F2 leads to a text console, Alt-F7 back to the same picture, and
Ctrl-Alt-Backspace ends the server. These chords must come at the pace of a hand: when all their
codes arrived back to back, the server ignored them.

FreeBSD 2.0.5 went through its own installer with the same disk and 8 MiB. The
installer partitioned and labelled the disk, and unpacked the `bin` distribution
from a DOS partition on a second hard disk. After F1 in its boot manager the system
starts from the disk to a login, where `root` got a shell. `halt` leaves the file
system clean, and the next key restarts the board, from which FreeBSD comes up again.
With the `cga` card the installer reports `Unable to load font` and goes on. With `vga`
it starts without that message.

Setup also uses indexed 16-bit displacements and absolute addresses
that precede an immediate value. The adapter computes these addresses
before requesting a memory transfer and honors segment overrides.
Both solvers exercise a guest-installed INT 29h, its nested BIOS
interrupt, and the zero-vector case.

A compiled-board probe resumed the original unpacked FreeDOS 1.4
kernel at `8F99:A96A`. Over the next 83,194 phases it printed the
kernel 2043 banner and the complete compatibility line, including
`7.10 - WATCOMC - FAT32 support`. The probe then stopped at
`8F99:D2E0`, a BP-relative word store outside the wired subset.

## BIOS register thunk and drive setup

The startup register thunk calls INT 12h to read conventional memory
size. The wired adapter transfers the thunk's saved flags between its
register block and the real-mode stack, reads and writes indexed
registers through the selected segment, and handles `RET imm16` to
discard the caller's arguments. For a memory-to-stack or
stack-to-memory transfer, the adapter checks both segment limits
before issuing a data cycle. A split write completes on the bus
before the instruction retires.

Both solvers boot a floppy fixture that calls the real wired INT 12h
through this thunk and checks the reported 640 KiB, saved registers,
flags, and restored stack pointer. The formatter and early drive
setup use additional BP-relative and ES-overridden operands.

A headless QEMU boot from the original FreeDOS 1.4 floppy captured the
kernel at `8F59:A5B2`. This reference reports 639 KiB of conventional
memory, so its relocation segment differs from the 640 KiB board's
normal boot. With that checkpoint staged in SRAM, the compiled board
executed INT 12h through its BIOS ROM, returned through the guest thunk,
and progressed through early drive setup. It stopped at `8F59:1490`
after 5,402 phases on the still unsupported `MOV AX, [SI+6]`.

## BIOS equipment and COM1 initialization

INT 11h reads the equipment word at `0040:0010` through wired SRAM.
The disk BIOS sets the single-floppy bit and includes one serial port
when COM1 is present. It also records the COM1 base port in the BIOS
data area. INT 12h uses the same word-reading routine for its separate
memory-size field. [BIOS equipment word](https://fd.lod.bz/rbil/interrup/bios/11.html).

The INT 14h handler at ROM offset `0B00h` serves COM1. AH=00h programs
the divisor, line format, interrupt enable and modem control registers.
AH=03h reads status without removing a queued byte. Both calls return
line status in AH and modem status in AL.
[Serial initialization](https://fd.lod.bz/rbil/interrup/io_serial/1400.html).
[Serial status](https://fd.lod.bz/rbil/interrup/io_serial/1403.html).

AH=01h transmits AL, and AH=02h receives a byte into AL. Both poll the
wired UART and return line status in AH. After 128 unsuccessful status
reads, the handler sets the timeout bit in AH. The poll limit also works
on boards without a PIT. Calls for ports other than COM1 return
AX=8000h before accessing the UART.
[Serial transmit](https://fd.lod.bz/rbil/interrup/io_serial/1401.html).
[Serial receive](https://fd.lod.bz/rbil/interrup/io_serial/1402.html).

The FreeDOS BIOS-call wrapper also uses a memory-destination POP and a
near RET with caller-argument cleanup. The wired adapter checks both
operands of the POP before issuing reads, then retrieves the stack word
over SS before writing the resolved destination. Split words still use
separate physical bus transfers.

For the startup checkpoint beginning at `8F99:AFC9`, the released
kernel read the equipment, initialized COM1 at 2400 baud, and dispatched
its own DOS interrupts through the installed vectors. The adapter
accepts the DOS software interrupt range 20h–3Fh and faults before
writing a frame if the selected vector is zero. The compiled run
stopped at the next device-driver handoff, an indirect far CALL at
`8F99:1498`.

## Far calls into DOS device drivers

The wired CPU supports `CALL FAR [BP+disp8]` and
`CALL FAR [BX+disp8]` for DOS device driver entry points. It reads the 16-bit offset and segment through
the selected SRAM operand and saves CS followed by the return IP on
the wired stack. The adapter checks both segment limits before
reading the pointer. The target CS:IP becomes visible after the
return address writes complete, including split writes stalled by
READY#. The existing RETF reads the saved words to return to the
caller. Driver dispatch also uses a memory-source PUSH and a near
indirect CALL through indexed memory.

A compiled-board probe resumed a checkpoint from the original FreeDOS
1.4 floppy at `8F59:1498`. It crossed the original driver call, ran
inside the driver in segment `0070`, and returned to the kernel. At
10,240 phases after reset it was still executing driver setup at
`8F59:AE63`.

Two later checkpoints exercised the DOS driver's indirect dispatch
and the extended keyboard poll. The compiled board returned from
INT 16h AH=11h to the kernel and stopped at `8F59:1D9C` on an
unsupported absolute-memory TEST instruction.

## Device setup and clock discovery

Device initialization now uses the wired adapter for absolute memory
tests and byte updates, indexed drive records, and CS-relative
dispatch tables. The adapter honors the selected segment before
requesting a transfer. Both solvers exercise the byte tests, split
stack access, and indirect branch used by this stage.

Without the [optional clock](#real-time-clock), the floppy BIOS reports an unavailable RTC through INT 1Ah AH=02h
and AH=04h. Its ROM handler sets carry in the caller's saved flags
and clears CX and DX, so the guest can follow its clock fallback.
[RTC time service](https://fd.lod.bz/rbil/interrup/bios/1a02.html).
[RTC date service](https://fd.lod.bz/rbil/interrup/bios/1a04.html).

A staged checkpoint from the original FreeDOS 1.4 floppy at
`8F59:1D9C` advanced through the device tests and both clock queries
over 21,162 compiled board phases. It next reached INT 1Ah AH=00h
at `8F59:A3C8`, where FreeDOS requests the BIOS time-of-day tick count.

## Device-driver far calls

A real-mode far CALL can take an immediate segment and offset, a
four-byte pointer at a direct address or at an offset from BP or BX. The adapter checks the pointer and stack limits before data
cycles, reads any indirect pointer from the selected segment, and
pushes the return CS and then IP through wired SRAM. The called
instruction stream becomes visible after both stack words complete.
A READY# wait keeps the call pending, and a reset preserves only the
bytes already acknowledged. RETF and RETF with an immediate stack
adjustment consume their return words from the same wired stack.

The compiled board resumed the original FreeDOS 1.4 kernel at
`8F99:1498` with its checkpoint staged in SRAM. It entered the first
driver's strategy routine at `00D8:125E`, returned to `8F99:149B`,
entered its interrupt routine at `00D8:1263`, and returned to the
continuation at `8F99:14A6`. Both circuit solvers test the ordered
transfers, split words, reset recovery, limit faults and caller
argument cleanup with authored programs.

The console driver also pushes words from its own code segment and
calls a BX-indexed far pointer. The kernel's DI-indexed near CALL uses
a separate offset read and pushes only IP.

The serial initialization entry is at `F000:0B00`. The keyboard entry
stays at `F000:0A00`, which the serial initializer previously overwrote.
The keyboard regression initializes COM1 through INT 14h, then verifies
polling, peeking and consuming a received byte through INT 16h during
the same boot.

With the corrected BIOS vectors, the same checkpoint continued past
the console driver and keyboard poll. It stopped after 30,322 phases
at `8F99:1D9C`, a direct-memory byte TEST outside the wired subset.

## BIOS ticks and midnight rollover

INT 1Ah AH=00h returns the BIOS data area's tick count in CX:DX and
reads and clears the midnight counter in AL. AH=01h writes the tick
count and clears the counter. The floppy BIOS initializes both fields
at boot. With a wired PIT, it programs channel 0 for mode 3 with a
divisor of 65,536 and unmasks IRQ0 after the floppy transfer. Each IRQ0
updates the fields through SRAM, invokes the guest's INT 1Ch hook,
and acknowledges the PIC. The BIOS installs an IRET handler for INT 1Ch
at boot. A guest can replace the vector to receive callbacks after the
tick fields have been updated. The tick count rolls over at `1800B0h`.
[System timer tick callback](https://fd.lod.bz/rbil/interrup/bios/1c.html).
[BIOS read ticks](https://fd.lod.bz/rbil/interrup/bios/1a00.html).
[BIOS set ticks](https://fd.lod.bz/rbil/interrup/bios/1a01.html).

The raw floppy CLI enables the wired PIT, and `--speaker` adds the
[speaker](#pc-speaker). The simulated PIT advances
with the board's bus phases. The separate AT date and time services
return carry unless the board has the [real-time clock](#real-time-clock).

A checkpoint from the original FreeDOS 1.4 floppy at `8F59:A3C8`
completed the BIOS tick read and subsequent clock arithmetic on the
compiled board. FreeDOS also returned from the unavailable RTC write
before stopping on `MOV DX, [BX]` at `8F59:A4A8`, after 15,026 bus
phases.

## Halt and shutdown cycles

`haltCycle: true` puts the special cycle of the 386DX on the bus when HLT or a
shutdown stops the CPU. M/IO# and W/R# are high and D/C# is low; BE2# is low
for a halt and BE0# for a shutdown, both at address 0. The CPU model leaves
the data pins released. READY# ends the cycle as usual, so each HLT takes four
more phases. An interrupt is accepted after the cycle.

The decoder selects SRAM at this address, so the bus controller reads D/C# to
hold back the write strobe. It drives `halt_n` low towards the part
`halt_probe`, and `snapshot().haltCycles` counts the cycles which arrive
there. Without the option the board has neither the part nor the cycle, and
its phase counts are unchanged. The option needs the JavaScript bus.

```sh
node --test test/i80386dx-halt-cycle.test.mjs
```

## PC speaker

`speaker: true` with the wired PIT adds counter 2, system port B at 61h and a
speaker. The parts are `port_b` and `speaker`. CLK2 shares the divider of
CLK0. Port B bit 0 drives GATE2 and bit 1 drives the speaker's transistor;
bits 0 to 3 read back, and bit 5 is the level on the OUT2 net. The speaker is
on while OUT2 and the transistor are both high. `onSpeaker(level, phase)`
reports each change, and one timer clock is eight phases. The snapshot has the
port bits, the level and the number of changes. These are ordinary nets: a
grounded GATE2 silences a tone, and an open one faults.

`refreshTimer: true` adds counter 1 and `refresh_toggle`, a flip-flop which each
rising OUT1 turns over. Port B shows it as bit 4. A PC refreshes its DRAM with
these pulses. This board's SRAM needs none, but programs for the AT time short
delays by the changes of the bit and would wait forever without them. The BIOS
sets a pulse every 18 clocks, about 15 µs. Batches run across the pulses, so the
option has no measurable cost: two FreeDOS runs of a thousand million phases took
27.4 s and 28.0 s with it, and 28.2 s and 30.9 s without. The command line has
`--refresh-timer`, which needs `--speaker`. Without the option counter 1 is
refused and bit 4 reads low.

Counter 2 has the same modes as counter 0. Direct batches run across its edges
and put the level on the OUT2 net afterwards, so `onSpeaker` may be called before
the snapshot reaches the phase it names. The game SaysWho leaves the counter at
some 60 kHz while it plays: 60 million such phases took about 32 s of CPU time when each
edge ended a batch, and about 1 s now, with the same final state (one run each on a
shared host). Without the option the board has
neither the parts nor the port, and its checkpoints are unchanged. The option
needs the JavaScript PIT. In modes 1 and 5, raising port B bit 0 triggers
counter 2.

```sh
node --test test/i80386dx-speaker.test.mjs
```

## Real-time clock

`rtc: true` adds an MC146818 at ports 70h and 71h, the part `rtc`.
`rtcSeconds` is the starting time as Unix seconds, from 2000 to 2099; without
it the clock starts at 2000-01-01 00:00:00, so runs repeat exactly. The clock
runs on through a reset. It counts bus phases, 9,545,456 to the second, which
is the rate of the PIT. The snapshot has its time as `rtc.seconds`, and a
checkpoint restores the saved time.

With the option, the floppy BIOS reads and sets the time and date through INT
1Ah AH=02h to 05h. The CMOS RAM also holds the diskette type, the equipment
byte, the base memory size, their checksum and the century. With a VGA the display
bits of that byte are 0, which is how OpenBSD's `pcvt` console finds the card; the
equipment word at 40:10h shows 80 columns in color. FreeDOS takes its date from the
clock:

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --compiled --pga \
  --floppy-image=freedos.img --rtc=2026-12-24T09:30:00
```

Without a [second PIC](#second-pic) IRQ8 does not exist: enabling a clock
interrupt faults, while its flags in register C can be polled. With `nmi`, the
switch reaches the CPU through this part, and bit 7 of port 70h masks it.
Unmasking while the switch is high gives the CPU an edge. RESET clears the mask,
whereas an AT starts with NMI masked.
A divider reset, codes 6 and 7 in bits 4 to 6 of register A, stops the clock;
its next second begins half a second after the release. Linux sets the time this
way: 1.0.9 and 2.0.30 boot to a shell on a board with 4 MiB of extended memory
and a hard disk, and 1.0.9 partitions, formats and swaps to a second disk. It
reads the year 00 as 1900. NetBSD 1.1 writes the year 2000 as 100, in BCD A0h.
The data sheet does not define that, and this board keeps the last two digits. The other divider codes, daylight saving, the square
wave and invalid dates fault. Without the option the board has neither the part
nor the ports, and its ROM and checkpoints are unchanged.

```sh
node --test test/i80386dx-rtc.test.mjs
```

## Printer port

`printer: true` adds the first parallel port of a PC at 378h to 37Ah, the part
`lpt`, and a printer at the end of its cable, the part `printer`. The byte goes
over the eight data wires, STROBE# hands it over, and BUSY and ACK# answer. The
printer is busy for 512 phases and then pulses ACK# for 64, about 16,000
characters a second. `board.drainPrinter()` returns the bytes it has taken, and
`board.setPrinter({online, paper})` takes it off line or its paper out. The
option needs the JavaScript bus.

With a PIC, IRQ7 follows ACK# while control bit 4 is set, so its edge comes as
the pulse ends. Resistors at both ends hold the lines of an open cable high.
A port without a printer therefore reads as busy. INIT# is low after a reset,
which also keeps the printer busy until software writes 0Ch to the control port.

With `floppyBIOS` the option also needs `systemServices`. INT 17h then prints a
byte, initializes the printer and reads its status. The equipment word counts
one printer, and the BIOS data area has the port at 0408h and the time-out at
0478h. Other printer numbers still report a time-out, an I/O error and no paper.
The register bits and the results of INT 17h follow
[HelpPC](https://stanislavs.org/helppc/parallel_port.html) and the
[IBM 5160 listing](https://sharktastica.co.uk/resources/docs/IBM_6139821_5155-5160-Tech-Ref_1986.pdf).
The printer's times, the ones in the unused register bits and the level of IRQ7
between pulses are this board's choices. The printer adds no line feeds and
ignores SELECT IN#.

On an installed FreeDOS 1.4, `COPY` to `LPT1` and redirection to `PRN` and `LPT1`
print whole files. The `lp` driver of Linux 2.0.30 finds the port at 378h and
prints with the checksum of the file unchanged, by polling and with
`tunelp -i 7`. The driver looks at BUSY before it sleeps, and at the usual speed
the printer was ready each time, so no interrupt came. With a copy of the printer
slowed to 8,192 phases a byte and `tunelp -i 7 -c 1`, 5,575 bytes and the table of
interrupts took 11,145 interrupts and arrived unchanged.

On the command line, `--save-print=path` with `--system-services` adds the port
and writes the printed bytes to a new file at the end of the run. Without the
option the board, its ROM and its checkpoints are unchanged.

```sh
node --test test/i80386dx-printer-port.test.mjs
```

## Network card

`network: true` adds an NE2000 card, the part `lan`, at ports 300h to 31Fh and
IRQ3. `network: {port, irq, mac}` sets its jumpers and station address. The port
is 280h, 300h, 320h or 340h and the interrupt 3, 5, 9, 10 or 11, where 9 to 11
need `atPIC`. The option needs the JavaScript bus. There is no boot ROM and no
BIOS support, so an operating system needs its own driver.

`board.networkCard` is the end of the cable. `lan.attach(board.networkCard)`
joins the simulated LAN of `src/net`, which other boards and simulated hosts can
share. Without a `link`, frames go nowhere. The card uses the repository's
NE2000 model, with these additions:

- A frame takes its time at 10 Mbit/s in each direction. A frame of 1,500 bytes
  takes about 11,600 phases.
- A remote transfer that reaches the end of the receive ring goes on at its
  start, as the
  [DP8390D datasheet](https://media.digikey.com/pdf/Data%20Sheets/Texas%20Instruments%20PDFs/DP8390D,NS32490D.pdf)
  describes.
- An abort without a transfer does not report the end of one, and a command with
  neither the start nor the stop bit leaves the card as it was. The BSD and Linux
  drivers rely on these.
- In word mode each access to the data port moves a word, also when a program reads
  one byte. The DOS packet driver reads the station address this way.

Some behavior is this board's choice, so that the simulated hosts seldom have to
send a frame twice. A frame waits while the ring is full, where a real card would report
an overrun. If a program clears the receive status with frames left in the ring,
the status comes back after two milliseconds. The Linux driver does this after
nine frames. There are no collisions, transmission errors or Send Packet command,
and 16-bit accesses to the data port are split into two bytes at an even and an odd
port.

Checkpoints include the card and the frames on its wire. They do not include the
LAN, so connections open at that moment are lost.

OpenBSD 2.2 finds the card at 300h and IRQ10 as `ed2`, an NE2000. It pings the
router, resolves `www.lan` and fetches 256 KiB over HTTP with the MD5 unchanged.
The `ne` driver of Linux 2.0.30, from the `net.i` diskette of Slackware 3.3, finds
the card at 300h and IRQ3 by itself. It pings the router, and `lynx` fetches the
same file with the same MD5. FreeBSD 2.0.5 finds the card at 300h and IRQ5 as
`ed1`, pings the router, resolves `www.lan` and fetches the file with a short Perl
program, also unchanged. All three used fixed addresses.

FreeDOS uses the card through the Crynwr packet driver, `ne2000 0x60 3 0x300`, and
[mTCP](https://www.brutman.com/mTCP/). Its DHCP client gets an address from the
router, `ping` finds `www.lan` by name, and `htget` fetches 256 KiB of random bytes.
Its web server `httpserv` works too: a simulated host fetched its directory page, a
file and the download, both files with the right MD5. A program on the LAN's side
does that with `node.tcp.connect(address, 80, setup)`. Serving 256 KiB took 33
seconds of the board's time, because mTCP sleeps until the next timer tick after
each segment. With mTCP's sleep turned off (`set MTCPSLEEP=0`) it took 4.

Two of these boards on one LAN also reach each other. Each has its own `mac`, and
both got their addresses from the router. One pinged the other and downloaded the
same file from its web server onto its own hard disk, with the MD5 unchanged. To run
two boards, give them `runPhases` in turns, here 10,000 phases each.

A DOS program short of buffers drops frames which the card did receive. The
simulated hosts send those again when the acknowledgements show the gap. If the last
frames of a burst are lost, no acknowledgement does, so an application should call
`world.tick()` about once a second. The command line does.

On the command line, `--network` or `--network=0x300,10` with `--floppy-image`
joins a LAN with a router at 10.0.0.1 and a web server, `www.lan`. Nothing
reaches the real network unless `--internet` is added. Without the option the board, its ROM and its
checkpoints are unchanged.

`--share=FOLDER` with `--network` lets the machine fetch the files of a folder on
the host, for example with `htget -o game.zip http://www.lan/game.zip`. Folders show
a listing, names match in either case, and files may have up to 32 MiB. The machine
cannot write to this folder. Names with a leading dot and links out of the folder are
left out. FreeDOS fetched a file of 3,000,000 bytes this way, and the copy on the
saved disk had the same MD5. An application can serve its own files with
`serveFiles` of `src/net/files.js`.

`www.lan` also offers the folder over FTP, which takes any name and password. Many
systems have an FTP client but none for HTTP. With `--receive=FOLDER` it takes files
as well, and puts them into that folder under their own name. It never replaces a
file, and refuses names with a leading dot. The two folders can be the same. The
`ftp` program of mTCP fetched a file of 700,000 bytes and sent it back, and so did
the one of OpenBSD 2.2, which also fetched it in passive mode. Both copies on the
host had the MD5 of the original. In ASCII mode lines end in LF on the host. An
application uses `world.serveFtp`, described in `src/net/ftp.js`.

`www.lan` tells the time of the host as well, in UTC, over SNTP and the older Time
protocol. With `--rtc` alone the board starts in the year 2000. mTCP's
`sntp -set www.lan` sets the clock of FreeDOS, once `TZ` names the time zone, and
`rdate www.lan` that of OpenBSD. An application uses `world.serveTime(name, now)`
with a clock of its choice.

`--internet=web` with `--network` lets the machine open TCP connections to ports 80
and 443 of the real internet, and resolve names there. `--internet=all` allows any
TCP or UDP port except 25. Programs in the machine then act from this computer and its
address, so use it only with disks you trust. The command prints what that means, and
then each connection as it is allowed or refused, on standard error. This computer and
the local network stay out of reach, and nothing outside can connect to the machine
unless `--forward` below opens a port.
The rules are in `src/net/egress-policy.js`. TLS is up to the guest's own software.

The board then runs no faster than real time, because an idle one would give up on a
server before the answer came. mTCP's `htget` fetched a page from `example.com`
and a file of 5,707,712 bytes from a Debian mirror, with the same MD5 as on the host.
Connections to 127.0.0.1 and 169.254.169.254 were refused.

`--forward=8080:80` with `--network` goes the other way. It lets programs on this
computer reach a server in the machine: `http://127.0.0.1:8080/` is then port 80 of
the machine. The option can be given several times, and host port 0 takes any free
one. The port is on the loopback address, so other computers cannot connect. The
machine sees the router as the client. Connections go to the address which it got
from the router. If it has a fixed one, or resumes a checkpoint, name that:
`--forward=2323:10.0.0.50:23`. The board runs no faster than real time here either.
Without an address, a server or an answer within 30 seconds the connection is reset.

`curl` on the host listed a folder of FreeDOS through mTCP's `httpserv` and fetched
a file of 262,144 bytes from it with its MD5 unchanged, also while a second request
was open. A telnet client reached the login of OpenBSD 2.2, which logged the
attempt as coming from 10.0.0.1.

`--forward=3000-3255:3000` forwards a range, here ports 3000 to 3255 to the same ports.
An FTP server needs one for its passive data connections.

With `--forward=2121:21` as well, and `FTPSRV_PASV_BASE 3000` and `FTPSRV_PASV_PORTS 256`
in the configuration of mTCP's `ftpsrv`, `curl` listed a folder of FreeDOS, fetched the
262,144 bytes, and stored 200,000 random bytes which came back the same. Active transfers
fail, because the machine cannot connect to this computer.

```sh
node --test test/i80386dx-network.test.mjs test/net-files.test.mjs test/net-ftp.test.mjs \
    test/net-time.test.mjs test/net-gateway.test.mjs test/net-real.test.mjs \
    test/net-forward.test.mjs
```

## AdLib card

`adlib: true` adds an AdLib sound card, the part `adlib`, at ports 388h and 389h.
It has the YM3812's address latch, its registers and its two timers. Programs
find the card by the timers, which count in steps of 80 and 320 microseconds. The
status port also shows the low bits which tell a YM3812 from later chips, and the
data port reads FFh. The chip's interrupt is not connected, and its RESET pin is
on the board's reset wire. The option needs the JavaScript bus.

The registers follow
[Jeffrey S. Lee's guide](http://www.shipbrook.net/jeff/sb.html) and the
[ModdingWiki](https://www.shikadi.net/moddingwiki/OPL_chip). The card takes every
write at once, though programs wait after each one for a real chip.

The board makes no sound itself. `onAdLib(register, value, phase)` reports each
write to a register except the ones that only clear the timer flags, and a board
from a checkpoint first reports the registers as they stand. Like `onSpeaker` it
may run before the snapshot reaches that phase. `AdLibSynthesizer` in
`i80386dx-adlib.js` turns the writes into samples:

```js
const synthesizer = new AdLibSynthesizer();
const board = createI80386DXMemoryBoard({...options, adlib: true,
    onAdLib: (register, value, phase) => synthesizer.write(register, value, phase)});
// Mono samples from -1 to 1 at ADLIB_SAMPLE_RATE, up to this phase.
const samples = synthesizer.render(board.snapshot().phases);
```

The samples come from `opl2-synthesizer.js`, which works in the chip's own integers:
both operators of the nine channels, the four waves, feedback, key scaling of rates
and levels, tremolo, vibrato and the five drums of rhythm mode. It was written from
Yamaha's [application manual](https://archive.org/details/YamahaYM3812ApplicationManual),
the ROM tables in
[OPLx decapsulated](https://docs.google.com/document/d/18IGx18NQY_Q1PJVZ-bHywao9bhsDoAqoIn1rIm42nwo)
and the [measurements of a YM2413](https://github.com/andete/ym2413), a related chip.
Its attack and decay times agree with table 3-6 of the manual within 2 % and a
millisecond. No YM3812 was measured for it. Speech synthesis (CSM) is missing, and
`report()` counts the programs' requests for it.
One voice at its full level reaches an eighth of the scale, so that eight fit.

Compared with [ymfm](https://github.com/aaronsgiles/ymfm) on 72 seconds of the music
below, its loudness is within 0.6 dB for nine tenths of the time and the samples
correlate at 0.985; the repository's older YM3812 model reached 0.73. The two differ
on purpose where the sources above say something else: ymfm's attack is instant from
rate 62 and not from 60, its envelope has finer steps, its bass drum takes the
modulator one sample earlier, and one input of its cymbal and hat pattern differs.

FastDoom 1.3.0 plays Freedoom's music on it, after its setup program has saved
"Adlib" as the music card. At the start of E1M1 the melody and bass notes have the
times and pitches of the MIDI file in the WAD, about a tenth of a semitone flat.
With "Adlib" also set for the sound effects the game did not start: it ran with
interrupts off while the timer's and the keyboard's stayed pending. Playing
samples at 11,025 Hz through this chip probably needs more timer interrupts than
the board can serve.

On the command line, `--save-sound=path.wav` with `--floppy-image` adds the card
and writes its sound to a new file at the end of the run. Without the option the
board, its ROM and its checkpoints are unchanged.

```sh
node --test test/i80386dx-adlib.test.mjs test/opl2-synthesizer.test.mjs
```

## Sound Blaster

`soundBlaster: true` adds the digital half of a Sound Blaster 2.0 to the AdLib card,
so `adlib` must be on. It sits at port 220h with IRQ 5, or as
`soundBlaster: {port: 0x240, irq: 7}` says, and uses channel 1 of the wired 8237.
IRQ 7 cannot be shared with the printer. It has two parts: `sound_blaster` holds the
ports and the interrupt, and `sound_blaster_dma` is the card's side of DREQ1, DACK1#
and terminal count. The registers of the FM chip also appear at 228h and 229h. The
option needs `interrupts`, `isa8237` and the JavaScript bus.

The DSP reports version 2.01. It plays 8-bit mono sound byte by byte (10h), in single
blocks (14h), in repeated blocks (1Ch) and in high speed (90h, 91h), at the rate which
the time constant sets. Pausing, silence for a time (80h), the speaker switch, and the
end of repeated blocks at the block's end work. The commands follow Creative's
[Hardware Programming Guide](https://pdos.csail.mit.edu/6.1810/2004/readings/hardware/SoundBlaster.pdf).
Two more are not in it: E0h, which
[returns its parameter inverted](https://dosbox-x.com/wiki/Hardware%3ASound-Blaster%3ADSP-commands:0xE0),
and F2h, an immediate interrupt, which Linux names in its `sb.h`.

These are our own choices where the guide is silent:

- The DSP asks for the next byte when it puts one out, and the interrupt comes when
  it has the last byte of a block. If a byte is late, the level stays.
- A reset in high speed only ends the transfer, and AAh does not follow.
- With the speaker off, the level is 128.
- There is no input, so recording gives 80h. ADPCM and MIDI commands do nothing.
  `snapshot().soundBlaster.unsupported` lists the ones used.

`onSoundBlaster(level, phase)` reports each change of the output, 0 to 255 around 128.
`SoundBlasterSamples` in `i80386dx-sound-blaster.js` turns them into samples at the
AdLib synthesizer's rate:

```js
const samples = new SoundBlasterSamples();
const board = createI80386DXMemoryBoard({...options, adlib: true, soundBlaster: true,
    onSoundBlaster: (level, phase) => samples.write(level, phase)});
const sound = samples.render(board.snapshot().phases);
```

FastDoom 1.3.0 plays Freedoom's sound effects on it at 11 kHz while the AdLib half
plays the music, with `BLASTER=A220 I5 D1 T3` set and "Sound Blaster" chosen in its
setup program. Its menu makes the WAD's pistol sound, and in E1M1 each of
three shots played it again while the music went on.

On the recovered map a byte moves as a whole: the CPU's open cycle, the DMA cycle and
the release of the bus take the same phases as on the nets. The bytes which end a
block or the count still go over the nets, as do block-mode and demand-mode
transfers. 100 million phases of a busy program took 1.3 s of CPU time on a shared
4-CPU host without sound, 3.1 s with sound at 11 kHz and 5.1 s at 22 kHz. With every
byte on the nets the last two took 11 s and 20 s.

On the command line, `--sound-blaster` with `--floppy-image` adds the card, and
`--save-sound=path.wav` then mixes both halves, the digital one at half its size.
Without the option the board, its ROM and its checkpoints are unchanged.

```sh
node --test test/i80386dx-sound-blaster.test.mjs
```

## Second PIC

`atPIC: true` adds the second 8259 of an AT at ports A0h and A1h, the part
`pic_secondary`. It needs `interrupts`. Its INT drives IR2 of the first PIC,
and CAS0 to CAS2 and INTA# join the two. The first INTA beat puts the cascade
address on those wires; the second PIC answers the other beat only if it reads
address 2, so swapped or missing cascade wires leave the data bus floating and
fault. ICW1 must select cascaded mode, and ICW3 must be 04h for the first PIC
and 02h for the second. Automatic EOI faults on the second. The first also
takes the special fully nested mode (ICW4 bit 4), in which IRQ8 can interrupt
the handler of IRQ12. A handler must then end the interrupt on the first PIC
only once the second has nothing left in service. In buffered mode, ICW4 bit 2
must be set for the first PIC and clear for the second.

With `rtc`, the clock drives IRQ8, and its periodic, alarm and update
interrupts work. The other inputs of the second PIC are grounded; `editWires`
can bring a request to them.

The floppy BIOS sets up both PICs with vectors 08h to 0Fh and 70h to 77h, and
masks all of IRQ8 to IRQ15, except IRQ13 with a [387](#numeric-coprocessor). INT 70h acknowledges the clock and calls INT 4Ah on
an alarm, IRQ9 goes on to INT 0Ah, and INT 1Ah AH=06h and 07h set and cancel an
alarm. FreeDOS boots with it:

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --compiled --pga \
  --floppy-image=freedos.img --rtc --at-pic
```

Memory batches carry out the acknowledge of an interrupt from the second PIC once
its ICWs are written. The PIC then lowers INT on the wire to IR2 and raises it
again if another of its inputs waits. Without the option the board, its ROM and its checkpoints are
unchanged.

```sh
node --test test/i80386dx-at-pic.test.mjs
```

## Numeric coprocessor

`npx: true` adds an 80387, the part `npx`. M/IO# is wired to its NPS1#, A31 to
NPS2 and A2 to CMD0#, STEN is high, and its BUSY#, ERROR# and PEREQ go to the
CPU. The CPU writes each opcode to 800000F8h and moves operands as 32-bit
cycles at 800000FCh once PEREQ asks for them. These connections and bus
cycles are those of the data sheet. `WAIT` and the waiting
instructions hold until BUSY# is high, then raise #MF if ERROR# is low.
Rewiring any of these pins has the effect it has on a bench: without STEN the
opcode finds no target, and with BUSY# held low the CPU waits for ever.

After RESET the 387 holds ERROR# low, as its data sheet says, from which the CPU sets CR0.ET. The
floppy BIOS then runs `FNINIT` and reports the coprocessor in INT 11h and in
the clock's equipment byte. A ROM of your own has to run `FNINIT` itself.

The numeric unit computes with 80-bit registers and covers the 387's
instructions. Its test vectors come from the x87 unit of a current processor,
not from a real 387. `FNSTENV` and `FNSAVE` write the 16-bit and 32-bit images of
real and protected mode; the CPU keeps the instruction and data pointers.

`paranoia`, W. M. Kahan's test of floating-point arithmetic in its C version from
netlib, ran from a ROM on the wired board on 2026-12-27. It was compiled for the
387 with and without optimisation, each with 53 and 64 bits of precision. All
four outputs are byte-identical to the same code on the x87 unit of a current
processor. With 53 bits and no optimisation it calls the arithmetic
"Excellent". The other three report flaws, the same ones on both, because values
kept in registers have more precision or range than those in memory.

These details are choices of the model, or not checked against a datasheet:

- Each instruction takes the middle of the range of clocks which the Intel387 DX
  data sheet (240448-005) gives for it, less the bus cycles of its operands.
  Where in the range a real part ends depends on the operands; here it does not.
- The layout of the opcode word and the order in which the 387's own state
  crosses the bus.
- The 387 answers when the board acknowledges a cycle. It has no ADS#, READY#
  or READYO# of its own and adds no wait states.

With the [second PIC](#second-pic) the board also gets the logic an AT has
between the 387 and the CPU, the part `npx_port`. When ERROR# falls it requests
IRQ13 and holds BUSY# low, so the CPU waits at its next numeric instruction. The
BIOS handler writes port F0h, which ends both, and calls INT 02h, where programs
handle numeric errors. An interrupt can enter while the CPU waits for BUSY#; with
interrupts off it waits for ever. A write to port F1h resets the 387, which then
needs FNINIT. `npxPort: false` leaves the part out, and
ERROR# then goes straight to the CPU, as on a board with one PIC.

These differ from a PC AT:

- An operand beyond its segment raises #GP or #SS, not vector 9.
- With one PIC, ERROR# goes to the CPU, which raises vector 16.
- With `npx_port`, a store which ends in an unmasked error writes ones to memory.
  Software has to repeat it.
- With CR0.ET clear, the 80287's 16-bit protocol, ESC raises an error on the host.

On the stock wires direct batches carry the 387's cycles too, and they skip the
phases in which the CPU only waits for BUSY#. Phases, checkpoints and the levels
on every net match single steps. An error, pending or about to appear, still
goes through the nets. A Lua 5 script with 5,000 tables under HDPMI32 takes
201,083,949 phases either way: 26.7 to 27.1 s of CPU time before and 17.5 to
18.2 s with this, in three interleaved pairs on one shared host.

A wait no longer ends the batch either, unless an interrupt request is pending
or the wait reaches the next clock edge. With HDPMI32 already loaded, the same
script fell from 9.9 to 10.2 s to 7.9 to 8.5 s in three further pairs.

These runs predate the data sheet's execution times, which change the number of phases.

The option needs the JavaScript bus. Without it the board, its ROM and its checkpoints are
unchanged. FreeDOS boots with it:

```sh
node scripts/run-i80386dx-memory-board.mjs --experimental --compiled --pga \
  --floppy-image=freedos.img --npx
node --test test/i80387-numeric.test.mjs test/i80386dx-npx.test.mjs \
  test/i80386dx-npx-port.test.mjs
```

## FreeDOS device configuration

The wired CPU can read the clock setup word through BX and load one
byte into CL without changing CH. Device configuration allocates
locals with a word-sized SP adjustment, reads call arguments from
ES through SI, and uses BP- and SI-relative LEA to compute offsets.
It writes the two word fields and two byte fields of its device record
through wired SRAM. Both solvers cover split transfers, the segment
override on the stack argument, and the lack of a data cycle for LEA.

A staged checkpoint from the original FreeDOS 1.4 floppy at
`8F99:A3C8` continued through clock setup and device record
initialization for 20,053 phases on the compiled board. The next
unsupported instruction was `DEC CL` at `8F99:D3F6`. A full floppy
cold boot to the DOS prompt remains unverified.

## FreeDOS drive tables

The wired adapter now covers the drive-count arithmetic and the memory
operands used to populate DOS drive tables. The tests on both solvers
check carry across the two-word addition, ES overrides on data reads
and writes, unaligned word writes across lane boundaries, and ordered
read-modify-write cycles for the drive flags and counters.

The original FreeDOS 1.4 kernel checkpoint at `8F99:D3F6` passed the
drive-count calculation and table writes. The compiled board ran for
29,605 phases and then stopped at `CMP SI, CX` at `8F99:E0F7`. The
phase count includes the register and memory staging bootstrap.

A separate reset-to-floppy run with the compiled solver, the PGA pin
model, and 640 KiB of SRAM completed a 100,000-phase budget without a
circuit fault. The original boot sector printed `.` on COM1 and was
still running at `1FE0:7DD0`, with 4,961 retired instructions. This
run used the 1.44 MB `x86BOOT.img` from the FreeDOS 1.4 Floppy Edition
(SHA-256 `552f7cbb0625960c050a3e682a4d2121cc2ffdfa9dc9d592ccd49edf179333dc`).
Booting from reset to the DOS prompt remains unverified.

## BIOS drive discovery

INT 13h AH=15h reports type 02h for drive A when the ROM knows the
geometry and can seek between cylinders. Use AH=16h to check for a disk
change. The BIOS returns AH=06h with carry set on a change and steps the
head to clear the controller latch. The next check returns AH=00h with
carry clear. An empty or absent drive returns AH=80h with carry set.
These queries transfer no data through DMA.

ROMs built without geometry and single-cylinder test layouts report
type 01h. AH=16h returns AH=06h for drive A on these configurations.
AH=15h reports type 00h for other drive numbers.
[BIOS drive type](https://fd.lod.bz/rbil/interrup/bios/1315.html).
[BIOS disk-change detection](https://fd.lod.bz/rbil/interrup/bios/1316.html).

A staged checkpoint from the original FreeDOS 1.4 floppy at
`8F59:D3F6` passed drive discovery and printed
`no hard disks detected` over wired COM1. It stopped after 29,410 bus
phases at `8F59:E0F7` on an unsupported `CMP SI, CX`.
The probe staged kernel memory and BIOS vectors before execution.
The floppy regression tests exercise the normal boot path and verify
that the queries leave the boot-sector DMA count unchanged.

## FreeDOS file-table allocation

The wired phase adapter performs the file-table register comparisons,
paragraph arithmetic and table stores. It reads a byte into DL without
changing DH, compares a sign-extended immediate with an ES-relative
word, and writes segment and pointer fields with the selected address
segment. Both solvers cover split SRAM cycles and address calculations
that stay on the code bus.

The original FreeDOS 1.4 kernel ran from a staged checkpoint at
`8F99:E0F7` for 69,805 phases on the compiled board. It completed the
memory-initialization loop and began populating file-table links,
then stopped at `8F99:C6D0` on an unsupported `CMP DI, -1`.
This probe started with the checkpoint in wired SRAM. A boot from
reset to a DOS prompt remains unverified.

## DOS device records and path lookup

The wired adapter now runs the instruction forms used to build
DOS device records, update their flags, and load far pointers into
DS:SI and ES:DI. Both net solvers cover split pointer reads and word
stores, ES overrides, and read-modify-write byte updates.

A checkpoint from the original FreeDOS 1.4 floppy at `8F59:E0F7`
continued through drive-table setup, the first DOS device open, and
its path lookup. The compiled board stopped after 140,994 bus phases
at `8F59:98C6` on an unsupported `CMP DX, [BP-22]`. The checkpoint
stages RAM and BIOS vectors before execution.

## DOS path normalization and file-table lookup

The wired phase adapter now runs the stack-local comparisons and
updates, path-buffer bounds checks, character copies, and file-table
word lookups used in this part of startup. Both solvers check that
the BP-relative updates use SS, a split word increment preserves
carry, the file-table comparison reads ES, and address calculations
leave the data bus idle.

The original FreeDOS 1.4 kernel ran from a staged checkpoint at
`8F99:98C6` for 10,529 phases on the compiled board. It passed path
normalization and the file-table lookup, then reached an unsupported
`MOV ES:[BX+4], AL` at `8F99:2ED8`. The stage seeded RAM and
registers. Booting from reset to the DOS prompt remains unverified.

## DOS handle setup

The wired phase adapter now updates the system file table and handle
fields through the selected segment. Both solvers cover an ES byte
store, a word increment across two SRAM lanes, and a far-pointer
load that reads from the old ES before changing the segment. The
tests also cover the arithmetic and signed comparisons used to
compute handle fields and interpret the returned status.

The original FreeDOS 1.4 kernel ran from a staged checkpoint at
`8F99:2ED8` for 82,137 phases on the compiled board and issued eleven
software interrupts. It stopped at `8F99:30FA` on an unsupported
`MOV [BP-2], ES`. This ran the guest after its registers and RAM had
been staged. Booting from reset to the DOS prompt remains unverified.

## FreeDOS configuration-disk reads

The wired phase adapter now executes the indexed loads, comparisons,
record writes and arithmetic used by DOS path lookup and sector
address calculation.

A checkpoint captured at `8F59:A429` from the original FreeDOS 1.4
floppy requested one sector from cylinder 0, head 0, sector 1. It used
`0182:000C`, a DMA destination at physical `182Ch`. With the floppy and
DMA controller initialized over the wired bus, the BIOS completed one
512-byte transfer and returned carry clear. The bytes in SRAM matched
the original floppy image.

The separate run staged at `8F59:98C6` passed path normalization and
handle setup, then stopped at `8F59:1A11` on `CMP AX, CX` after
223,738 phases. A cold boot to a DOS prompt remains unverified.

## DOS file-read counters

The wired adapter now admits both encodings of register-to-register
CMP for byte and word operands. Memory forms still require an
operand transfer description. DOS file handling also uses split,
read-modify-write additions and subtractions in DS and SS and
indexed loads and stores for the result. Both solvers check the
carry, the segment selection, and the order of the split reads.

A replay staged at `8F99:30FA` initialized the physical DMA cascade
and floppy controller through their I/O ports. It reached
`8F99:10CE` after 122,169 board phases. SRAM at physical address
`182Ch` then matched all 512 bytes of the original boot sector,
which were absent there in the starting checkpoint. Continuing
from the captured RAM and CPU state with the added instruction
forms reached `MUL word [BX+0Dh]` at `8F99:0774` after a further
3,685 phases, including the staging bootstrap. A cold boot to a
DOS prompt remains unverified.

## FreeDOS configuration file lookup

The wired adapter now runs the stack-local arithmetic and split pointer
and record transfers used to convert DOS file requests into floppy
sector reads. Tests on both solvers cover carry from a low word across
a bus lane boundary, an ES-relative file record, and the multiply and
divide forms used by the sector calculation.

From a staged checkpoint at `8F59:30FA`, the original FreeDOS 1.4
kernel completed the handle setup and read the boot sector and the
first FAT12 root-directory sector through the wired controller and
DMA. The SRAM data matched image sectors 0 and 19, respectively.
Sector 19 contains the directory entry for `FDCONFIG.SYS`. This run
stopped at `8F59:3DDE` after 196,868 phases.

A follow-on checkpoint at `8F59:3DDE` located the file's cluster and
read image sector 127 through the wired controller and DMA. The 512
bytes at physical address `8F17Ch` matched the image, including all
392 bytes of `FDCONFIG.SYS`. The bounded probe ended after 64,552
phases with the guest still running. A cold boot to a DOS prompt
remains unverified.

## FreeDOS configuration parsing

The wired phase adapter now admits both register encodings of byte
and word MOV. Memory MOV instructions still use their explicit bus
transfer descriptions. The configuration routines also use an
indexed near CALL, an absolute counter increment, and signed
arithmetic. Both solvers verify the split pointer and return-frame
reads, the preserved flags, and stack segment selection.

A replay staged immediately before INT 13h at `8F99:A429` read the
configuration sector from the original FreeDOS 1.4 floppy. After
95,000 board phases, all 512 bytes of image sector 127 matched SRAM
at physical address `8F57Ch`. The sector was absent from the starting
checkpoint.

A separate replay with the configuration data preloaded ran for
260,000 phases without a circuit fault and ended at `8F99:5081`.
A later parser checkpoint at `8F99:B6E8` exercised the new instruction
forms for 60,000 phases and was still running at `8F99:56C9`.
A boot from reset to the language menu or DOS prompt remains unverified.

## FreeDOS language menu on serial

The floppy BIOS sends text-mode cursor placement and window erasure
through COM1 for the 80-column, 25-row screen. INT 10h AH=02h positions
the cursor on page zero. AH=06h with AL=00h erases the requested window.
The ROM uses ANSI cursor and erase sequences. Rectangular erasure
saves and restores the terminal cursor. INT 10h AH=0Eh continues to
send one character per call.
[BIOS cursor service](https://fd.lod.bz/rbil/interrup/video/1002.html).
[BIOS window erase service](https://fd.lod.bz/rbil/interrup/video/1006.html).
[Terminal control sequences](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html).

Two staged FreeDOS 1.4 checkpoints verified the menu path. Starting
at `8F59:CAB7`, the compiled board emitted the screen erase and
cursor-home commands through its wired UART within 5,121 bus phases.
A separate checkpoint just before printing the title at `8F59:D116`
emitted `FreeDOS 1.4 Floppy Edition:` within 16,385 phases.
A cold boot to a DOS prompt remains unverified.

A third checkpoint at the menu input loop, `8F59:B744`, accepted
the `1` key over COM1. FreeDOS left the menu and issued the clear and
cursor-home commands again after 11,763 bus phases.

## FreeDOS post-menu screen clear

Selecting English on the original floppy can request an erase with a
bottom-right column of 255. The wired BIOS accepts an ordered clear
window with an on-screen origin and clips its right and bottom edges
to the 80-column, 25-row text area. The ROM keeps the caller's DX and
FLAGS intact and takes the full-screen erase path when the clipped
window covers the whole display. The floppy bootstrap initializes the
text column and last-row fields in the BIOS data area.
[DOSBox Staging window clipping](https://raw.githubusercontent.com/dosbox-staging/dosbox-staging/main/src/ints/int10_char.cpp).
[BIOS video data definitions](https://helppc.netcore2k.net/table/bios-data-area).

Both solvers exercise the clipped full-screen and partial-window clears
with verifiable COM1 output and check the BIOS data fields from reset.

Starting from the original FreeDOS 1.4 menu-input checkpoint at
`8F99:B744`, the compiled board accepted `1` through COM1 and sent
the clear and cursor-home sequences. By 100,000 phases, the floppy
DMA channel had completed a 512-byte transfer. At the 125,000-phase
limit the guest was still running in the disk BIOS with no circuit
fault. Booting from reset to the DOS prompt remains unverified.

## FreeDOS post-menu file and configuration processing

The wired phase adapter now executes the indexed byte and word
comparisons, record loads and stores, and arithmetic used after the
language selection. Regression programs on both solvers verify the
split stack negation and data-word add, the carry flag, and the
ES-relative byte comparison.

A functional trace with the original floppy supplied the earlier BIOS
reads while locating the post-menu checkpoint at `8F99:979A`. Replaying
the checkpoint on the compiled wired board exercised the new forms
for 50,000 phases. The guest was still running at `8F99:9962` when the
phase budget ended. Booting from reset to a DOS prompt remains unverified.

## FreeDOS command interpreter loader

The wired CPU admits the real-mode forms used to find the FreeDOS 1.4
command interpreter, advance through its FAT12 clusters and prepare its
DOS memory arena. The reference and compiled solvers both verify carry
propagation between words, loop counts, segment overrides and
read-modify-write cycles across SRAM lanes.

On the reference boot of the original 1.44 MiB floppy, selecting English
reached DOS INT 21h function 4B00h with the path
`\FREEDOS\BIN\COMMAND.COM`. A wired replay staged at the DOS entry
point `00D8:129A` ran for 262,144 phases and was still running at
`06B3:1B84` without a circuit fault.

A separate replay started at `06B3:A429` just before the 13-sector
INT 13h read. The floppy controller and DMA transferred sectors 383
through 395 of the original image. At 114,688 phases all 6,656 bytes
matched SRAM at physical address `11290h`, where the full block was
absent from the checkpoint. The next DMA read was in progress.
Booting from reset to a DOS prompt remains unverified.

## Compiled memory board phase cost

The compiled solver queues each affected evaluator once as its input
nets resolve, then evaluates the queued parts in their original order.
Signal publication still waits for the network to settle. Net watchers
retain independent change notifications.

Three paired starts from reset used the original FreeDOS 1.4 1.44 MB
floppy, 640 KiB of SRAM, and the compiled PGA model. Each board ran
1,048,576 phases in alternating 16,384-phase slices. Host CPU time
fell by 9.8–14.7%. All pairs matched at each checkpoint and ended
with 57,353 retired instructions and 32,768 floppy DMA bytes. Final
memory bytes and write counts, floppy contents, and COM1 output matched.
A confirmation pair used 5.11 seconds of host CPU time on the
baseline and 4.33 seconds on the final revision of the solver.

An 8,388,608-phase run with the revised board first used 33.69 seconds
of host CPU time versus 36.15 seconds for the baseline. Elapsed time
fell from 41.04 to 38.60 seconds. Both versions matched the same state
and output checks with 784,893 retired instructions and 58,880 floppy
DMA bytes.

Idle banks skip polling address and data changes while their controls
remain steady. Select, power, and write-edge handling still uses the
settled pins. In a separate set of three interleaved FreeDOS startup
pairs of 1,048,576 phases each, this reduced host CPU time by 0.5–5.8%.
An 8,388,608-phase pair in the same session took 25.12 seconds elapsed
on the baseline and 24.09 seconds with the change. Host CPU time fell
from 25.32 to 24.34 seconds. The pair matched CPU and device snapshots
every 16,384 phases, with identical memory and write counts, floppy
contents, and COM1 output at the end.

The board prebinds its scalar control drivers and probes to the edited
netlist. The phase loop reuses its DMA channel and external
end-of-process switch lists and creates the POST/SRAM signal record
when a snapshot is requested. In three pairs of 1,048,576 startup
phases, the combined change used 3.6–7.6% less host CPU time and took
4.5–6.8% less elapsed time. Each pair matched its checkpoints and
finished with identical memory, floppy, and COM1 output. A longer
8,388,608-phase comparison took 28.12 seconds elapsed before the
change and 25.39 seconds after it. Host CPU time fell from 28.67 to
25.65 seconds. Both versions retired 784,893 instructions and
transferred 58,880 bytes through floppy DMA. A confirmation run
on the final revision over 4,194,304 phases took 14.41 seconds
elapsed versus 15.59 seconds for the baseline, with the same state
and output checks.

At already-settled boundaries, the compiled phase loop settles again
only if its next DMA, timer, IRQ, or CPU drive changes an output.
Probes still read the settled nets. Three alternating pairs of
524,288 FreeDOS startup phases used 3.1–9.7% less host CPU time.
Elapsed times varied under host load. Each pair matched its
checkpoints and finished with identical memory, floppy, and COM1
output.

A profile of the original FreeDOS floppy between phases 21,000,192
and 25,000,000 covered roughly 350,000 retired instructions after
language selection. No further floppy DMA completed in that interval.
Net publication accounted for 8.3% of the samples. Memory-bank
scheduling and previews accounted for about 22%.

The compiled memory banks now share notifications for identical
address and data nets. Each bank still consumes changes independently
and tracks its own control pins. The solver reads settled power and
control pins together, then checks them in order if the packed read
cannot establish valid levels. In particular, a floating select is
allowed when both bus commands are inactive.

In two paired FreeDOS startup runs, after 20,000 warm-up phases, the
revised solver used 6.7% less host CPU time over 480,000 measured
phases. The runs alternated 10,000-phase slices and matched guest and
device state, serial output, memory contents, and write counts.
A guest loop that read consecutive SRAM bytes used 6.0–8.2% less
host CPU time over the same phase budget and matched the same checks.

The compiled solver maintains counts of low, high, and unknown
drivers on each net. It resolves ordinary nets from those counts and
commits the changed driver values together. The last settled driver
values remain available if a settle fails. Nets with more than 1,023
drivers use a scan to resolve their values.

Two interleaved pairs per workload alternated 10,000-phase slices
between the previous revision and the revised solver. A 320,000-phase
FreeDOS 1.4 startup with 640 KiB of SRAM and the compiled PGA model
used 1.5–4.0% less host CPU time. A guest loop polling COM1 line status
used 7.2–8.6% less across the same phase budget. All pairs matched the
guest and device snapshots, serial output, SRAM contents, and write
counts. The FreeDOS runs transferred 10,752 bytes through DMA.
A second set of paired FreeDOS runs covered 1,280,000 phases and
39,936 DMA bytes. They matched the same state and output checks and
used 3.2–5.2% less host CPU time.

Wired COM1 previews a register without copying the UART state or
receive FIFO. An accepted CPU read consumes the byte or clears the
interrupt condition. A fault on the data bus leaves the UART state
intact. The paired 300,000-phase FreeDOS startup and COM1 polling
runs matched the guest and device snapshots, serial output and SRAM.
Timing varied between pairs, with no board-wide speedup measured.
In an isolated benchmark with 12 bytes buffered, one million
line-status reads via preview and commit took 8–10 ms of host CPU
time. The former state-copy path took 127–135 ms.

Byte-wide peripherals on identical physical select nets share one
I/O address decode. Devices with edited select wiring still decode
from their own pins. Compiled peripheral and DMA outputs use bound
data vectors, including the release mask for unused lanes.

An interleaved paired benchmark alternated slices of 16,384 phases.
Each board ran 524,288 phases of the original FreeDOS 1.4 floppy with
640 KiB of SRAM and the compiled PGA model. Both pairs matched the
guest and device snapshots, serial output, SRAM contents and write
counts. Each run transferred 16,896 bytes through DMA.

| First slice | Host CPU before | Host CPU after |
| --- | ---: | ---: |
| Baseline | 13.46 s | 12.29 s |
| Revised | 11.94 s | 11.27 s |

Host CPU time fell by 5.5–8.7%. Elapsed times varied with Mac load.

The compiled 386DX board keeps unchanged control outputs driven.
This includes the PIT clock and output, IRQ lines, and the 8237
request, grant and terminal-count lines. The solver still observes
every physical net change, including contention from another driver.

A paired benchmark alternated slices of 16,384 phases on fresh
baseline and revised boards in one process. It ran the original
FreeDOS 1.4 floppy with 640 KiB of SRAM and the compiled PGA model
through 524,288 phases per board. Both orders matched the guest
and device snapshots, serial output, SRAM contents and write counts.
Each run transferred 16,896 bytes through DMA.

| First slice | Host CPU before | Host CPU after |
| --- | ---: | ---: |
| Baseline | 11.62 s | 10.81 s |
| Revised | 13.87 s | 12.86 s |

The compiled PGA board binds logical signal reads to physical pin
readers once. Package power, CLK2 and fixed inputs still use the
settled-pin checks. The compiled solver stores each net's drivers
in a contiguous range in diagnostic order and binds word reads to
their net indices.

The original FreeDOS 1.4 floppy with 640 KiB of SRAM and the compiled
PGA model reported identical guest and device state within each pair.

| Phases | Order | Host CPU before | Host CPU after | Elapsed before | Elapsed after |
| ---: | --- | ---: | ---: | ---: | ---: |
| 300,000 | Baseline first | 8.01 s | 7.47 s | 12.18 s | 16.73 s |
| 524,288 | Revised first | 15.00 s | 11.86 s | 56.22 s | 19.89 s |
| 524,288 | Baseline first | 13.64 s | 13.01 s | 35.53 s | 61.63 s |

Both 524,288-phase runs transferred 16,896 bytes through DMA on
each revision. Elapsed time varied with host contention.

The compiled 386DX board settles the wires before checking its memory
banks. It skips the bank pass when the relevant settled pins hold
steady. Address and data changes alone can leave a fully inactive
group idle. Power and control changes still wake the group, and
custom model updates continue to run on steady pins.

A 1,048,576-phase cold boot of the original FreeDOS 1.4 floppy with
640 KiB of SRAM and the compiled PGA model reported identical guest
and device state, including 32,768 DMA bytes. Host CPU time fell from
25.31 to 23.33 seconds. Elapsed time rose from 56.97 to 88.51 seconds
under different host load. The run ended during the boot loader.

The wired 8237s sample the settled DREQ pins and update arbitration
when a request changes. Register writes and transfer completion still
reevaluate eligibility, including when a masked channel already has a
request. The compiled solver omits high-impedance drivers from the
resolved-level mask and allocates watcher sets only for subscribed nets.

Two pairs ran the first 300,000 phases of the original FreeDOS 1.4
floppy with 640 KiB of SRAM and the compiled PGA model. Each run
reported the same guest and device state at the cutoff, including
9,961 bytes transferred through DMA.

| Order | Host CPU before | Host CPU after | Elapsed before | Elapsed after |
| --- | ---: | ---: | ---: | ---: |
| Baseline first | 8.98 s | 7.71 s | 23.09 s | 11.69 s |
| Revised first | 9.03 s | 8.20 s | 16.95 s | 13.71 s |

Host CPU time fell by 9–14%. Elapsed times varied with load on the Mac.

The 386DX CPU and DMA master read ordinary acknowledged bus words from
prebound data pins in the compiled solver. All 32 pins still require a
defined level, including unused byte lanes. Scheduled memory banks also
bind their power and control inputs once.

In a paired run of the first 300,000 phases of the original FreeDOS 1.4
floppy with 640 KiB of SRAM and the compiled PGA model, host CPU time
fell from 8.78 to 8.00 seconds. The runner reported identical guest and
device state, including 9,961 bytes transferred through DMA. The two
shorter 150,000-phase pairs gave mixed timing results under changing
host load.

The 386DX memory decoder packs its binary outputs into one word in
declared pin order. The compiled solver stages the word alongside named
outputs and applies changed driver levels during the same settlement
delta. The reference solver receives named levels derived from the same
select and byte-enable logic.

Two pairs ran the first 150,000 phases of the original FreeDOS 1.4
floppy with 640 KiB of SRAM and the compiled PGA model. Each run
reported the same guest and device state at the cutoff.

| Order | Host CPU before | Host CPU after | Elapsed before | Elapsed after |
| --- | ---: | ---: | ---: | ---: |
| Baseline first | 7.21 s | 4.46 s | 27.06 s | 4.31 s |
| Revised first | 5.44 s | 4.36 s | 5.59 s | 4.37 s |

Host load varied between the first pair of runs. The reverse-order
pair showed a 20% reduction in host CPU time.

The 386DX board binds frequently sampled control and peripheral pins
to the compiled solver once, including READY#, the PIT clock and the
DMA request pins. It keeps stable CPU and DMA output words driven
until their value or release mask changes. Pin faults still use the
settled wire state.

In a paired run of the first 150,000 phases of the original FreeDOS
1.4 floppy with 640 KiB of SRAM and the compiled PGA model, host CPU
time fell from 7.51 to 6.61 seconds. The runner reported identical
guest and device state at the cutoff. The baseline and revised runs
experienced different host load, so elapsed time is not comparable.

The compiled solver keeps indexed worklists for pending net and driver
changes. It publishes changes on wires without combinational loads
directly, and the 386DX board resamples DMA handshake pins when their
published state changes. Driver diagnostics and watchers still reflect
the settled state.

On the first 150,000 phases of the original FreeDOS 1.4 floppy with
640 KiB of SRAM and the compiled PGA model, host CPU time fell from
8.86 to 7.17 seconds. The runner reported identical guest and device
state. Elapsed time rose from 16.83 to 24.44 seconds on the shared Mac,
so this paired run establishes a reduction in CPU cost only.

The compiled 386DX board binds the CPU and DMA bus-control pins once.
Each phase drives the byte enables, cycle type, ADS#, LOCK#, and the
CPU's HLDA as a bit vector. The CPU releases its other control pins
while DMA owns the bus. The reference solver still receives named
pin levels.

In one paired run with the original FreeDOS 1.4 floppy, 640 KiB of
SRAM, and the compiled PGA model, the first 150,000 phases used 8.88
seconds of host CPU time, down from 11.24 seconds. Elapsed time changed
from 25.65 to 23.14 seconds. The runner reported identical guest and
device state at the cutoff, which was during boot.

The compiled 386DX board binds SRAM and ROM pins once and uses the
shared Harris 286 memory scheduler and transactional byte writes.
Both backends release peripheral data pins only after a device drove
them, with an initial release at the first phase. READY#, bus
ownership, interrupt sampling, and DMA still follow the wired
phase sequence.

Measured on the same Mac with 640 KiB of SRAM, the PGA model and the
compiled solver. Each workload used three sequential paired runs
against `3eefebf6`. The timing excludes board construction. Board
snapshots, all twenty SRAM chips and their write counts, and serial
output matched across each pair.

| Workload | Phases | Median host CPU before | Median host CPU after |
| --- | ---: | ---: | ---: |
| Original FreeDOS 1.4 floppy startup | 24,000 | 6.74 s | 5.15 s |
| 512 unaligned SRAM stores via REP STOSW | 7,250 | 1.32 s | 1.03 s |

Elapsed time was sensitive to competing work on the Mac. The floppy
measurement covers startup before the DOS prompt. The raw floppy
runner exposes process CPU and elapsed time with `--timing`. Compare
the same image, 640 KiB, `--compiled`, `--pga`, and
`--phase-budget=24000` on both revisions.

The compiled board binds the control, timer and device pins used in
each phase. It resamples PIC request pins when the solved levels
change and after reset. Static inputs retain their driven levels
between resets on both solvers. Three paired runs of 80,000 phases
from the original floppy matched the board snapshot, conventional
SRAM bytes and serial output on each pair.

The compiled decoder binds its address vector and byte-enable pins to
the edited netlist. The DMA master also drives prebound address, data,
DACK# and terminal-count pins. Both paths still sample the settled
peripheral pins, including disconnected DACK# and SRAM address wires.
A missing decoder address still prevents the reset-ROM fetch on both
solvers.

Three paired runs from reset used the original FreeDOS 1.4 boot floppy,
640 KiB of SRAM, the PGA model and 32,000 phases. Median host CPU time
was 7.65 s on `78c6724c` and 6.49 s with the packed DMA and
decoder changes. Each pair produced identical reports after excluding
timing, including 1,319 floppy DMA bytes.

The compiled solver keeps its dirty-net, evaluator and publication
queues in fixed arrays. The masked memory settlement samples every
pending bank before it commits any of them, so the registered packed
models commit in place without a copied preview state. A replaced
model or preview keeps the staged path, and a fault in any bank still
leaves its peers unwritten. Sampled allocation on the stock floppy fell
from 814 to 295 bytes per phase.

Interleaved runs compared `710be2b5` with `09934a854` on a shared
four-CPU Xeon host, using the PGA board with 640 KiB of SRAM and the
JavaScript devices. The table gives median host CPU time and the median
saving within a pair.

| Workload | Phases | Pairs | Before | After | Saving |
| --- | ---: | ---: | ---: | ---: | ---: |
| Stock floppy from reset | 1,500,000 | 2 | 8.23 s | 6.33 s | 23.1% |
| Stock floppy after phase 5,000,001 | 3,000,000 | 3 | 7.88 s | 6.45 s | 16.5% |
| Shell-only floppy, reset to `A:\>` | 73,020,416 | 1 | 229.8 s | 181.0 s | 21.2% |
| `VER` | 548,864 | 3 | 3.18 s | 2.82 s | 9.9% |
| `DIR /B` | 1,143,808 | 5 | 5.09 s | 4.53 s | 13.4% |
| `COPY FDCONFIG.SYS NUL` | 1,890,304 | 3 | 7.84 s | 6.31 s | 21.8% |

The commands ran from the shell-only prompt checkpoint, each in a new
process. Restoring that checkpoint took about 0.4 s of CPU on both
revisions and is excluded. The candidate used less CPU in every pair.
Snapshots, serial output, SRAM bytes and write counts, and the floppy
image matched, and both cold boots saved identical prompt checkpoints.
[Scheduler receipt](receipts/2026-12-22-wired-scheduler-allocation.json)

The PGA package reads its six per-phase CPU inputs through named readers
(`f3fb57a1`) instead of looking each one up in the full pin table. The
board reads the five INTA status pins at the bus controller through one
bound vector and runs the acknowledge decoder only when all five are low
(`21a14346`). Edited wiring still decides both results: tests open, swap
and tie these pins and compare both solvers.

Longer runs on an otherwise idle four-CPU cloud worker give the total
since `710be2b5`. Times are median host CPU.

| Workload | Phases | Rounds | `710be2b5` | `09934a85` | `f3fb57a1` | Total saving |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Stock floppy, reset to `A:\>` | 388,004,864 | 2 | 904.8 s | 751.7 s | 710.9 s | 21.4% |
| Shell-only floppy, reset to `A:\>` | 73,020,416 | 3 | 186.6 s | 151.6 s | 144.3 s | 22.7% |
| Stock prompt, `DIR /B` | 4,902,912 | 6 | 15.14 s | 12.59 s | 12.18 s | 19.5% |
| Stock prompt, `VER` | 636,928 | 6 | 3.06 s | 2.64 s | 2.61 s | 14.6% |
| Stock prompt, `COPY FDCONFIG.SYS NUL` | 5,379,072 | 6 | 16.06 s | 13.41 s | 12.99 s | 19.2% |

The stock boot answers the language menu and declines the installer over
COM1. It took 899 to 901 s elapsed before these changes and 704 to 711 s
after `f3fb57a1`. The named readers account for 4.6–5.9% on the cold
boots and are neutral in a 3,000,000-phase window.

The INTA check was measured in a separate session against `f3fb57a1`.
It saved a median 1.0% over four shell-only cold boots (124.7 to 123.5 s),
2.1% over twelve 3,000,000-phase stock windows and 3.2% over eight
`DIR /B` runs, and used less CPU in each of those pairs. `VER` was within
noise. This revision has not run the stock floppy to its prompt.

Every compared snapshot, serial stream, SRAM image and write count, and
floppy image matched. Prompt checkpoints were compared in the first round
of the three-revision cold boots and in every INTA round.
[CPU input receipt](receipts/2026-12-22-wired-cpu-input-sampling.json)

### Direct memory cycles

On stock wiring, a compiled board whose memories all use their
registered models completes ordinary work without settling each phase in between:

- Unwaited ROM, SRAM and text-page cycles run as whole four-phase cycles.
  The CPU model still requests every transfer in order. After the last
  one, the board drives that cycle's closing levels onto the nets once.
- Reads of COM1's line status are answered in the same batch unless an
  overrun is pending, since such a read then changes nothing.
- A byte sent by COM1 also stays in the batch while the transmit interrupt,
  loopback and divisor access are off.
- Floppy command bytes before the last, quiet reads of the floppy controller,
  setup of a DMA channel that is not waiting to transfer, and an EOI with no
  other request stay in the batch too.
- So do counter latch commands and counter reads, which first count the timer
  up to the cycle that reads it, and reads of the disk's registers.
- POST codes, CGA registers, register selection and reads of the clock, and the
  keyboard controller's status stay in the batch as well. Reading a waiting
  keyboard byte lowers an interrupt, and a write to port 70h can change the NMI
  mask. Those stay on the nets.
- A read of the clock's register C or the disk's status which lowers IRQ8 or
  IRQ14 ends the batch after its instruction, and the next phase drives the line.
- Interrupt mask reads and writes stay in the batch while no unmasked request
  waits under the old or the new mask.
- An interrupt runs both acknowledge beats and its frame in the batch, if the
  vector table and the whole frame are ordinary real-mode memory.
- Settled halted phases are skipped in one step.
- With `nmi`, phases settle on the nets while the switch is high or an edge is
  waiting, which includes one that arrives during the handler of another.

A batch stops before the next PIT OUT0 edge. Pending DMA, HOLD, PIC or PIT
work, LOCK#, other I/O and unmapped addresses use
the phase scheduler. Edited, floating or contended wiring always does.
`stepPhase` still settles every phase, so use it to inspect the nets inside
a cycle. The CPU model also decodes each instruction once from a
uniform table of forms and reuses its operand buffers.

Two sessions on idle four-CPU cloud workers measured this. The times are
median host CPU, and each session is its own comparison.

| Workload | Phases | `d2469a15` | `48661986` | Saving | `48661986` | `19514420` | Saving |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Stock floppy, reset to `A:\>` | 388,004,864 | 633.6 s | 85.7 s | 86.5% | 83.6 s | 61.4 s | 26.6% |
| Shell-only floppy, reset to `A:\>` | 73,020,416 | 130.9 s | 21.2 s | 83.7% | 20.5 s | 16.2 s | 21.6% |
| Stock prompt, `DIR /B` | 4,902,912 | 11.09 s | 3.76 s | 66.4% | 3.56 s | 3.26 s | 8.5% |
| Stock prompt, `VER` | 636,928 | 2.40 s | 0.83 s | 65.6% | 0.79 s | 0.74 s | 7.2% |
| Stock prompt, `COPY FDCONFIG.SYS NUL` | 5,379,072 | 11.77 s | 3.91 s | 66.3% | 3.71 s | 3.45 s | 7.1% |

The stock boot took 625 to 637 s elapsed on `d2469a15` and 58.2 to 58.3 s
on `19514420`. The stock boots ran twice per revision in each session. Phase
counts and digests of the snapshot, serial output, SRAM bytes and write
counts, and floppy image matched in every run. Cold boots compared the
decoded prompt checkpoint. Do not compare raw checkpoint files across
revisions: equal numbers can be serialized with different tags.
[Direct cycle receipt](receipts/2026-12-22-wired-direct-cycles.json)

### Core dispatch and operand handoff

With most net settlement gone, the remaining time is in the CPU model:

- The core selects opcodes, conditions, address forms and byte and segment
  registers through switches, without temporary arrays.
- The adapter keeps reading a direct instruction until the decoder has all of
  it, then hands the core those bytes. They came over the wired bus and passed
  the CS limit check already, so the core does not request them again.
- A word operand is checked against its planned transfer once. Split words
  and interrupt frames keep the ordered byte callbacks. The core ignores the
  word write callback when its translation cache is on, because that cache
  has to see each byte written to a page table.

Two more sessions on the same kind of worker measured this in median host
CPU. Again, each session is its own comparison.

| Workload | `19514420` | `3eb41d63` | Saving | `3eb41d63` | `78506e9a` | Saving |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Stock floppy, reset to `A:\>` | 61.9 s | 57.2 s | 7.7% | 54.0 s | 51.0 s | 5.6% |
| Shell-only floppy, reset to `A:\>` | 16.2 s | 15.0 s | 7.7% | 14.6 s | 14.0 s | 3.9% |
| Stock prompt, `DIR /B` | 3.82 s | 3.60 s | 3.9% | 3.07 s | 2.99 s | 3.2% |
| Stock prompt, `VER` | 0.92 s | 0.84 s | 7.7% | 0.67 s | 0.59 s | 12.2% |
| Stock prompt, `COPY FDCONFIG.SYS NUL` | 3.80 s | 3.58 s | 5.0% | 3.18 s | 3.11 s | 2.5% |

Savings are medians of the paired rounds. Command timings are noisy: single
pairs ranged from 4.7% slower to 21.9% faster. On `78506e9a` the stock boot
took 48.1 to 48.2 s elapsed. Phase counts and digests matched in every run.
A comparison of 4.9 million random instructions against the earlier core
found no difference.
[Core dispatch receipt](receipts/2026-12-23-wired-core-dispatch.json)

### Whole instructions

Inside a direct batch, the adapter retires most 16-bit real-mode instructions
from the decoded form it already holds, without running their bus cycles one
at a time or entering the core. This covers moves, arithmetic, stack and
branch forms, near and far calls, string steps, `INT`, `IRET`, `MUL`/`DIV`
and status polls.

It checks the code bytes, limits, addresses and the remaining phase budget
before it changes anything. If one of them is unusual, the instruction takes
the cycle-by-cycle path, which also raises every fault. Phase counts, transfer
order, prefetch checks and SRAM write counts are those of the bus cycles. The
differential test runs the same programs with whole instructions disabled.

One session measured all three steps together. `7f3b5a1f` runs the same code
as `78506e9a` above:

| Workload | Phases | `7f3b5a1f` | `ec6fb6ea` | Saving |
| --- | ---: | ---: | ---: | ---: |
| Stock floppy, reset to `A:\>` | 388,004,864 | 52.9 s | 40.8 s | 22.8% |
| Shell-only floppy, reset to `A:\>` | 73,020,416 | 14.6 s | 12.1 s | 17.2% |
| Stock prompt, `DIR /B` | 4,902,912 | 3.05 s | 2.94 s | 3.0% |
| Stock prompt, `VER` | 636,928 | 0.62 s | 0.47 s | 23.3% |
| Stock prompt, `COPY FDCONFIG.SYS NUL` | 5,379,072 | 3.20 s | 2.97 s | 7.0% |

These are median host CPU, and savings are medians of the paired rounds.
Digests matched in every run. Far calls alone made no measurable difference
to a cold boot in a second session. They stay because the idle shell prompt
takes about 22% less host CPU with them.
[Direct instruction receipt](receipts/2026-12-23-wired-direct-instructions.json)

Floppy bytes also move whole. Beside a halted CPU each takes eight phases.
A running CPU completes one memory cycle before it grants the bus, which
makes ten. The byte ending a sector or the count, unproven wiring, EOP# and
pending serial input keep the phase-by-phase path. One session compared
bytes beside a halted CPU:

| Workload | `e984cf4f` | `657627cf` | Saving |
| --- | ---: | ---: | ---: |
| Stock floppy, reset to `A:\>` | 38.2 s | 18.6 s | 51.1% |
| Shell-only floppy, reset to `A:\>` | 11.3 s | 5.3 s | 52.9% |
| Stock prompt, `DIR /B` | 2.72 s | 1.48 s | 45.3% |
| Stock prompt, `COPY FDCONFIG.SYS NUL` | 2.82 s | 1.53 s | 45.9% |

`VER`, which reads no floppy data, did not change measurably. Digests matched
in every run.
[Floppy byte receipt](receipts/2026-12-23-wired-floppy-bytes.json)

Bytes written to the diskette, by `COPY` or a format, now take the same path
in the other direction. They were settled phase by phase before. One session
copied files on a writable shell-only floppy:

| Command at the prompt | Phases | `9715b5b5` | `0a143511` | Saving |
| --- | ---: | ---: | ---: | ---: |
| `COPY KERNEL.SYS K2.SYS` (46,485 bytes) | 6,621,184 | 4.14 s | 1.15 s | 72.4% |
| `COPY SETUP.BAT S2.BAT` (39,560 bytes) | 10,316,800 | 2.79 s | 0.50 s | 82.1% |

These are medians of five alternating rounds on a loaded shared host. Phases,
board state, serial output and the resulting diskette matched in every run.
[Floppy write receipt](receipts/2026-12-24-wired-floppy-writes.json)

The planned forms used to be a list of the encodings which FreeDOS had been
seen to use, so other real-mode programs often left the fast path. The regular
8086 opcode families are now complete, with every register and address form.
So are immediate shifts and pushes, `LOOPE`, `LOOPNE`, `CMC`, `SAHF` and
`LAHF`. A test compares each encoding with the general path, cycle by cycle.
The exceptions are far pointers in memory: the listed encodings read theirs as
one dword, the general path as two words. The remaining encodings stay on the
general path, so that phase counts do not change.

The FreeDOS installer unpacking its second diskette to the hard disk ran 49.0
million instructions in 600 million phases. Median host CPU of three alternating
rounds fell from 29.8 s to 12.5 s, with the same board state and hard disk. A
cold boot to the prompt takes about 0.1 s longer, 2.8 instead of 2.7 s, for
the larger table and its rehearsal.

Real-mode segment loads in a batch now change the cache object which the batch
made for that register instead of making another. The same 600 million phases
then fell from 13.2 s to 11.5 s, again the median of three alternating rounds.

### Batches across serial samples

`runWhileSerialQuiet(budget, samplePhases)` returns at the first multiple of
`samplePhases` with serial output waiting. It used to end a batch at each
sample, about 380,000 times in a stock cold boot, and starting them took
around half of the boot's CPU time. One batch now passes the samples without
output and stops when COM1 sends a byte. The stops are the same.

The adapter also keeps decoded instructions from one batch to the next. A
direct write retires those near it, and any other memory write retires them
all.

One session compared the steps. These are median host CPU:

| Workload | `e70d3bf8` | Decoded instructions kept, `620b491b` | One batch, `9828a260` | Local instruction pointer, `ec845ecc` | Saving |
| --- | ---: | ---: | ---: | ---: | ---: |
| Stock floppy, reset to `A:\>` | 19.13 s | 18.13 s | 10.80 s | 10.52 s | 44.9% |
| Shell-only floppy, reset to `A:\>` | 5.63 s | 5.43 s | 3.62 s | 3.67 s | 35.0% |
| Stock prompt, `DIR /B` | 1.51 s | 1.53 s | 1.17 s | 1.06 s | 29.7% |
| Stock prompt, `VER` | 0.46 s | 0.45 s | 0.38 s | 0.35 s | 22.8% |
| Stock prompt, `COPY FDCONFIG.SYS NUL` | 1.62 s | 1.60 s | 1.13 s | 1.18 s | 27.5% |

Savings are medians of the paired rounds from `e70d3bf8` to `ec845ecc`.
Digests matched in every run. More whole-instruction forms (`704efec5`) gave
no gain a cold boot could show. Keeping decoded instructions in `3a44de98`
alone made the stock boot 5.8% slower, because each batch refilled the table
that tracks writes; `620b491b` fixed that.
[Sampled batch receipt](receipts/2026-12-23-wired-sampled-batches.json)
In an earlier session, COM1 bytes within a batch took the stock boot from
19.6 s to 18.6 s and left the shell-only one unchanged.
[Serial byte receipt](receipts/2026-12-23-wired-serial-bytes.json)

Later steps removed more reasons to leave a batch. Each row is its own
session, so times do not carry over between rows. They are median host CPU
for a stock cold boot to `A:\>`, and savings are medians of the paired rounds:

| Step | Before | After | Saving | Faster rounds |
| --- | ---: | ---: | ---: | ---: |
| Decoded instructions retired by 16-byte line, `5d64a1d0` | 8.42 s | 8.33 s | 1.0% | 6/6 |
| Floppy commands, EOI and DMA setup in a batch, `9c3ddfed` | 10.71 s | 9.77 s | 8.5% | 8/8 |
| Interrupt entry in a batch, more decoded instructions kept, `02939daf` | 10.04 s | 9.27 s | 7.2% | 8/8 |
| Floppy bytes beside a running CPU, `92773601` | 5.99 s | 5.86 s | 1.9% | 8/10 |

The shell-only cold boot gained 9.7% (8/10) and 3.9% (8/10) from the second
and third steps, and nothing repeatable from the others. The last step also
took 10.9% off `DIR /B` at the stock prompt (8/10). Other command timings
were mostly within noise. Digests matched in every run. A short path for plain
branches and moving the byte that ends a sector gave no repeatable gain in
both cold boots and were dropped.
[Device batch receipt](receipts/2026-12-23-wired-device-batches.json)

Reading the timer, the disk status and the interrupt masks in a batch mostly
helps 32-bit systems, which do all three around each disk or clock interrupt.
Runs alternated between `88a47ed9` and the change on a shared host, and each
pair ended with identical snapshots:

| Workload | Phases | Before | After | Pairs |
| --- | ---: | ---: | ---: | ---: |
| Minix 2.0.4 `setup` preparing a hard disk, wall time | 400 million | 43.6 s | 16.0 s | 3/3 |
| Linux 2.0.30, reset to a root shell and `ls`, host CPU | 4,501 million | 64.5 s | 53.6 s | 2/2 |

Older systems also read the clock's registers and the keyboard's status often, and Linux
writes to port 80h as a delay. With those ports in the batch, two alternated pairs
against `461ddff3` on the shared host ended with identical state digests:

| Workload | Phases | Before | After |
| --- | ---: | ---: | ---: |
| Linux 1.0.9, reset to a root shell, host CPU | 1,751 million | 52.9, 51.7 s | 45.9, 48.2 s |
| Minix 2.0.4 from its hard disk to a shell, host CPU | 1,300 million | 14.6, 14.1 s | 12.0, 12.1 s |

Two more changes help protected systems. Segment descriptors are read without a
callback for each byte, which took the mean of three pairs of the same Linux 1.0.9 start
from 47.0 to 44.2 s. Interrupts through the second PIC, and the reads which lower
their lines, join the batch. OpenBSD 2.2, from its hard disk to a login prompt in
2,500 million phases, took 140.2 and 137.1 s before both changes and 129.5 and
125.5 s after, again with identical digests.

An end of interrupt also joins the batch while a masked request waits, as COM1's does
under FreeBSD. FreeBSD 2.0.5, from its hard disk to a login prompt in 2,500 million
phases, took 135.0 and 129.1 s of host CPU at `461ddff3`, 117.3 and 112.4 s with
the changes above, and 109.2 and 103.9 s with this one. Taking the disk's commands and
the last word of each sector into batches as well gave no repeatable gain, a mean of
103.9 s before and 103.5 s after in four pairs, and was dropped. So was
setting the accessed and dirty bits of page tables in batches. It took a quarter of
the remaining phases off the nets, 859,115 to 651,493, but five pairs averaged 105.4 s
before and 103.2 s after with overlapping ranges, and five pairs of the Linux 1.0.9
start 43.4 and 43.2 s. About a fifth of the phases still on the nets fall around the
timer's output edges. The rest are spread over those updates, disk ports, wakeups from
HLT and the disk's own events.

A page missing from the TLB used to send its instruction to the slow path, even where the
tables needed no update. The batch now reads them itself. The start of FreeBSD above
then sends 270,211 instead of 1,595,387 operations there, and Linux 1.0.9 66,563 instead
of 159,609. Host CPU in three alternating pairs, with equal digests and each side sorted:

| Workload | Before | After |
| --- | ---: | ---: |
| FreeBSD 2.0.5 to a login prompt | 106.5, 112.1, 115.6 s | 90.8, 97.4, 106.1 s |
| Linux 1.0.9 to a root shell | 43.7, 45.0, 45.1 s | 41.6, 43.5, 47.1 s |
| Minix 2.0.4 compiling two files | 61.1, 63.1, 64.6 s | 61.3, 61.7, 68.9 s |

Only FreeBSD gains clearly. Minix sends the same 206,591 operations there as before.

BSD's boot loaders return to real mode with a 32-bit stack segment, which used to
take the slow path for every instruction. Loading NetBSD 1.1's kernel from its
diskette, 330 million phases, fell from 42.5 and 41.7 s to 17.2 and 17.6 s of host CPU
in two pairs, against `3c7a708f`, with identical snapshots.

Much of a short boot is the JavaScript engine's own warm-up: four identical
shell-only boots in one process took 3.3 s, 2.3 s, 1.9 s and 1.6 s. V8
optimized the instruction loop and the core's step function early, then
discarded that code each time the guest first used another kind of
instruction. The first compiled board of a process now runs each kind four
times on a spare CPU, whole and cycle by cycle, and restores the RAM and write
counts it touched. In a stock boot, V8 then compiles the step function 5 times
instead of 17. Medians of ten alternated rounds, host CPU to `A:\>`:

| Cold boot | Before | After | Paired saving | Faster rounds |
| --- | ---: | ---: | ---: | ---: |
| Stock | 8.93 s | 8.10 s | 8.5% | 10/10 |
| Shell-only | 2.73 s | 2.19 s | 21.7% | 10/10 |

Rehearsing only whole instructions saved 13.4% on the shell-only boot, but its
stock saving, 4.8% in one session and 0.2% in the next, did not repeat. The
runs shared a host with other work. All result fields except timing matched.
A very short run may not earn the rehearsal back. Only Node was measured.
Rehearsing a fresh CPU's object shapes and every opcode separately gave no
further gain and was dropped.
[Rehearsal receipt](receipts/2026-12-23-wired-rehearsal.json)

Generating a JavaScript function per hot block of guest code was tried and
dropped. Small loops ran up to 13 times faster. Whole boots, timed once or
twice per setting, did not: the shell-only one took 3.0 s to 3.8 s against
2.8 s, depending on when a block was compiled, and the stock one stayed within
4% either way. Blocks were also slower in a fourth boot of the same process,
so warm-up alone does not explain it.

Larger batches can run until the next
observable READY#, interrupt, DMA, or debugger boundary. The
functional PC route can retain CPU, RAM, and devices in a single
native or WASM worker and publish display and debugger snapshots
at bounded intervals.

## Authored wiring on the direct path

The compiled board follows its resolved nets, not its list of wires. Any
order, direction, duplicate or pin-to-pin chain that forms the board's own
nets runs in direct batches. So does a board where memory chips have traded
places, a chip takes its address lines or its lane's data lines in another
order, or a PIC request comes from another single source. Each chip keeps its
bits where the wires put them, and `inspectMemory` shows them that way.
Anything else, such as a cut, a short, a shared select or a data line from
another lane, still settles every phase on the nets.
[`i80386dx-wiring.js`](../src/experimental/i80386dx-wiring.js) makes that decision.

| Shell-only floppy, reset to `A:\>` | Median host CPU, 3 runs |
| --- | ---: |
| Stock wires | 2.48 s |
| The same wires in reverse order | 2.42 s |
| Reversed order, every SRAM address and data line reversed | 2.61 s |

All three took 73,020,417 phases. A small loop on rewired boards rose from
about 40,000 to 5.9 million instructions a second. Seven interleaved pairs
showed no cost for the stock board.

## FreeCOM executable handoff

The wired CPU admits the forms used by DOS to relocate the executable
and transfer control to FreeCOM. It also handles the shell's startup
stack, segment fields and early DOS allocation calls. The reference
and compiled solvers verify the split operand and stack transfers,
register results and flags.

A checkpoint captured at `06B3:14C9` on the original FreeDOS 1.4
floppy resumes inside the DOS EXEC handoff. The compiled board
finishes the transition through the kernel's interrupt return and
reaches FreeCOM code at `1118:8943` by phase 2,048.
Before integrating the compiled-board scheduling change, the same
checkpoint ran for 160,000 phases without a circuit fault, retiring
16,201 instructions and handling 19 software interrupts. There was
no serial output by that point. A cold boot to an interactive prompt
remains unverified.

## FreeCOM console and resource startup

The wired phase adapter now admits the console initialization, heap
bookkeeping and resource-pointer instruction forms traced from FreeCOM.
A byte operand at BP+SI+disp8 wraps to a 16-bit offset before the
adapter applies the segment base. It uses SS by default and honors
an explicit segment override. Both solvers verify the addresses and
byte lanes for that operand, the heap updates and split far pointers.

The DOS EXEC checkpoint at `06B3:14C9` reached the previously
unsupported XOR encoding at `1118:8C86` after 16,491 instructions
on `46f0ac40`. With the new forms, the same checkpoint ran through
460,800 phases without a circuit fault, retiring 44,330 instructions
and handling 28 software interrupts.

A second checkpoint inside FreeCOM at `1118:CB67` ran for 360,448
phases without a circuit fault, retiring 33,590 instructions and
handling 115 software interrupts. Both runs ended before the shell
produced serial output. Booting from reset to an interactive prompt
remains unverified.

## Event-bounded phase batches

The compiled board binds the CPU's 30 address and 32 data lines once.
It drives packed vectors through those same wired nets. Disconnected
pins, READY# waits, DMA ownership, and SRAM/ROM data still pass through
electrical resolution. The reference solver retains its pin map.

`runPhases(budget)` keeps its existing return shape and avoids taking
CPU snapshots in its inner loop. `runUntilEvent(budget, options)` returns
`{reason, transfer, state}` after a READY# transfer, sampled PIC or NMI
change, interrupt acknowledge, DMA ownership change or transfer, requested
real-mode breakpoint, idle halt, or phase-budget exhaustion. Set
`stopOnBus: false` to continue through ordinary bus beats. An optional
`inputs` object holds the chosen external input levels for the whole
batch. While those levels are supplied, a halted CPU keeps sampling
them. The breakpoint is a `{cs, eip}` pair at an instruction boundary.
Use `stepPhase` to change inputs or inspect signals at every phase.

Both methods count every physical phase they advance. On stock wiring
`runPhases` and `runWhileSerialQuiet` also complete memory cycles directly,
as described under [direct memory cycles](#direct-memory-cycles). The regression test compares the compiled batch's completed bus receipts,
PIC/DMA state, and RAM against a reference board stepped one phase at a
time.

With 640 KiB of SRAM, the PGA model and compiled nets, three paired runs
of 512 unaligned `REP STOSW` stores took a median 1.55 s of host CPU on
`46f0ac40` and 1.10 s with packed pins and the snapshot-free phase loop.
Each run took 7,250 phases and produced the same final state and RAM
contents. This measures the wired loop over the same ROM on the same Mac.

## FreeCOM resource tables and serial banner

A checkpoint from the original FreeDOS 1.4 floppy at `1118:78F3`
previously stopped on the first resource-flag test. With the new
instruction forms, the compiled board ran 327,680 phases without a
circuit fault and retired 30,496 instructions. The reference and
compiled solvers both verify the header reads, split table updates
and stream offsets.

A separate checkpoint at `0070:01E8`, the guest INT 29h entry for
the banner's first printable character, emitted the complete
`FreeCom version 0.86 - WATCOMC - XMS_Swap` line and build timestamp
through the wired UART, followed by CR and LF. The DOS output loop
uses byte-sized writes to its stack frame and tracks its output column
with the leading-zero `ADD AL, DL` encoding.
This replay ran for 131,072 phases without a circuit fault, retiring
11,961 instructions and handling 141 software interrupts. Booting
from reset to an interactive prompt remains unverified.

## FreeCOM startup before the serial banner

FreeCOM updates a far table entry with `ADD ES:[DI], BX` and tests
a register with `ES: TEST AL, AL`. The add uses ES for both the read
and the write, including when the word spans two bus transactions.
The redundant prefix on TEST leaves the operation register-only.
Later startup code uses the `31 D8` encoding of `XOR AX, BX`.

A replay from the original FreeDOS 1.4 floppy at `1118:2AB4`, before
the table update, printed the complete FreeCOM 0.86 banner over
COM1 by phase 196,609 and continued without a fault through phase
290,000. A separate replay of the XOR checkpoint at
`1118:0CB3` continued for 90,000 phases without a circuit fault.
Both replays start from captured DOS memory and CPU registers.

## FreeCOM startup batch file

The wired phase adapter now admits the file offsets, path fields and
command table accesses traced during startup batch processing.
FreeCOM explicitly prefixes a register-only `TEST AX, AX` with ES.
The adapter fetches the complete instruction and executes it without
an operand bus cycle. Both solvers cover the flags, split offset
updates and indirect handler return frame.

A replay of the DOS request to open `A:\FDAUTO.BAT` on the original
FreeDOS 1.4 floppy reproduced an unsupported file-offset increment.
A later checkpoint at `06B3:A429` replayed the actual INT 13h read.
The wired floppy controller and DMA transferred all 512 bytes of
image sector 124 to physical SRAM address `3BC8h`. The transferred
bytes matched the image, including the opening `@echo off` line,
and the starting checkpoint did not contain that sector at the
destination.

Starting from FreeCOM's prefixed register test at `1118:3025` also
reached the same sector through the wired controller and DMA. The
compiled board ran 196,608 phases without a circuit fault, retiring
19,326 instructions with the 512-byte block still present in SRAM.
A full run from reset to an interactive prompt remains unverified.

## FreeCOM startup environment

Later batch execution uses a split far pointer, signed stack
displacements, byte stores and DOS file-attribute masks. Both solvers
verify the reads and writes for those forms.

Starting from `1118:68BF`, the wired board ran the first `SET` command
of the original FreeDOS 1.4 startup script. `DOSDRV=A:\` was present
in the NUL-delimited environment at physical address `9F400h` by
phase 155,648. A separate checkpoint at `1118:D779` finished the
`DOSDIR=A:\FREEDOS` assignment by phase 8,192. Each entry was absent
from its starting checkpoint.

Separate wired INT 13h replays transferred image sectors 125 and 126,
the remaining sectors of `FDAUTO.BAT`, to SRAM at `2D3Ch` and
`4A54h`, respectively. After 24,576 phases each 512-byte block matched
the original floppy image. The starting checkpoints lacked the
corresponding blocks at those addresses.

A later checkpoint at `1118:5FC5` ran through 196,608 phases without
a circuit fault, retiring 17,868 instructions and handling 93
software interrupts. Booting from reset to an interactive prompt
remains unverified.

## FreeDOS color banner

The serial text BIOS supports 80-by-25 color mode 03h and page zero.
INT 10h AH=00h resets the mode, cursor, and text attributes. Mode 03h
blanks the wired 4 KiB text page and COM1 display. Mode 83h keeps the
page contents. AH=05h can select page zero, and AH=0Fh returns the
mode, no-clear bit, column count, and active page.
[Set video mode](https://fd.lod.bz/rbil/interrup/video/1000.html).
[Select the active display page](https://fd.lod.bz/rbil/interrup/video/1005.html).
[Query the current video mode](https://fd.lod.bz/rbil/interrup/video/100f.html).

The single-page serial text BIOS records the cursor in the BIOS data
area. INT 10h AH=03h returns its position and shape. Teletype output
updates the position for carriage returns, line feeds, backspaces
and column wrap. AH=09h writes attributed cells on page zero and
renders the CP437 display character set in UTF-8 over COM1. Character
bytes in video memory remain CP437. The ROM emits ANSI colors for the
text attribute and restores the terminal cursor after painting.
AH=0Ah replaces characters on page zero while preserving each
cell's attribute and the cursor. The ROM groups adjacent cells
with the same attribute into one ANSI color run. The teletype also
renders CP437 glyph bytes from 7Fh through FFh and passes through
its terminal control bytes.
[BIOS character-only write](https://fd.lod.bz/rbil/interrup/video/100a.html).

INT 10h AH=13h writes strings from ES:BP to page zero. It accepts a
single attribute in BL or an attribute byte after each character.
The guest can retain the original cursor or move it to the end of
the string. Bell, backspace, carriage return and line feed act as
controls. Printable cells update both video SRAM and the UTF-8
terminal mirror. A line feed or wrap at the bottom scrolls the
display and exposes a row with the default text attribute.
[BIOS string write](https://fd.lod.bz/rbil/interrup/video/1013.html).
[BIOS cursor query](https://fd.lod.bz/rbil/interrup/video/1003.html).
[BIOS attributed character write](https://fd.lod.bz/rbil/interrup/video/1009.html).
[CP437 character mapping](https://www.unicode.org/Public/MAPPINGS/VENDORS/MICSFT/PC/CP437.TXT).
[CP437 display symbols](https://www.unicode.org/mail-arch/unicode-ml/Archives-Old/UML013/0254.html).

Starting at the DOS EXEC request for `A:\FREEDOS\BIN\FDBANNER.COM`,
a wired replay transferred the original floppy image's sector 191
to SRAM at `4840h`. At phase 262,144 all 512 bytes matched. The
sector was absent at that address in the starting checkpoint.

A separate replay started at the banner's first BIOS cell write,
`22B4:0136`. It emitted ANSI-colored cells and UTF-8 full blocks over
COM1 and continued painting after 98,304 phases. This checkpoint
starts after the earlier startup utilities. The next section covers
the character-and-attribute service used by `VFONT.COM`.

## Text memory and the VFONT default-font path

The serial floppy BIOS board uses four byte-lane SRAM devices for
the 80-by-25 page at `B8000h` through `B8F9Fh`. Each cell starts as
a space with attribute 07h. Direct CPU accesses and BIOS text
services share that memory. Conventional SRAM and floppy DMA keep
their existing ranges.

INT 10h AH=08h returns the character and attribute at the page-zero
cursor. Cell writes, teletype, window erasure and bottom-row scrolls
update the same page. AH=01h records the cursor shape and updates
COM1 terminal cursor visibility. AX=1104h selects the fixed default
font for bank zero and reports a 16-scanline font in the BIOS data
area. The terminal supplies the glyphs for this text mode.
[BIOS character read](https://fd.lod.bz/rbil/interrup/video/1008.html).
[BIOS cursor shape](https://fd.lod.bz/rbil/interrup/video/1001.html).

Programs which draw straight into the page do not show on COM1. FreeDOS
`FDISK` is one. The board method `readTextScreen()` returns the 25 lines
with CP437 as Unicode, and `--text-screen` adds them to the command-line
report. It needs the compiled solver and the JavaScript models, and the text
memory may have its address or data lines permuted. Otherwise it returns null.

A checkpoint from the original FreeDOS 1.4 floppy at `22B4:023A`
started at the first `VFONT.COM /D` character read. The wired board
hid the cursor, selected the default font, and restored cursor
visibility before returning to FreeCOM at `1118:BBFF`. At phase
65,536 FreeCOM was still running after 23 software interrupts.
A cold boot to an interactive prompt remains unverified.

## FreeDOS installer utilities

The wired boot adapter schedules the 16-bit register and stack
instructions used to unpack `VINFO.COM`. It also supports the setup
batch's far-pointer loads from SS, unaligned stack-frame updates and
byte reads indexed by BX+SI or BX+DI. The byte reads wrap their
effective offset to 16 bits and honor a segment override.

For the original FreeDOS 1.4 floppy, a headless reference run starting
in the language selection menu confirmed that FreeCOM opens
`A:\SETUP.BAT` and requests `A:\FREEDOS\BIN\VINFO.COM`. A separate
wired replay from the first `VINFO.COM` instruction at `22C7:0100`
reached the unpacking loop at `22C7:1199` by phase 65,536. Starting
from the return from `VFONT.COM /D`, the wired board ran 262,144
phases and delivered 30 software interrupts without a circuit fault.

The `/M` CPU probe uses operand-size overrides to push and pop dword
registers and flags. These transfers use 16-bit SP addressing and
split across the board's four-byte bus boundaries. The guest tries
to set the alignment-check flag and reads it back as zero on the
386 core.

A replay of the original `VINFO.COM /M` started at offset `0733h`
after unpacking and entering the processor probe. Both wired solvers
executed the probe and reached DOS termination with AX=`4C03h`.
The replay captured AL at the interrupt handler. In the stock setup
script, that exit status selects `TCPU=386`. A cold boot through the
installer remains unverified.

A separate functional trace of the original floppy found two missing
register forms after the language menu. The setup batch uses
`SUB SI, AX` at `1118:A212`, and the installer utility uses
`SUB DH, 20h` at `22C8:07DC`. Both wired solvers now test those bytes,
the resulting flags, and the absence of a data-bus access. The trace
used functional floppy reads to locate the instructions.

## FreeDOS welcome rule

The serial BIOS uses CX as the repeat count for INT 10h AH=09h
on page zero. The writes preserve the cursor and clip at the end of
the wired 80-by-25 page. The ROM keeps the original character byte
in video memory and renders CP437 C4h as a UTF-8 horizontal line over
COM1. Plain serial matching can use the rendered Unicode glyphs in a
prompt, including when ANSI formatting separates the cells.
[BIOS attributed character write](https://fd.lod.bz/rbil/interrup/video/1009.html).

The original FreeDOS 1.4 command `VECHO /g /T FREEDOS\NLS\SETUP.EN HRULE`
requests 80 cells with attribute 08h. A compiled wired replay began
at offset `05CBh` after the utility read the English translation file.
At 49,152 phases, video SRAM held all 80 character and attribute pairs,
COM1 had emitted the line, and the guest had requested DOS termination
with AX=`4C00h`. The replay captured AL at the interrupt handler.

## FreeDOS welcome scroll and confirmation prompt

The serial BIOS implements INT 10h AH=06h and AH=07h for scroll up and
scroll down. It clips the window to the 80-by-25 page, moves characters
with their attributes, and fills the exposed rows using BH. A zero
count clears the window. Counts that span the window clear its cells.
The BIOS preserves the guest cursor and flags.

Full-page scrolling emits an ANSI scroll command over COM1. Rectangular
scrolling repaints the affected window from video SRAM, including its
attributes. Clears select the requested fill color before erasing and
restore the caller's cursor and rendition afterward, using the
terminal's background-color erase behavior.
[BIOS scroll-up service](https://fd.lod.bz/rbil/interrup/video/1006.html).
[BIOS scroll-down service](https://fd.lod.bz/rbil/interrup/video/1007.html).
[Terminal scroll controls](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html).
[Background-color erase](https://invisible-island.net/xterm/xterm.faq.html).

Staged replays start after the English text has been read from the
FreeDOS 1.4 language file. `VECHO` starts with its cursor on the bottom
row, scrolls the page twice, and reaches DOS termination with status 0.
`VASK` paints `[Y,N]?` and waits with interrupts enabled. The replay
uses the guest's idle path, a wired PIT/PIC interrupt, and bytes
delivered through COM1 to the BIOS keyboard. Typing Y and Enter
returns status 1. Typing N and Enter returns status 2. The replay's
DOS interrupt handlers leave the idle request to the utility's HLT
fallback, capture its exit status, and forward character output to
the serial BIOS.

A separate replay restored the original FreeDOS 1.4 guest just before
`VASK` painted the confirmation at `22C8:046C`. With the guest DOS
kernel and wired BIOS, UART, PIT and PIC, the CLI matched `[Y,N]?`
in plain mode, sent N and Enter, and stopped on the guest's `N` echo
and CRLF after 1,071,105 phases. Continued replay advanced into
further floppy reads. A later cold boot reached the same confirmation,
accepted N, and printed the abort message.

## Running a command at the FreeCOM prompt

The command input path uses a BP-relative pointer read, an ES-relative
word divide, a split counter update, and a BX-relative table store.
The DOS input idle path also restores words from its stack to absolute
addresses, including ES-relative destinations. Regression tests run
these instruction encodings on both wired solvers.

A headless FreeDOS 1.4 run declined the installer and reached the
`A:\>` prompt. The compiled board then replayed the captured DOS
memory and CPU registers from `0070:018A`, just before the shell's
keyboard status call. Sending `ver` and carriage return through
the wired COM1 UART echoed the command and printed the full FreeCOM
0.86 version line and build timestamp. The replay continued without
a circuit fault through phase 500,000 with the standard PIT divisor.
This checkpoint covers command entry and execution. Boot through the
installer from reset remains unverified.

## FreeCOM directory commands

The wired decoder supports the register operations, split counters,
and signed stack displacements used by the FreeCOM `DIR /B` path.
Both wired solvers test the exact instruction encodings. The tests
check carry propagation, segment selection, offset wrapping, and
the byte lanes used for unaligned word accesses.

Starting at the captured FreeDOS 1.4 command prompt, the compiled
board ran `VER` and waited for the next `A:\>` before sending `DIR /B`
through COM1. The listing matched all five visible entries in the
original floppy's FAT root directory. The wired floppy and DMA
transferred 30,720 bytes during the run, which returned to `A:\>`
without a fault at phase 5,616,129. The mounted image's SHA-256
matched the original release after the run. The replay starts from
a command-prompt checkpoint.

The formatted `DIR` path also checks directory flags through ES,
writes converted decimal digits to a BP+DI stack buffer, and uses
separate arithmetic encodings for the file-size and free-space
totals. Both solvers exercise the operand addresses and encodings
with register and bus-level tests.

A separate replay sent `DIR` through COM1 from the captured FreeDOS
1.4 command prompt. The five visible directory entries, sizes, and
timestamps matched the floppy's FAT12 root directory. The listing
reported four files totaling 87,913 bytes and 807,936 bytes free,
which matched the directory entries and allocation table. The wired
board returned to `A:\>` at phase 15,963,137 without a fault and
transferred 34,816 bytes through the floppy DMA channel.

## Reading files from FreeCOM

`TYPE` tests file attributes in CL and computes its DOS read buffer
from BP. `COPY` uses signed stack displacements, split word stores,
and a near call through CX to dispatch its handler. Both wired
solvers test the exact encodings, register results, and bus accesses.

A replay from the original FreeDOS 1.4 command prompt sent
`TYPE FDCONFIG.SYS` over COM1. Its output matched the 392-byte file
from the floppy's FAT12 data sector byte for byte. The floppy DMA
transferred 2,560 bytes during the run, which returned to `A:\>`
without a fault at phase 2,759,681.

A second replay ran `COPY FDCONFIG.SYS NUL`. The source buffer in
wired SRAM received all 392 bytes, the shell reported the copy, and
the disk image matched its starting bytes. The floppy DMA transferred
31,744 bytes in total and the shell returned to `A:\>` at phase
5,453,313 without a circuit fault.

For a writable replay of `COPY FDCONFIG.SYS BWTEST.TXT`, the board
resumed the original DOS kernel at `06B3:4E10`, before it allocated
clusters for the empty destination. After 487,425 phases it returned
to the prompt without a fault. Reading the exported image's directory
and FAT12 chain recovered all 392 bytes of the source file from
`BWTEST.TXT`. Both FAT copies matched.

A replay from the captured FreeDOS prompt then ran the whole copy
and sent `TYPE BWTEST.TXT` at the next prompt. FreeCOM printed the
392-byte file verbatim and returned to the prompt again at phase
8,858,625. The final image matched the image saved after COPY.
Only sectors 1, 10, 19, and 33 differed from the original floppy.
They hold the two FAT updates, the directory entry, and the copied
file data.

## Wired floppy completion while the timer is running

The INT 13h ROM clears an IRQ6 flag before each floppy command that
requires an interrupt. The floppy interrupt handler sets the flag
and acknowledges the PIC. A wakeup from IRQ0 leaves the BIOS waiting
until IRQ6 arrives. The IRQ6 handler saves AX and DS so it can also
run while guest code is using those registers.

The regression programs the PIT to interrupt while DMA is still
transferring a sector. On both solvers, the BIOS services IRQ0, waits
for IRQ6, and returns with the correct count. Reads match the original
sector bytes, and writes reach the disk image through channel 2.

## FreeDOS language menu and video mode query

The wired adapter handles the language menu's byte updates to stack
locals and its ES-relative key comparison. Added FreeCOM startup
forms cover length calculations and a split-word counter update.

A staged run of the original FreeDOS kernel began at `8F99:B109`
and printed the language selector over COM1. With `1` and Enter
queued on COM1, it printed the singlestepping status and was still
running without a fault at phase 131,072.
A separate checkpoint at `8F99:B2F8` exercised the key comparison
after selection and continued into the kernel's configuration code.

A reference checkpoint at `8F59:B744` captured the original language
prompt before input. In the wired replay, paced COM1 input selected
option 2. At phase 64,512 the kernel had exported `CONFIG=2` and
continued without a circuit fault.
[FreeDOS kernel menu implementation](https://github.com/FDOS/kernel/blob/master/kernel/config.c).

INT 10h AH=0Fh returns the mode and column count from the BIOS data
area and reports page zero in BH. A staged FreeCOM run at
`1118:2BCF` returned from this query and continued into the DOS
kernel. Boot from reset through the language menu remains unverified.
[BIOS video-mode query](https://fd.lod.bz/rbil/interrup/video/100f.html).

## FreeDOS console exchanges

The DOS console uses a CS-relative byte exchange at `0070:015Ah`.
The wired boot adapter executes byte and word memory `XCHG` with
16-bit addressing. The first operand read asserts LOCK#. The signal
stays asserted through split reads and writes until READY#
acknowledges the final write. A pending HOLD can take the bus after
that write. RESET clears the lock.
[Intel 80386 bus locking](https://www.read.seas.harvard.edu/~kohler/class/04f-aos/ref/i386/s11_02.htm).

Tests on both solvers execute the console's instruction bytes and
request a DMA read after the first beat of an unaligned word exchange.
The DMA master reads the complete new word after the CPU retires
the exchange. Separate tests check the physical LOCK# and HLDA signals,
READY# stalls, RESET, and a word that crosses the segment limit.
