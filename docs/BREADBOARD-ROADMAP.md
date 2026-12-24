# Breadboard machines and experiments in cw-board

Planned on 17 December 2026. All items are open. This page scopes engine work for the
[CrispWright breadboard roadmap](https://github.com/CrispStrobe/crispwright/blob/main/docs/BREADBOARD-ROADMAP.md).
The [circuit editor](https://github.com/CrispStrobe/cw-circuit-ui/blob/master/docs/BREADBOARD-ROADMAP.md)
owns placement and wiring interactions.
[bw-parts](https://github.com/CrispStrobe/cw-parts/blob/main/docs/BREADBOARD-ROADMAP.md)
owns pin geometry. Here the deliverable is an executable model, an observable result and a
test that can distinguish wrong wiring from correct wiring.

P0 starts with the TTL stack, W65C02 music and Z80 text fixtures. P1 extends their
buses and reusable peripherals. P2 and P3 introduce larger systems. P4 covers advanced
designs and feasibility studies. The wired 386DX work continues in parallel.
Dependencies apply to individual tasks. Existing
extraction and simulation paths can run the first fixtures before shared infrastructure is
complete.

## BB-BASE · Shared engine contracts

- [ ] **ENG-01 · P0 · Address selection.** Share a decoder representation across
  [6502](../src/m6502-extract.js), [Z80](../src/z80-extract.js) and
  [8086](../src/i8086-extract.js) behind their current APIs. Record address space, mask,
  register mapping, read/write qualifier, byte lanes and source nets.
  **Done when** each legacy fixture retains its intended map and a sweep agrees with
  runtime lookup for every byte of one 64 KiB map and every read and write of one 256-port
  map. Report conflicting chips, floating selects, uncovered vectors and unsupported glue
  with a witness address or pin.

- [ ] **ENG-02 · P1 · Modules and connectors.** Give nested circuit instances stable
  names, ordered pins, widths, directions, polarity, supply references and a reversible
  path from flattened nets to sockets.
  **Done when** two instances have independent state, the flattened and direct fixtures
  produce identical traces, and swapped lanes, a missing enable and a width mismatch
  change the result or identify the offending connector.

- [ ] **ENG-03 · P2 · Multiple processors.** Schedule two clocks, link events and shared
  bus ownership on one simulation timeline. Bound work per slice, define simultaneous
  event ordering and expose wait reasons.
  **Done when** two unequal clocks complete a bidirectional handshake with identical
  ordered events across three slice sizes, Stop interrupts a stalled transfer, disconnect
  prevents receipt and reset removes pending traffic. Refuse snapshots unless both peers
  and queues are covered.

- [x] **ENG-04 · P1 · Signal capture.** Reuse the audio mixer and video surfaces.
  Distinguish chip-rendered frames and samples from decoded sync, pixel and analogue
  output signals. Report source, simulation timestamps, sample rate and gaps.
  **Done when** a known tone and raster reproduce expected period, active pixels and frame
  bounds across slice sizes, loss of sync invalidates the frame and a disconnected channel
  cannot replay stale output. Implemented in `src/signal-capture.js`: `SignalCapture` and
  `captureAudioBus` record timestamped audio chunks and frame metadata with source,
  rendering class, gaps and active bounds; `test/signal-capture.test.mjs` proves a 440 Hz
  tone and MC6845 raster across 5/10/20 ms slices, sync-loss invalidation, disconnect
  silence/no-frame, and refusal of register-rendered captures for wire-level measurement.

- [x] **ENG-05 · P1 pilot ✅ · P4 expansion open · Faster digital execution.** Reuse the [execution policy](EXECUTION-POLICY-AND-OPTIMIZATION.md), event-driven updates and staged memory
  writes. Keep electrical solving, logical netlist simulation and accelerated logical
  execution separately selectable.
  **Done when** a declared supported subset matches the reference digital run at every
  observed edge, write, wait, fault and halt for stack and video fixtures. Compare
  electrical thresholds only on valid settled samples. Reject unsupported timing, floating
  inputs and conflicting drives explicitly. Report throughput, memory and Stop latency
  against the same workload. P1 pilot implemented: `scripts/lib/breadboard-execution-parity.mjs`
  and `test/execution-parity.test.mjs` compare W65C02 VIA-stack WAI fast-forward,
  W65C02+TMS9918 raster VBLANK fast-forward and the Harris 80C286 interrupt workload
  (compiled/scheduled/packed/drive-layout/staged-write-journal backend) against explicit
  reference stepping with exact ordered events/writes/waits, final state/frame digest and
  fault parity (missing READY `FLOATING`, conflicting-drive `CONTENTION`); `nextWake`
  veto and compiled-backend opt-in refuse unverified acceleration; the measured receipt is
  [BREADBOARD-EXECUTION-PARITY.md](BREADBOARD-EXECUTION-PARITY.md). P4 expansion remains
  open.

## BB-TTL · Continue the wired computer ladder

- [x] **ENG-06 · P0 · pc115 stack.** Use the [c14 and c15 fixtures](https://github.com/CrispStrobe/cw-circuit-ui/blob/master/docs/LADDERS.md) and
  existing [SAP-1 parts](../src/devices/sap1-chips.js). Preserve 74LS193 pin names for
  PART-02 and UI-01. Idle both clocks high. Invert 74LS189 outputs and decrement before
  the POP read.
  **Done when** clocked PUSH and POP return two distinct values in reverse order, the
  pointer and memory change on the specified edges, reset and four-bit wrap match c14, and
  disabling one count or write strobe fails the trace.

- [x] **ENG-07 · P0 · pc116 CALL and RET.** After ENG-06, replay c15 control words and
  extend the fixture to nested calls. Place the return PC on the wired stack and load the
  target.
  **Done when** two nested calls return to the exact following instructions with the
  original stack depth, stepping and continuous execution agree, and a damaged microcode
  bit breaks the return. Preserve pc117 and pc118 observations.
  Implemented in `test/eng-07-call-ret.test.mjs`: a wired 4-bit microcoded
  machine with two read-only 28C256 control ROMs replays the C15 fetch/CALL/RET
  control words (with the spare `la` bit driving the stack RAM write strobe),
  74LS161 PC, 74LS173 MAR/IR, 74LS189 stack RAM and 74LS193 stack pointer.
  Nested CALL 5 / CALL 9 / RET / RET returns to PC 1 after visiting 5, 9 and 6
  with stack depth 0 -> 15 -> 14 -> 15 -> 0; manual stepping and a 1 kHz
  function-generator clock agree at every instruction boundary; clearing RET
  T4's `spu` microcode bit returns to the wrong address and leaves stack depth
  unrestored. Existing pc117/pc118 circuit fixtures were left unchanged.

- [x] **ENG-08 · P1 · Flags and memory.** Extend the existing flag and conditional jump
  examples through carry, zero, sign and overflow. Grow the address path to 256 bytes,
  then to 16 bits with external SRAM banks.
  **Done when** arithmetic boundary vectors drive both branch outcomes, writes across page
  and bank boundaries read back independently, and an open high address line exposes
  aliasing or a named fault.
  Implemented in `test/eng-08-flags-memory.test.mjs`: two 74HC283 adders with 74HC86
  B-inversion build the 8-bit ALU, 74HC688 detects zero, gate logic derives sign and
  overflow, and a 74LS157 flag mux drives a 74LS161 branch/fall-through PC. Boundary
  vectors cover carry, zero, sign, overflow and subtraction; every condition takes and
  falls through. A 62256 SRAM fixture verifies a 256-byte address path, then a second
  62256 bank selected by A15 via 74HC138 verifies independent writes across page and
  bank boundaries; an open A15 is witnessed as a named bank-1-to-bank-0 alias.

- [ ] **ENG-09 · P2 · Interrupts and peripherals.** After ENG-07 and ENG-08, expose
  decoded I/O, interrupt entry, masking, acknowledge and return.
  **Done when** a timer service writes a visible pixel and a sound register, resumes the
  interrupted instruction stream with saved state restored, and a cut interrupt line
  prevents service.
  Implemented in `test/eng-09-interrupt-io.test.mjs`: a wired 4-bit microcoded machine
  has a one-shot 74LS161 timer, 74HC74 pending/software-mask latches, 74HC138-decoded
  I/O to a pixel LED and sound register, interrupt entry saving PC/ACC and vectoring to
  PC 12, acknowledge clearing pending, and RETI restoring PC/ACC. Masking is observed
  while the timer is pending; an open IRQ line prevents service while the controller
  output remains high.

- [ ] **ENG-10 · P2 · Toolchain and debugger interface.** Supply the instruction encoding,
  microstep boundaries and memory and port trace for the host assembler, debugger and
  later compiler.
  **Done when** hand-encoded and assembled programs agree on stack and branch traces, a
  breakpoint stops before a store, inspection leaves state unchanged and a hand-coded
  subroutine respects the calling convention. Reuse that trace for TTL-07 when the
  compiler is ready.
  Implemented in `src/ttl-toolchain.js` and `test/eng-10-toolchain-debug.test.mjs`:
  high-nibble opcode/low-nibble operand encoding, label-aware assembler, explicit
  T1–T6 microsteps, JSON-compatible microstep/memory/stack/port/branch traces,
  breakpoint-before-store debugging, copy-only inspection, and a CALL/RET calling
  convention (SP restored, ACC carries the return value) with an exported
  `ttl.micro-trace.v1` schema for TTL-07.

## BB-MUSIC · W65C02 tracker

- [x] **ENG-11 · P0 · Combined sound, display and keyboard.** Extend the [AY decode tests](../test/m6502-extract-ay.test.mjs) with an original reset ROM. Select AY-3-8912
  at `$4000/$4001`, TMS9918 at `$6000/$6001` and VIA at `$7000`.
  **Done when** the reference 1 MHz fixture yields VIA output `$55`, 13 lit glyph pixels
  and nonconstant PCM after 11,000 steps. A second fixture scans keys through the VIA,
  changes a sequencer row and changes the tone period. Moving MODE to A1 must identify the
  expected A0 connection. Test invalid BDIR during reads. Record the current VDP
  address-select approximation separately from phase-qualified strobes.

## BB-Z80 · Text computer and modular backplane

- [x] **ENG-12 · P0 · MC6845 text terminal.** Extend the Searle-style bench with the CRTC
  at `$00/$01`, shared RAM at `$F000`, a licensed or original character set and PS/2
  capture through the input buffer.
  **Done when** guest output produces 40 columns, a 320 × 200 frame and a recognizable
  `$41` glyph. A key reaches RAM and the screen. A redistributable BASIC fixture evaluates
  an expression through that path. Removing CRTC select fails by pin name. State the
  shared-RAM rendering approximation.

- [ ] **ENG-13 · P1 · RC2014-style cards.** After ENG-01 and ENG-02, compose clock, CPU,
  RAM, ROM, MC6850 and swappable input and output cards. Preserve direction-specific
  sharing by 74HC244 and 74HC374.
  **Done when** serial echo and switch-to-LED transfer work in two card orders,
  overlapping output enables are refused and removing the input card changes the guest
  read.
  Implemented in `src/rc2014-cards.js` and `test/eng-13-rc2014-cards.test.mjs`:
  card-order-independent composition of clock, Z80, ROM, RAM, MC6850 and the
  shared $00-$7F direction-aware 74HC244 input / 74HC374 output pair; serial
  echo and switch-to-LED transfer pass in both orders; duplicate output latches
  are refused as port-space contention; omitting the input card changes the
  guest read from the DIP byte to the floated $FF bus.

- [x] **ENG-14 · P1 · Video port decode.** Extend extraction to the TMS9918 already
  supported by [Z80Machine](../src/z80-machine.js). After ENG-01, carry the complete
  select mask into runtime dispatch. The existing extractor reports mirror ranges while
  the machine installs only the base register pair for the ACIA.
  **Done when** the old ACIA select covering `$80–$FF` conflicts at `$98`, connecting
  active-low CS2 to A4 releases `$98/$99` while preserving `$80/$81`, and guest I/O writes
  `$5A` to VRAM through the edited circuit. Check every alias in the mask. Keep legacy
  fixed-port configurations stable.

- [ ] **ENG-15 · P1–P3 · Timer, sound and storage cards.** After ENG-13, expose the
  existing CTC and its interrupt vector, add a standalone AY port decoder and qualify an
  SD or CF path with ENG-33.
  **Done when** timer ticks change the sound sequence, a read restores the saved sequence
  after reset and removing each card breaks its own observation. Share bank and full
  16-bit I/O work with
  [SHEN-0/1](../ROADMAP.md#bill-shen-standalone-machines--independent-compatibility--2026-11-29).
  Keep Z80ALL boot qualification separate.
  Implemented in `src/z80-machine.js` / `test/eng-15-timer-sound-storage.test.mjs`:
  the existing Z8430 CTC interrupt vector is exposed on the port bus, standalone
  AY-3-8912 select/data `psg8912` and 8-bit CompactFlash `cf8` port cards are
  supported, timer-driven ISR writes change the AY tone sequence, a CF sector
  read restores saved AY state in a fresh machine, and omitting each card breaks
  its own observation. Shared banked and 16-bit I/O work stays with SHEN-0/1 and
  Z80ALL boot qualification remains separate.

## BB-VIDEO · Build video from signals

- [x] **ENG-16 · P1 · Scanned displays.** With ENG-04, progress from an 8 × 8 matrix
  through glyph ROM, MC6845 scan addressing and tile lookup.
  **Done when** each matrix column is active for one eighth of a full scan, one changed
  glyph row alters the expected pixels in every referencing cell, a tile change affects
  one cell and a reversed row select produces a distinguishable frame.

- [x] **ENG-17 · P2 · Discrete VGA.** Use counters, decode gates, blanking and an
  observable pixel stream.
  **Done when** a documented timing profile matches its line, porch, pulse and frame
  counts over two frames, an invalid divider loses lock and the monitor changes when a
  colour bit is removed. Implemented in `src/discrete-vga.js`: `VGA_PROFILE` documents
  640×480@60 with 25.175 MHz pixel clock (800×525 pixels, negative sync, 0.7 V 3-3-2
  resistor DAC), `DiscreteVGA` counts pixels and reads a 28C256 picture EEPROM in 8×8
  blocks, and `VgaMonitor` observes only RGB/sync wires. `test/vid04-discrete-vga.test.mjs`
  checks line/porch/pulse/frame counts over two frames, locks after two clean frames with
  exact colour bars and measured 31.78 µs / 16.683 ms periods, loses lock on missing or
  wrong sync and relocks after two clean frames, refuses an invalid 816-pixel divider,
  sees the picture change when a DAC colour bit is removed, and keeps `SimpleVGA`
  independent.

- [x] **ENG-18 · P4 · Shared framebuffer, sprites and blitter.** After ENG-05 and ENG-17,
  arbitrate scanout, CPU and 2D copy accesses.
  **Done when** simultaneous requests yield a deterministic grant and wait trace, sprite
  priority and collision pass overlapping fixtures, and clipped and overlapping rectangle
  copies match an independent pixel reference. Complete: `src/sram-vga.js` provides the
  512Kx8 writable pixel SRAM and `VgaBusArbiter` (scanout owns visible cycles, CPU wins the
  first blanking cycle, 2D engine follows, ownership transitions and waits are traced,
  conflicting scanout/CPU enables are refused by `VgaPictureSram`); `test/vid05-sram-vga.test.mjs`
  proves the overlap grant/wait trace, one changed scanned pixel, guard-address CPU access
  and conflict detection. `src/sprite-vga.js` adds coordinate comparators for 32 clipped
  sprites, priority-wire selection, transparency, composed RGB output and per-frame
  collision state; `test/vid06-sprite-vga.test.mjs` checks moving/overlapping/clipped
  sprites against independent frames and priority-wire changes. `src/vga-2d.js` adds
  `Vga2DEngine` with busy/done completion signals, snapshot-semantics overlap blits,
  clipped fills, eight-octant Bresenham lines and bus-arbitrated requests;
  `test/vid07-vga-2d.test.mjs` checks all operations against independent pixel arrays,
  scanout/CPU/2D ownership/wait trace, and unchanged SRAM guard bytes.

## BB-PC · Wired x86

- [x] **ENG-19 · P2 · 8088 control card.** Extend the existing Tier A fixture with
  extracted 8255, PIT and PIC paths.
  **Done when** a guest reads switches, toggles LEDs from a timer ISR, acknowledges the
  PIC and resumes, while masking or cutting IRQ suppresses toggles. Record logical I/O and
  ALE-latched bus timing independently. Implemented in
  `test/eng-19-8088-control-card.test.mjs`: extracts the decoded PPI/PIT/PIC windows and
  PIT OUT0 -> PIC IR0 wire, runs an assembled guest reading PPI switches, servicing a
  timer ISR that toggles an LED, acknowledges with EOI and resumes, suppresses toggles
  when IRQ0 is masked or the wire is cut, and compares the logical I/O hook with the
  independent 8088 bus trace.

- [x] **ENG-20 · P2 · Sampling card.** After ENG-01, connect the existing ADC0809 and
  DAC0832 register models to drawn selects and solved board voltages.
  **Done when** two channels produce distinct codes, end-of-conversion changes at the
  modeled deadline, staged DAC data waits for transfer and an analogue loopback matches
  the stated quantization tolerance. Disconnect the reference or transfer line as
  controls. Implemented in `test/eng-20-sampling-card.test.mjs` with
  `src/i8086-extract.js` selecting drawn ADC0809/DAC0832 cards (including the XFER
  connection), `src/i8086-adapter.js` feeding solved board channel/reference voltages,
  and `src/devices/retro-dips.js` pin surfaces for the two converters. BoardImpl
  solves the divider/reference/loopback nets; a cut reference collapses the two
  codes and a cut XFER line leaves staged DAC data waiting.

- [x] **ENG-21 · P2 · Offline Ethernet.** After ENG-03, expose an extracted NE2000 card on
  each of two PCs using the existing [LAN](../src/net/lan.js).
  **Done when** guest code exchanges a known frame and reply through the receive rings, a
  disconnected link prevents delivery and an overlapping port window names both devices.
  Run entirely offline. Implemented in `test/eng-21-offline-ethernet.test.mjs`:
  `src/i8086-extract.js` selects a drawn 74HC138-decoded NE2000 at 0320h-033Fh with
  A0-A4 checks, two extracted PCs join `Lan` and run assembled guests that initialise the
  card, send a known frame, consume the receive ring via remote DMA and reply, a
  detached card receives nothing, and a duplicated select reports both eth0 and eth1 at
  port 0320h.

- [x] **ENG-22 · Parallel · 386DX.** Continue
  [W386-08–12](https://github.com/CrispStrobe/crispwright/blob/main/docs/TARGET-EMULATOR-PERFORMANCE.md#wired-386dx-breadboard).
  Preserve SRAM, POST and COM1 controls.
  **Done when** separate milestone tests cover PIC/PIT access, interrupt acknowledge, ISA,
  DMA grants, locked and pipelined transfers, then DOS and protected mode on the edited
  board. Compare accelerated and clock-stepped memory, waits, ordered transfers and
  faults. Keep Tiny386 and ao486 under W386-13/14. Implemented in
  [`src/experimental/i80386dx-circuit.js`](I80386DX-CIRCUIT.md) and
  `test/eng-22-386dx-board.test.mjs`: each milestone runs on a drawn board with seated
  chips and shuffled wires, and compares accelerated with clock-stepped runs. The DOS
  milestone needs a FreeDOS image. The Circuit Editor does not use it yet.

## BB-CPU · Additional processor families

- [ ] **ENG-23 · P2 · MC68000.** Extend the [serial bench](../src/m68k-machine.js) under
  the [existing SBC plan](https://github.com/CrispStrobe/crispwright/blob/main/notes/product-milestones.md).
  **Done when** a 24-bit map boots from reset vectors, paired byte banks respect UDS/LDS,
  MC6850 echo and debug stepping work, and a wrong lane or odd word access yields the
  expected fault or missing byte.

- [x] **ENG-24 · P2 · CDP1802 ELF.** Model LOAD, RUN, DMA input, EF switches and Q.
  **Done when** front-panel deposits advance R0 once per accepted byte, the deposited
  program blinks Q and stalled DMA cannot alter memory. Implemented in
  `src/cdp1802.js` (`Cdp1802Machine`) and `test/eng-24-cdp1802-elf.test.mjs`: LOAD
  deposits advance R0 per accepted byte and reject writes in RUN, a deposited
  SEQ/REQ/BR program blinks Q, EF1 steers BN1 vs SEQ, and ready DMA input stores at R0
  while a stalled DMA transfer leaves memory and R0 unchanged.
  The [RCA programming manual](https://bitsavers.trailing-edge.com/components/rca/cosmac/MPM-201A_User_Manual_for_the_CDP1802_COSMAC_Microprocessor_1976.pdf)
  supplies independent expectations for the address-byte page boundary,
  long branch byte order, subtraction and selector restoration, and INP/OUT.
  The fixture checks instruction-level state and elapsed machine cycles.
  A Circuit front panel and clock-edge replay remain open.

- [x] **ENG-25 · P3 · Apple-1-style terminal.** Reuse the 6502 and add a
  6820/6821-compatible PIA subset.
  **Done when** an original monitor accepts a strobed key and displays a memory byte, with
  independent ready, busy and lost-strobe tests. Implemented in `src/m6821.js` (`M6821`)
  wired as a `pia` chip in `src/m6502-machine.js`: the monitor ROM polls CRA7 key-ready,
  reads KBD to clear it, selects a zero-page byte and writes DSP after CRB7/CB1 display
  ready. `test/eng-25-apple1-pia.test.mjs` covers the key-to-display path, ready/IRQ
  gating, monitor busy waiting and a lost strobe before KBD acknowledgement. The same
  core is exported as the `mc6821` DIP-40 surface and extracted as a reusable `pia` chip
  by `extract6502Machine` (`test/m6502-extract-mc6821.test.mjs`).

- [x] **ENG-26 · P3 · 6809.** Add a ROM, SRAM and ACIA trainer.
  **Done when** independent indexed-address, stack and IRQ/FIRQ vectors pass, the monitor
  echoes a byte and a broken vector prevents startup. Implemented in
  `src/m6809-trainer.js` (`M6809Trainer`) as a config-driven `regions`/`chips` machine
  (the EATER6502 config shape): the preset maps ROM F000-FFFF, SRAM 0000-7FFF and an
  MC6850 ACIA at A000/A001, while shared ACIA/PIA/VIA chips from `src/bus-chips.js`
  can be relocated or attached at declared addresses. `test/eng-26-mc6809-trainer.test.mjs`
  covers X/Y/U/S indexed modes and auto-inc/dec offsets, PSHS/PULS stack layout, IRQ
  (12-byte frame) and FIRQ (3-byte frame) vector entry/RTI return, monitor echo through
  the ACIA, configured ACIA/PIA relocation, and a broken reset vector faulting before
  startup.

- [x] **ENG-27 · P3 · 8085.** Latch the multiplexed low address on ALE and qualify memory
  and I/O strobes.
  **Done when** a program writes distinct locations and a port, loss of ALE disrupts
  addressing and a selected interrupt reaches its vector. Implemented in
  `src/i8085.js` (`I8085Machine`, `Latch373`) and `test/eng-27-8085.test.mjs`: every
  cycle puts the low address byte on AD0-AD7 and latches it on ALE, memory and I/O
  writes are trace-qualified separately, a program writes 2000h/2001h and port 42h,
  cutting ALE holds the latch stale and disrupts addressing, and RST 7.5/TRAP reach
  vectors 003Ch/0024h (with maskable RST 7.5 waiting while DI).

- [ ] **ENG-28 · P3 · 65C816.** Extend the 65xx bus with bank capture and width state.
  **Done when** reset in emulation mode, native width changes, cross-bank accesses and a
  long call and return pass, while a stuck bank bit aliases two test addresses.

- [ ] **ENG-29 · P4 · Historical trainers.** Qualify an Altair-style 8080 and a 4004
  separately.
  **Done when** the former supports examine, deposit, single-step and a serial loop, and
  the latter demonstrates multiplexed nibble transfers, separate program and data spaces
  and a carry-dependent result. Require a failed strobe test for each.

- [ ] **ENG-30 · P4 · Wider machines.** Evaluate independent PDP-8, PDP-11 and 68020
  profiles.
  **Done when** each enabled profile boots an original fixture and detects a missing
  transfer strobe. Check PDP-8 indirect addressing and 12-bit IOT, PDP-11 byte and word
  MMIO with interrupt return, and 68020 dynamic bus sizing with a 68020-specific
  addressing case. Record blocked targets as open until their own tests pass.

## BB-LAB · Reusable experiment models

### Real BoardImpl circuit labs vs behavioral-only JavaScript oracles

A LAB-* task counts as a circuit lab only when its evidence runs a loadable
circuit on `BoardImpl` (real parts, netlist, pin/solver/engine state) and the
factory is exported from `src/index.js` and the package export map
(`cw-board/lab-benches`). A standalone JavaScript model is useful as an
independent reference/oracle, but it is **not** a breadboard or circuit-lab
completion and must not be cited as one.

**Real BoardImpl circuit labs** (in `src/lab-benches.js`, exported from
`src/index.js` and package subpath `./lab-benches`):

- **LAB-16** — `createLab16PacketRadioBench`: three nRF24L01+ parts on MCU SPI
  pins over `src/air.js`; verified by `test/lab16-real-nrf24.test.mjs`.
- **LAB-19** — `createLab19CompactFlashBench`: an MCU bit-banging an 8-bit
  CompactFlash card's /CS, /RD, /WE, A0-A2 and D0-D7 nets through the
  board-level `compactflash8` device model; verified by
  `test/lab19-real-compactflash.test.mjs`.
- **LAB-25** — `createLab25FirstOrderBench`: op-amp + R + C MNA leaky
  integrator with seeded feedback capacitor; verified by
  `test/lab25-real-opamp-integrator.test.mjs`.
- **LAB-26** — `createLab26HarmonicOscillatorBench`: three op-amps (two MNA
  integrators plus inverter) with R + C feedback; verified by
  `test/lab26-real-opamp-oscillator.test.mjs`.
- **LAB-28** — `createLab28MotorSpeedBench`: `dc_motor_encoder` driven by an
  `h_bridge` from MCU PWM/direction pins, with physical feedback switches and
  quadrature decoding; verified by `test/lab28-real-motor-speed.test.mjs`.
- **LAB-29** — `createLab29PidThermalBench`: `PidController` + `ThermalPlant`
  closed through a BoardImpl TMP36 sensor and controlled heater resistor;
  verified by `test/lab29-real-pid-thermal.test.mjs`.
- **LAB-30** — `createLab30PlcBench`: two physical input switches, two relays
  and three LEDs with scan phases (sample/execute/update) and coil drives;
  verified by `test/lab30-real-plc-relay.test.mjs`.
- **LAB-31** — `createLab31CncStepperBench`: two bipolar `stepper` motors
  driven by `h_bridge` channels on MCU pins with four physical limit switches;
  verified by `test/lab31-real-stepper-cnc.test.mjs`.
- **LAB-32** — `createLab32LineFollowerBench`: `lm393` comparators + `74hc32`
  OR gates + `h_bridge` + two `dc_motor` parts with no MCU; verified by
  `test/lab32-real-line-follower.test.mjs`.

`test/lab-real-board-gate.test.mjs` locks these factories to exported
`BoardImpl` benches with loadable circuit JSON and named hardware kinds.

**Behavioral-only JavaScript oracles** (not circuit labs; keep as references
while circuit integration remains open):

- LAB-16 `src/packet-radio.js` (`test/lab16-packet-radio.test.mjs`) — CRC and
  endpoint oracle, not the nRF24/air bench.
- LAB-19 `src/compactflash.js` (`test/lab19-compactflash.test.mjs`) — port
  protocol/removable-media oracle, shared with the real board model.
- LAB-22 `src/rpn-calculator.js`, LAB-23 `src/floating-calculator.js`,
  LAB-24 `src/mechanical-calculator.js` — calculator oracles only.
- LAB-25 `src/differential-solver.js`, LAB-26 `src/harmonic-oscillator.js`,
  LAB-27 `src/ballistic-trajectory.js` — ODE/trajectory oracles; LAB-27 has no
  BoardImpl bench yet.
- LAB-28 `src/motor-speed-regulator.js`, LAB-29 `src/pid-controller.js`,
  LAB-30 `src/plc-controller.js`, LAB-31 `src/cnc-motion-controller.js`,
  LAB-32 `src/line-follower.js` — control/mechanics oracles and independent
  references for the real benches listed above.

- [x] **ENG-31 · P1 · EEPROM programmer.** Reuse [28C256 edge commits](../src/devices/bus-memory.js) and expose a verified image for another socket.
  **Done when** a wired writer programs and reads back a pattern, the exported bytes boot
  a second fixture and write protection, stuck WE and an address swap between programming
  and verification each reveal a mismatch. Declare any approximation of programming delay.
  Implemented in `test/eng-31-eeprom-programmer.test.mjs`: the wired rig commits on the
  write trailing edge, programs/reads back a pattern, exports the verified image to boot a
  second W65C02 fixture, and shows read-only protection, stuck-high /WE and address swaps
  in either programming/verification direction as mismatches. The 28C256 model and test
  declare the approximation: no millisecond write cycle, /DATA polling or toggle-bit busy
  delay is modelled.

- [ ] **ENG-32 · P2 · Links.** After ENG-03, connect serial, optical, FSK, parallel
  handshake and packet bridges.
  **Done when** each transports a known payload with bounded timing, loss or corruption is
  visible and a disconnected receiver cannot obtain bytes by a host shortcut. Parallel
  request/acknowledge and bit-timed serial terminal stages implemented:
  `test/lab15-parallel-handshake.test.mjs` wires a 74HC374 output latch with a gated
  request/non-acknowledge capture clock (74HC04 + 74HC08), transfers all 256 byte values
  exactly once, and verifies holding ACK pending stalls capture without duplication until
  release. `src/serial-terminal.js` adds bit-timed 8N1 `SerialTerminal` endpoints (using
  the shared edge decoder with framing-error reporting) and `ByteLevelSerialBridge` with
  explicit timing/framing limits; `test/lab12-two-serial-terminals.test.mjs` exchanges bytes
  including zero both ways, proves baud mismatches report framing failures, and checks the
  byte-bridge limit labels. Optical modem stage implemented for LAB-13:
  `test/lab13-optical-modem.test.mjs` drives an active-low LED over the light path into a
  phototransistor receiver, decodes UART frames through collector threshold sampling, and
  proves blocking the beam stops reception while restoring it lets the next frame decode.
  FSK modem stage implemented for LAB-14: `src/fsk-modem.js` adds continuous-phase
  `modulateFsk`, zero-crossing `measureToneFrequency` and bandwidth-limited
  `FskReceiver`/`demodulateFsk`; `test/lab14-fsk-modem.test.mjs` traces alternating
  1200/2200 Hz symbol tones, recovers the pattern with zero errors, confirms an in-band
  150 Hz receiver offset still decodes, and shows a 400 Hz out-of-band offset reports
  measurable symbol errors rather than aliasing. LAB-16 has both a behavioral-only
  JavaScript oracle (`src/packet-radio.js` with `PacketRadioChannel`/
  `PacketRadioEndpoint`, CRC-16/CCITT, retries and duplicate suppression, tested by
  `test/lab16-packet-radio.test.mjs`) **and** a real BoardImpl circuit bench:
  `createLab16PacketRadioBench` wires three nRF24L01+ radios on MCU SPI pins over
  `src/air.js`; `test/lab16-real-nrf24.test.mjs` proves addressed delivery with
  TX_DS/RX_DR/IRQ, a non-destination address ignoring the frame, bounded
  SETUP_RETR/MAX_RT retries and recovery, and RF channel isolation. All five named link
  primitives have executable engine stages; cross-machine/UI integration remains open.

- [x] **ENG-33 · P2–P4 · Storage.** Qualify cassette pulse encoding, SPI SD, 8-bit CF and
  floppy adapters independently.
  **Done when** each saves and reopens a known payload through its exposed interface,
  reports missing or malformed media and preserves the original image on a refused write.
  Qualification fixture implemented in `test/eng-33-storage-qualification.test.mjs`:
  each adapter independently covers a round-trip saved image, malformed or missing media
  (truncated/bad-CRC cassette, absent/illegal SD, bounded/absent CF, bad geometry/empty/
  ejected/invalid-track floppy), and image-preserving refused or interrupted writes.
  SPI SD first stage implemented for LAB-18: `src/sdcard-spi.js` adds removable-card
  `eject()`/`insert()` aborting in-flight traffic without committing partial writes, and
  `test/lab18-sdcard-spi.test.mjs` reads/modifies/reopens one block through the VIA
  bit-banged SPI master, verifies neighbouring blocks and out-of-range refusal, and checks
  visible removal errors during read and write while the saved image remains intact.
  Cassette program recorder/loader stage implemented for LAB-17:
  `src/cassette-program.js` frames program bytes with magic/length/load-address/CRC-16
  and FSK audio (`encodeCassetteBytes`/`decodeCassetteBytes`, 16-bit PCM WAV
  `encodeCassetteWav`/`decodeCassetteWav`); `test/lab17-cassette-loader.test.mjs` saves
  and replays a small Z80 program, executes the recovered bytes to two memory stores,
  and rejects truncated well-formed and damaged WAV recordings with `CassetteLoadError`.
  LAB-19 `src/compactflash.js` provides the 8-bit task-file port oracle
  (`CompactFlash8`) with data/status ports, LBA registers, READ/WRITE SECTORS
  staging, bounds errors and removable-card handling, covered by
  `test/lab19-compactflash.test.mjs`. The same state machine is now exposed as
  the board-level `compactflash8` device (`src/devices/compactflash8.js`) and
  `createLab19CompactFlashBench` (`src/lab-benches.js`, exported from
  `src/index.js`/`./lab-benches`), tested by `test/lab19-real-compactflash.test.mjs`
  through physical /CS, /RD, /WE, address and data nets. Floppy adapter stage
  implemented for LAB-20:
  `test/lab20-floppy-controller.test.mjs` drives the uPD765 register window to seek/read a
  known sector, write a scratch copy and verify it after remount, and checks write
  protection, missing/ejected media and invalid-track seek/read errors with recovery.
  All four named storage adapters now have executable engine stages; cross-repo UI/link
  integration remains open.

- [ ] **ENG-34 · P2–P4 · Audio and DSP.** After ENG-04, test wavetable synthesis, drum
  timing, sampling and vocoding, then FIR, echo and pitch effects.
  **Done when** impulse, tone and envelope fixtures verify tap weights, delay, frequency,
  onset and bounded sample levels per effect. Include silence and clipping controls.

- [ ] **ENG-35 · P2–P4 · Instruments and analogue computing.** Extend existing meter and
  scope acquisition for logic, spectrum and component tests. Exercise integrators, coupled
  differential equations, oscillators and trajectories.
  **Done when** each fixture matches an independent reference at two step sizes within
  published tolerances and invalid acquisition, saturation or solver failure is reported.
  LAB-25 has a behavioral-only explicit-Euler oracle (`src/differential-solver.js`,
  `Integrator`/`FirstOrderSolver`, tested by `test/lab25-differential-solver.test.mjs`)
  **and** a real BoardImpl MNA bench: `createLab25FirstOrderBench` wires an inverting
  op-amp with RIN, RF and feedback CF; `test/lab25-real-opamp-integrator.test.mjs` compares
  the capacitor-seeded decay at one and two time constants against `exp(-t/tau)` at two
  configured step profiles, checks the input-step response and sums the virtual-ground
  node. LAB-26 has a behavioral-only symplectic-Euler oracle
  (`src/harmonic-oscillator.js`, tested by `test/lab26-harmonic-oscillator.test.mjs`)
  **and** a real BoardImpl MNA bench: `createLab26HarmonicOscillatorBench` wires three
  op-amps (two inverting integrators plus unity inverter) with R + C feedback;
  `test/lab26-real-opamp-oscillator.test.mjs` checks four cycles of position/velocity
  against the analytic oscillator, initial-velocity phase and damping changed by editing
  the real RD feedback resistor. LAB-27 remains a behavioral-only JavaScript trajectory
  oracle (`src/ballistic-trajectory.js`, tested by
  `test/lab27-ballistic-trajectory.test.mjs`); it has no BoardImpl bench yet. Instrument
  acquisition remains open.

- [ ] **ENG-36 · P2–P4 · Control systems.** Reuse shaft, motor, encoder and sensor models
  for PID, PLC scans, CNC stepping and discrete line-following and obstacle-avoidance
  circuits with LEGO mechanisms.
  **Done when** fixed inputs reproduce position, limit and stop traces, and reversing
  encoder polarity or losing a sensor is observable.
  LAB-28 has a behavioral-only JavaScript speed-regulator oracle
  (`src/motor-speed-regulator.js`, tested by
  `test/lab28-motor-speed-regulator.test.mjs`) **and** a real BoardImpl bench:
  `createLab28MotorSpeedBench` drives a `dc_motor_encoder` through an `h_bridge`
  from MCU PWM/direction pins, routes quadrature A/B through physical feedback
  switches to MCU input pins, decodes pin edges and runs the PI loop; its test
  verifies open-loop load sag, reverse encoder counting, closed-loop load
  rejection, feedback disconnection causing 100% duty overspeed, and
  reconnection recovery. LAB-29 has a behavioral-only PID oracle
  (`src/pid-controller.js`, tested by `test/lab29-pid-controller.test.mjs`) **and** a
  real BoardImpl bench: `createLab29PidThermalBench` combines `PidController` with
  `ThermalPlant`, reads a real TMP36 sensor on the board, drives a controlled heater
  resistor and feeds the measured board heater power back into the plant;
  `test/lab29-real-pid-thermal.test.mjs` records overshoot, settling, steady-state error,
  actuator saturation and recovery for two gain sets and checks the board sensor/power
  traces. LAB-30 has a behavioral-only JavaScript PLC scan oracle
  (`src/plc-controller.js`, tested by `test/lab30-plc.test.mjs`) **and** a real
  BoardImpl bench: `createLab30PlcBench` wires two physical input switches,
  two relays and three LEDs to coil drives, samples the board input nets,
  executes the latch/conflict rungs and updates the physical outputs;
  `test/lab30-real-plc-relay.test.mjs` proves latched START, STOP priority on
  a simultaneous conflict with ALARM, frozen input-image sampling and
  out-of-order phase refusals. LAB-31 has a behavioral-only Bresenham/limit oracle
  (`src/cnc-motion-controller.js`, tested by `test/lab31-cnc-motion-controller.test.mjs`)
  **and** a real BoardImpl bench: `createLab31CncStepperBench` drives two bipolar
  `stepper` parts through `h_bridge` channels on MCU pins and reads four physical
  `switch` + pull-up limit sensors; `test/lab31-real-stepper-cnc.test.mjs` verifies a
  7×3 line and reverse/negative moves from the stepper hardware step counts, and proves
  active limits block motion toward them while allowing retreat and clearing. LAB-32 has
  a behavioral-only combinational oracle (`src/line-follower.js`, tested by
  `test/lab32-line-follower.test.mjs`) **and** a real BoardImpl circuit bench:
  `createLab32LineFollowerBench` wires three sensor voltage sources into LM393
  open-collector comparators with pull-ups, a 74HC32 OR gate per bridge input, one
  h_bridge and two dc_motor parts (no MCU); `test/lab32-real-line-follower.test.mjs`
  covers all eight comparator states and OR-gate bridge truth table, centre/left/right
  differential wheel motion, lost-line braking to rest and recovery. Obstacle avoidance
  and LEGO-controller tasks remain open.

- [ ] **ENG-37 · P3–P4 · Arithmetic and unconventional CPUs.** Test BCD, RPN,
  floating-point and mechanical calculators, then relay, transistor, one-bit, bit-serial
  and stack computers.
  **Done when** each has a carry, rounding or stack reference appropriate to its
  architecture, a trace of its physical state changes and a broken contact, clock or carry
  control. BCD calculator first stage implemented for LAB-21:
  `test/lab21-bcd-calculator.test.mjs` wires four 74HC283 adders with 74HC32/74HC08
  correction and invalid-input logic, proving 09+01→10, 99+01→100 with hundreds carry,
  decimal correction flags, independent arithmetic vectors and invalid BCD detection.
  LAB-22, LAB-23 and LAB-24 remain behavioral-only JavaScript calculator oracles:
  `src/rpn-calculator.js` (stack trace/refusals, `test/lab22-rpn-calculator.test.mjs`),
  `src/floating-calculator.js` (binary16 rounding/overflow,
  `test/lab23-floating-calculator.test.mjs`) and `src/mechanical-calculator.js`
  (digit wheel/carry linkage model, `test/lab24-mechanical-calculator.test.mjs`). None
  is a BoardImpl circuit lab yet; physical circuit benches remain open. Unconventional
  computer tasks remain open.

## BB-FPGA · Compare original datapaths

- [ ] **ENG-38 · P4 · TTL graphics computer.** After ENG-05 and ENG-17, build an
  independently designed Gigatron-style datapath.
  **Done when** an original ROM produces a repeatable raster and audio sequence from
  instruction timing and a one-cycle change disturbs the expected sync.

- [ ] **ENG-39 · P4 · RV32I and HDL comparison.** After ENG-10, compare a wired teaching
  CPU and its HDL equivalent, then an RV32I datapath against the existing RISC-V
  interpreter.
  **Done when** matched programs produce the same retired PCs, writes and output traces on
  each supported pair, and an injected decode error identifies the first divergence.
  Report synthesis and physical FPGA evidence separately.

## Retrocomputer and console breadboards

Planned on 17 December 2026. All RB-ENG tasks are open. This branch of the
roadmap continues the shared ENG contracts above and uses the phase order in
[CrispWright's retrocomputer and console breadboards](https://github.com/CrispStrobe/crispwright/blob/main/docs/BREADBOARD-ROADMAP.md#retrocomputer-and-console-breadboards).
See the [circuit editor](https://github.com/CrispStrobe/cw-circuit-ui/blob/master/docs/BREADBOARD-ROADMAP.md)
and [parts catalogue](https://github.com/CrispStrobe/cw-parts/blob/main/docs/BREADBOARD-ROADMAP.md)
for companion work. These are digital simulation targets. A physical component,
an original HDL/FPGA breakout and a functional simulation have separate
qualification requirements.

### Shared engine and licensing gates

- [ ] **RB-ENG-01 · P0 · Permissive engine closure.** Inventory the dependency
  graph for a strict retro target under CrispWright's RB-LIC-01 gate, including imported pin models, C/Wasm
  compilation, generated tables, linked runtimes, tools, fixtures and assets.
  Pin revisions and record per-file/per-artifact SPDX grants and hashes. Use
  MIT, BSD-2/3, Apache-2.0, zlib or equivalent explicitly verified permissive
  grants. Document any permissive SPDX exceptions and public-domain
  dedications before adoption. Audit even dependencies with permissive
  top-level licences. Exclude GPL, LGPL, MPL, noncommercial, share-alike,
  proprietary and missing/ambiguous grants from the strict profile.
  [THIRD-PARTY.md](../THIRD-PARTY.md) already documents noncommercial and
  LGPL legacy test inputs. Keep those outside the strict test, build and
  distribution inputs and implement a reproducible permissive-only closure.
  Use original hand-encoded programs and the MIT
  [Z80](../src/z80-assemble.js) and
  [6502](../src/m6502-assemble.js) assemblers for first fixtures. Qualify
  future compilers, runtime bytes and binary generators separately. SDCC's
  GPL assembler/linker are outside the strict toolchain, regardless of the
  licence of their output.
  **Done when** automated inventory and allowlist checks of the chosen engine
  profile are green, build/test and package inputs are checked offline from
  pinned hashes, a deliberately unapproved or unknown grant fails the gate,
  and notices identify the chosen permitted inputs and origins of generated
  artifacts. Publish the exact closure and list unqualified legacy paths
  separately. Engine-only original fixtures may proceed after this gate even
  when app integration remains blocked. CrispWright RB-LIC-02 requires
  authorised permissive grants or independent replacements for inherited MPL
  `bw-parts`/`bw-circuit-ui` code used in the strict app profile before
  downstream release. Do not copy vendor ROMs, cartridge logos, graphics, fonts,
  recordings, ROM test suites or games without verified permissive grants.
  Generate independent replacements wherever provenance is unclear.

- [ ] **RB-ENG-02 · P0 · Tick-driven chip adapters.** After the first
  RB-ENG-01 audit and using ENG-01/02/03/04/05, evaluate the zlib
  [chips pin-mask models](https://github.com/CrispStrobe/chips) pinned by
  [CrispWright's current module](https://github.com/CrispStrobe/crispwright/blob/main/overlay/scratch-gui/static/chips/manifest.json).
  The existing C64/CPC wrapper executes fixed whole-machine wiring. Expose
  independently instantiated CPU, peripheral, decode, RAM and ROM device
  adapters to the actual compiled nets with one documented clock/phase model.
  Include reset, clock enable and waits, bidirectional bus drive and release,
  active-low selects, IRQ/NMI, memory selection and ownership of DMA/video
  fetches. Batch tick and trace data in Wasm/JS, avoid per-wire FFI round
  trips, and keep the reference and fast paths comparable.
  **Done when** a wired two-chip memory/port fixture matches the reference
  for ordered read/write/interrupt/clock events, open chip select prevents
  device activation, conflicting drive produces a diagnostic with pin names,
  and replacing or reconnecting a chip restores the expected trace. Verify
  independent instances, complete snapshots or explicit lack of snapshot
  support, deterministic replay at different work budgets, and bounded Stop.
  Keep a fixed-machine adapter separately labelled as such. Never present
  decorative wires as the cause of an otherwise hard-coded emulation path.

- [ ] **RB-ENG-03 · P0 · Full Z80 decode.** Extend ENG-01/14/15.
  [z80-extract.js](../src/z80-extract.js) currently derives ordinary port
  selects over eight address bits. Preserve all sixteen address bits on I/O
  cycles, direction and qualified MREQ/IORQ/RD/WR/M1, bank selections and
  alias masks. Retain the eight-bit conveniences for old fixed-port cards.
  **Done when** two equal low-byte port addresses separated only by an upper
  address bit produce different reads on the intended wired fixture, a
  swapped upper line changes keyboard-row selection, overlap reports a full
  witness address with both devices, and old 8-bit decoder tests still pass.
  Verify full-port lookup and a reference decoder sweep, without enumerating
  every 16-bit address on each guest access.

### P1 · Spectrum and cartridge Z80 systems

- [ ] **RB-ENG-04 · P1 · ZX Spectrum 48K.** After RB-ENG-02/03,
  expose the [existing ULA](../src/zx-ula.js) (currently functional,
  without contention), the Z80, 16 KiB ROM, 48 KiB RAM and an 8 × 5
  keyboard matrix through actual address, data and control nets. Add even-port
  ULA I/O, screen and attribute fetches, border and beeper, frame interrupt,
  shared-RAM arbitration and model-specific CPU waits in stages. Boot an
  independently authored 16 KiB monitor and RAM/video test; OpenSE BASIC
  3.2.1 (GPL-2.0-or-later or CC-BY-SA-3.0) is excluded.
  **Done when** reset reaches original ROM, known bitmap and attribute writes
  yield the expected frame and known OUT changes colour and tone, two
  keyboard rows resolve through distinct high address lines and disconnecting
  one row changes the intended reads. An interrupt-driven counter ceases on
  cutting IRQ. For the timing claim, compare contended/uncontended accesses
  and raster interrupt positions against independently derived 48K timing
  vectors. Label 16K/128K, tape timing and ROM compatibility separately.

- [ ] **RB-ENG-05 · P1 · MSX1-style machine.** After RB-ENG-03 and ENG-14,
  wire Z80, [TMS9918A](../src/tms9918.js), AY-3-8910-family sound,
  8255, RAM and independently authored program ROM. Add primary slot
  selection, cartridge sockets and PPI keyboard input. Do not require a
  proprietary MSX BIOS.
  **Done when** an original monitor selects two independent address-space
  slots, runs code from one, writes a tile and sprite through actual video
  port nets, reads keyboard through the PPI and changes an audible period.
  Open the VDP select and verify VRAM remains unchanged. Move slot-select
  wiring and verify only the selected backing memory responds. Establish a
  documented functional subset before claiming exact MSX1 compatibility.

- [ ] **RB-ENG-06 · P1 · Sega SG-1000-style machine.** Reuse RB-ENG-03/05
  CPU and VDP adapters, add an independently implemented or audited SN76489
  sound model, controller input, cartridge select and decoded work RAM.
  Start with an unbanked, original cartridge program.
  **Done when** power-on ROM runs, gamepad edges cause a deterministic change
  in an original sprite, VDP interrupt and PSG tone/noise traces have the
  expected periods, and pulling the cartridge select, VDP interrupt or
  sound select independently stops the corresponding result. Leave advanced
  mappers to RB-ENG-17.

### P2 · CPC, C64 and VIC-20

- [ ] **RB-ENG-07 · P2 · CPC 464 / 6128.** After RB-ENG-02/03, reuse
  qualified Z80, MC6845, i8255, AY and Gate Array (AM40010) tick models
  from the chips fork. Wire memory decode, ROM overlays, CRTC sync/scanout,
  Gate Array mode/ink and interrupt control, and PPI/AY keyboard transfers.
  Qualify the 464's 64 KiB path first. Add 6128 RAM bank switching and
  uPD765 plus a virtual disk through ENG-33 as separate extensions;
  distinguish any host file service from real modeled disk commands.
  Use original diagnostic ROMs and the independently audited
  [open firmware/CrispBASIC ROM inputs](https://github.com/CrispStrobe/crispwright/blob/main/overlay/scratch-gui/static/cpc-open/manifest.json)
  rebuilt with qualified tools before claiming permissive closure.
  **Done when** each phase boots from its exposed ROM nets, emits a
  known CRTC character or raster pattern, reads two different key rows,
  traces Gate Array interrupts and produces the expected AY tone.
  Cutting a PPI-to-AY keyboard-select line changes key reads while display
  continues. Changing a CRTC address/sync connection alters or invalidates
  the frame. For 6128, prove independent banks and opt-in disk read/write
  round trip with missing-media and select-line fault tests.

- [ ] **RB-ENG-08 · P2 · C64.** After RB-ENG-02, use audited 6510,
  VIC-II (m6569), SID (m6581), dual CIA (m6526) models, RAM, ROM and a
  separately represented PLA decoder. Model 6510 port direction/control,
  CPU/VIC memory map and video fetch phases, BA/AEC and IRQ/NMI; keep
  simplified raster/sound and precise timing qualification explicit.
  Initial original monitor uses independently authored glyphs and colours.
  Review [chips NOTICE](https://github.com/CrispStrobe/crispwright/blob/main/overlay/scratch-gui/static/chips/NOTICE)
  for Pepto colour measurements without an explicit licence, SID
  filter/mixer public-domain origins and credited imported algorithms;
  replace unresolved inputs with independent implementations/data.
  After RB-ENG-01, qualify the
  [MIT BASIC/KERNAL and replacement character ROMs](https://github.com/CrispStrobe/crispwright/blob/main/overlay/scratch-gui/static/c64-open/manifest.json).
  **Done when** a diagnostic boots, draws a character, scrolls a sprite,
  reads a CIA keyboard row and plays a stable original tone through SID.
  Open SID chip select and hear silence while display updates, alter the
  6510 banking bits and demonstrate changed mapped targets, cut CIA keyboard
  line and identify a changed read, then capture a video/CPU bus grant trace
  that exposes arbitration. Require independent tests for each ROM bank
  and IRQ. Defer disk/tape and cycle-exact peripheral/analog sound claims
  to further tested slices.

- [ ] **RB-ENG-09 · P2 · VIC-20.** After RB-ENG-02/08, reuse the NMOS
  6502 and VIA path, add a VIC-I graphics/audio model and original ROM,
  character generator and RAM decode. Distinguish VIC-I from VIC-II.
  **Done when** a known glyph and border draw and a VIA input changes
  audio pitch through the intended registers, moving the decode or cutting
  a VIA/IRQ line changes the intended observation, and RAM/ROM overlay
  and expansion-memory tests enumerate their actual mapped ranges.
  Document PAL/NTSC selection and timing limits.

### P3 · NES, Atari 2600 and Master System

- [ ] **RB-ENG-10 · P3 · NES / Famicom NROM.** Relate to the
  [existing NES machine adapter plan](https://github.com/CrispStrobe/crispwright/blob/main/docs/NES-AMIGA-ROADMAP.md).
  After RB-ENG-02, reuse the licensed NMOS 6502 tick substrate with
  decimal arithmetic disabled and add the 2A03/APU, DMA and arbitration,
  a 2C02 PPU, CPU RAM, separate PPU memory/CHR, CIRAM and controller
  shift-register paths. Begin with NTSC NROM-128 or NROM-256 and wholly
  original PRG/CHR ROM bytes. No commercial games, licensed logo,
  Disk System firmware, or lockout-chip code is required.
  TetaNES/JSNES remain evaluation candidates. TetaNES's workspace licence
  does not establish a grant for its GPL frontend shader, embedded game
  database, palette and credited source; exclude unverified data and
  reconstruct it independently as needed. For a strict wired adapter,
  each bus/IRQ/PPU transfer is routed through actual external nets.
  **Done when** reset vectors boot the original cartridge, a controller
  button changes a sprite and a VBlank ISR advances an observable
  counter. Unplugging NMI stops that counter while raster continues.
  Reconnect CIRAM A10 to the alternate PPU line and show a
  distinct nametable layout from the same guest writes. Verify PRG
  mirroring and CHR selection, OAM DMA/CPU waits, audio timer periods
  against independent test vectors, and unsupported mapper rejection.
  Extend region variants and mappers in RB-ENG-17.

- [ ] **RB-ENG-11 · P3 · Atari 2600-style machine.** Reuse qualified
  NMOS 6502 pin logic in a 6507 profile with reduced physical address
  pins, add RIOT timer/RAM/input, TIA and original cartridge. TIA raster
  and CPU execution share precise timing and wait behavior.
  **Done when** cycle-counted original code draws distinguishable
  scanline strips, joystick input changes a visible shape, RIOT timer
  boundary matches independent vectors, WSYNC stalls and releases at
  the expected edge, and perturbing a clock or select changes the
  pattern. No stock games or proprietary ROMs.

- [ ] **RB-ENG-12 · P3 · Sega Master System.** After RB-ENG-06,
  extend Z80/PSG/cartridge interfaces, independently qualify the Mode 4
  VDP, interrupt and controller paths, and initial cartridge banking.
  Use an original direct-boot cartridge profile, excluding vendor BIOS
  and software.
  **Done when** original code draws tiles/sprites, controller input moves
  a visible pattern, a bank-latch write selects a distinguishable ROM
  pattern and disabling VDP IRQ prevents the corresponding event.
  Check scanline/frame timing and PSG data latch independently. Do not
  imply unqualified region, mapper or backwards-compatibility modes.

### P4 · Game Boy handhelds and links

- [ ] **RB-ENG-13 · P4 · Game Boy DMG.** Define the SM83, PPU,
  APU, interrupt/timer and DMA semantics, with an original integrated
  DMG-CPU breakout model and separately drawn 8 KiB work RAM, 8 KiB
  VRAM, ROM-only cartridge, controls, LCD, audio and serial signals.
  The CPU shares neither the Z80's full instruction set nor its exact
  external pinout. [SameBoy](https://github.com/LIJI32/SameBoy) core is
  an Expat/MIT candidate requiring pinned per-file audit and adaptation
  to external cart/memory and DMA transfers. Exclude iOS/HexFiend and
  proprietary graphics/logo data, including any indirectly copied boot
  bytes. Supply a documented original logo-free boot or explicit
  post-boot state with no original boot ROM. A logo-free cartridge
  qualification applies to this virtual boot profile; stock DMG checks
  the header logo and is a separate target.
  **Done when** an original 32 KiB ROM-only cartridge writes known VRAM
  tiles, displays expected 160 × 144 output, reads buttons via the
  joypad matrix and yields an original tone. Exposed cart-select or
  memory connection loss prevents the intended boot/read/write. Verify
  SM83 arithmetic/flags, timer overflow/IRQ, LCD modes/IRQ and DMA
  transfer boundaries against independent vectors, and restore after
  rewiring. Include real clock and frame bounds in the trace and
  disclose any approximate LCD/audio/timing behavior.

- [ ] **RB-ENG-14 · P4 · Two-machine Game Boy serial link.** After
  ENG-03/32 and RB-ENG-13, connect two independent DMG instances via
  external clock and serial data pins, with a documented master/slave
  clock contract and guest-visible interrupt/completion state. Include
  queues in reset/snapshots and bound stalled transfer work.
  **Done when** original guest programs exchange two distinct
  bidirectional payloads bit by bit, read them back, and signal completion
  with identical guest/line order at three slice sizes. Cut data or
  clock and verify corruption/stall follows the actual pins. Stop and
  repair recover. No host shortcut supplies bytes to a disconnected peer.

- [ ] **RB-ENG-15 · P4 · Game Boy Color.** After RB-ENG-13,
  add CGB colour palette/attributes, video and work-RAM banks,
  double-speed operation, region/mode constraints and HDMA. Keep
  cartridge support discrete from RB-ENG-17 and use independent assets.
  **Done when** distinct tile colours and attribute bits have the
  expected pixels, VRAM and WRAM banks retain independent data,
  DMA transfers target the selected bank, and CPU rate changes are
  visible against documented LCD cadence. Cut a cartridge/VRAM data
  line and observe a corresponding byte/pixel or explicit diagnostic.
  Re-run the DMG fixture under its own mode and report differences.

### P5 · Apple II, cartridge extensions and 16-bit systems

- [ ] **RB-ENG-16 · P5 · Apple II-style system.** After RB-ENG-02
  and ENG-25, extend NMOS 6502, video scanner with shared memory,
  keyboard/speaker soft switches, original monitor and slot I/O
  decoding. Qualify text first, low/high resolution separately.
  **Done when** the monitor accepts a key, text and high-resolution
  fixtures produce the expected independent frame hashes for each
  enabled mode, speaker toggles and a slot-select strobe reaches an
  attached card. Open a shared-video address line or select and
  observe a corresponding corruption/fault. Boot without Apple ROMs.

- [ ] **RB-ENG-17 · P5 · Mapper extensions.** After the relevant
  RB-ENG-06/10/12/13/15 target, implement each bank mapper as
  a separately identified cartridge part. Prioritize NES UxROM/CNROM,
  then MMC1 and later IRQ-based controllers; Game Boy MBC1 before
  optional MBC3/MBC5 and RTC; appropriate Z80 cartridge banking after
  its base tests. Separate PAL timing for NES from cartridge mapper
  work. Start with original test images and permit only validated
  formats/sizes in loaders.
  **Done when** each declared mapper passes reset, bank-latch/readback,
  boundary and save-RAM persistence tests where implemented, bank
  changes route through exposed nets and a stuck select yields a
  distinct read or declared fault. Reject an unknown mapper,
  invalid size and unsupported storage without silent fallback.
  Record no pass for unevaluated mapper variants.

- [ ] **RB-ENG-18 · P5 · Amiga 500 OCS feasibility and slices.**
  Build on ENG-18/23 and
  [the Amiga lane](https://github.com/CrispStrobe/crispwright/blob/main/docs/NES-AMIGA-ROADMAP.md)
  with an audited 68000, Agnus (memory arbitration, Copper, blitter),
  Denise (display), Paula (audio/IO), CIAs, ROM/RAM decode and
  an independent boot monitor. Evaluate Moira's MIT core and
  separately inspect any reused component. vAmiga Core's MPL and a
  GPL UI are outside this strict profile; no Kickstart, proprietary
  graphics or vendor disk images.
  **Done when** the first supported stage boots an original reset
  image, CPU-memory strobes and CIA register effects are visible,
  then independently test scanout, Copper events, blitter writes and
  Paula tone/DMA through exposed signals. A missing grant or DMA
  or memory-lane disconnect changes the expected trace. If a
  necessary permissive chip path is unavailable, publish the gap
  and keep that stage open. OS and software compatibility require
  separate qualified firmware.

### Retrocomputer acceptance and fidelity

Each enabled target must pass RB-ENG-01 for the **actual** build/test inputs
and the existing completion checks below. Test a valid circuit, one
electrically plausible wrong connection with a specific expected observation
and recovery after repair. Match fixed-machine emulators only on
declared equivalent configurations after their independent provenance
checks. Track functional instruction stepping, clock/pin timing, video and
audio, and physical electrical behavior as separate fidelity claims.
A full example preset, subcircuit modules and separate IC construction
should share the same qualified engine contract. Real original or independently
implemented physical breakout boards, HDL and timing/electrical validation
are separate evidence and have their own licensing checks. Do not label
a simulated board physically buildable solely because it runs in the engine.

## Completion evidence for each task

For multi-stage tasks, publish the result for each stage independently. A later
card, guest program or compiler cannot block adoption of an already verified
subset. Use the [lab fixtures](https://github.com/CrispStrobe/crispwright/blob/main/docs/BREADBOARD-LABS.md)
for the observable input, output and fault cases in ENG-31 through ENG-37.

Follow [the contributor guide](CONTRIBUTING.md) and check [active work](../LANES.md)
before implementation. Reuse existing models and qualify missing behaviour. Record
provenance and redistribution terms for cores, fixtures, ROMs and fonts. Register
supported targets, device kinds and capability tests together. Keep unsupported devices
and modes explicit.

Add bounded offline tests under `test/` to the normal test command. Check cold reset
twice, positive execution, a discriminating failure and recovery after repair. Record the
circuit, guest and engine revisions, declared fidelity, clock and work limits, expected
values and actual results. Report skipped checks separately. Supply the verified commit
for downstream integration. A host lesson needs its own edited-circuit run at that
revision.

### Classic CPU debugger qualification

The 8085, CDP1802 and MC6809 targets accept binary program images through
the shared factory and expose instruction stepping, pre-execution address
breakpoints and passive memory reads. The 8085 starts at $0000. The CDP1802
runs from its load address by default and stops at IDL. The MC6809 gets its
reset address from the supplied image and exposes serial input and output
when its board configuration contains an ACIA.

Reset restores the most recently accepted image. The MC6809 binary slot
uses the configured ROM region, including relocated regions. Debugger
stepping advances an attached board's clock across resets. These tests
cover the instruction-level model and the debugger/media contract.
Circuit Editor still needs saved circuits and controls that expose the ELF
switches and Q output, the 8085 bus, and the MC6809 trainer console.

### Wired trainer headers

The Circuit model registers the cdp1802-elf, i8085-trainer and
m6809-trainer devices. Each runs the existing instruction model from a
saved byte list and advances on the board timeline. The RUN input
controls execution. instructionHz determines the teaching rate.

- The ELF samples EF1 through EF4 and drives Q. The depositByte control
  accepts one byte in LOAD, and dmaByte invokes the core DMA input.
- The 8085 maps the IN0 switch and the OUT0 and OUT1 latches to port
  $42. RST75 and TRAP switches are edge inputs to the core. The 8085
  external bus still needs a separate Circuit wiring model.
- The MC6809 exposes the PIA at $A010–$A013 and the ACIA at
  $A000–$A001. PA0 is sampled from the solver and PB0 drives the solver
  when its DDR bit is set. The serialIn control supplies one received
  byte while the ACIA is ready. Bytes sent by the chip are visible in
  the serial log. This is the ACIA byte interface.

### Placed 8085 latch and SRAM

The i8085-bus-trainer uses the same instruction decoder as the debugger.
It yields each bus request to the Circuit solver. AD carries the low address
while ALE is high. After the latch closes, the trainer asserts one read or
write strobe. The CPU releases AD for memory reads, and the placed 62256
drives the read byte. On writes the CPU drives AD until /WE rises. A placed
74HC32 combines A15 and IO/M to select the SRAM only below $8000 on memory
cycles. The trainer's port $42 latch remains inside the trainer module.

The wired checks observe both SRAM locations, a fetch from placed SRAM,
readback, a deselected $8000 write, and a port write with the SRAM disabled.
Opening the ALE link holds the 74HC373 outputs and changes the effective
addresses. The phase intervals are instructional. This fixture qualifies
signal order and bus ownership at those boundaries.

### Wake the wired 8085 from HLT

The processor accepts a pending maskable interrupt only after the
instruction following EI. DI cancels that enable and TRAP can enter its
handler with maskable interrupts disabled. On entry the core leaves HLT,
disables maskable interrupts and writes the next PC onto the stack. The
wired bus tests witness both stack bytes in the placed SRAM and a fetch
from each vector. RET returns to the instruction following HLT.
[8080/8085 Assembly Language Programming Manual, chapter 3](https://www.bitsavers.org/components/intel/8085/9800301C_8080_8085_Assembly_Language_Programming_Manual_Nov78.pdf#page=77)

The extracted 8085 map now requires ALE at the latch enable and active
latch outputs. The memory decode sweep sets IO/M to its memory-cycle
level. An open ALE or /OE connection refuses the extracted map.
