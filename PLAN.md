# cw-board — handover

## Wired 386DX emulator performance

These lanes implement ENG-22 in the [breadboard roadmap](docs/BREADBOARD-ROADMAP.md).
The populated PGA132 board boots FreeDOS through the wired ROM, SRAM, COM1,
PIT, PIC, DMA and floppy. Keep the physical signals, device ordering and faults
observable. [Drawn circuits](docs/I80386DX-CIRCUIT.md) with breadboards build the
same board, and the full 386 instruction set runs on it. The [boot guide](docs/I80386DX-BOOT-CPU.md) describes the board,
the benchmark commands and the existing results.

### W386-P1 · Compiled board scheduling · Continue first

**Implemented.** The compiled solver schedules memory decoders and banks from
changes on their physical input nets. Banks reuse identical resolved address
samples and publish only changed driven bits. The solver maintains a mask of
deselected banks as their select nets settle. The board coalesces READY# release
and PIT clock settlement when the wiring proves there are no other observers
at that boundary. Idle DMA reuses settled request levels and still samples
after DMA register writes and resets. Start with
[`i80386dx-memory-board.js`](src/experimental/i80386dx-memory-board.js),
[`compiled-digital-circuit.js`](src/experimental/compiled-digital-circuit.js)
and [`latched-memory-components.js`](src/experimental/latched-memory-components.js).
Relevant commits include `4543bd03e`, `ed73a196d` and `48aceb8dc`.
The solver queues now use fixed storage (`b179fc0b5`) and sampled memory
banks commit in place (`09934a854`). The PGA package names its per-phase input
readers (`f3fb57a1`), and the board rules out INTA from bound controller pins
before decoding (`21a14346`).

**Evidence.** The stock FreeDOS floppy reaches `A:\>` in 388,004,864 phases.
Two interleaved rounds took a median 904.8 s of host CPU on `710be2b5` and
710.9 s on `f3fb57a1`, 21.4% less, with identical first-round prompt
checkpoints. Commands from that prompt used 14.6–19.5% less. The INTA check
adds about 1% on a shell-only cold boot and 3% on `DIR /B`. See the
[scheduler](docs/receipts/2026-12-22-wired-scheduler-allocation.json) and
[CPU input](docs/receipts/2026-12-22-wired-cpu-input-sampling.json) receipts.

On stock wiring the board now completes unwaited memory cycles, COM1
line-status polls and settled halted phases in direct batches (`48661986` to
`19514420`). The stock cold boot fell from a median 633.6 s to 85.7 s in one
session and from 83.6 s to 61.4 s in the next, with matching digests. See the
[direct cycle receipt](docs/receipts/2026-12-22-wired-direct-cycles.json).

The core now dispatches through switches and takes its instruction bytes and
word operands directly from the adapter (`523b0411` to `78506e9a`). The stock
cold boot fell from a median 61.9 s to 57.2 s in one session and from 54.0 s
to 51.0 s in the next. See the
[core dispatch receipt](docs/receipts/2026-12-23-wired-core-dispatch.json).

Most real-mode instructions in a direct batch now retire whole from the
adapter's decoded form (`1ff503ec` to `ec6fb6ea`). The stock cold boot fell
from a median 52.9 s to 40.8 s, and the shell-only one from 14.6 s to 12.1 s.
See the [direct instruction receipt](docs/receipts/2026-12-23-wired-direct-instructions.json).

Floppy bytes now move whole while the CPU is halted (`657627cf`). The stock
cold boot fell from a median 38.2 s to 18.6 s, and the shell-only one from
11.3 s to 5.3 s. See the
[floppy byte receipt](docs/receipts/2026-12-23-wired-floppy-bytes.json).

A run that samples COM1 for output now passes the quiet samples in one batch
(`e70d3bf8` to `ec845ecc`), and decoded instructions are kept between batches.
The stock cold boot fell from a median 19.1 s to 10.5 s, and the shell-only
one from 5.6 s to 3.7 s. See the
[sampled batch receipt](docs/receipts/2026-12-23-wired-sampled-batches.json).

Floppy commands, DMA setup, interrupt entry and floppy bytes beside a running
CPU now also stay in a batch (`5d64a1d0` to `92773601`). In separate sessions
the main steps took 8.5%, 7.2% and 1.9% off the stock cold boot. See the
[device batch receipt](docs/receipts/2026-12-23-wired-device-batches.json).

The first compiled board of a process now rehearses each kind of admitted
instruction, so that V8 does not discard optimized code at each new one. The
stock cold boot fell by 8.5% and the shell-only one by 21.7%. See the
[rehearsal receipt](docs/receipts/2026-12-23-wired-rehearsal.json).

Direct batches now depend on the resolved nets instead of the wire list. A
board with the same nets in any order, permuted memory lines, traded memory
chips or a moved PIC request keeps the full speed. See
[authored wiring](docs/I80386DX-BOOT-CPU.md#authored-wiring-on-the-direct-path).

The full instruction set, address pipelining and drawn circuits left both cold
boots within noise, with the same phases. See the
[circuit receipt](docs/receipts/2026-12-23-wired-circuit-board.json).

Protected-mode code now runs whole instructions against proven memory, which
took a paged ring 3 loop with locked cycles from about 69,000 to 386,000
instructions a second and ordinary 32-bit loops to more than a million. See the
[protected mode receipt](docs/receipts/2026-12-23-wired-protected-mode.json).

Bytes written to the diskette now move whole as well (`0a143511`). Copying a
46 KB file on a FreeDOS floppy fell from a median 4.14 s to 1.15 s of host CPU,
with the same phases and diskette. See the
[floppy write receipt](docs/receipts/2026-12-24-wired-floppy-writes.json).

Common 32-bit instructions now run from a decoded form instead of the shared
core. A self-unpacking DOS program fell from about 37 s to 19 s of host CPU, and
a Lua script which also uses the 387 from about 18 s to 12 s, with the same
phases. See `docs/I80386DX-BOOT-CPU.md`.

The planned real-mode forms now cover the regular 8086 opcode families instead
of the encodings FreeDOS was seen to use. The FreeDOS installer's unpacker fell
from 29.8 s to 12.5 s of host CPU for the same 600 million phases.
Reusing the segment caches of a batch took it to 11.5 s.

An optional IDE hard disk, also in drawn circuits, holds a complete FreeDOS 1.4
installation from its six diskettes, and the board boots from it. Decoded plans
now also cover 16-bit protected and virtual-8086 code and port instructions, and
batches answer absent ports. Booting that disk and running `DIR` fell from a
median 68.4 s to 46.4 s of host CPU, and in a later session from 51.7 s to
34.2 s, with the same phases. Keeping four times as many fetched instructions
took it from a median 33.9 s to 30.4 s in a third session. Plans for divisions,
far transfers and flag changes gave no gain and were dropped, as did moving
repeated strings in groups. See `docs/I80386DX-BOOT-CPU.md`.

CGA text SRAM can hold executable code. A protected-mode guest that rewrites
a cached instruction now sees its new byte on the next fetch. The screen
reader also uses the four SRAM write counters. On an unchanged frame, the
renderer now samples zero bytes after its initial 4,000-byte text or 16,384-byte
graphics scan. This measures display work only. The cold-boot measurements
above predate this change.

Wired VGA now compares the final plane bytes while a rendered frame is
available. Host routing, plane masks and DAC index selection can change
without redrawing the screen. In the 32-transfer mode 13h test, the first
four transfers changed pixels and the remaining 28 reused the frame. All
32 matched an independent scanout from saved state. This counts avoided
redraws on a synthetic workload. Measure end-to-end rendering and guest
throughput on a representative graphics workload before claiming a speedup.

The 256-colour renderer now emits four pixels per group without a row
copy for unshifted, non-interleaved lines. The palette survives VRAM writes.
Run `node scripts/bench-i80386dx-vga.mjs` to compare repeated and changing
writes in a small wired mode 13h guest. Median thread CPU time rendering
80 changing frames fell from 32.95 ms at 4296eef3 to 11.95 ms. Frame hashes
and phase counts agreed. Guest execution varied under load, especially on
repeated writes. The [raw runs](docs/receipts/2026-12-29-wired-vga.json)
cover this loop only. Full application throughput still needs measurement.

The text and planar shifters now use a 1 KiB table to expand eight
pixels at a time. Only panned rows need a cropped copy. Pass `text`,
`planar` or `linear` to the VGA benchmark above. Against 00b24838 the
median render time for 24 changing frames fell from 24.43 to 19.63 ms
in text mode and from 37.49 to 17.88 ms in mode 12h. The mode 13h control
moved from 9.43 to 9.67 ms for 80 frames. Frame streams and phase counts
matched. Guest times varied and were generally higher on the candidate.
[Three interleaved runs](docs/receipts/2026-12-29-wired-vga16.json) on
a busy host do not establish an overall CPU speedup. In a separate
same-process repeated-write control, reversing board construction and
execution order reversed the text and planar guest timing differences.
Repeat on an idle host before drawing conclusions about guest cost.

Wired VGA now keeps retrace timing, palette translation and the rendered
picture separately. Rewriting the cursor high byte and the black DAC entry
16 times per mode at phase zero previously replaced 48 frames across text,
planar and linear graphics. The new card replaced none and matched all 48
reference images from dae3949f. This measures frame reuse only. The focused
tests also compare 75 register transitions with a fresh card, check wrapped
cursor addresses and suppress zero-height frames during mode changes.

The wired VGA text reader and pixel renderer now use the same scan line
address calculation. For each complete character row the reader samples
the leading glyph on the first scan line, including partially panned glyphs.
A guest with byte panning above a fixed status row previously returned C
and an empty row. It now reads A and B in agreement with Controller.
The focused cases cover line compare, preset row scan, double scan,
address wrap, byte and doubleword addressing, and scan bits on A13/A14.

Wired CGA text readback follows the programmed row count, including
changes without a RAM write. Cursor positions wrap at the 14-bit CRTC
boundary. The two halves of that address range share RAM but remain
distinct for cursor comparison. Idle CGA text reuses both attribute
phases and their cursor overlays if the four pictures fit within 5 MiB.
Larger modes retain a single phase and its cursor overlay. Timing writes
continue to affect status without forcing a repaint. The 15 focused
CGA checks include a guest switching between one and two displayed rows.

Idle text scanout now reuses the visible combinations of cursor and
attribute blink. One guest change that invalidates the picture drops all
variants. The combined pixel budget is 5 MiB. Modes that would exceed it
retain only the current frame. A transferred buffer is redrawn on demand.

Run `node scripts/bench-i80386dx-vga-idle.mjs` to sample 32 consecutive
cursor intervals after eight warm-up intervals. On Node 26.4.0, comparing
ec0e300f with this change, the cursor-only case used 30,809 and 743 µs
of CPU respectively. With blinking text it used 33,362 and 471 µs.
Both runs went from 32 new pictures to zero and matched the full RGBA
stream hashes for both cases. These are single local observations of idle
rendering. Guest execution, hashing and Controller painting are excluded.

**Next.** Code which uses address pipelining still runs on the nets, at about 4,000 instructions a
second for the pipelined test program. For real mode, whole instructions now
take most of a stock boot's CPU time. The phases which still settle the nets one
at a time, about 81,000 of 388 million, take roughly a twentieth. They are
mainly the last command byte, the last byte of each sector and interrupts that
wake a halted CPU. Code generated per basic block sped up small loops but no
real boot, and was dropped. V8 still recompiles the instruction loop 7 to 11
times in a stock boot. Rehearsing the segment-cache and CPU object shapes of a
fresh CPU, and more forms, gave no gain in either boot and was dropped. Short
paths for plain branches and for the byte ending a sector were dropped. Writing
the flags once per arithmetic instruction gave no gain and was dropped, as was
skipping the copy of an unchanged segment cache. Take one change at a time, and
use cold boots to judge gains below about 3%. Preserve the existing generic path
when wires gain a consumer, change driver, float or contend. Add a regression
with edited wiring and compare the candidate against the reference solver. The
lane is done when interleaved full-board runs confirm a repeatable CPU-time gain
with matching wired behavior.

### W386-P2 · Native ROM/SRAM region · Targeted follow-up

**Implemented.** A topology-checked Wasm region clocks real bus cycles for ROM,
SRAM and optional COM1/PIT. Once the CPU knows an instruction's remaining
length, it can submit its fetch tail in one call. Each fetch still has its own
physical phases. PIT edges may suspend a transfer and COM1 output yields to
the host. The JavaScript bridge passes scalar arguments directly and encodes
commands and reads receipts in Wasm memory, avoiding a temporary array on each
submission and a typed-array view per batch receipt. Invalid batch requests
are rejected before driving the bus. See
[`memory-circuit.js`](src/experimental/wired-kernel/memory-circuit.js),
[`i80386dx-boot-cpu.js`](src/experimental/i80386dx-boot-cpu.js) and
[`i80386dx-native-memory-region.test.mjs`](test/i80386dx-native-memory-region.test.mjs).

**Evidence.** For `121f259c4`, five paired runs per workload on the 640 KiB
PGA board showed median paired host CPU savings of 1.9% in an aligned SRAM
loop and 2.5% in an unaligned operand and software-interrupt loop. CPU state,
phase counts and all 20 SRAM banks matched. The fixed PGA input check shortcut
and batching of already decoded split operands and software-interrupt frames
were also tried. The timings did not establish a repeatable gain, so those two
changes were dropped. Revisit only when a new profile identifies a hotspot.

**Next.** Benchmark a candidate at the Wasm boundary only if a profile
attributes meaningful time to it. Require exact event fences, receipt order,
READY waits and committed prefixes on faults. Treat the results as ROM/SRAM
region measurements. Full FreeDOS uses the JavaScript PIC and DMA scheduler.

### W386-P3 · Native device scheduling · Separate milestones

Start with a trace comparison at one device boundary. Establish PIC/PIT
interrupt delivery and INTA first, then DMA grant and release, then floppy
DRQ/EOP and terminal count. For each milestone, compare the accelerated
candidate with phase stepping on the same board. Record bus ownership, READY,
interrupt edges and order, transfer receipts, final device state, and fault
behavior after disconnecting or rerouting a participating wire. Preserve the
JavaScript scheduler as the fallback. Claim full native FreeDOS boot only
after the integrated board reaches `A:\>` from reset and completes the same
DOS commands with matching traces and state. Allow this lane to proceed
independently of P1 once the baseline is reproducible.

### W386-P4 · Boot and command qualification · Shared gate

- Use [`bench-i80386dx-freedos.mjs`](scripts/bench-i80386dx-freedos.mjs).
  Measure stock and shell-only cold starts separately from checkpoint loading.
  For quick iteration, use a short reset window and a fixed saved-prompt
  replay. Test `VER`, `DIR /B`, and `COPY FDCONFIG.SYS NUL` through COM1.
- Capture the base and candidate revisions, image and checkpoint identities,
  backend, phase counts, host CPU and wall time, and serial output. Compare the
  terminal output, snapshots, and SRAM contents or hashes. Where device
  timing changes, also compare ordered bus and device events.
- Use at least three interleaved pairs on one host. Run a longer cold boot
  when load permits and the change is likely to pay off. Record the spread
  and keep experimental changes only when parity and a repeatable gain hold.
  Prior full-run phase anchors were 388,004,864 stock and 73,020,416 shell-only
  with the documented inputs. See the [benchmark receipt](docs/receipts/2026-12-20-wired-freedos-prompt.json).

## Breadboard computers and instruments

Use the [engine tasks and definitions of done](docs/BREADBOARD-ROADMAP.md).
Start with ENG-06 and ENG-07 for stack and subroutine calls, ENG-11 for
W65C02 audio and video, and ENG-12 for Z80 text. Each fixture needs a
positive trace and a wiring error that the engine can distinguish.
The wired 386DX continues separately, see above. Take a task when starting
implementation. The roadmap itself reserves no code.

**NRF24-RECONCILE** *(DONE 2026-12-19, #919)*
— one nRF24L01+ model from three: master's (ACK payloads, OBSERVE_TX), and the
parallel ones on `feat/uno-kit-nrf24-dynamic` and `feat/orange-servo-model`
(scheduled SETUP_RETR retries, per-packet dynamic widths, RPD carrier detect,
queue draining while CE stays high, RF24 network pipes). Done when all three
test files pass against one `src/devices/nrf24.js`. Folded into #919.

**ENG-07** *(Implemented 2026-12-19 in `test/eng-07-call-ret.test.mjs`)* —
pc116 CALL/RET engine fixture: replays the c15 microcode control words on a
wired 4-bit machine with a real stack, proves nested calls return to the
following instructions with the original stack depth, compares stepping
against continuous function-generator execution, and shows a damaged RET
microcode control bit breaks the return. Existing pc117/pc118 fixtures were
not modified.

**ENG-08** *(Implemented 2026-12-19 in `test/eng-08-flags-memory.test.mjs`)* —
wired 8-bit ALU fixture sets carry, zero, sign and overflow from boundary
arithmetic and subtract vectors, and a 74LS157 flag mux plus 74LS161 PC takes or
falls through both branch outcomes for all four conditions. A second fixture
writes and reads independent 256-byte cells on a 62256 SRAM, then selects two
32K banks on A15 through a 74HC138 and verifies page/bank boundaries
(0x00FF/0x0100, 0x7FFF/0x8000, 0xFFFE/0xFFFF); leaving A15 open is witnessed as
an explicit bank-1-to-bank-0 alias.

**ENG-09** *(Implemented 2026-12-19 in `test/eng-09-interrupt-io.test.mjs`)* —
wired 4-bit microcoded machine with a one-shot 74LS161 timer, 74HC74 pending
and software-mask latches, interrupt entry saving PC/ACC and loading vector 12,
74HC138-decoded I/O writes to a pixel LED and active buzzer sound register,
acknowledge clearing pending, and RETI restoring the interrupted PC and
accumulator. The masked pending window is observed without service, both
branch points of the timer are checked, and a cut IRQ line leaves the pending
controller output high while never entering the ISR.

**ENG-10** *(Implemented 2026-12-19 in `src/ttl-toolchain.js`)* — TTL host
toolchain interface for the 4-bit microcoded machine: opcode/operand
instruction encoding, a label-aware assembler, explicit T1–T6 microstep
boundaries, JSON-compatible memory/stack/port/branch traces, a PC breakpoint
that stops before a store, side-effect-free deep-copied inspection, and the
CALL/RET accumulator-result calling convention for TTL-07 reuse. Verified in
`test/eng-10-toolchain-debug.test.mjs`.

**ENG-13** *(Implemented 2026-12-19 in `src/rc2014-cards.js`)* — RC2014-style
card bus composer and fixture: composes clock, Z80 CPU, ROM, RAM, MC6850 ACIA
and swappable 74HC244 input / 74HC374 output cards in either order, proves
serial echo and switch-to-LED transfer through the extracted machine, refuses
overlapping output enables on the same decoded port, and shows removing the
input card changes the guest read. Verified in
`test/eng-13-rc2014-cards.test.mjs`.

**ENG-21** *(Implemented 2026-12-20 in `test/eng-21-offline-ethernet.test.mjs`)*
— offline Ethernet fixture: extracts drawn 74HC138-selected NE2000 cards at
0320h-033Fh (with A0-A4 register checks), attaches an extracted card on each of
two 8086 PCs to the existing Lan, and runs assembled guests that initialise the
NICs, send a known frame and reply through the receive rings via remote DMA.
A detached link prevents delivery, and a duplicated select refuses at port
0320h naming eth0 and eth1. Runs entirely offline.

**ENG-15** *(Implemented 2026-12-20 in `src/z80-machine.js`)* — timer, sound
and storage cards on the Z80 port bus: exposes the existing Z8430 CTC
interrupt vector, adds a standalone AY-3-8912 select/data port kind with
`audioTone()`/`canRenderAudio()`, and qualifies an 8-bit CompactFlash task-file
`cf8` port card over its eight consecutive registers. Verified in
`test/eng-15-timer-sound-storage.test.mjs`: CTC interrupts change the AY sound
sequence, a fresh machine reads saved AY state from a CF sector and restores
the tone after reset, and removing each card breaks its own observation.

**ENG-19** *(Implemented 2026-12-20 in `test/eng-19-8088-control-card.test.mjs`)*
— Tier A 8088 control card fixture: extracts the 74HC138-decoded 8255 PPI, 8254
PIT and 8259 PIC paths and PIT OUT0 -> PIC IR0 wiring from a drawn backplane, runs
an assembled guest that reads switches, toggles LEDs from a timer ISR,
acknowledges the PIC with EOI and resumes, suppresses toggles when IRQ0 is
masked or the wire is cut, and records logical I/O and ALE-latched bus timing
independently.

**ENG-20** *(Implemented 2026-12-20 in `test/eng-20-sampling-card.test.mjs`)* —
sampling card fixture: extracts drawn 74HC138-selected ADC0809 and DAC0832
windows (ADC ALE/START/OE strobes, DAC /CS and XFER connectivity), feeds solved
BoardImpl divider/reference voltages into the ADC channels and DAC reference
through the 8086 adapter, and proves two channels produce distinct codes, EOC
changes exactly at the modelled conversion deadline, staged DAC data waits for
XFER, and the DAC->ADC loopback matches within one LSB. Cut-reference and
cut-XFER controls collapse the channel distinction and hold staged data
respectively.

**ENG-31** *(Implemented 2026-12-20 in `test/eng-31-eeprom-programmer.test.mjs`)*
— 28C256 EEPROM programmer fixture: a wired writer commits on the write trailing
edge, programs and reads back a pattern, exports the verified bytes to boot a
second W65C02 fixture, and shows read-only write protection, stuck-high /WE and a
programming-versus-verification address swap each produce a mismatch. The bus
memory model and fixture declare the timing approximation: no millisecond write
cycle, /DATA polling or toggle-bit busy delay is modelled.

**ENG-27** *(Implemented 2026-12-20 in `src/i8085.js`)* — 8085 machine with an
explicit external 74HC373 low-address latch on ALE and separate memory/I/O
strobes. The fixture runs a classic 8085 program writing distinct memory
locations and port 42h, cuts ALE to show the stale latch disrupts addressing,
and delivers RST 7.5 and TRAP to vectors 003Ch/0024h (RST 7.5 waits while DI).
Exposed through `createDebugTarget('i8085', { rom })` with a 64K adapter,
step/run/breakpoint/memory contract, target-picker metadata and `rom` media
slot. Verified in `test/eng-27-8085.test.mjs` and
`test/classic-cpu-debug.test.mjs`.

**ENG-24** *(Implemented 2026-12-20 in `src/cdp1802.js`)* — CDP1802 COSMAC ELF
machine with LOAD deposits, RUN execution, DMA input, EF1-EF4 switches and Q
output. Front-panel deposits advance R0 once per accepted byte and are refused
in RUN, a deposited SEQ/REQ/BR program blinks Q, EF1 steers its branch, and
ready DMA input stores at R0 while stalled DMA leaves memory and R0 untouched.
Exposed through `createDebugTarget('cdp1802', { rom })` with front-panel
register state, IDL stop, target-picker metadata and a `rom` media slot.
Verified in `test/eng-24-cdp1802-elf.test.mjs` and
`test/classic-cpu-debug.test.mjs`.

**ENG-25** *(Implemented 2026-12-20 in `src/m6821.js`)* — Apple-1-style
terminal using a new 6820/6821-compatible PIA subset wired as a `pia` chip on
`M6502Machine`. An original monitor accepts a key strobed on CA1, reads the
zero-page memory byte it selects and writes it to DSP after the CB1/CRB7
display-ready handshake. The same reusable PIA is placeable as the `mc6821`
DIP-40 surface and extracts from a drawn circuit as a `pia` chip config.
Verified in `test/eng-25-apple1-pia.test.mjs` with independent ready, busy and
lost-strobe tests, plus `test/m6502-extract-mc6821.test.mjs`.

**ENG-26** *(Implemented 2026-12-20 in `src/m6809-trainer.js`)* — MC6809
trainer with a config-driven `regions`/`chips` map in the EATER6502 machine
config shape; the default preset maps 4 KiB ROM at F000-FFFF, 32 KiB SRAM at
0000-7FFF and an MC6850 ACIA at A000/A001. The shared `createBusChip` factory
allows ACIA/PIA/VIA chips to be relocated or attached at declared addresses.
Fixture tests cover X/Y/U/S indexed addressing, PSHS/PULS stack frames,
IRQ/FIRQ vector entry and RTI with distinct frame sizes, monitor echo through
the ACIA, configured ACIA/PIA relocation, and a broken reset vector faulting
before startup. Exposed through `createDebugTarget('m6809', { rom })` with
serial adapter forwarding, target-picker metadata and a `rom` media slot.
Verified in `test/eng-26-mc6809-trainer.test.mjs` and
`test/classic-cpu-debug.test.mjs`.

**ENG-33** *(Implemented 2026-12-20 in `test/eng-33-storage-qualification.test.mjs`)*
— Storage qualification fixture: cassette FSK/WAV, SPI SD, 8-bit CompactFlash
and uPD765 floppy adapters are each exercised independently through their
exposed interfaces for a saved-payload reopen, malformed or missing media, and
refused/interrupted writes preserving the last good image. Verified alongside
the LAB-17 through LAB-20 stage tests.

**LAND-UI-LANES** *(DONE 2026-12-19, #919 at `78719c94`; cw-circuit-ui
pinned it in #263)* — merge three engine branches that have no PR and are not on
master, in ONE landing PR, so cw-circuit-ui can repin and land their UI
halves: `integrate/wired-386dx-irq-pico2` (386DX timer interrupt),
`feat/uno-kit-nrf24-dynamic` (MFRC522, QMI8658C, DS1307, water probe, nRF24
dynamic payloads) and `feat/orange-servo-model` (continuous servo).
Coordinated with #918 (package rename). ENG-22 is done.

## NES and Amiga native compilation — 14 December 2026

**NES-02, AMIGA-01/05, RETRO-00/02/04** — planned, unclaimed. See the [cross-repository roadmap](https://github.com/CrispStrobe/brickwright/blob/main/docs/NES-AMIGA-ROADMAP.md). Engine owns whole-machine execution, media validation and debugger interface; Brickwright owns UI, authored source and installed compiler. Keep existing retro and circuit gates. Claim a lane before implementation; audit before vendoring, never ship proprietary ROMs or test media.

- [ ] **NES-02a — Core selection and native/WASM pilot (P0; RETRO-00).** Review TetaNES/tetanes-core MIT/Apache claims and exact transitive dependencies; distinguish frontend debug UI from core APIs. JSNES alternate/reference. Pin selected source and expose bounded 2A03 NTSC + PPU/APU/controller NROM machine, not generic 6502/Eater. Validate iNES header/PRG/CHR geometry and reject unimplemented mapper/ROM or oversized/malformed data. Original assembly ROM exercises reset/NMI/IRQ, RAM signature, frame/OAM, vblank, controller and APU; deterministic reset, stop, disposal and input replay. Compare independent core/known-answer observations under native and Node.
- [ ] **NES-02b — Debug/browser adapter (P0; RETRO-02).** Expose instruction pause/step, PC/register/stack, side-effect-free CPU/PPU reads, breakpoint/watchpoint and bounded run. Bank/address-space identities even for initial NROM; optional PPU/OAM/APU inspectors, save-state/rewind only if deterministic. Test real instruction and interrupt steps, writes, no mutating reads, stale-session refusal, cancellation, repeat boot and worker failures. Qualify WASM/browser Worker, headless and exact consumer pin for Controller face and code debugger; named engines, no assumed Safari/mobile.
- [ ] **AMIGA-01a — Full A500-class core (P0; RETRO-00).** Audit vAmiga Core MPL 2.0 and Moira MIT and selected source/asset/dependency notices; exclude GPL UI, evaluate CLK/other references if core API insufficient. Pin core, define OCS base-68000/512 KiB chip RAM first, native/WASM API for bounded reset/execute/frame/audio/joystick/keyboard/disk/ROM. Validate media and address boundaries; no proprietary fallback. Use original ROM or development loader per AMIGA-05; test actual reset/overlay, vectors, IRQ, Copper, blitter and Paula observations. Compare ACK's existing Musashi CPU-only harness for independently authored CPU vectors without equating timing or replacing Moira.
- [ ] **AMIGA-01b — Debug adapter (P0; RETRO-02).** Audit and expose actual core disassembly/register/stack/memory, step/break/watch/catch capabilities, non-destructive reads, separate chip views and deterministic snapshots where proven. Test instructions, interrupts, address-space and relocated program breakpoints, stop/restart, deterministic frame/input/audio replay in native/Node and browser workers. Brickwright adopts immutable engine/core pin with Controller face and qualified IDE session, not a GPL frontend.
- [ ] **AMIGA-05 — Independent firmware and loading (P0; coordinate ACK AMIGA-02).** Freeze reset/overlay/vector and boot-medium contract. Independently author minimal MIT/BSD boot ROM or approved owned supplier from interface facts; initialize RAM, stack, interrupts and load/run original program; actual machine reset/boot fixture and separate explicitly nonstandard development injection. ADF/bootable media later independent fixture. Audit AROS APL and experimental MIT Kickstart candidate (including possible LLM exposure and code provenance) before considering redistribution; no claim of OS compatibility from minimal boot. User-supplied lawful Kickstart/Workbench local-only, no automatic fetch/cache/share. Keep real HUNK OS support gated on AMIGA-03 and actual compatible OS.
- [ ] **NES-07 / RETRO-04 (P2 + every release).** Mapper/banking/CHR-RAM/PAL extensions separately scoped after NROM, per-bank debugger tests. Source/media/pins/notice hashes, exact machine settings, frame/audio/CPU/memory traces, bounded reset/stop/restart, invalid data controls, offline and consumer adoption; original test programs only. Keep engine source changes upstream and publish reviewed exact pin; native/browser/hardware receipts separate.

The first independent assembly ROM and bare 68k fixture do not wait for compiler supplier completion. Do not treat successful linking, CPU-only tests, an emulator frontend or unassigned CI runners as complete machine qualification.

## Portable Z80 assembler (ASM-08a) — 10 December 2026

The [Z80 source assembler and instruction codec](docs/z80-assembly.md)
cover 696 canonical encodings. All matched SDASZ80 and the existing
disassembler. The CPU executed both example bodies with two operand values
each. The [CrispBASIC roadmap](https://github.com/CrispStrobe/crispbasic/blob/feat/w65c02-source/docs/assembler-roadmap.md)
tracks the separate ASM-08b work on bounded calls, language integration,
machine comparisons and the debugger.

## Bill Shen retrocomputer compatibility — independent implementation — 2026-11-29

Status: **planned, unclaimed; documentation only**. Owner decision: implement
what we can independently, starting with Z80ALL Rev2/Rev3, functional first and
a separately qualified Circuits representation afterward. No exact reproduction
or redistribution of Bill Shen's schematics, PCB layouts/Gerbers, CPLD source
or programming files, firmware/monitors, CF images, fonts or artwork. Public
availability does not grant redistribution rights. Reference the published
[Z80ALL interface documentation](https://github.com/Plasmode/Z80ALL/blob/main/Z80ALL_rev3/Memory_and_IO_Map.md)
for behavior facts; write original MIT engine/device source, firmware,
fixtures and circuit contracts. Record source URLs, reviewed revisions,
ambiguities, model scope and per-artifact license/provenance; do not copy
upstream implementation or automatically fetch, cache or vendor original
assets. Optional lawful user-supplied media remains local and non-bundled.
A separate owner decision and rights review would be needed to change this
boundary. CP/M CCP/BDOS already separately admitted under the 2022 DRDOS
grant retains its notices and provenance; new board firmware is ours.

Engine responsibilities: reuse the Z80 CPU and debugger and PS/2 generator,
but provide a bank-aware bus with full 16-bit I/O and independently modeled
CPLD logic, 128 KiB SRAM, writable text/glyph video memory, keyboard status
and vertical-blank IRQ, and CF/ATA in 8-bit mode. Reuse shared storage logic
only after qualifying its 8-bit semantics. Keep legacy Z80 profiles,
flat-memory users and CPU/debug contracts intact; qualify checkpoints,
timing domains and provider selection for the new target separately. An
original firmware path must cold-boot real CP/M from emulated CF, not hide
behind the existing host BDOS trap or RAM-disk BIOS. Expose meaningful
device state for reusable parts and wiring-derived machine extraction; never
let an unsupported circuit silently become a known preset. Behavioral
operation is not a pin-, pixel-cycle- or electrical-fidelity claim.

See [engine roadmap](ROADMAP.md#bill-shen-standalone-machines--independent-compatibility--2026-11-29)
for test gates and later **65ALL**, **VGA65**, **VGARC** and **ZRC512** targets.
Each revision has a separately documented compatibility/provenance contract.
The application-side [Brickwright PLAN](https://github.com/CrispStrobe/brickwright/blob/main/PLAN.md)
owns Machine Manager, Widgets, debugger UI and bilingual lessons; bw-circuit-ui
owns editor rendering and circuit interaction. Qualified engine work lands
here before exact-SHA downstream adoption. No new lane, package pin,
implementation or shipped capability is claimed by this plan; existing
priorities and ownership remain unchanged.

The active x86 source-unit checkpoint and next implementation contracts are in
[docs/X86-NEXT-LANES.md](docs/X86-NEXT-LANES.md#unconnected-source-units-and-concrete-next-work).

## ACK language execution work — planned, 2026-11-29

Follow [docs/ACK-LANGUAGE-PLAN.md](docs/ACK-LANGUAGE-PLAN.md) for the engine
part of the coordinated ANSI C, Pascal, Modula-2 and BASIC work. Begin with
reproducible DOS86/CP/M guest evidence using the existing ACK fork and service.
Keep compiler acceptance, actual machine execution and consumer deployment
separate. This checkpoint is documentation only; engine repairs require a
demonstrated guest failure and a focused regression before downstream adoption.

## G-Pascal guest qualification for Brickwright

**Status, 5 December 2026.** [#838](https://github.com/CrispStrobe/cw-board/pull/838) implements BOARD-PAS-01. [#839](https://github.com/CrispStrobe/cw-board/pull/839) implements the supplier part of BOARD-PAS-02 with an optional image that removes the CP437 bitmap and its assembler symbol. The [supplier receipt](https://github.com/CrispStrobe/cw-board/blob/1c310155c7a30d75f441486b327f8063a95d91ac/docs/receipts/gpascal-resident-compiler/serial-rom.md) gives both image digests, the exact byte edits, real guest runs and the MAX7219 row test. Both PRs await integration. The downstream import check and edited Code-to-Controller run are still open.

This repository owns execution on the emulated board, serial I/O, ROM identity and the supplier evidence. Brickwright owns the editor, Run/Stop, project files and the Controller terminal. Record matching supplier and consumer revisions in the [Brickwright Pascal plan](https://github.com/CrispStrobe/brickwright/blob/main/PLAN.md#pascal-variants-in-the-code-tab).

At intake, Brickwright's root `package.json` pinned `cw-board@b63701e58f47b949503a0779eb8453bab3262c91`. At that pin, [the supplier test](test/gpascal.test.mjs) covers the boot banner, the firmware's help response and an **assembler** source entered, assembled and run on the emulated serial port. The [installed browser check](https://github.com/CrispStrobe/brickwright/blob/main/scripts/verify-imported-machine-profiles.mjs) imports the ROM through Machine Manager and observes its banner. Inspect current tests/PRs and reuse any later Pascal compile/run transcript before starting a new fixture.

**Verified at that pin on 5 December 2026.** The three checked-in tests passed. A separate temporary Node harness on the same unmodified board and ROM entered `begin writeln(6 * 7) end.` with `I`, Esc, `C`, `RU` and observed `Running`, the line `42`, then `Run finished - press a key ...`. Space returned to the monitor. `DEL ALL`, `LOAD`, the changed source, Esc, `C`, `RU` produced `54` for `6 * 9`. A missing operand in `6 * )` drew a caret on line 1 with `Illegal factor`; replacing the source with `6 * 8` produced `48`. This initial supplier probe is now captured by the 34-exchange regression in #838. The installed consumer checks are tracked below.

### BOARD-PAS-01 — Execute edited Pascal in the resident compiler

**Entry points.** Run `node --test test/gpascal.test.mjs` from this repository. Reuse the `GPASCAL` 1 MHz profile and `M6502Machine` in `src/m6502-machine.js`, the serial path in `src/m6502-adapter.js`, and the target configuration in `src/debug-target-factory.js`. This profile uses the VIA at `$7FF0` and 4800-baud bit-banged serial. The ROM is mapped at `$8000`. The [upstream editor commands](https://github.com/nickgammon/G-Pascal/blob/3292b3938a9c83d360fb26d42783fa3207455a16/markdown/editor.md) and [Pascal compiler guide](https://github.com/nickgammon/G-Pascal/blob/3292b3938a9c83d360fb26d42783fa3207455a16/markdown/pascal_compiler.md) describe the monitor protocol.

1. Extend the supplier test with original Pascal, e.g. `begin writeln(6 * 7) end.`. Cold-boot the ROM, wait for its prompt, submit paced LF-terminated input, leave input mode with Esc, issue `C` and wait for successful compilation, then issue `RU`. Assert an output line containing only `42` *after* the Run command and observe the completion prompt. Gate waits on serial observations with bounded simulated-time budgets. Preserve the existing banner/help/assembler checks.
2. Replace the source and rerun on the same board. Upstream documents `DEL ALL`, `LOAD`, text and Esc for bulk replacement. `I` inserts into existing source. Prove the replacement by changing one operand and expecting the new result. Submit malformed source, capture the firmware's own compile diagnostic and issue no Run on failure. Confirm recovery with corrected source and a fresh run. Exercise cancellation/reset during a bounded long-running program. Record any retained RAM/source explicitly.
3. Save the ordered RX/TX transcript, simulated elapsed time, case outputs, ROM and supplier digest, and command under `docs/receipts/`. Identify separate costs for the ROM, source, generated guest P-code and occupied guest RAM, as measured or unavailable. Change CPU/VIA behavior only if a minimized failing program reproduces a model defect. Include its regression with the repair.

**Done when** `node --test test/gpascal.test.mjs` exercises both resident toolchains from source and all prior cases still pass. The handoff gives Brickwright serial framing, prompts, completion/error handling and the exact package revision needed for its own Code-to-Controller browser test.

### BOARD-PAS-02 — Identify distributable media and verify the installed handoff

**Dependencies.** BOARD-PAS-01 supplies the transcript. Review `vendor/gpascal/README.md`, the adjacent `LICENSE` and `gpascal.bin`. The pinned binary identifies as v4.07 in the supplier README. Its size is 32,768 bytes and its SHA-256 is `757d4396a25c066d4d1356b3300666bf0fa12ec1cb86a54a66d826c9dde6b89a`. It matches the [upstream binary](https://github.com/nickgammon/G-Pascal/blob/3292b3938a9c83d360fb26d42783fa3207455a16/bin/gpascal.bin) at that revision.

1. Recompute the digest with `sha256sum vendor/gpascal/gpascal.bin`. Inventory the source revision, build flags, included assets and notices for any newly distributed package. The [upstream assembly](https://github.com/nickgammon/G-Pascal/blob/3292b3938a9c83d360fb26d42783fa3207455a16/src/gpascal.asm) enables `USE_CP437_FONT`. Establish the bitmap's provenance before new distribution, or reproduce a font-disabled image and qualify its new digest and relevant display behavior separately. Preserve the pinned project's MIT notice.
2. Give Brickwright the immutable package commit, fixture and transcript. In the assembled consumer, rerun `node scripts/verify-imported-machine-profiles.mjs "$APP_URL"` from **Brickwright** as the import regression. Its separate Pascal browser test must run an edited source through Code and compare Controller output. Compare the installed ROM and tested digest. A missing or modified ROM must produce a clear error for a hash-pinned lesson. Keep custom user media distinguishable.
3. **KIM-1 engine follow-up, only on a reproduced failure.** The [Pascal-M media plan](https://github.com/CrispStrobe/brickwright-media-lab/blob/main/projects/kim1-cpm65/PLAN.md) owns the CP/M-65 disk and guest memory probe. If it exposes a KIM-1 emulation defect, replay its exact drive, expansion map, TTY and guest operation in this repository. Start with `docs/KIM1.md` and `node --test test/kim1-machine.test.mjs test/kim1-expansion.test.mjs`. Reduce the failing disk or RAM operation and add a regression before changing the board. Return the fixed SHA and observed behavior to Media Lab. A documented capacity limit goes in the media receipt.

**Done when** the board report binds the exact ROM and package to a real guest run, records the provenance decision for any proposed new package, and links the installed Brickwright result. KIM-1 capability promotion depends on the corresponding Media Lab guest run.

## Current circuit/instrument work — 2026-10-15

This repository owns the shared numerical engine, component behaviour and
engine-side instrument authority. Circuit import/export, CLI policy and GUI
instruments belong in `bw-circuit-ui`; Brickwright Lite consumes both through
exact Git-SHA npm packages, not tracked engine copies. Source qualification,
consumer adoption and deployed-application evidence are separate claims.

The ordered [circuit/instrument campaign](https://github.com/CrispStrobe/bw-circuit-ui/blob/master/docs/CIRCUIT-INSTRUMENT-NEXT.md)
starts from the qualified bounded LM741 CLI source, then qualifies the actual
installed consumer, runs a fresh stratified regression, repairs demonstrated
causes, and proves a bounded instrument-realism improvement. The upstream
six-case nominal-model result is complete; later stages must carry their own
package identities, raw observations and acceptance results. Historical corpus
totals are not a current-head resweep or physical-device certification.

For the engine, the next implementation is driven by a minimal reproduced
failure and an independent oracle, not a target match percentage. Preserve
work limits, refusal reasons, current conventions and explicit model domains.
Missing physics, unsupported models and unavailable independent inputs remain
named gaps; never convert them to plausible readings or numerical passes.
Changes to `mna.js` still require their specification and independent oracle
tests in the same lane. `LANES.md` controls ownership and qualification.

Read current inventory and dependency facts from `DEVICE-CENSUS.md`,
`package.json` and the exact source's CI records. There is no blanket claim that
the old circuit-parity inventory completes the current engine or all imports.

## Historical circuit-parity snapshot

The inventory, blockers and ownership lists below are retained from the early
circuit-parity campaign. Their counts are historical, their session labels are
not live assignments, and “vendored” describes the retired copy architecture.
Recheck source and the current ledger before reopening any listed item.

**Complete for the circuit-parity campaign.** 98 part kinds, 1159 tests, 0 dependencies.
Vendored into brickwright-lite. All items from the target inventory implemented except
power supply CC mode (blocked on mna.js, spec filed).

**Recorded next campaign: `ROADMAP.md` (2026-08-23)** — engine correctness fixes,
sparse solver with factorization reuse, adaptive transient, true small-signal AC, model
depth, scheduled device events. The mna.js items have their spec-updates filed
(`referenced-device-drives`, `sparse-lu-factor-reuse`, `adaptive-transient`,
`shockley-junction-limiting`, `ac-small-signal`). Licence rulings for solver work are
in `ROADMAP.md` §"Backends and licence policy" — read them before importing anything.

### What is done

- **Core engine**: closed-form solver + MNA with Newton-Raphson. 70 ngspice oracles +
  55 Python oracles + RC/555 cross-validation (within 3-5% of analytic).
- **98 part kinds** across 12 device modules:
  - Built-in (31): passives, semiconductors, MCU, displays
  - Logic ICs (20): full 74HC family via chip-composer + CD4017/CD4511
  - Sensors (8): ultrasonic, PIR, tilt, flex, force, gas, ambient light, phototransistor
  - Power (8): batteries (9V/AA/coin), LM7805, LD1117V33, vreg, fuse
  - Actuators (7): DC motor (+encoder), servo, stepper, solenoid, vibration, relay
  - Analog ICs (5): 555, 556, LM393, LM339, TIP120
  - Other (19): H-bridge, gates, FFs, Darlington, optocoupler, light bulb, etc.
- **Scope channels**: fixed sim-time cadence, (min,max) decimation, NaN for unwritten,
  current channels at display rate. Adopted into boundary-B v2.
- **Device state readout**: `getDeviceState(partId)` for bw-cfront assertions.
- **74HC595 FSM**: shift/latch/OE, tested with 0xA5 oracle.
- **advanceTo runs device updates**: timed transitions (relay, motor, echo) fire correctly.
- **Non-convergence reporting**: `getWarnings()` surfaces MNA divergence as danger.
- **input-pullup PinMode**: 35kΩ, adopted into boundary A.
- **Serial debug target**: UART baud-not-modelled stated in capability matrix.
- **Engineering bar** (3/4 classes): property/fuzz, determinism, perf budgets.
- **Conformance**: 10/10 against real emu8051-stc WASM.
- **Performance**: advanceTo 233K/s, setPin 184K/s, branchCurrent cached 7.6M/s.
  Meter cliff: 8.0K edges/sec = 1.1× real time. Display-rate sampling is load-bearing.

### What is blocked

See `BLOCKED.md`:
- vsource current-limit (mna.js, coordinator)
- Headless live E2E (Playwright, memory constraint)

### What is NOT ours

- mna.js internals (coordinator)
- Cube name mismatch (bw-circuit-ui: rename `ledcube` → `led_cube`, remove filter)
- Rung 8 ladder (ucsim-stc)
- Gallery example assertions (bw-cfront — our capabilities are now unblocked for them)

## Standing rules

- **Push at every checkpoint.** Work in a process is one OOM away from never having happened.
- **No heavy native builds while the fleet runs.** Check `free -m` first.
- **No competitor names in committed content** including commit messages.
- **Diff files you didn't edit before committing.** `git add <specific files>`, never `-A`.
- **Never return a plausible 0 when the answer is "not available".** Refuse with a reason.
- **Non-convergence must be reported, never returned as a plausible answer.**
- **A fallback silently worse than the real thing is a bug, not resilience.**

## Next wave: VCD instruments, control plants, maker ICs & repository rename

- **VCD-01 — IEEE-1364 VCD capture & pin-stimulus playback:** Add a streaming IEEE-1364 VCD writer (1-bit/multi-bit digital buses + analog `real` channels) and a deterministic `vcd_player` stimulus device that drives circuit nodes from parsed VCD timestamps.
  *Done when:* a round-trip test captures digital/analog transitions to valid IEEE-1364 VCD (parsed cleanly by an independent parser) and replays a VCD trace into a circuit with bit-exact pin timing.
- **PLANT-01 — Closed-loop thermal plant & discrete transfer-function block:** Add a `thermal_plant` device coupling heater drive + cooling fan PWM/tach + ambient temperature + thermal time constant $\tau$ to a sensor output, and a `z_transfer` discrete $H(z)$ block for control-loop labs.
  *Done when:* an open-loop step response matches the analytic exponential curve within 1% and a closed-loop PI fixture settles at setpoint without non-convergence.
- **SW-BOUNCE — Opt-in mechanical switch contact bounce:** Add a configurable `bounceMs` edge-chatter model to `button`, `switch`, `dip_switch`, and `keypad_4x4` (default 0 ms for backward compatibility).
  *Done when:* a bouncing button produces measurable sub-millisecond transitions on `SignalCapture` / scope traces and a software-debounce fixture filters them deterministically.
- **PARTS-MAKER — Missing high-value maker peripherals:** Implement pin-accurate models for `mcp23017` (I2C 16-bit + `INTA`/`INTB`), `mcp23s17` (SPI), `pcd8544` (Nokia 5110 SPI LCD), `adxl345`, `sht3x`, `ds1621` (with `Tout`), and `w5500` (SPI-to-virtual-socket bridge).
  *Implemented (2026-12-19):* `src/devices/mcp23017.js`, `src/devices/sht3x.js`, and `src/devices/bounce.js` cover the I2C expander, humidity/temperature sensor, and contact bounce. `src/devices/mcp23s17.js` adds the SPI 16-bit expander sharing the MCP23x17 register core; `src/devices/pcd8544.js` implements the 84x48 banked LCD controller; `src/devices/adxl345.js` implements I2C/SPI register access, scaling/offsets, and INT1/INT2 mapping/polarity; `src/devices/ds1621.js` adds 9-bit temperature, TH/TL hysteresis, Start/Stop/one-shot conversion, config flags, and TOUT; `src/devices/w5500.js` provides the W5500 SPI register/buffer map plus a deterministic virtual-socket bridge for TCP/UDP sockets across instances. All are registered in `src/register-all.js` and covered by `test/mcp23017-sht3x-bounce.test.mjs` and `test/parts-maker-remaining.test.mjs`.
  *Done when:* each device passes a pin-edge driver test (reads, writes, interrupts, and reset/invalid-address controls) without UI shortcuts.
- **BOARDS-32 — Breadboard-ready STM32F103 Blue Pill, ESP32-DevKitC, and ESP32-C3-DevKitC models:** Register pin-complete models matching `CrispLLVM`'s `stm32f103`, `esp32`, and `esp32c3` runtimes and `CrispStrobe/esp32sim`'s `BwBoard` Wasm bridge.
  *Implemented (2026-12-19):* `src/devices/board-kinds.js` registers pin-complete 3.3 V board surfaces for `stm32f103`/`blue_pill`, `esp32_devkit`/`esp32_devkitc`, and `esp32c3_devkit`/`esp32c3`; `src/labwired-chips.js` exports the `STM32F103`, `ESP32_DEVKIT`, and `ESP32C3_DEVKIT` descriptors and header maps using the pinned catalog YAML, wired into `LABWIRED_CHIPS` and the LabWired bridge/manifest builder. `test/boards-32.test.mjs` covers pin-complete models, 3.3 V LED/rail behavior, and blink/UART/I2C bridge fixtures for all three boards.
  *Done when:* compiled blink/UART/I2C fixtures execute on each board model and drive wired LEDs and sensors end-to-end.
- **RENAME-CW — Final repository & package prefix rename (`bw-*` → `cw-*`):** Once active release and feature waves settle, rename `bw-board` → `cw-board` (and update sibling pins/imports atomically in one coordinated sweep).
  *Claimed (2026-12-19):* OpenCode session on branch `feat/rename-cw` (PR #918) owns CI stabilization, package-lock alignment, pinned Linux snapshot compatibility and merge; do not start parallel RENAME-CW work.
  *Implemented (2026-12-19):* package name, source/API docs, active README/PLAN/contributor documentation, package self-imports, and CI artifact/log prefixes now use `cw-board`. Immutable historical receipts, external tool pins and archived attribution strings retain their original `bw-board` spelling.

## Next wave: Full SPICE3 / Analog IC Solver Parity

Zero-dependency, browser- and Node-native SPICE3 analog engine parity alongside our mixed-signal MCU/breadboard co-simulation. Every item below is validated directly against `ngspice` (`src/ngspice.js`) on the same netlist bytes without per-circuit tolerance tuning.

- **SPICE-AC-COMPLEX — Native complex sparse LU for small-signal AC (`src/sparse.js`, `src/ac.js`):** Replace the `2n×2n` real-equivalent bordered matrix in `src/ac.js` with a native complex Gilbert–Peierls sparse LU solver (`ComplexSparseLU`, separate `Float64Array` real/imag arrays, symbolic/numeric split with factor reuse across swept frequencies) supporting `dec`, `oct`, and `lin` sweeps.
  *Done when:* AC Bode plots match `ngspice` within 0.1% magnitude / 0.1° phase across RC/RLC/BJT/MOSFET fixtures and 50-stage RC AC sweeps run ≥2× faster than the `2n×2n` bordered solver.
- **SPICE-TRAN-TRAP — Trapezoidal integration & adaptive timestep transient (`src/mna.js`):** Add selectable trapezoidal integration (`integrationMethod: 'trapezoidal' | 'euler'`, with backward-Euler startup/breakpoint damping to avoid trapezoidal ringing) and local-truncation-error (LTE) adaptive timestep control with automatic step rejection and breakpoint alignment on `PULSE`/`PWL` edges.
  *Done when:* high-Q RLC transient resonance matches analytic and `ngspice` oscillation frequency within 0.3% without numerical over-damping, while stiff digital/MCU circuits remain unconditionally stable.
- **SPICE-SOURCES — Linear & behavioral controlled sources (`src/mna.js`, `src/ac.js`):** Implement all four SPICE controlled sources — VCVS (`E`), VCCS (`G`), CCVS (`H`), and CCCS (`F`) — across DC operating point, DC sweep, transient, small-signal AC, and subcircuit expansion.
  *Done when:* op-amp macromodels, current mirrors, and instrumentation-amp fixtures built from `E`/`G`/`H`/`F` match `ngspice` DC, transient, and AC outputs within 1e-4 relative error.
- **SPICE-PARASITICS — Passive parasitic expansion (`src/mna.js`, `src/ac.js`):** Support optional first-class passive parasitics on capacitors (`esr`, `esl`, `rleak`) and inductors (`dcr`, `rcore`, `cp` winding capacitance) expanded cleanly into MNA nodes for both AC and transient analyses.
  *Done when:* self-resonant frequency (SRF) impedance curves of real electrolytic/ceramic caps and power inductors match `ngspice` explicit-network equivalents within 0.2%.
- **SPICE-VDMOS — Power MOSFET (`VDMOS`) model with intrinsic body diode (`src/mna.js`, `src/ac.js`):** Implement the `ngspice`-compatible `vdmos` (`nchan`/`pchan`) power MOSFET model (triode/saturation channel, nonlinear `Cgd`/`Cgs`/`Cds` charge/capacitance, and intrinsic anti-parallel body diode).
  *Done when:* buck converter, H-bridge inductive switching, and reverse-conduction body-diode fixtures match `ngspice` `vdmos` DC I–V and transient switching waveforms within 1%.
- **SPICE-BSIM3 — BSIM3v3 (`LEVEL=49`) compact MOSFET model (`src/mos-bsim3.js`, `src/mna.js`, `src/ac.js`):** Implement clean-room BSIM3v3 (`LEVEL=49`) NMOS/PMOS evaluation (threshold voltage roll-off, DIBL, velocity saturation, channel-length modulation, mobility degradation, subthreshold conduction, and small-signal `gm`/`gds`/`gmb` derivatives for AC).
  *Done when:* standard BSIM3v3 inverter, differential pair, and cascode current-mirror test decks match `ngspice` DC transfer curves and AC gain/bandwidth within 1%.
- **SPICE-BATCH-MOS — Structure-of-arrays (SoA) batch MOSFET evaluation (`src/mna.js`):** Group identical-model MOSFETs into contiguous typed-array batches evaluated in a single monomorphic loop with direct `CooMatrix` slot writes, eliminating per-device object dispatch in large CMOS/analog IC netlists.
  *Done when:* 10-stage CMOS inverter chain and 11-stage ring oscillator benchmarks show ≥2× throughput improvement with bit-identical results against scalar stamping.
- **SPICE-DECK-PARSER — Full SPICE3 netlist parser, subcircuits & libraries (`src/spice-parser.js`):** Add a zero-dependency SPICE3 netlist parser and programmatic `Circuit` builder supporting `.op`, `.dc`, `.tran`, `.ac`, `.model`, `.subckt`/`.ends` (nested + parameterized `X` instantiation), `.param` expressions with SI suffixes, `.include`, and `.lib`/`.endl` process-corner selection via a platform-agnostic async `IncludeResolver` callback (works in browser, Node, and sandboxed environments).
  *Done when:* multi-file vendor `.subckt` + `.lib` op-amp and MOSFET decks parse, flatten, and simulate identically to `ngspice` in both Node and browser tests.
- **SPICE-DIAG-STREAM — Typed SPICE diagnostics, streaming simulation & `.measure` (`src/preflight.js`, `src/rcontrol.js`, `src/spice-sim.js`):** Unify typed error & diagnostic classes (`FLOATING_NODE`, `NO_DC_PATH_TO_GROUND`, `VOLTAGE_SOURCE_LOOP`, `ConvergenceError`, `SingularMatrixError`, `ParseError`, `CycleError`) with element/node IDs, add an `AsyncIterableIterator` `simulateStream()` API for incremental progress/cancellation, and support SPICE `.measure` queries (rise/fall/delay/avg/rms/min/max/bandwidth) directly over JSON-RPC and MCP.
  *Done when:* invalid decks return structured machine-actionable diagnostics without crashing, streaming runs yield progressive chunks, and `.measure` results match `ngspice` within 0.5%.
- **SPICE-PARITY-100 — Public 100-circuit `ngspice` parity benchmark & SHA-256 report (`benchmarks/spice-parity.mjs`, `benchmarks/AGGREGATE_PARITY.md`):** Build a reproducible 100-circuit benchmark suite (resistor/RC/RLC ladders, diodes, BJT amps, Level-1/VDMOS/BSIM3 CMOS, ring oscillators, op-amp macromodels, controlled sources, subcircuits, AC filters) running the exact same netlist bytes through `cw-board` and `ngspice` with published pass/fail/unsupported counts and SHA-256 input receipts.
  *Done when:* `npm run bench:spice-parity` regenerates `benchmarks/AGGREGATE_PARITY.md` deterministically in CI with ≥95/100 circuits passing within strict relative/absolute tolerances.

## Next wave: Advanced Analog Analyses, Tolerance/FMEA, Solver Rescue & EDA Importers

- **SPICE-NOISE-PZ-STAB — Small-signal noise, pole/zero, sensitivity, harmonic distortion & loop stability:** Implement `.noise` (spectral density, per-part contribution, band-integrated RMS), `.pz` (s-plane poles/zeros with $f_0, Q$), `.tf` / `.sens`, `.four` / THD+N sweeps, and non-invasive loop-gain stability analysis (Middlebrook/Tian injection reporting crossover frequency, phase margin, and gain margin without breaking the feedback loop).
  *Implemented (2026-12-19):* `src/spice-parser.js` accepts `.noise V(out[,ref]) source (dec|oct|lin) n fstart fstop`, `.pz in+ in- out+ out- vol|cur pol|zer|pz`, `.tf outvar insrc`, `.sens outvar [dc]`, `.four freq out...`, and `.stb`/`.loopgain`/`.stability` loop-gain directives (plus `SpiceCircuit` builder methods); `src/ac.js` adds noise transfer solves with per-part `psd` contributions, `src/pz.js` extracts dense complex pole/zero roots from the linearized `G + sC` pencil, and `src/spice-sim.js` exposes `result.noise` (spectra, totals, contributions), `result.pz` (roots with `frequencyHz`/`q`), `result.tf` (transfer function plus input/output impedance), `result.sens` (DC sensitivities), `result.four` (per-output harmonics, THD and THD+N over the last transient period) and `result.stability`/`result.loopGain` (non-invasive Tian/Middlebrook loop gain with crossover frequency, phase margin and gain margin). `src/stability.js` holds the browser-safe harmonic-distortion and loop-gain solvers; `test/spice-noise-pz.test.mjs` checks noise/PZ parity and `test/spice-stability-tf-four.test.mjs` checks `.tf`/`.sens`/`.four` parity against `ngspice` within 1% plus analytic RC/VCVS/op-amp/multi-pole stability fixtures.
  *Done when:* reference RC/op-amp/BJT fixtures match `ngspice` `.noise`, `.pz`, `.tf`, `.four`, and closed-loop stability margins within 1%.
- **SPICE-MC-FMEA — Seeded Monte Carlo, worst-case tolerance, corners, FMEA & derating:** Add deterministic seeded Monte Carlo and worst-case tolerance sweeps (passives + datasheet parameters) with yield/sensitivity against `.measure` limits, temperature $\times$ supply corner matrices, automated single-fault open/short FMEA, and per-part voltage/current/power derating tables.
  *Implemented (2026-12-19):* `src/spice-mc-fmea.js` (exported via `src/index.js` and `./spice-mc-fmea`) provides `runMonteCarlo` with a deterministic seeded PRNG, `runWorstCase`, `runTemperatureSupplyCorners`, `runFmea` open/short fault injection, `runDerating` V/I/P stress tables, and `runSpiceMcFmea`. `simulateSpice` applies `.options temp` to board operating points and transients, and `.measure op` works in `evaluateMeasures`. `test/spice-mc-fmea.test.mjs` covers bit-identical seeded runs, model-parameter extremes, temperature/supply matrices, FMEA fault detection, and overstress/derating flags.
  *Done when:* a seeded tolerance/corner/FMEA fixture reproduces bit-identically across runs and flags over-stressed components accurately.
- **SPICE-RESCUE-BUDGET — Convergence rescue ladder, ringing guard, state-preserving live edits & budgets:** Add an ordered convergence fallback (`voltage limiting` → `gmin/source stepping` → `Gear-2` → `step reduction`) reporting which rescue succeeded, a local Gear-2 guard against trapezoidal ringing, an explainable auto-`tmax` estimator, state-preserving live edits (retaining $V_C, I_L$ across parameter changes), and pre-run RAM/timeout guards with decimated min/max envelope capture for non-probed nets.
  *Implemented (2026-12-19):* `solveMNA`, `runAdaptiveTransient`, and `BoardImpl` implement variable-step Gear-2/BDF2 companions for C/L and internal capacitances plus the ordered `rescue` metadata ladder (`RESCUE_RUNG_ORDER`); `transientAnalysisStatus().rescue` reports rung, attempted stages, counts and events. The interactive-v2 floor ringing guard tries Gear-2 before damped BE restart, trap Newton failures try Gear-2 before step reduction, and `estimateAutoTmax`/`estimateTransientTmax` explain profile, RC/RL, LC-resonance and source-feature bounds. `setPartParam`/analog `setControl` preserve $V_C, I_L$ via constrained instant solves; pre-run guards (`checkTransientBudget`, `setTransientBudget`, SPICE `maxPoints`/`maxMemoryBytes`/`timeoutMs`) refuse before work; board and SPICE transients expose bounded decimated min/max envelopes for non-probed nets. `test/spice-rescue-budget.test.mjs` covers each feature.
  *Done when:* stiff switching and balanced-oscillator fixtures converge with reported rescue metadata and live slider edits preserve reactive energy without spurious reset spikes.
- **SPICE-PHYSICS-EXT — Datasheet curves, coupled electro-thermal nodes, protective devices & `.subckt` namespacing:** Support piecewise-linear datasheet curves ($C(V_{DC})$, $L(I)$ saturation, $V(\text{SoC})$), coupled electro-thermal junction temperature nodes ($T_j$ via $R_{th}, C_{th}$), multi-winding gapped transformers, $I^2t$ fuses/PPTCs with reset/replace state, non-destructive Open/Short part bypass, voltage-annotated power-rail flags as shared DC sources, and per-library `.subckt` namespacing.
  *Implemented (2026-12-19):* `src/spice-physics-ext.js` (exported via `src/index.js` and `./spice-physics-ext`) provides `evalPwlCurve`, `evalCapDCBias`, `evalInductorSaturation`, `evalBatterySocVoltage`, `stepJunctionThermal` (exact exponential & trapezoidal RC update with over-temp/runaway detection), `createI2tFuse` / `createPptcBreaker`, `applyPartBypass` / `restorePartBypass` / `applyPartBypassToNetlist`, `parseRailVoltage` / `synthesizeRailSources`, `namespaceLibrarySubckts` / `namespaceLibrarySubcktsWithMap`, and `computeGappedTransformer`, plus integration hooks in `src/spice-parser.js` (`namespaceLibraries`) and `src/spice-sim.js` (`bypass`, `railFlags`). `test/spice-physics-ext.test.mjs` verifies all features.
  *Done when:* MLCC DC-bias rolloff, saturating inductor, thermal runaway, and $I^2t$ fuse-trip fixtures pass analytic/reference tests and cross-library `.subckt` collisions are prevented.
- **SPICE-DIAG-BLAME — Actionable solver/preflight diagnostics with culprit blame:** Upgrade `src/preflight.js` and solver error objects to `{severity, code, message, fix, parts[], coords[], time}`, adding pin-role floating-input detection, `E_NEWTON`/`E_NUMERIC` culprit device+pin attribution, inconsistent source timing (`W_PARAM`), and typo-similar net label warnings.
  *Done when:* faulted netlists and non-convergent circuits emit machine-actionable diagnostics naming the offending part/pin and a concrete fix.
- **EDA-IMPORTERS — Direct schematic import with per-part audit reports:** Add importers for KiCad (`.kicad_sch`), standard SPICE schematic files (`.asc`/`.asy`), and EasyEDA Pro emitting a structured per-part report (`matched` / `approximated` / `unsupported`) alongside the imported netlist.
  *Done when:* representative multi-part schematics import cleanly into `cw-board` netlists with deterministic audit reports and zero silent part drops.


